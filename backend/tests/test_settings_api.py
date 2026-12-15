"""PATCH /api/settings: the route used to reject every write (bug #10)."""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import main
from app import settings


@pytest.fixture(autouse=True)
def temp_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")


@pytest.fixture
def client():
    return TestClient(main.app, base_url="http://127.0.0.1:8000")


def test_a_patch_is_saved_and_survives_a_reread(client):
    r = client.patch("/api/settings", json={"theme": "dark", "reduce_motion": True})
    assert r.status_code == 200
    assert r.json()["theme"] == "dark"
    assert client.get("/api/settings").json()["theme"] == "dark"
    assert client.get("/api/settings").json()["reduce_motion"] is True
    # 设置页关闭再打开会重新 GET,这一读必须是新值而不是缓存
    assert client.get("/api/settings").headers["cache-control"].startswith(
        "no-store"
    )


def test_nested_layers_patch_keeps_the_other_keys(client):
    client.patch("/api/settings", json={"default_layers": {"cards": False}})
    layers = client.get("/api/settings").json()["default_layers"]
    assert layers["cards"] is False
    assert layers["furigana"] is True


def test_an_unknown_key_is_refused(client):
    r = client.patch("/api/settings", json={"nope": 1})
    assert r.status_code == 400
    assert "nope" in r.json()["detail"]


def test_diagnostics_are_written_to_disk(client, tmp_path, monkeypatch):
    """桌面外壳不处理 <a download>,所以接口必须落盘并回报路径。"""
    from app.api import settings_api

    monkeypatch.setattr(settings_api, "DATA_DIR", tmp_path)
    r = client.post("/api/diagnostics", json={})
    assert r.status_code == 200
    body = r.json()
    path = tmp_path / "_diagnostics" / body["name"]
    assert body["path"] == str(path)
    assert path.is_file() and path.stat().st_size > 0


def test_display_scale_values_are_validated(client):
    assert client.patch("/api/settings", json={"ui_font": "l"}).status_code == 200
    assert client.patch("/api/settings", json={"ui_font": "huge"}).status_code == 400
    assert client.patch("/api/settings", json={"page_zoom": 1.25}).status_code == 200
    assert client.patch("/api/settings", json={"page_zoom": 3}).status_code == 400
    assert client.patch("/api/settings", json={"page_zoom": 0.5}).status_code == 400


def test_play_style_and_karaoke_colour_are_validated(client):
    assert client.patch("/api/settings", json={"play_style": "karaoke"}).status_code == 200
    assert client.patch("/api/settings", json={"karaoke_color": "red"}).status_code == 200
    assert client.patch("/api/settings", json={"karaoke_color": "blue"}).status_code == 200
    assert client.patch("/api/settings", json={"play_style": "concert"}).status_code == 400
    assert client.patch("/api/settings", json={"karaoke_color": "pink"}).status_code == 400


def test_display_defaults_include_the_playback_style(client):
    data = client.get("/api/settings").json()
    assert data["play_style"] == "default"
    assert data["karaoke_color"] == "coral"
    assert data["bg_dim"] == 56
    assert data["bg_blur"] == 50
    assert data["karaoke_bg_dim"] == 0
    assert data["karaoke_bg_blur"] == 0


def test_background_effect_values_are_validated(client):
    # 两套播放样式各自保存,互不覆盖
    assert (
        client.patch(
            "/api/settings", json={"bg_dim": 30, "bg_blur": 80}
        ).status_code
        == 200
    )
    assert (
        client.patch(
            "/api/settings", json={"karaoke_bg_dim": 100, "karaoke_bg_blur": 0}
        ).status_code
        == 200
    )
    saved = client.get("/api/settings").json()
    assert saved["bg_dim"] == 30
    assert saved["bg_blur"] == 80
    assert saved["karaoke_bg_dim"] == 100
    assert saved["karaoke_bg_blur"] == 0

    assert client.patch("/api/settings", json={"bg_dim": -1}).status_code == 400
    assert client.patch("/api/settings", json={"bg_blur": 101}).status_code == 400
    assert (
        client.patch("/api/settings", json={"karaoke_bg_dim": "50"}).status_code
        == 400
    )
    assert (
        client.patch("/api/settings", json={"karaoke_bg_blur": True}).status_code
        == 400
    )


def test_translation_and_position_defaults_are_validated(client):
    data = client.get("/api/settings").json()
    assert data["default_ruby_highlight"] is False
    assert data["default_translation_highlight"] is False
    assert data["karaoke_translation_highlight"] is True
    assert data["karaoke_translation_stroke_width"] == 8
    assert data["karaoke_top_lyric_y"] == 70
    assert data["karaoke_top_lyric_x"] == 60
    assert data["karaoke_bottom_zh_x"] == 0

    assert (
        client.patch(
            "/api/settings",
            json={
                "karaoke_translation_stroke_width": 6,
                "karaoke_top_lyric_y": -40,
                "karaoke_top_lyric_x": 140,
                "karaoke_bottom_zh_x": 160,
            },
        ).status_code
        == 200
    )
    saved = client.get("/api/settings").json()
    assert saved["karaoke_translation_stroke_width"] == 6
    assert saved["karaoke_top_lyric_y"] == -40
    assert saved["karaoke_top_lyric_x"] == 140
    assert saved["karaoke_bottom_zh_x"] == 160

    assert (
        client.patch(
            "/api/settings", json={"karaoke_translation_stroke_width": 17}
        ).status_code
        == 400
    )
    assert (
        client.patch(
            "/api/settings", json={"karaoke_top_lyric_y": 301}
        ).status_code
        == 400
    )
    assert (
        client.patch(
            "/api/settings", json={"karaoke_bottom_zh_x": -1}
        ).status_code
        == 400
    )


def test_karaoke_style_options_are_validated(client):
    data = client.get("/api/settings").json()
    assert data["karaoke_scanline_enabled"] is True
    assert data["karaoke_scanline_width"] == 16
    assert data["karaoke_font"] == "rounded"
    assert data["karaoke_stroke_width"] == 14
    assert data["karaoke_shadow"] is False
    assert data["karaoke_glow"] is False
    assert data["default_lyric_size"] == 78
    assert data["karaoke_lyric_size"] == 80
    assert data["karaoke_ruby_effects"] is False
    assert data["karaoke_ruby_stroke_width"] == 8

    assert (
        client.patch(
            "/api/settings",
            json={
                "karaoke_custom_colors": True,
                "karaoke_after_color": "#33AAFF",
                "karaoke_font": "mincho",
                "karaoke_stroke_width": 3,
                "karaoke_scanline_width": 24,
            },
        ).status_code
        == 200
    )
    saved = client.get("/api/settings").json()
    assert saved["karaoke_after_color"] == "#33AAFF"
    assert saved["karaoke_font"] == "mincho"
    assert saved["karaoke_stroke_width"] == 3
    assert saved["karaoke_shadow"] is False

    assert (
        client.patch("/api/settings", json={"karaoke_after_color": "red"}).status_code
        == 400
    )
    assert (
        client.patch("/api/settings", json={"karaoke_font": "comic"}).status_code
        == 400
    )
    assert (
        client.patch("/api/settings", json={"karaoke_stroke_width": 33}).status_code
        == 400
    )
    assert (
        client.patch("/api/settings", json={"karaoke_stroke_width": 32}).status_code
        == 200
    )
    assert client.get("/api/settings").json()["karaoke_stroke_width"] == 32
    # 旧版“黑体”值仍可提交,但会统一落成圆体
    assert (
        client.patch("/api/settings", json={"karaoke_font": "gothic"}).status_code
        == 200
    )
    assert client.get("/api/settings").json()["karaoke_font"] == "rounded"
    assert (
        client.patch("/api/settings", json={"karaoke_lyric_size": 160}).status_code
        == 200
    )
    assert (
        client.patch("/api/settings", json={"karaoke_lyric_size": 161}).status_code
        == 400
    )
    assert (
        client.patch(
            "/api/settings", json={"karaoke_ruby_stroke_width": 17}
        ).status_code
        == 400
    )


def test_subtitle_fonts_are_validated(client):
    data = client.get("/api/settings").json()
    assert data["default_jp_font"] == "round"
    assert data["default_zh_font"] == "wenkai"
    assert data["karaoke_jp_font"] == "round"
    assert data["karaoke_zh_font"] == "wenkai"

    assert (
        client.patch(
            "/api/settings",
            json={
                "default_jp_font": "klee",
                "default_zh_font": "wenkai",
                "karaoke_jp_font": "hand",
                "karaoke_zh_font": "wenkai",
            },
        ).status_code
        == 200
    )
    saved = client.get("/api/settings").json()
    assert saved["default_jp_font"] == "klee"
    assert saved["default_zh_font"] == "wenkai"
    assert saved["karaoke_jp_font"] == "hand"
    assert saved["karaoke_zh_font"] == "wenkai"

    assert (
        client.patch("/api/settings", json={"default_jp_font": "comic"}).status_code
        == 400
    )
    assert (
        client.patch("/api/settings", json={"karaoke_zh_font": "klee"}).status_code
        == 400
    )
