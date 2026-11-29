"""播放页背景:图片与视频共用同一套存储和地址。"""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

import main
from app.api import stage


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setattr(stage, "UI_DIR", tmp_path)
    monkeypatch.setattr(stage, "BG_META", tmp_path / "background.json")
    return TestClient(main.app, base_url="http://127.0.0.1")


def test_video_upload_reports_kind_and_serves_media(client):
    payload = b"\x00\x00\x00\x18ftypmp42" + b"x" * 64
    r = client.post(
        "/api/ui/background",
        files={"file": ("bg.mp4", payload, "video/mp4")},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["mode"] == "custom"
    assert body["kind"] == "video"
    assert body["url"].startswith("/api/ui/background/media")

    media = client.get(body["url"])
    assert media.status_code == 200
    assert media.headers["content-type"] == "video/mp4"
    assert media.content == payload

    # 旧页面仍在请求 /image,别名必须继续可用
    alias = client.get("/api/ui/background/image")
    assert alias.status_code == 200
    assert alias.content == payload


def test_image_upload_reports_kind_and_replaces_previous_video(client):
    client.post(
        "/api/ui/background",
        files={"file": ("bg.mp4", b"video", "video/mp4")},
    )
    r = client.post(
        "/api/ui/background",
        files={"file": ("bg.png", b"\x89PNG", "image/png")},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["kind"] == "image"
    # 切换类型后旧文件不能残留
    meta = json.loads((stage.UI_DIR / "background.json").read_text("utf-8"))
    assert meta["file"] == "background.png"
    assert not (stage.UI_DIR / "background.mp4").exists()


def test_oversized_video_is_rejected(client, monkeypatch):
    monkeypatch.setattr(stage, "BG_VIDEO_MAX", 8)
    r = client.post(
        "/api/ui/background",
        files={"file": ("bg.webm", b"x" * 32, "video/webm")},
    )
    assert r.status_code == 413
    assert "200MB" in r.json()["detail"]
    assert not (stage.UI_DIR / "background.webm").exists()


def test_reset_returns_to_default(client):
    client.post(
        "/api/ui/background",
        files={"file": ("bg.png", b"img", "image/png")},
    )
    r = client.delete("/api/ui/background")
    assert r.json() == {"mode": "default", "url": None}
    assert client.get("/api/ui/background").json()["mode"] == "default"
    assert client.get("/api/ui/background/media").status_code == 404
