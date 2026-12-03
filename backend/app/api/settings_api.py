"""设置页 API:读写设置、探测代理、查看路径与构建信息。"""
from __future__ import annotations

import platform
import re
import socket
import sys
import time
from pathlib import Path

import httpx
from fastapi import APIRouter, HTTPException, Response
from fastapi.responses import FileResponse

from app import binaries, guard, legacy_import, logs, packs, settings, telemetry
from app.paths import APP_ROOT, DATA_DIR, EXPORT_DIR
from app.schemas import ProxyTestRequest, RevealRequest, SettingsPatch
from app.sources import resolve_proxy
from app.version import APP_NAME, APP_VERSION

router = APIRouter()


@router.get("/api/settings")
def api_settings_get(response: Response):
    # 设置页关闭后会重新 GET;允许浏览器复用旧响应会让刚改的值看起来
    # “没保存”(尤其是数字输入框),所以设置永远不缓存。
    response.headers["Cache-Control"] = "no-store, max-age=0"
    data = settings.load()
    # the install id is only meaningful while telemetry is on
    if not data.get("telemetry"):
        data["install_id"] = ""
    return data


@router.patch("/api/settings")
def api_settings_patch(patch: SettingsPatch, response: Response):
    response.headers["Cache-Control"] = "no-store, max-age=0"
    # `patch` is a Pydantic model (extra="allow"), never a dict: iterating it
    # yields (name, value) pairs and `.get` does not exist. Turn it into a
    # plain mapping once, then validate that mapping.
    data = patch.model_dump()
    allowed = set(settings.DEFAULTS)
    bad = set(data) - allowed
    if bad:
        raise HTTPException(status_code=400, detail=f"未知设置项: {sorted(bad)}")
    mode = data.get("proxy_mode")
    if mode is not None and mode not in ("auto", "system", "manual", "off"):
        raise HTTPException(status_code=400, detail="代理模式无效")
    if data.get("long_vowel") not in (None, "ou", "macron", "oo"):
        raise HTTPException(status_code=400, detail="长音写法无效")
    if data.get("particle_reading") not in (None, "pron", "literal"):
        raise HTTPException(status_code=400, detail="助词读法无效")
    if data.get("theme") not in (None, "system", "light", "dark"):
        raise HTTPException(status_code=400, detail="主题无效")
    if data.get("ui_font") not in (None, "s", "m", "l"):
        raise HTTPException(status_code=400, detail="界面字号无效")
    if data.get("play_style") not in (None, "default", "karaoke"):
        raise HTTPException(status_code=400, detail="播放样式无效")
    for key, allowed in (
        ("default_jp_font", ("klee", "hand", "round", "serif", "sans")),
        ("karaoke_jp_font", ("klee", "hand", "round", "serif", "sans")),
        ("default_zh_font", ("wenkai", "hand", "round", "serif", "sans")),
        ("karaoke_zh_font", ("wenkai", "hand", "round", "serif", "sans")),
    ):
        if data.get(key) not in (None, *allowed):
            label = "日文字幕字体" if key.endswith("_jp_font") else "中文字幕字体"
            raise HTTPException(status_code=400, detail=f"{label}无效")
    if data.get("karaoke_color") not in (None, "red", "coral", "blue", "green"):
        raise HTTPException(status_code=400, detail="卡拉OK配色无效")
    if data.get("karaoke_font") == "gothic":
        # 旧客户端仍可能提交“黑体”;统一落到圆体,避免设置页出现空选项
        data["karaoke_font"] = "rounded"
    if data.get("karaoke_font") not in (None, "mincho", "rounded"):
        raise HTTPException(status_code=400, detail="卡拉OK字体无效")
    for key in (
        "karaoke_before_color",
        "karaoke_after_color",
        "karaoke_before_stroke_color",
        "karaoke_after_stroke_color",
        "karaoke_scanline_color",
    ):
        value = data.get(key)
        if value is not None and not re.fullmatch(r"#[0-9a-fA-F]{6}", str(value)):
            raise HTTPException(status_code=400, detail=f"{key} 需为 #RRGGBB")
    stroke = data.get("karaoke_stroke_width")
    if stroke is not None and not 0 <= float(stroke) <= 32:
        raise HTTPException(status_code=400, detail="描边宽度需在 0 - 32 之间")
    scan_width = data.get("karaoke_scanline_width")
    if scan_width is not None and not 4 <= float(scan_width) <= 48:
        raise HTTPException(status_code=400, detail="高光带宽度需在 4 - 48 之间")
    ruby_stroke = data.get("karaoke_ruby_stroke_width")
    if ruby_stroke is not None and not 0 <= float(ruby_stroke) <= 16:
        raise HTTPException(status_code=400, detail="注音描边宽度需在 0 - 16 之间")
    zh_stroke = data.get("karaoke_translation_stroke_width")
    if zh_stroke is not None and not 0 <= float(zh_stroke) <= 16:
        raise HTTPException(status_code=400, detail="翻译描边宽度需在 0 - 16 之间")
    for key, low, high in (
        ("karaoke_top_lyric_y", -300, 300),
        ("karaoke_bottom_lyric_y", -300, 300),
        ("karaoke_top_zh_y", -300, 300),
        ("karaoke_bottom_zh_y", -300, 300),
        ("karaoke_top_lyric_x", 0, 600),
        ("karaoke_bottom_lyric_x", 0, 600),
        ("karaoke_top_zh_x", 0, 600),
        ("karaoke_bottom_zh_x", 0, 600),
    ):
        value = data.get(key)
        if value is not None and not isinstance(value, (int, float)):
            raise HTTPException(status_code=400, detail=f"{key} 需为数字")
        if value is not None and not low <= float(value) <= high:
            raise HTTPException(
                status_code=400, detail=f"{key} 需在 {low} - {high} 之间"
            )
    for key, low, high in (
        ("default_lyric_size", 24, 160),
        ("default_furigana_size", 8, 64),
        ("default_romaji_size", 8, 64),
        ("default_translation_size", 12, 80),
        ("karaoke_lyric_size", 24, 160),
        ("karaoke_furigana_size", 8, 64),
        ("karaoke_romaji_size", 8, 64),
        ("karaoke_translation_size", 12, 80),
    ):
        value = data.get(key)
        if value is not None and not isinstance(value, (int, float)):
            raise HTTPException(status_code=400, detail=f"{key} 需为数字")
        if value is not None and not low <= float(value) <= high:
            raise HTTPException(
                status_code=400, detail=f"{key} 需在 {low} - {high} 之间"
            )
    zoom = data.get("page_zoom")
    if zoom is not None and not isinstance(zoom, (int, float)):
        raise HTTPException(status_code=400, detail="页面缩放无效")
    if zoom is not None and not 0.8 <= float(zoom) <= 1.5:
        raise HTTPException(status_code=400, detail="页面缩放需在 0.8 - 1.5 之间")
    for key in ("bg_dim", "bg_blur", "karaoke_bg_dim", "karaoke_bg_blur"):
        value = data.get(key)
        if value is None:
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise HTTPException(status_code=400, detail=f"{key} 需为数字")
        if not 0 <= float(value) <= 100:
            raise HTTPException(status_code=400, detail=f"{key} 需在 0 - 100 之间")
    return settings.save(data)


@router.post("/api/settings/reset")
def api_settings_reset(response: Response):
    response.headers["Cache-Control"] = "no-store, max-age=0"
    return settings.reset()


@router.post("/api/settings/test-proxy")
def api_settings_test_proxy(payload: ProxyTestRequest | None = None):
    """Probe the proxy the app would use right now.

    A manual URL in the body is tested *without* being saved, so the settings
    page can validate a value before the user commits to it.
    """
    manual = (payload.proxy_url if payload else None)
    proxy = (manual or "").strip() or resolve_proxy()
    try:
        with httpx.Client(proxy=proxy, timeout=8.0, follow_redirects=True) as c:
            r = c.get("https://www.google.com/generate_204")
        return {"ok": r.status_code < 400, "proxy": proxy,
                "status": r.status_code}
    except httpx.HTTPError as e:
        return {"ok": False, "proxy": proxy, "error": str(e)}


@router.get("/api/about")
def api_about():
    """Everything 设置 → 关于 shows, plus the paths a bug report needs."""
    return {
        "name": APP_NAME,
        "version": APP_VERSION,
        "python": platform.python_version(),
        "os": platform.platform(),
        "hostname": socket.gethostname(),
        "paths": {
            "app": str(APP_ROOT),
            "data": str(DATA_DIR),
            "exports": str(EXPORT_DIR),
        },
        "packs": {
            "custom_lyrics": packs.custom_lyrics_installed(),
            "chromium": packs.chromium_installed(),
        },
        "dev": guard.DEV,
    }


def _diagnostic_bundle() -> Path:
    stamp = time.strftime("%Y%m%d-%H%M%S")
    dest = DATA_DIR / "_diagnostics" / f"diagnostics-{stamp}.zip"
    logs.build_bundle(dest)
    return dest


@router.post("/api/diagnostics")
def api_diagnostics_create():
    """Build the support zip on disk and hand its path back.

    桌面外壳的 WebView2 不处理 `<a download>`:请求确实到了后端(旧实现每次都
    生成 zip),但下载条不出现,用户看到的就是「点了没反应」。改成服务端落盘,
    前端拿到路径后再用「打开文件夹」把文件亮出来。
    """
    dest = _diagnostic_bundle()
    return {"name": dest.name, "path": str(dest), "dir": str(dest.parent)}


@router.get("/api/diagnostics")
def api_diagnostics():
    """Same bundle as a download, for a browser that handles it."""
    dest = _diagnostic_bundle()
    return FileResponse(dest, media_type="application/zip", filename=dest.name)


@router.post("/api/diagnostics/reveal")
def api_diagnostics_reveal(payload: RevealRequest | None = None):
    """Open the diagnostics folder (or select the bundle inside it)."""
    folder = DATA_DIR / "_diagnostics"
    folder.mkdir(parents=True, exist_ok=True)
    # only the file name is honoured, never a path from the request
    name = Path(payload.file).name if payload and payload.file else None
    if sys.platform == "win32":
        if name:
            binaries.popen(["explorer", "/select,", str(folder / name)])
        else:
            binaries.popen(["explorer", str(folder)])
    elif sys.platform == "darwin":
        target = str(folder / name) if name else str(folder)
        binaries.popen(["open", "-R", target] if name else ["open", target])
    else:
        binaries.popen(["xdg-open", str(folder)])
    return {"opened": str(folder)}


@router.get("/api/telemetry/payload")
def api_telemetry_payload():
    """Exactly what a heartbeat would send — shown in 设置 → 关于."""
    return {"enabled": telemetry.enabled(), "url": telemetry.TELEMETRY_URL,
            "payload": telemetry.payload()}


@router.post("/api/system/focus")
def api_system_focus():
    """第二实例把已有窗口叫到前台时调用。

    桌面外壳在 `localdata/_ui/port.txt` 里发布端口,第二个进程读它、POST
    这里,然后退出。这里只记一个时间戳:真正的"显示窗口"由外壳自己轮询。
    """
    settings.save({"focus_requested_at": time.time()})
    return {"focused": True}


@router.get("/api/legacy/scan")
def api_legacy_scan():
    """旧版本数据:扫描同级目录(§5.5.3)。"""
    return {"candidates": legacy_import.candidates()}


@router.post("/api/legacy/import")
def api_legacy_import(payload: dict):
    path = (payload.get("path") or "").strip()
    if not path:
        raise HTTPException(status_code=400, detail="缺少目录")
    try:
        return legacy_import.import_from(path, bool(payload.get("move")))
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="目录不存在") from None
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e)) from None
