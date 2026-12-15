"""播放页背景:图片与视频共用同一套存储和地址。"""
from __future__ import annotations

import json
from pathlib import Path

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
    assert meta["file"].startswith("background-")
    assert meta["file"].endswith(".png")
    assert not list(stage.UI_DIR.glob("background*.mp4"))


def test_oversized_video_is_rejected(client, monkeypatch):
    monkeypatch.setattr(stage, "BG_VIDEO_MAX", 8)
    r = client.post(
        "/api/ui/background",
        files={"file": ("bg.webm", b"x" * 32, "video/webm")},
    )
    assert r.status_code == 413
    assert "200MB" in r.json()["detail"]
    assert not list(stage.UI_DIR.glob("background*"))


def test_replacing_locked_video_does_not_500_and_cleans_later(client, monkeypatch):
    """旧视频仍被播放流占用时,换背景必须成功,旧文件等流关闭后再删。"""
    client.post(
        "/api/ui/background",
        files={"file": ("bg.mp4", b"old-video", "video/mp4")},
    )
    old = stage.UI_DIR / json.loads(
        (stage.UI_DIR / "background.json").read_text("utf-8")
    )["file"]
    pending: list[Path] = []
    monkeypatch.setattr(
        stage, "_unlink_quiet",
        lambda path: False if Path(path) == old else True,
    )
    monkeypatch.setattr(stage, "_remove_later", lambda paths: pending.extend(paths))

    r = client.post(
        "/api/ui/background",
        files={"file": ("new.png", b"new-image", "image/png")},
    )
    assert r.status_code == 200
    assert r.json()["kind"] == "image"
    assert old in pending
    assert old.exists()
    meta = json.loads((stage.UI_DIR / "background.json").read_text("utf-8"))
    assert meta["file"] != old.name
    assert client.get("/api/ui/background/media").content == b"new-image"


def test_reset_while_video_locked_returns_to_default(client, monkeypatch):
    client.post(
        "/api/ui/background",
        files={"file": ("bg.mp4", b"video", "video/mp4")},
    )
    old = stage.UI_DIR / json.loads(
        (stage.UI_DIR / "background.json").read_text("utf-8")
    )["file"]
    pending: list[Path] = []
    monkeypatch.setattr(
        stage, "_unlink_quiet",
        lambda path: False if Path(path) == old else True,
    )
    monkeypatch.setattr(stage, "_remove_later", lambda paths: pending.extend(paths))

    r = client.delete("/api/ui/background")
    assert r.status_code == 200
    assert r.json() == {"mode": "default", "url": None}
    assert old in pending
    assert client.get("/api/ui/background").json()["mode"] == "default"


def test_reset_returns_to_default(client):
    client.post(
        "/api/ui/background",
        files={"file": ("bg.png", b"img", "image/png")},
    )
    r = client.delete("/api/ui/background")
    assert r.json() == {"mode": "default", "url": None}
    assert client.get("/api/ui/background").json()["mode"] == "default"
    assert client.get("/api/ui/background/media").status_code == 404


def test_export_proxy_is_built_cached_and_served(client, monkeypatch):
    """导出背景代理必须短 GOP、可复用,并在换背景后清掉旧缓存。"""
    client.post(
        "/api/ui/background",
        files={"file": ("bg.mp4", b"\x00\x00\x00\x18ftypmp42" + b"x" * 64,
                        "video/mp4")},
    )
    calls: list[list[str]] = []

    class FakeProc:
        returncode = 0

        def __init__(self, cmd):
            calls.append(cmd)
            Path(cmd[-1]).write_bytes(b"proxy-video")

        def poll(self):
            return 0

        def wait(self):
            return 0

    monkeypatch.setattr(
        stage.binaries, "popen", lambda cmd, **kw: FakeProc(cmd),
    )
    p = stage.ensure_export_bg(1920, 1080)
    assert p == stage.UI_DIR / stage.EXPORT_BG_NAME
    assert calls and "12" in calls[0] and "libx264" in calls[0]
    assert "min(1920,iw)" in " ".join(calls[0])

    r = client.get("/api/ui/background/render-media")
    assert r.status_code == 200
    assert r.content == b"proxy-video"

    # 相同源与设置复用缓存,不重复转码。
    assert stage.ensure_export_bg(1920, 1080) == p
    assert len(calls) == 1

    # 4K 导出不能先把 4K 背景降到 1080p 再放大,目标上限随预设变成 3840。
    assert stage.ensure_export_bg(3840, 2160) == p
    assert len(calls) == 2
    assert "min(3840,iw)" in " ".join(calls[1])

    # 换背景后旧代理必须失效。
    client.post(
        "/api/ui/background",
        files={"file": ("bg.mp4", b"new-video", "video/mp4")},
    )
    assert not p.exists()
    assert client.get("/api/ui/background/render-media").status_code == 404
