"""Settings store + the proxy resolver that reads it."""
from __future__ import annotations

import json

import pytest

from app import settings


@pytest.fixture(autouse=True)
def temp_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")
    yield


class TestDefaults:
    def test_defaults_are_returned_with_no_file(self):
        data = settings.load()
        assert data["telemetry"] is True
        assert data["proxy_mode"] == "auto"
        assert data["default_layers"]["cards"] is True
        assert data["default_layers"]["romaji"] is False

    def test_a_corrupt_file_falls_back_to_defaults(self):
        settings.SETTINGS_FILE.write_text("{{{", encoding="utf-8")
        assert settings.load()["telemetry"] is True

    def test_a_non_object_file_falls_back_to_defaults(self):
        settings.SETTINGS_FILE.write_text("[1, 2]", encoding="utf-8")
        assert settings.load()["theme"] == "light"

    def test_subtitle_font_defaults(self):
        data = settings.load()
        assert data["default_jp_font"] == "round"
        assert data["default_zh_font"] == "wenkai"
        assert data["karaoke_jp_font"] == "round"
        assert data["karaoke_zh_font"] == "wenkai"


class TestSave:
    def test_patch_is_merged_not_replaced(self):
        settings.save({"theme": "dark"})
        settings.save({"telemetry": False})
        data = settings.load()
        assert data["theme"] == "dark"
        assert data["telemetry"] is False

    def test_nested_layers_merge(self):
        settings.save({"default_layers": {"romaji": False}})
        layers = settings.load()["default_layers"]
        assert layers["romaji"] is False
        assert layers["furigana"] is True

    def test_old_layer_settings_migrate_romaji_off_once(self):
        settings.SETTINGS_FILE.write_text(
            json.dumps({"default_layers": {"cards": False, "romaji": True}}),
            encoding="utf-8",
        )
        data = settings.load()
        assert data["default_layers"]["romaji"] is False
        assert data["default_layers"]["cards"] is False
        assert data["layers_version"] == 2

        settings.save({"theme": "dark"})
        saved = settings.load()
        settings.save({"default_layers": {"romaji": True}})
        assert settings.load()["default_layers"]["romaji"] is True
        assert saved["default_layers"]["romaji"] is False

    def test_unknown_keys_survive_a_round_trip(self):
        settings.save({"from_a_newer_build": {"x": 1}})
        assert settings.load()["from_a_newer_build"] == {"x": 1}

    def test_saved_file_is_json_without_ascii_escapes(self):
        settings.save({"proxy_url": "http://127.0.0.1:7890"})
        raw = settings.SETTINGS_FILE.read_text(encoding="utf-8")
        assert json.loads(raw)["proxy_url"] == "http://127.0.0.1:7890"

    def test_reset_restores_defaults(self):
        settings.save({"theme": "dark"})
        assert settings.reset()["theme"] == "light"
        assert not settings.SETTINGS_FILE.exists()

    def test_display_scale_defaults_exist(self):
        data = settings.load()
        assert data["ui_font"] == "m"
        assert data["page_zoom"] == 1.10

    def test_old_karaoke_font_migrates_to_the_subtitle_font(self):
        settings.SETTINGS_FILE.write_text(
            json.dumps({"karaoke_font": "mincho"}), encoding="utf-8"
        )
        old = settings.load()
        assert old["default_jp_font"] == "serif"
        assert old["karaoke_jp_font"] == "serif"
        settings.SETTINGS_FILE.write_text(
            json.dumps({"karaoke_font": "rounded"}), encoding="utf-8"
        )
        new = settings.load()
        assert new["default_jp_font"] == "round"
        assert new["karaoke_jp_font"] == "round"

    def test_explicit_subtitle_font_wins_over_the_legacy_key(self):
        settings.SETTINGS_FILE.write_text(
            json.dumps({"karaoke_font": "rounded", "stage_jp_font": "klee"}),
            encoding="utf-8",
        )
        data = settings.load()
        assert data["default_jp_font"] == "klee"
        assert data["karaoke_jp_font"] == "klee"

    def test_old_shared_zh_font_migrates_to_both_styles(self):
        settings.SETTINGS_FILE.write_text(
            json.dumps({"stage_zh_font": "serif"}), encoding="utf-8"
        )
        data = settings.load()
        assert data["default_zh_font"] == "serif"
        assert data["karaoke_zh_font"] == "serif"

    def test_new_style_fonts_win_over_the_old_shared_font(self):
        settings.SETTINGS_FILE.write_text(
            json.dumps(
                {
                    "stage_jp_font": "serif",
                    "stage_zh_font": "serif",
                    "default_jp_font": "klee",
                    "karaoke_jp_font": "hand",
                    "default_zh_font": "wenkai",
                    "karaoke_zh_font": "wenkai",
                }
            ),
            encoding="utf-8",
        )
        data = settings.load()
        assert data["default_jp_font"] == "klee"
        assert data["karaoke_jp_font"] == "hand"
        assert data["default_zh_font"] == "wenkai"
        assert data["karaoke_zh_font"] == "wenkai"

    def test_new_song_view_is_stamped_from_layer_defaults(self):
        from app.api import config

        settings.save({"default_layers": {"cards": False, "romaji": False}})
        data: dict = {}
        config._stamp_default_view(data)
        assert data["meta"]["view"]["cards"] is False
        assert data["meta"]["view"]["romaji"] is False
        assert data["meta"]["view"]["furigana"] is True


class TestProxyResolver:
    def test_off_mode_never_returns_a_proxy(self, monkeypatch):
        from app import sources

        settings.save({"proxy_mode": "off"})
        monkeypatch.setattr(sources, "getproxies",
                            lambda: {"https": "http://127.0.0.1:1111"})
        assert sources.resolve_proxy() is None

    def test_manual_mode_uses_the_configured_url(self):
        from app import sources

        settings.save({"proxy_mode": "manual",
                       "proxy_url": "http://127.0.0.1:7891"})
        assert sources.resolve_proxy() == "http://127.0.0.1:7891"

    def test_manual_mode_with_an_empty_url_is_direct(self):
        from app import sources

        settings.save({"proxy_mode": "manual", "proxy_url": "  "})
        assert sources.resolve_proxy() is None

    def test_system_mode_only_trusts_the_os(self, monkeypatch):
        from app import sources

        settings.save({"proxy_mode": "system"})
        monkeypatch.setattr(sources, "getproxies", lambda: {})
        monkeypatch.setattr(sources, "_probe_local_proxy",
                            lambda: pytest.fail("system 模式不该扫本地端口"))
        assert sources.resolve_proxy() is None

    def test_auto_mode_prefers_the_os_setting(self, monkeypatch):
        from app import sources

        settings.save({"proxy_mode": "auto"})
        monkeypatch.setattr(sources, "getproxies",
                            lambda: {"https": "http://10.0.0.1:3128"})
        assert sources.resolve_proxy() == "http://10.0.0.1:3128"

    def test_auto_mode_falls_back_to_a_local_port(self, monkeypatch):
        from app import sources

        settings.save({"proxy_mode": "auto"})
        monkeypatch.setattr(sources, "getproxies", lambda: {})
        monkeypatch.setattr(sources, "_probe_local_proxy",
                            lambda: "http://127.0.0.1:7890")
        assert sources.resolve_proxy() == "http://127.0.0.1:7890"

    def test_the_answer_is_not_cached(self, monkeypatch):
        from app import sources

        settings.save({"proxy_mode": "manual", "proxy_url": "http://a:1"})
        assert sources.resolve_proxy() == "http://a:1"
        settings.save({"proxy_url": "http://b:2"})
        assert sources.resolve_proxy() == "http://b:2"
