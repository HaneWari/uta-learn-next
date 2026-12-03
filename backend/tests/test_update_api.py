"""POST /api/update/apply: the route used to fail before it did anything.

`UpdateApplyRequest` is a pydantic model, but the handler read it with
`body.get("manifest")`. Every "下载并更新" therefore raised AttributeError and
came back as "无法获取更新清单". These tests pin the working path.
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import main
from app import jobs, updater

MANIFEST = {
    "version": "9.9.9",
    "runtime_id": "rt",
    "patch": {"name": "auto-update-patch.zip", "size": 2048, "sha256": "00"},
    "full": {"name": "UtaLearnNext-9.9.9.zip", "size": 4096, "sha256": "11"},
}


@pytest.fixture
def client():
    return TestClient(main.app, base_url="http://127.0.0.1:8000")


@pytest.fixture(autouse=True)
def offline(monkeypatch, tmp_path):
    """No network, no background thread, no real download."""
    monkeypatch.setattr(updater, "STAGING", tmp_path / "_update")
    monkeypatch.setattr(updater, "local_runtime_id", lambda: "rt")
    monkeypatch.setattr(updater, "_manifest_cache", None)
    monkeypatch.setattr(jobs, "run", lambda *_a, **_k: None)
    yield


def _manifest_ok(monkeypatch):
    monkeypatch.setattr(updater, "fetch_manifest", lambda *a, **k: MANIFEST)


def test_apply_accepts_an_empty_body(client, monkeypatch):
    """The regression: `{}` used to hit `body.get` and 502."""
    _manifest_ok(monkeypatch)
    r = client.post("/api/update/apply", json={})
    assert r.status_code == 200, r.text
    assert r.json()["kind"] == "patch"
    assert r.json()["job_id"]


def test_apply_reuses_the_manifest_from_the_check(client, monkeypatch):
    _manifest_ok(monkeypatch)
    check = client.get("/api/update/check?force=true").json()
    assert check["manifest"]["version"] == MANIFEST["version"]

    # 清单已经由检查带回:即使随后网络不可用也应该能开始下载
    def offline(*_a, **_k):
        raise RuntimeError("offline")

    monkeypatch.setattr(updater, "fetch_manifest", offline)
    r = client.post("/api/update/apply", json={"manifest": check["manifest"]})
    assert r.status_code == 200, r.text


def test_apply_without_a_manifest_and_without_network_reports_clearly(
    client, monkeypatch,
):
    def offline(*_a, **_k):
        raise RuntimeError("offline")

    monkeypatch.setattr(updater, "fetch_manifest", offline)
    r = client.post("/api/update/apply", json={})
    assert r.status_code == 502
    assert r.json()["detail"].startswith("无法获取更新清单")


def test_a_missing_manifest_is_not_an_update(client, monkeypatch):
    def gone(*_a, **_k):
        raise updater.NoManifest("已是最新版本")

    monkeypatch.setattr(updater, "fetch_manifest", gone)
    r = client.post("/api/update/apply", json={})
    assert r.status_code == 409
    assert r.json()["detail"] == "已是最新版本"


def test_check_reports_the_real_asset_size(client, monkeypatch):
    _manifest_ok(monkeypatch)
    data = client.get("/api/update/check?force=true").json()
    assert data["kind"] == "patch"
    assert data["asset"]["size"] == 2048


def test_a_patch_only_manifest_never_promises_a_patch_it_cannot_send():
    """A test release may ship only update.json + patch; a runtime change must
    then fall back to the full asset instead of faking a patch."""
    only_patch = {**MANIFEST, "full": None}
    decision = updater.decide(only_patch, runtime_id="other")
    assert decision["kind"] == "full"
    assert decision["asset"].get("name") is None
