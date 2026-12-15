"""导出环境修复与视频导出路由。"""
from __future__ import annotations

import io
import os
import re
import shutil
import sys
import threading
import time
import zipfile
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import FileResponse

from app import binaries, export, jobs, render_frames, settings
from app.datasets import audio_duration, dataset, find_audio, meta_flag
from app.paths import APP_ROOT, BASE_URL, EXPORT_DIR
from app.schemas import ExportRequest, RevealRequest

router = APIRouter()
DEFAULT_PRESET_FOR_EXPORT = export.DEFAULT_PRESET


@router.get("/api/export/env")
def api_export_env():
    """Deep export-environment probe run on demand (not cached).

    The frontend calls this when the user clicks 导出视频, so the answer is
    always about the machine *right now* — a browser installed since startup
    shows up without an app restart.
    """
    return export.env_check()


@router.get("/api/export/presets")
def api_export_presets():
    """The three fixed-60fps presets, with a time estimate for a given song."""
    return {
        "default": export.DEFAULT_PRESET,
        "fps": export.FPS,
        "presets": [
            {"id": key, **value, "width_px": value["width"] * value["scale"],
             "height_px": value["height"] * value["scale"]}
            for key, value in export.PRESETS.items()
        ],
    }


@router.post("/api/export/fix")
def api_export_fix():
    """Repair whatever the env probe flagged, in one background job.

    Each missing piece gets its own fix — ffmpeg is dropped into `bin/` from
    the same slim build the portable packer uses, playwright is pip-installed
    and its matching chromium pulled, then the browser is re-probed. A fix
    that leaves `state == "ok"` hands control back to the export right away;
    one that still can't launch the browser reports `needs_extension` so the
    modal can promote the Chromium pack.
    """
    jid = jobs.create("export", "export")

    def work(progress):
        import httpx

        c = export.env_check()
        checks = c["checks"]

        # 1. ffmpeg — the mux tool the packer puts in bin/; a missing copy just
        #    needs the slim essentials build unzipped next to the app.
        if not checks["ffmpeg"]:
            progress(0.08, "下载 ffmpeg…")
            try:
                from tools.build_portable import FFMPEG_ZIP
            except Exception:  # noqa: BLE001
                FFMPEG_ZIP = ("https://www.gyan.dev/ffmpeg/builds/"
                              "ffmpeg-release-essentials.zip")
            bin_dir = APP_ROOT / "bin"
            bin_dir.mkdir(parents=True, exist_ok=True)
            buf = io.BytesIO()
            with httpx.Client(timeout=None, follow_redirects=True) as hc:
                with hc.stream("GET", FFMPEG_ZIP) as r:
                    r.raise_for_status()
                    for chunk in r.iter_bytes(1 << 20):
                        buf.write(chunk)
            buf.seek(0)
            with zipfile.ZipFile(buf) as z:
                for member in z.namelist():
                    name = Path(member).name
                    if name in ("ffmpeg.exe", "ffprobe.exe"):
                        with z.open(member) as src, (bin_dir / name).open("wb") as dst:
                            shutil.copyfileobj(src, dst)
            progress(0.3, "ffmpeg 已就位")

        # 2. playwright — the package itself, then a browser it can drive.
        progress(0.4, "检查 Playwright…")
        if not checks["playwright"]:
            progress(0.45, "安装 playwright …")
            binaries.run(
                [sys.executable, "-m", "pip", "install", "-q", "playwright"],
                check=True, capture_output=True)
        # A launch failure is the only browser-side problem left: the frame
        # renderer drives CDP and does not need Playwright's video component.
        if not checks["browser_launch"]:
            progress(0.55, "下载 Chromium（约 130MB，请稍候）…")
            try:
                binaries.run(
                    [sys.executable, "-m", "playwright", "install", "chromium"],
                    check=True, capture_output=True, env=dict(os.environ))
            except Exception:  # noqa: BLE001
                # playwright's own download being blocked is exactly the case
                # the bundled pack exists for — report, don't fail hard
                progress(0.8, "playwright 下载浏览器失败，改用扩展包…")

        progress(0.9, "验证环境…")
        c = export.env_check()
        progress(0.98, "完成")
        return {"ok": c["ok"], "state": c["state"], "env": c,
                "needs_restart": c["ok"],
                "needs_extension": c["state"] in ("no_browser", "no_playwright")}

    jobs.run(jid, work)
    return {"job_id": jid}


@router.get("/api/exports")
def api_exports():
    if not EXPORT_DIR.is_dir():
        return []
    out = []
    for f in sorted(EXPORT_DIR.glob("*.mp4"), key=lambda x: -x.stat().st_mtime):
        st = f.stat()
        out.append({
            "file": f.name,
            "size": st.st_size,
            "created": int(st.st_mtime),
            "url": f"/api/exports/{f.name}",
        })
    return out


@router.post("/api/exports/reveal")
def api_export_reveal(payload: RevealRequest | None = None):
    """Open the export folder in the OS file manager.

    Only the folder itself — no path from the request is honoured, so this can
    never be turned into "open anything on this machine".
    """
    import sys

    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    # 只接受文件名，绝不把请求里的路径直接交给 explorer / open。
    name = Path(payload.file).name if payload and payload.file else None
    if sys.platform == "win32":
        if name:
            binaries.popen(["explorer", "/select,", str(EXPORT_DIR / name)])
        else:
            binaries.popen(["explorer", str(EXPORT_DIR)])
    elif sys.platform == "darwin":
        target = str(EXPORT_DIR / name) if name else str(EXPORT_DIR)
        binaries.popen(["open", "-R", target] if name else ["open", target])
    else:
        binaries.popen(["xdg-open", str(EXPORT_DIR)])
    return {"opened": str(EXPORT_DIR)}


_PNG_SIG = b"\x89PNG\r\n\x1a\n"
_MAX_SHARE_CARD = 64 * 1024 * 1024
_WINDOWS_RESERVED = re.compile(
    r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])$", re.IGNORECASE
)


def _share_card_stem(raw: str) -> str:
    """Turn a user-facing card title into a safe file stem.

    The desktop shell (WebView2) ignores `<a download>`, so cards are written
    server-side next to exported videos. Keep Chinese titles intact, strip
    separators and characters Windows refuses, and never let the request pick
    a directory.
    """
    base = (raw or "").replace("\\", "/").rsplit("/", 1)[-1]
    if base.lower().endswith(".png"):
        base = base[:-4]
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "", base)
    base = re.sub(r"\s+", " ", base).strip(" .")[:80]
    if not base or _WINDOWS_RESERVED.match(base):
        base = "歌词卡片"
    return base


def _unique_share_path(stem: str) -> Path:
    EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    path = EXPORT_DIR / f"{stem}.png"
    n = 2
    while path.exists():
        path = EXPORT_DIR / f"{stem}-{n}.png"
        n += 1
    return path


@router.post("/api/share-cards/save")
async def api_share_card_save(request: Request, name: str = ""):
    """Save a share-card PNG into the exports folder and return its location."""
    body = await request.body()
    if len(body) > _MAX_SHARE_CARD:
        raise HTTPException(status_code=413, detail="分享卡图片过大")
    if len(body) < 33 or not body.startswith(_PNG_SIG) or body[12:16] != b"IHDR":
        raise HTTPException(status_code=400, detail="无效的 PNG 图片")
    path = _unique_share_path(_share_card_stem(name))
    path.write_bytes(body)
    return {
        "name": path.name,
        "path": str(path),
        "dir": str(path.parent),
        "size": len(body),
    }


def _base_url(request: Request) -> str:
    """Where the recorder should open the stage.

    The launcher picks the first free port in 8000–8010, so a hardcoded 8000
    meant an export launched on 8011 recorded a dead page. Prefer the explicit
    env override, then the address the request itself arrived on.
    """
    if BASE_URL:
        return BASE_URL
    return str(request.base_url).rstrip("/")


@router.post("/api/export")
async def api_export(payload: ExportRequest, request: Request):
    """Record the stage for one dataset and mux its audio into an MP4."""
    name = (payload.song or "").strip()
    if not name:
        raise HTTPException(status_code=400, detail="缺少 song")
    folder = dataset(name)
    data_path = folder / "song_data.json"
    if not data_path.exists():
        raise HTTPException(status_code=404, detail="song_data.json missing")

    import json

    meta = json.loads(data_path.read_text(encoding="utf-8")).get("meta", {})
    audio = find_audio(folder)

    # The recording has to last as long as the *audio*, not as long as the lyric
    # timeline: a trimmed intro or a different edit makes those differ by tens of
    # seconds, and recording to the lyric length silently cut the song short.
    timeline = float(meta.get("duration_seconds") or 0)
    duration = (audio_duration(audio) if audio else 0.0) or timeline
    if duration <= 0:
        raise HTTPException(status_code=400, detail="这个数据集没有时间轴，无法导出")
    # The rendered stage needs the real end of the audio, not the lyric
    # timeline: `meta.duration_seconds` can be tens of seconds shorter (the
    # outro then starts before the final line has finished).
    full_duration = duration

    # a clip export: both ends must sit inside the audio, and the order matters
    try:
        clip_start = max(0.0, float(payload.clip_start or 0))
    except (TypeError, ValueError):
        clip_start = 0.0
    try:
        requested = float(payload.clip_end or 0)
    except (TypeError, ValueError):
        requested = 0.0
    clip_end = duration if requested <= 0 else min(requested, duration)
    if clip_end - clip_start < 1.0:
        raise HTTPException(status_code=400, detail="片段至少要有 1 秒")
    duration = clip_end - clip_start

    preset_name = payload.preset or DEFAULT_PRESET_FOR_EXPORT
    if preset_name not in export.PRESETS:
        preset_name = DEFAULT_PRESET_FOR_EXPORT

    safe = re.sub(r"[^\w.\-]+", "-", name)[:60]
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out = EXPORT_DIR / f"{safe}-{stamp}.mp4"
    # The recorder opens a fresh browser profile that cannot see the user's
    # localStorage, so every view flag has to travel in the page URL. The
    # dataset's `meta.view` is the source of truth now; the body's
    # `hide_cards` is only a fallback for callers predating that.
    view = meta.get("view") or {}
    karaoke = settings.load().get("play_style") == "karaoke"
    layers = {
        "cards": view.get("cards") is False or bool(payload.hide_cards),
        "translation": (
            view.get("translation") is False
            or meta_flag(name, "trans_hidden")
        ),
        "furigana": view.get("furigana") is False,
        "romaji": (
            view.get("karaoke_romaji") is not True
            if karaoke
            else view.get("romaji") is False
        ),
        "next_line": view.get("next_line") is False,
    }
    # 前端把舞台此刻的实际开关状态传过来（含本次会话尚未写入 meta 的切换），
    # 没有传时再退回 meta.view / 旧 hide_cards 字段。
    if payload.hide_layers is not None:
        for key in layers:
            if key in payload.hide_layers:
                layers[key] = bool(payload.hide_layers[key])
    extra_query = "".join(
        f"&{flag}={'1' if layers[key] else '0'}"
        for key, flag in (
            ("cards", "hidecards"),
            ("translation", "hidetrans"),
            ("furigana", "hidefurigana"),
            ("romaji", "hideromaji"),
            ("next_line", "hidenext"),
        )
    )

    jid = jobs.create("export", "export")

    def work(progress):
        # the cancel flag only exists once the job is running; before that a
        # never-set event is the same as "not cancelled"
        job = getattr(work, "job", None)
        stop = job.cancel if job is not None else threading.Event()
        try:
            from app.api import stage as stage_api

            preset = export.preset(preset_name)
            proxy = stage_api.ensure_export_bg(
                preset["width"] * preset["scale"],
                preset["height"] * preset["scale"],
                progress=progress, stop=stop,
            )
            page_query = extra_query
            if proxy is not None:
                page_query += "&bgproxy=1"
            render_frames.render(
                base_url=_base_url(request),
                song=name,
                audio=audio,
                out=out,
                duration=duration,
                progress=progress,
                preset_name=preset_name,
                clip_start=clip_start,
                extra_query=page_query,
                total_duration=full_duration,
                pages=int(settings.get("export_pages",
                                       render_frames.DEFAULT_PAGES)
                          or render_frames.DEFAULT_PAGES),
                # every page watches this and tears down its own ffmpeg/browser
                # the moment the user cancels, instead of rendering its range
                stop=stop,
            )
        except render_frames.Canceled as e:
            # the pages already cleaned up after themselves; the job just has
            # to end as cancelled rather than as a failure
            raise jobs.JobCanceled(str(e)) from e
        return {"file": out.name, "url": f"/api/exports/{out.name}",
                "size": out.stat().st_size, "duration": duration,
                "dir": str(out.parent), "path": str(out), "fps": export.FPS,
                "renderer": "frames",
                "preset": preset_name, "clip_start": clip_start,
                "width": export.preset(preset_name)["width"]
                * export.preset(preset_name)["scale"],
                "height": export.preset(preset_name)["height"]
                * export.preset(preset_name)["scale"]}

    work.wants_job = True
    jobs.run(jid, work)
    return {"job_id": jid, "file": out.name}


@router.get("/api/exports/{filename}")
def api_export_file(filename: str):
    if not re.fullmatch(r"[\w.\-]+\.mp4", filename):
        raise HTTPException(status_code=400, detail="bad filename")
    path = EXPORT_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="not found")
    return FileResponse(path, media_type="video/mp4", filename=filename)


@router.delete("/api/exports/{filename}")
def api_export_delete(filename: str):
    if not re.fullmatch(r"[\w.\-]+\.mp4", filename):
        raise HTTPException(status_code=400, detail="bad filename")
    path = EXPORT_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail="not found")
    path.unlink()
    return {"deleted": filename}
