"""Export presets, clip validation and the API surface around them."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import main
from app import export


@pytest.fixture
def client():
    return TestClient(main.app, base_url="http://127.0.0.1:8000")


class TestPresets:
    def test_three_presets_all_at_60fps(self):
        assert set(export.PRESETS) == {"landscape", "portrait", "4k"}
        assert export.FPS == 60

    def test_portrait_is_taller_than_wide(self):
        p = export.PRESETS["portrait"]
        assert p["height"] > p["width"]

    def test_4k_doubles_the_scale_not_the_layout(self):
        fourk = export.PRESETS["4k"]
        landscape = export.PRESETS["landscape"]
        assert fourk["scale"] == 2
        assert (fourk["width"], fourk["height"]) == (
            landscape["width"],
            landscape["height"],
        )

    def test_an_unknown_preset_falls_back(self):
        assert export.preset("nope") is export.PRESETS[export.DEFAULT_PRESET]

    def test_estimate_grows_with_length_and_resolution(self):
        short = export.estimate_seconds(60, "landscape", 3)
        long_clip = export.estimate_seconds(300, "landscape", 3)
        fourk = export.estimate_seconds(60, "4k", 3)
        assert long_clip > short
        assert fourk > short

    def test_more_pages_shorten_the_estimate(self):
        assert export.estimate_seconds(120, "landscape", 4) < export.estimate_seconds(
            120, "landscape", 1
        )


class TestPresetsApi:
    def test_lists_the_presets_with_pixel_sizes(self, client):
        body = client.get("/api/export/presets").json()
        assert body["fps"] == 60
        ids = {p["id"] for p in body["presets"]}
        assert ids == {"landscape", "portrait", "4k"}
        fourk = next(p for p in body["presets"] if p["id"] == "4k")
        assert (fourk["width_px"], fourk["height_px"]) == (3840, 2160)


class TestEnvCheck:
    """§5.4.2: the frame renderer needs no recording component."""

    def test_a_healthy_browser_and_ffmpeg_are_enough(self, monkeypatch):
        monkeypatch.setattr(export, "pick_browser", lambda *a, **k: ("chrome.exe", ""))
        monkeypatch.setattr(export.binaries, "find", lambda name: "ffmpeg")
        env = export.env_check()
        assert env["ok"] is True
        assert env["state"] == "ok"
        assert "record_video" not in env["checks"]
        assert "compat_ready" not in env["checks"]

    def test_a_missing_browser_still_fails(self, monkeypatch):
        monkeypatch.setattr(export, "pick_browser", lambda *a, **k: (None, "boom"))
        monkeypatch.setattr(export.binaries, "find", lambda name: "ffmpeg")
        assert export.env_check()["state"] == "no_browser"

    def test_a_missing_ffmpeg_still_fails(self, monkeypatch):
        monkeypatch.setattr(export, "pick_browser", lambda *a, **k: ("chrome.exe", ""))
        monkeypatch.setattr(export.binaries, "find", lambda name: None)
        assert export.env_check()["state"] == "no_ffmpeg"


class TestClipValidation:
    def test_a_short_clip_is_rejected(self, client, make_song):
        make_song("song")
        r = client.post("/api/export", json={
            "song": "song", "clip_start": 10, "clip_end": 10.2,
        })
        assert r.status_code == 400
        assert "1 秒" in r.json()["detail"]

    def test_an_unknown_song_is_404(self, client, data_dir):
        r = client.post("/api/export", json={"song": "nope"})
        assert r.status_code == 404

    def test_real_audio_duration_not_lyric_timeline_is_passed(
        self, client, make_song, data_dir, monkeypatch
    ):
        """音频比歌词时间轴长时,导出页要按音频长度触发谢幕卡。"""
        from app.api import export_api

        make_song("song", duration_seconds=10.0)
        audio = data_dir / "song" / "audio.mp3"
        audio.write_bytes(b"x")
        monkeypatch.setattr(export_api, "find_audio", lambda folder: audio)
        monkeypatch.setattr(export_api, "audio_duration", lambda p: 20.0)
        seen: dict = {}

        def fake_render(**kwargs):
            seen.update(kwargs)
            out = kwargs["out"]
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(b"x")
            return out

        monkeypatch.setattr(export_api.render_frames, "render", fake_render)
        monkeypatch.setattr(export_api.jobs, "create", lambda *a, **k: "j3")
        monkeypatch.setattr(
            export_api.jobs, "run", lambda _jid, fn: fn(lambda *_: None)
        )
        r = client.post(
            "/api/export", json={"song": "song", "clip_start": 2.0,
                                 "clip_end": 4.0},
        )
        assert r.status_code == 200
        assert seen["total_duration"] == 20.0
        assert seen["duration"] == 2.0

    def test_effective_layers_travel_in_the_recorder_url(
        self, client, make_song, monkeypatch
    ):
        from app.api import export_api

        make_song("song")
        seen: dict = {}

        def fake_render(**kwargs):
            seen.update(kwargs)
            out = kwargs["out"]
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(b"x")
            return out

        monkeypatch.setattr(export_api.render_frames, "render", fake_render)
        monkeypatch.setattr(export_api.jobs, "create", lambda *a, **k: "j1")
        monkeypatch.setattr(
            export_api.jobs, "run", lambda _jid, fn: fn(lambda *_: None)
        )
        r = client.post(
            "/api/export",
            json={
                "song": "song",
                "hide_layers": {
                    "cards": False,
                    "translation": False,
                    "furigana": True,
                    "romaji": False,
                    "next_line": False,
                },
            },
        )
        assert r.status_code == 200
        query = seen["extra_query"]
        assert "&hidecards=0" in query
        assert "&hidetrans=0" in query
        assert "&hidefurigana=1" in query
        assert "&hideromaji=0" in query
        assert "&hidenext=0" in query

    def test_karaoke_romaji_meta_is_honoured_without_session_state(
        self, client, make_song, monkeypatch
    ):
        from app.api import export_api

        make_song("song", view={"karaoke_romaji": True})
        seen: dict = {}

        def fake_render(**kwargs):
            seen.update(kwargs)
            out = kwargs["out"]
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_bytes(b"x")
            return out

        monkeypatch.setattr(export_api.render_frames, "render", fake_render)
        monkeypatch.setattr(export_api.settings, "load", lambda: {
            "play_style": "karaoke",
            "export_pages": 3,
        })
        monkeypatch.setattr(export_api.jobs, "create", lambda *a, **k: "j2")
        monkeypatch.setattr(
            export_api.jobs, "run", lambda _jid, fn: fn(lambda *_: None)
        )
        r = client.post("/api/export", json={"song": "song"})
        assert r.status_code == 200
        assert "&hideromaji=0" in seen["extra_query"]


class TestShareCardSave:
    """桌面外壳不处理 <a download>，分享卡必须由后端落到 exports/。"""

    PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 4 + b"IHDR" + b"\x00" * 40

    def test_saves_png_into_exports_and_returns_its_path(
        self, client, tmp_path, monkeypatch
    ):
        from app.api import export_api

        monkeypatch.setattr(export_api, "EXPORT_DIR", tmp_path)
        r = client.post(
            "/api/share-cards/save",
            params={"name": "花鳥風月-20261215.png"},
            content=self.PNG,
            headers={"content-type": "image/png"},
        )
        assert r.status_code == 200
        body = r.json()
        path = tmp_path / body["name"]
        assert body["name"] == "花鳥風月-20261215.png"
        assert body["path"] == str(path)
        assert body["dir"] == str(tmp_path)
        assert path.read_bytes() == self.PNG

    def test_paths_and_illegal_characters_are_stripped(
        self, client, tmp_path, monkeypatch
    ):
        from app.api import export_api

        monkeypatch.setattr(export_api, "EXPORT_DIR", tmp_path)
        r = client.post(
            "/api/share-cards/save",
            params={"name": "../evil:name?.png"},
            content=self.PNG,
            headers={"content-type": "image/png"},
        )
        assert r.status_code == 200
        assert r.json()["name"] == "evilname.png"
        assert (tmp_path / "evilname.png").is_file()

    def test_duplicate_names_do_not_overwrite(
        self, client, tmp_path, monkeypatch
    ):
        from app.api import export_api

        monkeypatch.setattr(export_api, "EXPORT_DIR", tmp_path)
        first = client.post(
            "/api/share-cards/save",
            params={"name": "card.png"},
            content=self.PNG,
            headers={"content-type": "image/png"},
        ).json()
        second = client.post(
            "/api/share-cards/save",
            params={"name": "card.png"},
            content=self.PNG,
            headers={"content-type": "image/png"},
        ).json()
        assert first["name"] == "card.png"
        assert second["name"] == "card-2.png"

    def test_non_png_payloads_are_refused(
        self, client, tmp_path, monkeypatch
    ):
        from app.api import export_api

        monkeypatch.setattr(export_api, "EXPORT_DIR", tmp_path)
        r = client.post(
            "/api/share-cards/save",
            params={"name": "card.png"},
            content=b"not an image",
            headers={"content-type": "image/png"},
        )
        assert r.status_code == 400
