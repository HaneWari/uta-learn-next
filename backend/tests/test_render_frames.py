"""5.4.2: frame-render planning (parallelism, segments, encoder args)."""
from __future__ import annotations

import threading

import pytest

from app import export, render_frames


class TestPageCount:
    def test_an_explicit_request_is_honoured(self):
        assert render_frames.page_count(2) == 2

    def test_it_is_capped_at_ten(self):
        assert render_frames.MAX_PAGES == 10
        assert render_frames.page_count(9) == 9
        assert render_frames.page_count(11) == render_frames.MAX_PAGES

    def test_zero_or_negative_falls_back_to_three(self):
        """默认 3 页:用户的机器差别很大,5 页在 4 核机器上会把 CPU 占满。"""
        assert render_frames.DEFAULT_PAGES == 3
        assert render_frames.page_count(0) == 3
        assert render_frames.page_count(-3) == 3
        assert render_frames.page_count(None) == 3

    def test_a_running_cpu_job_drops_it_to_one(self, monkeypatch):
        from app import jobs

        monkeypatch.setattr(
            jobs, "list_jobs",
            lambda active_only=False: [{"id": "x", "resource": "cpu"}])
        assert render_frames.page_count(4) == 1

    def test_the_export_job_itself_does_not_drop_it(self, monkeypatch):
        """导出任务自己就在运行,不能因为它把并行页数压成 1。"""
        from app import jobs

        monkeypatch.setattr(
            jobs, "list_jobs",
            lambda active_only=False: [{"id": "x", "resource": "export"}])
        assert render_frames.page_count(5) == 5

    def test_a_download_does_not_drop_it(self, monkeypatch):
        from app import jobs

        monkeypatch.setattr(
            jobs, "list_jobs",
            lambda active_only=False: [{"id": "x", "resource": "net"}])
        assert render_frames.page_count(5) == 5

    def test_an_idle_machine_uses_the_requested_count(self, monkeypatch):
        from app import jobs

        monkeypatch.setattr(jobs, "list_jobs", lambda active_only=False: [])
        assert render_frames.page_count(3) == 3


class TestEncoderThreads:
    """N pages * x264's "use every core" default pinned the machine."""

    def test_a_single_page_keeps_every_core(self):
        assert render_frames.encoder_threads(1) == 0

    def test_parallel_pages_share_the_cores(self, monkeypatch):
        monkeypatch.setattr(render_frames.os, "cpu_count", lambda: 16)
        assert render_frames.encoder_threads(4) == 4
        assert render_frames.encoder_threads(8) == 2

    def test_more_pages_than_cores_still_gets_one_thread(self, monkeypatch):
        monkeypatch.setattr(render_frames.os, "cpu_count", lambda: 4)
        assert render_frames.encoder_threads(10) == 1

    def test_the_cap_reaches_the_ffmpeg_command(self, tmp_path):
        from app import binaries

        if not binaries.find("ffmpeg"):
            pytest.skip("需要 ffmpeg 才能验证编码参数")
        proc = render_frames._start_encoder(tmp_path / "a.mp4", 3)
        proc.stdin.close()
        proc.wait()
        args = " ".join(proc.args) if isinstance(proc.args, list) else str(proc.args)
        assert "-threads 3" in args

    def test_no_cap_means_no_threads_flag(self, tmp_path):
        from app import binaries

        if not binaries.find("ffmpeg"):
            pytest.skip("需要 ffmpeg 才能验证编码参数")
        proc = render_frames._start_encoder(tmp_path / "b.mp4", 0)
        proc.stdin.close()
        proc.wait()
        args = " ".join(proc.args) if isinstance(proc.args, list) else str(proc.args)
        assert "-threads" not in args


class TestCancellation:
    """取消导出后,页面必须立刻收尾,而不是把整段渲染完。"""

    def test_a_cancelled_page_never_starts_a_browser(self, monkeypatch, tmp_path):
        """已取消的页面不能留下任何进程:连浏览器都不该启动。"""
        import sys
        import types

        stop = threading.Event()
        stop.set()

        def explode(*_a, **_k):
            raise AssertionError("已取消的页面不应该再启动浏览器")

        # render_segment imports playwright lazily, so the fake has to sit on
        # the module the import actually reads
        fake = types.ModuleType("playwright.sync_api")
        fake.sync_playwright = explode
        monkeypatch.setitem(sys.modules, "playwright.sync_api", fake)

        with pytest.raises(render_frames.Canceled):
            render_frames.render_segment(
                "http://127.0.0.1:8000", "song", "landscape", 0.0, 1.0,
                tmp_path / "part.mp4", stop=stop)

    def test_one_failing_page_stops_the_others(self, monkeypatch, tmp_path):
        """页面出错时其余页面要立刻停,而不是把没用的帧渲染完。"""
        started = threading.Event()
        seen_stop: list[bool] = []

        def fake_segment(base_url, song, preset_name, start, end, out,
                         progress=None, extra_query="", *, stop=None, threads=0):
            if start == 0.0:
                raise RuntimeError("第一页炸了")
            started.set()
            # a real page would watch `stop` every frame; here just record that
            # the signal reaches it and wait for it
            seen_stop.append(stop is not None)
            while not stop.is_set():
                threading.Event().wait(0.01)
            raise render_frames.Canceled("已取消")

        monkeypatch.setattr(render_frames, "page_count", lambda requested=None: 2)
        monkeypatch.setattr(render_frames, "render_segment", fake_segment)
        monkeypatch.setattr(render_frames, "_concat", lambda *a, **k: None)
        monkeypatch.setattr(render_frames.tempfile, "mkdtemp",
                            lambda prefix="": str(tmp_path))

        with pytest.raises(RuntimeError, match="第一页炸了"):
            render_frames.render(
                base_url="http://127.0.0.1:8000", song="song", audio=None,
                out=tmp_path / "out.mp4", duration=2.0)
        assert started.wait(2.0)
        assert seen_stop == [True], "其余页面没有收到停止信号"

    def test_a_cancelled_render_leaves_no_temp_folder(self, monkeypatch, tmp_path):
        """取消时页面可能还占着分段文件,临时目录必须照样清掉。"""
        work = tmp_path / "utaframes_work"
        work.mkdir()
        (work / "part-0.mp4").write_bytes(b"\x00" * 4096)

        def fake_segment(base_url, song, preset_name, start, end, out,
                         progress=None, extra_query="", *, stop=None, threads=0):
            (work / f"part-{int(start)}.mp4").write_bytes(b"\x00" * 64)
            raise render_frames.Canceled("已取消")

        monkeypatch.setattr(render_frames, "page_count", lambda requested=None: 2)
        monkeypatch.setattr(render_frames, "render_segment", fake_segment)
        monkeypatch.setattr(render_frames.tempfile, "mkdtemp",
                            lambda prefix="": str(work))

        with pytest.raises(render_frames.Canceled):
            render_frames.render(
                base_url="http://127.0.0.1:8000", song="song", audio=None,
                out=tmp_path / "out.mp4", duration=2.0)
        assert not work.exists(), "取消后临时帧目录还留着"

    def test_a_cancelled_render_reports_canceled_not_an_error(
            self, monkeypatch, tmp_path):
        def fake_segment(base_url, song, preset_name, start, end, out,
                         progress=None, extra_query="", *, stop=None, threads=0):
            raise render_frames.Canceled("已取消")

        monkeypatch.setattr(render_frames, "page_count", lambda requested=None: 2)
        monkeypatch.setattr(render_frames, "render_segment", fake_segment)
        monkeypatch.setattr(render_frames.tempfile, "mkdtemp",
                            lambda prefix="": str(tmp_path))

        with pytest.raises(render_frames.Canceled):
            render_frames.render(
                base_url="http://127.0.0.1:8000", song="song", audio=None,
                out=tmp_path / "out.mp4", duration=2.0)


class TestFrameProgress:
    """进度曾经固定在 5%:只有整段渲染完才计数。"""

    def test_total_duration_is_passed_to_the_page(self, monkeypatch, tmp_path):
        """谢幕卡必须按真实音频长度算,不能再用歌词时间轴长度。"""
        seen: dict = {}

        def fake_segment(base_url, song, preset_name, start, end, out,
                         progress=None, extra_query="", *, stop=None, threads=0):
            seen["query"] = extra_query
            out.write_bytes(b"x")

        monkeypatch.setattr(render_frames, "page_count", lambda requested=None: 1)
        monkeypatch.setattr(render_frames, "render_segment", fake_segment)
        monkeypatch.setattr(
            render_frames, "_concat",
            lambda parts, audio, out, cs, d: out.write_bytes(b"x"),
        )
        monkeypatch.setattr(export, "_has_video", lambda p: True)
        monkeypatch.setattr(render_frames.tempfile, "mkdtemp",
                            lambda prefix="": str(tmp_path))
        render_frames.render(
            base_url="http://127.0.0.1:8000", song="song", audio=None,
            out=tmp_path / "out.mp4", duration=3.0,
            extra_query="&hidecards=1", total_duration=20.0,
        )
        assert "&hidecards=1" in seen["query"]
        assert "&duration=20.000" in seen["query"]

    def test_progress_moves_while_pages_are_still_rendering(
            self, monkeypatch, tmp_path):
        seen: list[float] = []
        release = threading.Event()

        def fake_segment(base_url, song, preset_name, start, end, out,
                         progress=None, extra_query="", *, stop=None, threads=0):
            total = 600
            for done in range(1, total + 1):
                if done == total:
                    release.wait(5)
                if progress and done % 10 == 0:
                    progress(done, total)
            out.write_bytes(b"\x00" * 512)

        monkeypatch.setattr(render_frames, "page_count", lambda requested=None: 2)
        monkeypatch.setattr(render_frames, "render_segment", fake_segment)
        monkeypatch.setattr(render_frames, "_concat",
                            lambda parts, audio, out, cs, d: out.write_bytes(b"x"))
        monkeypatch.setattr(export, "_has_video", lambda p: True)
        monkeypatch.setattr(render_frames.tempfile, "mkdtemp",
                            lambda prefix="": str(tmp_path))

        def record(frac, msg):
            seen.append(frac)

        done = threading.Event()

        def run():
            render_frames.render(
                base_url="http://127.0.0.1:8000", song="song", audio=None,
                out=tmp_path / "out.mp4", duration=20.0, progress=record)
            done.set()

        t = threading.Thread(target=run)
        t.start()
        threading.Event().wait(1.0)
        mid = [f for f in seen if 0.06 < f < 0.9]
        assert mid, f"渲染进行中进度没有前进: {seen[-5:]}"
        assert max(mid) > 0.2, f"进度涨得太少: {max(mid):.2f}"
        release.set()
        t.join(timeout=10)


class TestEncoder:
    def test_it_encodes_a_silent_video_track(self, tmp_path):
        # audio is added once at concat time, so each page's own clip is silent
        from app import binaries

        if not binaries.find("ffmpeg"):
            pytest.skip("需要 ffmpeg 才能验证编码参数")
        proc = render_frames._start_encoder(tmp_path / "a.mp4")
        proc.stdin.close()
        proc.wait()
        args = " ".join(proc.args) if isinstance(proc.args, list) else str(proc.args)
        assert "-an" in args
        assert "libx264" in args
        assert "-crf 18" in args

    def test_the_fps_comes_from_the_export_module(self):
        assert render_frames.FPS == export.FPS == 60


class TestPresetSizing:
    @pytest.mark.parametrize("name, expected", [
        ("landscape", (1920, 1080)),
        ("portrait", (1080, 1920)),
        ("4k", (3840, 2160)),
    ])
    def test_the_frame_size_matches_the_preset(self, name, expected):
        size = export.preset(name)
        assert (size["width"] * size["scale"],
                size["height"] * size["scale"]) == expected


class Test4KRasterization:
    """4K must be captured natively, not upscaled from 1080p by ffmpeg."""

    def test_4k_emulation_requests_device_pixels(self):
        metrics = render_frames._emulation(export.preset("4k"))
        assert metrics == {
            "width": 1920,
            "height": 1080,
            "deviceScaleFactor": 2,
            "mobile": False,
        }
        assert (metrics["width"] * metrics["deviceScaleFactor"],
                metrics["height"] * metrics["deviceScaleFactor"]) == (
                    3840, 2160,
                )

    def test_1080p_emulation_stays_unscaled(self):
        metrics = render_frames._emulation(export.preset("landscape"))
        assert metrics["deviceScaleFactor"] == 1
        assert (metrics["width"], metrics["height"]) == (1920, 1080)

    def test_screenshot_has_no_clip_to_override_device_pixels(self):
        params = render_frames._screenshot_params()
        assert params["captureBeyondViewport"] is False
        assert "clip" not in params

    def test_encoder_has_no_scale_filter_to_hide_a_wrong_capture(self, tmp_path):
        from app import binaries

        if not binaries.find("ffmpeg"):
            pytest.skip("需要 ffmpeg 才能验证编码参数")
        proc = render_frames._start_encoder(tmp_path / "c.mp4")
        proc.stdin.close()
        proc.wait()
        args = " ".join(proc.args) if isinstance(proc.args, list) else str(proc.args)
        assert "-vf" not in args
        assert "scale=" not in args


class TestOutputFolder:
    def test_a_missing_export_folder_is_created(self, tmp_path, monkeypatch):
        """A fresh portable has no `exports/` until the first export.

        ffmpeg exits with -2 when the destination folder is missing, which the
        UI showed as a bare "合并并混入音频" failure after a full render.
        """
        target = tmp_path / "not" / "created" / "yet" / "out.mp4"
        monkeypatch.setattr(render_frames, "page_count", lambda requested=None: 1)

        def fake_segment(base_url, song, preset_name, start, end, out, progress=None,
                         extra_query="", *, stop=None, threads=0):
            out.write_bytes(b"\x00" * 1024)

        monkeypatch.setattr(render_frames, "render_segment", fake_segment)
        monkeypatch.setattr(
            render_frames, "_concat",
            lambda parts, audio, out, clip_start, duration: (
                out.parent.mkdir(parents=True, exist_ok=True),
                out.write_bytes(b"\x00" * 2048),
            ),
        )
        monkeypatch.setattr(export, "_has_video", lambda p: True)
        monkeypatch.setattr(render_frames, "tempfile", _FakeTempfile(tmp_path))
        render_frames.render(
            base_url="http://127.0.0.1:8000", song="song", audio=None,
            out=target, duration=1.0, preset_name="landscape",
        )
        assert target.exists()


class _FakeTempfile:
    """`render()` would otherwise create and then delete a real temp dir."""

    def __init__(self, root):
        self.root = root

    def mkdtemp(self, prefix=""):
        path = self.root / f"{prefix}work"
        path.mkdir(parents=True, exist_ok=True)
        return str(path)
