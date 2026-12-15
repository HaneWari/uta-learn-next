"""实验性 → 自定义 API 接入:解析上游回复,以及写回数据集的规则。

HTTP 一律打桩,测试不发真实请求。
"""
from __future__ import annotations

import time

import pytest
from conftest import write_song
from fastapi.testclient import TestClient

import main
from app import jobs, llm, repo, settings
from app.api import llm_api


def wait(jid: str, timeout: float = 5.0) -> dict:
    """后台任务在另一个线程里跑,轮询到终态再断言。"""
    deadline = time.time() + timeout
    while time.time() < deadline:
        snap = jobs.snapshot(jid)
        assert snap is not None
        if snap["status"] in ("done", "error", "canceled", "interrupted"):
            return snap
        time.sleep(0.02)
    raise AssertionError(f"任务 {jid} 在 {timeout}s 内没有结束")


@pytest.fixture(autouse=True)
def temp_settings(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "SETTINGS_FILE", tmp_path / "settings.json")
    yield


@pytest.fixture
def client():
    return TestClient(main.app, base_url="http://127.0.0.1:8000")


def song_data() -> dict:
    return {
        "meta": {"title": "t", "artist": "", "duration_seconds": 10.0},
        "segments": [
            {"id": 0, "start": 0.0, "end": 2.0, "text": "夢を見ていた",
             "words": [{"text": "夢", "romaji": "yume", "start": 0.0, "end": 1.0,
                        "score": 1, "content": True, "zh": "梦"},
                       {"text": "を", "romaji": "o", "start": 1.0, "end": 1.2,
                        "score": 1, "content": False}]},
            {"id": 1, "start": 2.0, "end": 4.0, "text": "[明日](あした)は雨",
             "words": []},
            {"id": 2, "start": 4.0, "end": 6.0, "text": "   ", "words": []},
            {"id": 3, "start": 6.0, "end": 8.0, "text": "隠れた行",
             "hidden": True, "words": []},
        ],
    }


@pytest.fixture
def song(data_dir):
    return write_song("llm-song", song_data(), data_dir)


# ---------- llm.py 里的纯逻辑 ----------


class TestParseJson:
    def test_plain_json(self):
        assert llm.parse_json('{"a": 1}') == {"a": 1}

    def test_strips_a_code_fence(self):
        assert llm.parse_json('```json\n{"a": 1}\n```') == {"a": 1}

    def test_tolerates_prose_around_the_object(self):
        assert llm.parse_json('好的：\n{"a": 1}\n希望有帮助') == {"a": 1}

    def test_garbage_is_an_error(self):
        with pytest.raises(llm.LlmError):
            llm.parse_json("完全不是 JSON")

    def test_a_bad_reply_is_retried_once(self, monkeypatch):
        replies = iter([
            "这次忘了输出 JSON",
            '{"lines":[{"id":0,"cards":[]}]}',
        ])
        calls: list[int] = []

        def fake_chat(_messages, **_kw):
            calls.append(1)
            return next(replies)

        monkeypatch.setattr(llm, "chat", fake_chat)
        rows = llm.request_cards([llm.Line(id=0, text="夢")])
        assert rows == [{"id": 0, "cards": []}]
        assert len(calls) == 2


class TestLyricLines:
    def test_skips_hidden_and_blank_lines_and_strips_marks(self):
        lines = llm.lyric_lines(song_data())
        assert [(ln.id, ln.text) for ln in lines] == [
            (0, "夢を見ていた"),
            (1, "明日は雨"),
        ]

    def test_an_edited_line_sends_the_edited_text(self):
        data = song_data()
        data["segments"][0]["lyric_override"] = {"text": "夢を見ていなかった"}
        assert llm.lyric_lines(data)[0].text == "夢を見ていなかった"


class TestMergeConfig:
    def test_form_values_win_over_saved_ones(self):
        settings.save({"llm_base_url": "https://saved/v1", "llm_model": "saved"})
        cfg = llm.merge_config("https://form/v1", "", "form-model", "high")
        assert cfg["base_url"] == "https://form/v1"
        assert cfg["model"] == "form-model"
        assert cfg["effort"] == "high"
        # 没填的键回落到已保存的值
        assert cfg["api_key"] == ""

    def test_blank_form_values_fall_back_to_saved(self):
        settings.save({"llm_base_url": "https://saved/v1", "llm_api_key": "sk-x"})
        cfg = llm.merge_config("", "", "", "")
        assert cfg["base_url"] == "https://saved/v1"
        assert cfg["api_key"] == "sk-x"


# ---------- 写回数据集 ----------


def card(text: str, **kw) -> dict:
    return {"text": text, "lemma": text, "kana": "", "romaji": "",
            "pos": "名词", "zh": "释义", "jlpt": "N3", **kw}


class TestWriteCards:
    def test_cards_land_in_vocab_override_extra(self, song):
        written = llm_api._write_cards(song, [{"id": 0, "cards": [card("夢")]}])
        assert written == {"lines": 1, "cards": 1}
        seg = repo.read(song)["segments"][0]
        ov = seg["vocab_override"]
        assert [c["text"] for c in ov["extra"]] == ["夢"]
        # 缺罗马音时按假名补,和全应用其它地方同一套规则
        assert ov["extra"][0]["kana"] is None
        assert ov["extra"][0]["content"] is True
        assert ov["order"][0] == "wx0"

    def test_inflected_card_does_not_copy_the_surface_reading_onto_the_lemma(self, song):
        rows = [{"id": 0, "cards": [card(
            "抱いていこう", lemma="抱く", kana="いだいていこう",
            lemma_kana="いだいていこう",
        )]}]
        llm_api._write_cards(song, rows)
        got = repo.read(song)["segments"][0]["vocab_override"]["extra"][0]
        assert got["kana"] == "いだいていこう"
        assert got["lemma_kana"] and got["lemma_kana"] != got["kana"]

    def test_explicit_lemma_reading_from_upstream_is_kept(self, song):
        rows = [{"id": 0, "cards": [card(
            "抱いていこう", lemma="抱く", kana="いだいていこう",
            lemma_kana="だく",
        )]}]
        llm_api._write_cards(song, rows)
        got = repo.read(song)["segments"][0]["vocab_override"]["extra"][0]
        assert got["lemma_kana"] == "だく"

    def test_uninflected_card_has_no_separate_lemma_reading(self, song):
        rows = [{"id": 0, "cards": [card("夢", lemma="夢", kana="ゆめ")]}]
        llm_api._write_cards(song, rows)
        got = repo.read(song)["segments"][0]["vocab_override"]["extra"][0]
        assert got["lemma_kana"] is None

    def test_at_most_four_cards_per_line(self, song):
        cards = [card(f"词{i}") for i in range(9)]
        llm_api._write_cards(song, [{"id": 0, "cards": cards}])
        assert len(repo.read(song)["segments"][0]["vocab_override"]["extra"]) == 4

    def test_particles_and_auxiliaries_are_rejected(self, song):
        """上游把助词交回来时直接拒收:它们查词典得到的是同形名词,更糟。"""
        rows = [{"id": 0, "cards": [
            card("を"), card("て"), card("な"), card("に"), card("夢"),
        ]}]
        assert llm_api._write_cards(song, rows)["cards"] == 1
        extra = repo.read(song)["segments"][0]["vocab_override"]["extra"]
        assert [c["text"] for c in extra] == ["夢"]

    def test_duplicate_and_empty_words_are_dropped(self, song):
        rows = [{"id": 0, "cards": [card("夢"), card("夢"), card("  ")]}]
        assert llm_api._write_cards(song, rows)["cards"] == 1

    def test_a_second_run_replaces_the_first(self, song):
        llm_api._write_cards(song, [{"id": 0, "cards": [card("夢")]}])
        llm_api._write_cards(song, [{"id": 0, "cards": [card("雨")]}])
        extra = repo.read(song)["segments"][0]["vocab_override"]["extra"]
        assert [c["text"] for c in extra] == ["雨"]

    def test_generated_and_hand_made_cards_are_replaced(self, song):
        """上游返回的内容就是这一行的全部词条:原来的卡片全部让位。"""
        manual = {"text": "手作", "romaji": "", "zh": "手工", "content": True,
                  "start": 0, "end": 0, "score": 0}
        repo.update(song, lambda d: d["segments"][0].__setitem__(
            "vocab_override", {"extra": [manual], "order": ["w0", "wx0"]}))
        llm_api._write_cards(song, [{"id": 0, "cards": [card("夢")]}])
        ov = repo.read(song)["segments"][0]["vocab_override"]
        assert [c["text"] for c in ov["extra"]] == ["夢"]
        assert ov["order"] == ["wx0"]
        # 每一张自动卡片都要藏掉,否则屏幕上会同时出现新旧两批
        assert ov["hide"] == [0, 1]
        assert ov["replace"] == {}

    def test_grammar_cards_are_replaced(self, song):
        repo.update(song, lambda d: d["segments"][0].__setitem__(
            "grammar", [{"id": "g1", "name": "てしまう", "level": "N4",
                         "z": "表示遗憾", "ex": "", "matched": "て"}]))
        llm_api._write_cards(song, [{"id": 0, "cards": [card("夢")]}])
        gov = repo.read(song)["segments"][0]["grammar_extra"]
        assert gov["remove"] == ["g1"]
        assert gov["extra"] == []

    def test_lines_without_an_llm_answer_are_left_alone(self, song):
        """上游没回的行不能被清空:只覆盖它真正返回了卡片的那几行。"""
        llm_api._write_cards(song, [{"id": 0, "cards": [card("夢")]}])
        seg1 = repo.read(song)["segments"][1]
        assert "vocab_override" not in seg1

    def test_a_full_pass_clears_lines_without_an_answer(self, song):
        """LLM 结果优先:第一次成功答复后,整首旧的卡片记录都放弃。"""
        llm_api._write_cards(
            song, [{"id": 0, "cards": [card("夢")]}], clear_all=True)
        seg1 = repo.read(song)["segments"][1]
        assert seg1["vocab_override"]["extra"] == []
        assert seg1["vocab_override"]["hide"] == []

    def test_a_part_of_a_longer_card_is_dropped(self, song):
        rows = [{"id": 0, "cards": [card("生きる"), card("生き")]}]
        llm_api._write_cards(song, rows)
        extra = repo.read(song)["segments"][0]["vocab_override"]["extra"]
        assert [c["text"] for c in extra] == ["生きる"]

    def test_unknown_and_empty_rows_are_ignored(self, song):
        written = llm_api._write_cards(song, [
            {"id": 99, "cards": [card("夢")]},
            {"id": 0, "cards": []},
            {"id": 0, "cards": "nope"},
        ])
        assert written == {"lines": 1, "cards": 0}

    def test_each_write_bumps_the_revision(self, song):
        llm_api._write_cards(song, [{"id": 0, "cards": [card("夢")]}])
        before = repo.read_meta(song)["revision"]
        llm_api._write_cards(song, [{"id": 0, "cards": [card("雨")]}])
        assert repo.read_meta(song)["revision"] == before + 1


class TestWriteTranslations:
    def test_translation_is_written_to_the_segment(self, song):
        written = llm_api._write_translations(song, [{"id": 0, "zh": "做了个梦"}])
        assert written == {"lines": 1}
        assert repo.read(song)["segments"][0]["translation_zh"] == "做了个梦"

    def test_an_edited_translation_is_replaced(self, song):
        """舞台上的译文覆盖层也要清掉,否则显示的仍是之前手改的那句。"""
        repo.update(song, lambda d: d["segments"][0].__setitem__(
            "lyric_override", {"translation_zh": "旧译"}))
        llm_api._write_translations(song, [{"id": 0, "zh": "新译"}])
        seg = repo.read(song)["segments"][0]
        assert seg["translation_zh"] == "新译"
        assert "translation_zh" not in (seg.get("lyric_override") or {})

    def test_lines_without_an_llm_answer_keep_their_translation(self, song):
        llm_api._write_translations(song, [{"id": 0, "zh": "新译"}])
        assert repo.read(song)["segments"][1].get("translation_zh") != "新译"

    def test_a_full_pass_clears_old_translations(self, song):
        repo.update(song, lambda d: d["segments"][1].__setitem__(
            "translation_zh", "旧译"))
        llm_api._write_translations(
            song, [{"id": 0, "zh": "新译"}], clear_all=True)
        assert repo.read(song)["segments"][1].get("translation_zh") is None

    def test_blank_translations_are_skipped(self, song):
        assert llm_api._write_translations(
            song, [{"id": 0, "zh": "   "}]) == {"lines": 0}


# ---------- 路由 ----------


class TestRoutes:
    def test_models_uses_the_posted_url_and_key(self, client, monkeypatch):
        seen = {}

        def fake(base_url="", api_key=""):
            seen["base_url"] = base_url
            seen["api_key"] = api_key
            return ["m1", "m2"]

        monkeypatch.setattr(llm, "list_models", fake)
        r = client.post("/api/llm/models",
                        json={"base_url": "https://x/v1", "api_key": "sk-1"})
        assert r.status_code == 200
        assert r.json()["models"] == ["m1", "m2"]
        assert seen == {"base_url": "https://x/v1", "api_key": "sk-1"}

    def test_a_probe_failure_is_a_400_with_the_reason(self, client, monkeypatch):
        def boom(*_a, **_k):
            raise llm.LlmError("请先填写 Base URL")

        monkeypatch.setattr(llm, "list_models", boom)
        r = client.post("/api/llm/models", json={})
        assert r.status_code == 400
        assert r.json()["detail"] == "请先填写 Base URL"

    def test_test_connection_reports_the_upstream_reply(self, client, monkeypatch):
        monkeypatch.setattr(llm, "test_connection",
                            lambda cfg=None: {"ok": True, "model": "m", "reply": "OK"})
        r = client.post("/api/llm/test", json={"base_url": "https://x/v1"})
        assert r.status_code == 200
        assert r.json()["reply"] == "OK"

    def test_generate_needs_a_base_url_and_model(self, client, song):
        r = client.post("/api/llm/cards", json={"song": "llm-song"})
        assert r.status_code == 400
        assert "Base URL" in r.json()["detail"]

    def test_generate_needs_a_known_song(self, client):
        r = client.post("/api/llm/cards", json={
            "song": "nope", "base_url": "https://x/v1", "model": "m"})
        assert r.status_code == 404

    def test_cards_are_written_batch_by_batch(self, client, song, monkeypatch):
        calls: list[list[llm.Line]] = []

        def fake_cards(lines, cfg=None):
            calls.append(list(lines))
            return [{"id": ln.id, "cards": [card(ln.text[:1])]} for ln in lines]

        monkeypatch.setattr(llm, "request_cards", fake_cards)
        r = client.post("/api/llm/cards", json={
            "song": "llm-song", "base_url": "https://x/v1", "model": "m"})
        assert r.status_code == 200
        job = wait(r.json()["job_id"])
        assert job["status"] == "done"
        assert job["result"]["sent"] == 2
        seg = repo.read(song)["segments"][0]
        assert seg["vocab_override"]["extra"][0]["text"] == "夢"

    def test_translations_are_written(self, client, song, monkeypatch):
        monkeypatch.setattr(
            llm, "request_translations",
            lambda lines, cfg=None: [{"id": ln.id, "zh": f"译{ln.id}"} for ln in lines])
        r = client.post("/api/llm/translate", json={
            "song": "llm-song", "base_url": "https://x/v1", "model": "m"})
        job = wait(r.json()["job_id"])
        assert job["status"] == "done"
        assert repo.read(song)["segments"][0]["translation_zh"] == "译0"

    def test_an_upstream_failure_fails_the_job(self, client, song, monkeypatch):
        def boom(lines, cfg=None):
            raise llm.LlmError("上游返回 401：无效的密钥")

        monkeypatch.setattr(llm, "request_cards", boom)
        r = client.post("/api/llm/cards", json={
            "song": "llm-song", "base_url": "https://x/v1", "model": "m"})
        job = wait(r.json()["job_id"])
        assert job["status"] == "error"
        assert "401" in job["error"]


class TestSettingsRoundTrip:
    def test_the_four_keys_are_saved_and_returned(self, client):
        r = client.patch("/api/settings", json={
            "llm_base_url": "https://x/v1", "llm_api_key": "sk-1",
            "llm_model": "m", "llm_effort": "high"})
        assert r.status_code == 200
        body = client.get("/api/settings").json()
        assert body["llm_base_url"] == "https://x/v1"
        assert body["llm_effort"] == "high"


class TestDiagnosticsRedaction:
    def test_the_api_key_never_leaks_into_a_bundle(self, client, monkeypatch,
                                                   tmp_path):
        from app.api import settings_api

        settings.save({"llm_api_key": "sk-super-secret"})
        monkeypatch.setattr(settings_api, "DATA_DIR", tmp_path)
        body = client.post("/api/diagnostics", json={}).json()
        text = (tmp_path / "_diagnostics" / body["name"]).read_text(
            encoding="utf-8", errors="replace")
        assert "sk-super-secret" not in text


def test_json_mode_and_effort_are_sent(monkeypatch):
    """两种主流的推理强度写法都带上,上游不认识的那一个会被忽略。"""
    captured = {}

    class FakeResponse:
        status_code = 200

        @staticmethod
        def json():
            return {"choices": [{"message": {"content": "OK"}}]}

    class FakeClient:
        def __init__(self, **kw):
            captured["client"] = kw

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

        def post(self, url, headers=None, json=None):
            captured["url"] = url
            captured["body"] = json
            captured["headers"] = headers
            return FakeResponse()

    monkeypatch.setattr(llm.httpx, "Client", FakeClient)
    llm.chat([{"role": "user", "content": "hi"}],
             cfg={"base_url": "https://x/v1", "api_key": "sk-1",
                  "model": "m", "effort": "high"})
    assert captured["url"] == "https://x/v1/chat/completions"
    assert captured["headers"]["authorization"] == "Bearer sk-1"
    assert captured["body"]["model"] == "m"
    assert captured["body"]["response_format"] == {"type": "json_object"}
    assert captured["body"]["reasoning_effort"] == "high"
    assert captured["body"]["thinking"]["budget_tokens"] == 8192
