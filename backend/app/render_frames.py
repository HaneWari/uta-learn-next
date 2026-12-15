"""Frame-by-frame export (§5.4.2).

The old path recorded a screen: Playwright's screencast encoded VP9 in
realtime, then ffmpeg re-encoded to x264. Two lossy passes, frame drops
whenever the machine was busy, and a set of calibration hacks to re-time the
result.

This path asks the page to *be* at time `t`, screenshots it, and pipes the frames
straight into one x264 pass with the original audio. A frame can only depend on
`t`, so two exports of the same song are byte-identical, and the render no
longer competes with playback for the clock.

Parallelism: the timeline is cut into N contiguous ranges, each rendered by its
own page, then concatenated. 5 pages by default and 10 at most, and it drops
to 1 while a `cpu` job (whisper) is running, because both are CPU-bound.

Two things a parallel render must get right, both of which bit us before:

* **CPU budget.** Every page runs its own x264, and x264 defaults to "use
  every core". N pages therefore spawn N * cores threads that fight each other
  and starve the screenshot path, which is the actual bottleneck — more pages
  made the export *slower* and pinned the machine. The encoder threads are
  split across the pages so the total stays at the core count.
* **Cancellation.** The frame loop is where a long export spends its time, so
  that is where the cancel flag has to be read, and a cancelled page must tear
  down its ffmpeg and browser at once instead of finishing its whole range.
"""
from __future__ import annotations

import os
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import quote

from app import binaries, export

FPS = export.FPS
DEFAULT_PAGES = 3
MAX_PAGES = 10


class Canceled(RuntimeError):
    """The export was cancelled; every page tears down and stops."""


def page_count(requested: int | None = None) -> int:
    """How many pages to render with, honouring the setting and load."""
    n = requested if requested and requested > 0 else DEFAULT_PAGES
    n = max(1, min(MAX_PAGES, n))
    # whisper and frame rendering both want every core; one at a time.
    # Only a `cpu` job counts: the export job itself is always running here,
    # and counting it made every export render with a single page.
    from app import jobs

    if any(j.get("resource") == "cpu"
           for j in jobs.list_jobs(active_only=True)):
        n = 1
    return n


def _stopped(stop) -> bool:
    """True when the export was cancelled. `stop` may be an Event or None."""
    return stop is not None and stop.is_set()


def _emulation(size: dict) -> dict:
    """CDP device metrics for a preset.

    Playwright's context `device_scale_factor` sets CSS `devicePixelRatio`, but
    Playwright's own emulation override lives on its private CDP session. A raw
    `Page.captureScreenshot` on our session therefore ignored the scale and
    returned 1920x1080 for a 4K render, which ffmpeg then upscaled. Applying
    the override explicitly on the session we capture from makes Chromium
    rasterize the full 3840x2160 device-pixel surface.
    """
    return {
        "width": size["width"],
        "height": size["height"],
        "deviceScaleFactor": size["scale"],
        "mobile": False,
    }


def _screenshot_params() -> dict:
    """Full-viewport screenshot at the emulated device-pixel size."""
    return {
        "format": "jpeg",
        "quality": 95,
        "captureBeyondViewport": False,
    }


class _Any:
    """Two stop signals as one: the caller's cancel and a sibling page's failure."""

    def __init__(self, *events) -> None:
        self.events = [e for e in events if e is not None]

    def is_set(self) -> bool:
        return any(e.is_set() for e in self.events)


def render_segment(base_url: str, song: str, preset_name: str,
                   start: float, end: float, out: Path,
                   progress=None, extra_query: str = "", *,
                   stop=None, threads: int = 0) -> Path:
    """Render `[start, end)` of the song into a silent H.264 clip.

    `stop` is a `threading.Event` the caller sets to cancel (or to tell this
    page that a sibling page already failed): it is checked once per frame,
    which is where this function spends all of its time, so a stopped export
    tears down its encoder and browser within a frame instead of finishing the
    whole range. `threads` caps x264's thread pool.
    """
    # an export cancelled before this page got its turn must not start a
    # browser at all
    if _stopped(stop):
        raise Canceled("已取消")

    from playwright.sync_api import sync_playwright

    size = export.preset(preset_name)
    frames = max(1, int(round((end - start) * FPS)))
    out.parent.mkdir(parents=True, exist_ok=True)
    url = (f"{base_url}/?song={quote(song, safe='')}&render=1"
           + extra_query)

    with sync_playwright() as pw:
        exe, err = None, ""
        for cand in export._chrome_candidates(pw):
            if _stopped(stop):
                raise Canceled("已取消")
            try:
                browser = pw.chromium.launch(executable_path=cand,
                                             args=export._LAUNCH_ARGS)
                exe = cand
                break
            except Exception as e:  # noqa: BLE001
                err = str(e)[:200]
        if exe is None:
            raise RuntimeError("没有能启动的 Chromium 浏览器:" + (err or "未找到候选"))

        ctx = browser.new_context(
            viewport={"width": size["width"], "height": size["height"]},
            device_scale_factor=size["scale"],
        )
        encoder = None
        code = 0
        try:
            page = ctx.new_page()
            cdp = ctx.new_cdp_session(page)
            cdp.send("Emulation.setDeviceMetricsOverride", _emulation(size))
            page.goto(url, wait_until="domcontentloaded", timeout=60_000)
            # 默认样式的根是 .stage,卡拉OK样式是 .karaoke-stage
            page.wait_for_selector(".stage, .karaoke-stage", timeout=30_000)
            # the stage publishes `__utaReady` once the virtual clock is installed
            page.wait_for_function(
                "() => window.__utaReady === true", timeout=30_000)
            # a first paint so fonts/背景 are settled before the first frame
            page.evaluate("(t) => window.__utaSeek.seek(t)", start)
            page.wait_for_timeout(150)
            if _stopped(stop):
                raise Canceled("已取消")

            encoder = _start_encoder(out, threads)
            for i in range(frames):
                # the cancel checkpoint: a page that ignores it keeps its
                # browser and ffmpeg alive until the whole range is done
                if _stopped(stop):
                    raise Canceled("已取消")
                t = start + i / FPS
                # seek 返回的 Promise 会在这一帧真的画上屏之后才 resolve
                # (见 useSyncEngine):等 React 提交 + 几帧 rAF,让逐字高亮、
                # 注音、罗马音、扫字锋面和淡入淡出都跟上这一秒。只等 1ms
                # 会截到换句前的画面,实测 60 帧里有 17 帧是旧的整屏内容。
                page.evaluate("(t) => window.__utaSeek.seek(t)", t)
                shot = cdp.send("Page.captureScreenshot",
                                _screenshot_params())
                encoder.stdin.write(_b64(shot["data"]))
                if progress and i % 10 == 0:
                    progress(i + 1, frames)
        except BaseException:
            # a cancelled page must not leave ffmpeg chewing through whatever
            # is still in its pipe
            if encoder is not None:
                encoder.kill()
                encoder.wait()
            raise
        finally:
            if encoder is not None and encoder.poll() is None:
                encoder.stdin.close()
                code = encoder.wait()
            try:
                ctx.close()
            finally:
                browser.close()

    if code != 0:
        raise RuntimeError("ffmpeg 编码失败(逐帧渲染)")
    return out


def _b64(data: str) -> bytes:
    import base64

    return base64.b64decode(data)


def _start_encoder(out: Path, threads: int = 0) -> subprocess.Popen:
    """One x264 pass, JPEG frames on stdin.

    Video only: each parallel page muxes its own silent clip, and the audio is
    added once at concat time so a split render still has a continuous track.

    The screenshots already have the preset's exact pixel size, so there is no
    scale filter here — one would silently hide a wrong-sized capture and turn
    a fake-4K export into a plausible-looking 4K file.

    `threads` caps x264's pool. Left at 0 x264 grabs every core, which is right
    for a single page and wrong for a parallel render: N pages would then run
    N * cores encoder threads against each other.
    """
    cmd = [binaries.ffmpeg(), "-y", "-v", "error",
           "-f", "image2pipe", "-framerate", str(FPS), "-i", "-",
           "-an", "-r", str(FPS), "-c:v", "libx264", "-preset", "medium",
           "-crf", "18", "-pix_fmt", "yuv420p",
           "-movflags", "+faststart"]
    if threads > 0:
        cmd += ["-threads", str(threads)]
    cmd.append(str(out))
    return binaries.popen(cmd, stdin=subprocess.PIPE,
                          stdout=subprocess.DEVNULL,
                          stderr=subprocess.DEVNULL)


def encoder_threads(pages: int) -> int:
    """x264 threads per page, so the whole render stays near the core count."""
    if pages <= 1:
        return 0
    return max(1, (os.cpu_count() or 4) // pages)


def render(base_url: str, song: str, audio: Path | None, out: Path,
           duration: float, progress=None, extra_query: str = "",
           preset_name: str = export.DEFAULT_PRESET,
           clip_start: float = 0.0,
           pages: int | None = None, stop=None,
           total_duration: float | None = None) -> Path:
    """Render the whole clip, split across pages, then mux the audio once.

    `stop` is a `threading.Event` the caller sets to cancel: it reaches every
    page, and `Canceled` from any page stops the rest immediately.
    """
    p = progress or (lambda frac, msg: None)
    n = page_count(pages)
    span = duration / n
    threads_per_page = encoder_threads(n)
    if total_duration and total_duration > 0:
        # 前端按音频全长决定谢幕卡起点;片段导出仍以整首歌的结尾为准,
        # 不能拿片段长度代替,否则每段片段都会在结尾弹出谢幕卡。
        extra_query += f"&duration={total_duration:.3f}"
    # A missing export folder must not fail the last step: the app offers
    # 导出记录/打开文件夹 even when nothing was ever written there.
    out.parent.mkdir(parents=True, exist_ok=True)
    work = Path(tempfile.mkdtemp(prefix="utaframes_"))
    try:
        parts: list[Path] = []
        # frames rendered so far, per page: the export dialog used to sit at 5%
        # for minutes because only *finished* pages were counted.
        done_frames: list[int] = [0] * n
        total_frames = max(1, int(round(duration * FPS)))
        lock = threading.Lock()

        def tick(i: int):
            """Per-frame progress for page `i`, throttled by the caller."""
            def _tick(done: int, total: int) -> None:
                with lock:
                    done_frames[i] = done
                report(f"渲染第 {i + 1}/{n} 段 {done}/{total} 帧")
            return _tick

        def report(message: str) -> None:
            with lock:
                rendered = min(total_frames, sum(done_frames))
            p(0.05 + 0.85 * rendered / total_frames, message)

        if n == 1:
            part = work / "part-0.mp4"
            render_segment(base_url, song, preset_name, clip_start,
                           clip_start + duration, part, tick(0),
                           extra_query, stop=stop, threads=threads_per_page)
            parts.append(part)
        elif _stopped(stop):
            raise Canceled("已取消")
        else:
            errors: list[str] = []
            # a page that fails or is cancelled must stop the others, or the
            # user waits for pages whose output will be thrown away
            halt = threading.Event()

            def one(i: int) -> None:
                try:
                    a = clip_start + i * span
                    b = a + span if i < n - 1 else clip_start + duration
                    part = work / f"part-{i}.mp4"
                    render_segment(
                        base_url, song, preset_name, a, b, part, tick(i),
                        extra_query, stop=_Any(stop, halt),
                        threads=threads_per_page)
                    parts.append(part)
                except Canceled:
                    halt.set()
                except Exception as e:  # noqa: BLE001
                    errors.append(str(e))
                    halt.set()

            workers = [threading.Thread(target=one, args=(i,), daemon=True)
                       for i in range(n)]
            for t in workers:
                t.start()
            while any(t.is_alive() for t in workers):
                if halt.is_set():
                    break
                report("渲染中…")
                threading.Event().wait(0.4)
            if halt.is_set():
                # The pages read `stop`/`halt` once per frame and then tear
                # themselves down. Wait for *all* of them before leaving: a
                # page that is still closing its ffmpeg holds the part file
                # open, and on Windows `rmtree` silently fails on a file that
                # is open — which used to leave a temp folder per cancelled
                # export.
                deadline = time.monotonic() + 30
                for t in workers:
                    t.join(timeout=max(0.0, deadline - time.monotonic()))
                if errors:
                    raise RuntimeError(errors[0])
                raise Canceled("已取消")
            for t in workers:
                t.join()
            if errors:
                raise RuntimeError(errors[0])
            parts.sort(key=lambda f: int(f.stem.split("-")[1]))

        if not parts or any(not f.exists() for f in parts):
            raise RuntimeError("逐帧渲染没有产出视频")

        p(0.9, "合并并混入音频…")
        _concat(parts, audio, out, clip_start, duration)
        if not out.exists() or not export._has_video(out):
            raise RuntimeError("合成的成片没有画面")
        p(0.99, "完成")
        return out
    finally:
        import shutil

        # A part file can still be held open for a moment after a cancelled
        # page kills its encoder; retry so a cancel does not leave the folder
        # (each one is hundreds of MB of partial video) behind.
        for _ in range(10):
            shutil.rmtree(work, ignore_errors=True)
            if not work.exists():
                break
            time.sleep(0.2)


def _concat(parts: list[Path], audio: Path | None, out: Path,
            clip_start: float, duration: float) -> None:
    list_file = parts[0].parent / "parts.txt"
    list_file.write_text(
        "\n".join(f"file '{p.as_posix()}'" for p in parts) + "\n",
        encoding="utf-8")
    cmd = [binaries.ffmpeg(), "-y", "-v", "error",
           "-f", "concat", "-safe", "0", "-i", str(list_file)]
    if audio is not None and audio.exists():
        if clip_start > 0.02:
            cmd += ["-ss", f"{clip_start:.3f}"]
        cmd += ["-i", str(audio), "-map", "0:v:0", "-map", "1:a:0",
                "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
                "-t", f"{duration:.3f}"]
    else:
        cmd += ["-map", "0:v:0", "-c:v", "copy", "-an",
                "-t", f"{duration:.3f}"]
    cmd += ["-movflags", "+faststart", str(out)]
    binaries.run(cmd, check=True, capture_output=True)
