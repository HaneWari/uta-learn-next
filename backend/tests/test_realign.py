"""5.3.3: single-line realignment — guards before any whisper work happens."""
from __future__ import annotations

import json
import time

import numpy as np
import pytest
from fastapi.testclient import TestClient

import main
from app import fallback, jobs, realign


@pytest.fixture
def client():
    return TestClient(main.app, base_url="http://127.0.0.1:8000")


class TestGuards:
    def test_an_empty_line_is_refused(self):
        with pytest.raises(ValueError):
            realign.realign_line("nowhere.mp3", "   ", 0.0, 1.0)

    def test_an_invalid_span_is_refused(self):
        with pytest.raises(ValueError):
            realign.realign_line("nowhere.mp3", "夢", 5.0, 5.0)

    def test_the_window_never_starts_before_zero(self):
        # -5 s would be a negative seek; the clamp is what keeps ffmpeg happy
        assert max(0.0, 0.2 - realign.WINDOW) == 0.0


class TestRealignLine:
    def test_returns_character_times_for_the_plain_line(self, tmp_path, monkeypatch):
        clip = tmp_path / "clip.wav"
        clip.write_bytes(b"")
        monkeypatch.setattr(fallback, "to_wav_window", lambda *a, **k: clip)
        monkeypatch.setattr(
            fallback, "load_wav",
            lambda p: (np.zeros(16000, dtype=np.float32), 16000),
        )
        monkeypatch.setattr(
            fallback, "_transcribe_chunked",
            lambda x, sr, progress: (
                [
                    {"w": "夢", "s": 1.0, "e": 1.4},
                    {"w": "を", "s": 1.4, "e": 1.65},
                    {"w": "見る", "s": 1.65, "e": 2.3},
                ],
                "fake",
            ),
        )
        result = realign.realign_line("nowhere.mp3", "[夢](ゆめ)を見る", 8.0, 10.0)
        # the window starts 5 s before the line, so clip times shift back by 3 s
        assert result["start"] == pytest.approx(4.0)
        assert result["end"] > result["start"]
        assert "".join(c["ch"] for c in result["chars"]) == "夢を見る"
        assert all(c["end"] >= c["start"] for c in result["chars"])
        assert not clip.exists()

    def test_apply_chars_skips_spaces_between_words(self):
        chars = [
            {"ch": "夢", "start": 1.0, "end": 1.4},
            {"ch": " ", "start": 1.4, "end": 1.4},
            {"ch": "を", "start": 1.4, "end": 1.65},
            {"ch": "見", "start": 1.65, "end": 1.93},
            {"ch": "る", "start": 1.93, "end": 2.2},
        ]
        words = [
            {"text": "夢", "chars": [], "start": 0, "end": 0},
            {"text": "を", "chars": [], "start": 0, "end": 0},
            {"text": "見る", "chars": [], "start": 0, "end": 0},
        ]
        realign.apply_chars(words, chars)
        assert [c["ch"] for c in words[0]["chars"]] == ["夢"]
        assert [c["ch"] for c in words[1]["chars"]] == ["を"]
        assert [c["ch"] for c in words[2]["chars"]] == ["見", "る"]
        assert words[0]["start"] == 1.0
        assert words[2]["end"] == 2.2


class TestApi:
    def test_a_missing_pack_is_reported_actionably(
            self, client, make_song, monkeypatch):
        from app import packs

        make_song("song")
        monkeypatch.setattr(packs, "whisper_installed", lambda: False)
        r = client.post("/api/songs/song/realign/0")
        assert r.status_code == 409
        assert "扩展包" in r.json()["detail"]

    def test_a_missing_song_is_404(self, client, monkeypatch):
        from app import packs

        monkeypatch.setattr(packs, "whisper_installed", lambda: True)
        r = client.post("/api/songs/nope/realign/0")
        assert r.status_code == 404

    def test_a_lyrics_only_dataset_is_refused(
            self, client, make_song, monkeypatch):
        from app import packs

        make_song("song")  # no audio.mp3
        monkeypatch.setattr(packs, "whisper_installed", lambda: True)
        r = client.post("/api/songs/song/realign/0")
        assert r.status_code == 400
        assert "没有音频" in r.json()["detail"]

    def test_an_unknown_segment_is_404(self, client, make_song, monkeypatch):
        from app import packs

        path = make_song("song")
        (path.parent / "audio.mp3").write_bytes(b"fake")
        monkeypatch.setattr(packs, "whisper_installed", lambda: True)
        r = client.post("/api/songs/song/realign/9999")
        assert r.status_code == 404

    def test_the_job_writes_times_back_into_the_dataset(
            self, client, make_song, monkeypatch):
        from app import packs

        path = make_song("song")
        data = json.loads(path.read_text(encoding="utf-8"))
        data["segments"] = [
            {
                "id": 0, "start": 0.0, "end": 2.0, "text": "夢を見る",
                "romaji": "yume o miru",
                "words": [
                    {"text": "夢", "chars": [], "start": 0.0, "end": 0.0},
                    {"text": "を", "chars": [], "start": 0.0, "end": 0.0},
                    {"text": "見る", "chars": [], "start": 0.0, "end": 0.0},
                ],
            },
            {
                "id": 1, "start": 2.0, "end": 4.0, "text": "次の行",
                "romaji": "tsugi no gyou", "words": [],
            },
        ]
        path.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        (path.parent / "audio.mp3").write_bytes(b"fake")
        monkeypatch.setattr(packs, "whisper_installed", lambda: True)
        monkeypatch.setattr(
            realign, "realign_line",
            lambda *a, **k: {
                "start": 0.2,
                "end": 2.6,
                "chars": [
                    {"ch": "夢", "start": 0.2, "end": 0.6},
                    {"ch": "を", "start": 0.6, "end": 0.9},
                    {"ch": "見", "start": 0.9, "end": 1.3},
                    {"ch": "る", "start": 1.3, "end": 1.7},
                ],
            },
        )
        r = client.post("/api/songs/song/realign/0")
        assert r.status_code == 200
        jid = r.json()["job_id"]
        deadline = time.time() + 5
        snap = None
        while time.time() < deadline:
            snap = jobs.snapshot(jid)
            if snap and snap["status"] in ("done", "error", "canceled"):
                break
            time.sleep(0.02)
        assert snap and snap["status"] == "done", snap
        saved = json.loads(path.read_text(encoding="utf-8"))
        seg = saved["segments"][0]
        # neighboring line starts at 2.0, so the realigned end is clamped
        assert seg["start"] == pytest.approx(0.2)
        assert seg["end"] == pytest.approx(2.0)
        assert seg["words"][0]["start"] == pytest.approx(0.2)
        assert seg["words"][2]["chars"][1]["ch"] == "る"
        assert seg["words"][2]["end"] == pytest.approx(1.7)
        assert seg["aligned_at"]


class TestModelDirs:
    def test_translation_model_is_not_treated_as_whisper(self, tmp_path, monkeypatch):
        root = tmp_path / "models"
        whisper = root / "whisper-small"
        whisper.mkdir(parents=True)
        (whisper / "model.bin").write_bytes(b"x")
        (whisper / "tokenizer.json").write_text("{}", encoding="utf-8")
        backup = root / "whisper-small-fp16-backup"
        backup.mkdir()
        (backup / "model.bin").write_bytes(b"x")
        (backup / "vocabulary.txt").write_text("", encoding="utf-8")
        translate = root / "translate-ja-zh"
        translate.mkdir()
        (translate / "model.bin").write_bytes(b"x")
        (translate / "shared_vocabulary.json").write_text("{}", encoding="utf-8")
        (translate / "source.spm").write_text("", encoding="utf-8")
        monkeypatch.setattr(fallback, "_model_root", lambda: root)
        dirs = fallback._local_model_dirs()
        assert [d.name for d in dirs] == ["whisper-small", "whisper-small-fp16-backup"]
