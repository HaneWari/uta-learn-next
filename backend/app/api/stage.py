"""播放页路由:首页、版本、音频与舞台背景。"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException, UploadFile
from fastapi.responses import FileResponse, HTMLResponse

from app import binaries, guard, repo
from app.datasets import audio_mime, dataset, find_audio, list_datasets
from app.paths import DIST_DIR, NO_CACHE, UI_DIR
from app.version import APP_NAME, APP_VERSION

router = APIRouter()

BG_META = UI_DIR / "background.json"
BG_IMAGE_MAX = 12 * 1024 * 1024
BG_VIDEO_MAX = 200 * 1024 * 1024
BG_MEDIA = {".jpg": "image/jpeg", ".jpeg": "image/jpeg",
            ".png": "image/png", ".webp": "image/webp",
            ".mp4": "video/mp4", ".webm": "video/webm"}
BG_VIDEO = {".mp4", ".webm"}
# 背景素材的 URL 带 st_mtime_ns,换文件就换地址,可以放心让浏览器缓存;
# 视频动辄上百 MB,每次进播放页都重下会很慢。
BG_CACHE = {"Cache-Control": "private, max-age=86400, immutable"}
EXPORT_BG_NAME = "background.render.mp4"
EXPORT_BG_META = "background.render.json"


def _clear_export_bg() -> None:
    """Drop the cached seek-friendly background proxy and its key."""
    for name in (EXPORT_BG_NAME, EXPORT_BG_META, "background.render.tmp.mp4"):
        (UI_DIR / name).unlink(missing_ok=True)


def _custom_bg_path() -> Path | None:
    try:
        meta = json.loads(BG_META.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    if meta.get("mode") != "custom":
        return None
    name = meta.get("file") or ""
    path = UI_DIR / name
    if not name or path.suffix.lower() not in BG_VIDEO or not path.exists():
        return None
    return path


def ensure_export_bg(width: int = 1920, height: int = 1080,
                     progress=None, stop=None) -> Path | None:
    """Build/reuse a short-GOP proxy of a custom background video for export.

    Seeking a normal video to every 1/60 s frame made Chromium decode from the
    previous keyframe every time; with typical long GOPs that took longer and
    longer as playback advanced, starving parallel export pages. A veryfast
    re-encode with a keyframe every 12 frames keeps seeks flat and cheap while
    preserving the picture. Failure is non-fatal: callers fall back to the
    original file.
    """
    source = _custom_bg_path()
    if source is None:
        return None
    try:
        st = source.stat()
    except OSError:
        return None
    proxy = UI_DIR / EXPORT_BG_NAME
    key_file = UI_DIR / EXPORT_BG_META
    key = {
        "source": source.name,
        "mtime_ns": st.st_mtime_ns,
        "size": st.st_size,
        "width": width,
        "height": height,
        "version": 2,
    }
    try:
        if (
            proxy.exists()
            and key_file.exists()
            and json.loads(key_file.read_text(encoding="utf-8")) == key
            and proxy.stat().st_size > 0
        ):
            return proxy
    except Exception:  # noqa: BLE001
        pass
    if progress:
        progress(0.02, "准备背景视频…")
    UI_DIR.mkdir(parents=True, exist_ok=True)
    tmp = UI_DIR / "background.render.tmp.mp4"
    # Keep the source aspect ratio (CSS object-fit handles cropping) and cap
    # the long side at the preset's real pixel size: 1920 for 1080p and 3840
    # for 4K. A fixed 1920 cap would downsample a 4K source before the browser
    # renders it again at 4K.
    max_edge = max(width, height)
    scale = (
        f"scale=w='if(gte(iw,ih),min({max_edge},iw),-2)'"
        f":h='if(gte(iw,ih),-2,min({max_edge},ih))',setsar=1"
    )
    cmd = [
        binaries.ffmpeg(), "-y", "-v", "error", "-i", str(source), "-an",
        "-vf", scale,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
        "-g", "12", "-keyint_min", "12", "-sc_threshold", "0",
        "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(tmp),
    ]
    try:
        proc = binaries.popen(
            cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        while proc.poll() is None:
            if stop is not None and stop.is_set():
                proc.kill()
                proc.wait()
                return None
            time.sleep(0.05)
        if proc.returncode != 0 or not tmp.exists() or tmp.stat().st_size == 0:
            return None
        os.replace(tmp, proxy)
        key_file.write_text(json.dumps(key), encoding="utf-8")
        return proxy
    except Exception:  # noqa: BLE001
        return None
    finally:
        tmp.unlink(missing_ok=True)


@router.get("/")
def health():
    # read the dist folder through the app module when it is importable, so a
    # test (or a relocated build) that patches `main.DIST_DIR` is honoured
    # instead of the constant bound at import time
    dist = DIST_DIR
    app_module = sys.modules.get("main")
    if app_module is not None:
        dist = getattr(app_module, "DIST_DIR", dist)
    if (dist / "index.html").exists():
        return HTMLResponse(guard.index_html(dist), headers=NO_CACHE)
    return {"status": "ok", "songs": list_datasets()}


@router.get("/api/version")
def api_version():
    """Identity of the running build: shown in 设置 → 关于, used by the updater."""
    return {"name": APP_NAME, "version": APP_VERSION,
            "schema_version": repo.SCHEMA_VERSION}


@router.get("/api/audio/{name}")
def api_audio(name: str):
    path = find_audio(dataset(name))
    if path is None:
        raise HTTPException(status_code=404, detail="这个数据集没有音频")
    return FileResponse(path, media_type=audio_mime(path), headers=NO_CACHE)


def _bg_state() -> dict:
    try:
        meta = json.loads(BG_META.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {"mode": "default", "url": None}
    name = meta.get("file") or ""
    path = UI_DIR / name
    if meta.get("mode") != "custom" or not name or not path.exists():
        return {"mode": "default", "url": None}
    kind = "video" if path.suffix.lower() in BG_VIDEO else "image"
    return {
        "mode": "custom",
        "kind": kind,
        "url": f"/api/ui/background/media?v={path.stat().st_mtime_ns}",
    }


@router.get("/api/ui/background")
def api_bg_get():
    return _bg_state()


@router.post("/api/ui/background")
async def api_bg_upload(file: UploadFile):
    ext = Path(file.filename or "").suffix.lower()
    if ext not in BG_MEDIA:
        raise HTTPException(
            status_code=400,
            detail="请上传 jpg / png / webp 图片,或 mp4 / webm 视频",
        )
    video = ext in BG_VIDEO
    limit = BG_VIDEO_MAX if video else BG_IMAGE_MAX
    too_big = "视频超过 200MB" if video else "图片超过 12MB"
    UI_DIR.mkdir(parents=True, exist_ok=True)
    dest = UI_DIR / f"background{ext}"
    size = 0
    with dest.open("wb") as fh:
        while chunk := await file.read(1 << 20):
            size += len(chunk)
            if size > limit:
                fh.close()
                dest.unlink(missing_ok=True)
                raise HTTPException(status_code=413, detail=too_big)
            fh.write(chunk)
    # a stale image of another extension would otherwise linger and could be
    # served by a later metadata read
    for other in BG_MEDIA:
        p = UI_DIR / f"background{other}"
        if p != dest and p.exists():
            p.unlink(missing_ok=True)
    BG_META.write_text(json.dumps({"mode": "custom", "file": dest.name}),
                       encoding="utf-8")
    _clear_export_bg()
    return _bg_state()


@router.delete("/api/ui/background")
def api_bg_reset():
    for ext in BG_MEDIA:
        (UI_DIR / f"background{ext}").unlink(missing_ok=True)
    BG_META.unlink(missing_ok=True)
    _clear_export_bg()
    return {"mode": "default", "url": None}


@router.get("/api/ui/background/media")
def api_bg_media():
    state = _bg_state()
    if not state["url"]:
        raise HTTPException(status_code=404, detail="还没有自定义背景")
    try:
        meta = json.loads(BG_META.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=404, detail="还没有自定义背景") from None
    path = UI_DIR / (meta.get("file") or "")
    if not path.exists():
        raise HTTPException(status_code=404, detail="还没有自定义背景")
    media = BG_MEDIA.get(path.suffix.lower(), "application/octet-stream")
    return FileResponse(path, media_type=media, headers=BG_CACHE)


@router.get("/api/ui/background/image")
def api_bg_image():
    """Compatibility alias for pages built before background videos existed."""
    return api_bg_media()


@router.get("/api/ui/background/render-media")
def api_bg_render_media():
    """The seek-friendly proxy used only by frame export pages."""
    path = UI_DIR / EXPORT_BG_NAME
    if not path.exists():
        raise HTTPException(status_code=404, detail="导出背景代理尚未生成")
    return FileResponse(path, media_type="video/mp4", headers=NO_CACHE)
