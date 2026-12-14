"""实验性功能:自定义 API 接入（外部 LLM）。

歌词只发往用户在设置里填的 Base URL，不经过任何中转。写回数据集走
`repo.update`,和舞台上的编辑同一条写入路径；分批请求，每收到一批回复就写
一次盘，所以长歌也能边生成边看到结果。
"""
from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app import dicts, jobs, llm, repo
from app.datasets import dataset
from app.dicts import to_romaji
from app.version import APP_VERSION

router = APIRouter()

MAX_CARDS = llm.MAX_CARDS
# 一次只发几行:整首发出去会让回复超长被截断,分批才能边回边写。
CARD_BATCH = 8
TRANSLATE_BATCH = 16


class ProbeRequest(BaseModel):
    base_url: str = ""
    api_key: str = ""


class ConfigRequest(ProbeRequest):
    """测试连接时一并带上表单里的值,不必等设置先落盘。"""

    model: str = ""
    effort: str = ""


class GenerateRequest(ConfigRequest):
    song: str = ""


def _song_path(name: str):
    path = dataset(name) / "song_data.json"
    if not path.exists():
        raise HTTPException(status_code=404, detail="song_data.json missing")
    return path


@router.post("/api/llm/models")
def api_llm_models(payload: ProbeRequest | None = None):
    """探测上游可用的模型列表;请求体里的地址/密钥优先于已保存的值。"""
    body = payload or ProbeRequest()
    try:
        models = llm.list_models(body.base_url, body.api_key)
    except llm.LlmError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e
    return {"models": models}


@router.post("/api/llm/test")
def api_llm_test(payload: ConfigRequest | None = None):
    """发一句最短的请求，确认 Base URL / Key / 模型三者都可用。"""
    body = payload or ConfigRequest()
    try:
        return llm.test_connection(llm.merge_config(
            body.base_url, body.api_key, body.model, body.effort))
    except llm.LlmError as e:
        raise HTTPException(status_code=400, detail=str(e)) from e


def _text(value, limit: int = 200) -> str:
    return str(value or "").strip()[:limit]


# 上游偶尔会把助词、补助动词当成词条交回来。它们查词典得到的往往是同形的
# 名词(は → 羽),比不显示更糟,所以按本机分词器的词性直接拒收。
_GRAMMATICAL_POS = ("助詞", "助動詞", "接続詞", "記号", "補助記号", "空白")


def _grammatical(text: str) -> bool:
    """这个词本身是不是语法成分;分词器不可用时一律放行。"""
    try:
        tokens = dicts.analyze(text)
    except Exception:  # noqa: BLE001 - 没装分词器也不能拦住生成
        return False
    return bool(tokens) and all(t["pos1"] in _GRAMMATICAL_POS for t in tokens)


def _card(raw: dict) -> dict | None:
    """把上游给的一张卡片整理成数据集里的词条形状。"""
    text = _text(raw.get("text"))
    if not text or _grammatical(text):
        return None
    lemma = _text(raw.get("lemma")) or text
    kana = _text(raw.get("kana")) or None
    lemma_kana = _text(raw.get("lemma_kana")) or None
    romaji = _text(raw.get("romaji"))
    return {
        "text": text,
        "lemma": lemma,
        "kana": kana,
        # 歌中形式与词典原形不同时,卡片标题用原形,读音也跟着走原形
        "lemma_kana": (lemma_kana or kana) if lemma != text else None,
        # 上游没给罗马音时按假名算,和全应用其它地方的罗马音保持同一套规则
        "romaji": romaji or (to_romaji(kana) if kana else ""),
        "pos": _text(raw.get("pos")) or None,
        "zh": _text(raw.get("zh")),
        "jlpt": _text(raw.get("jlpt")) or None,
        "content": True,
        "start": 0,
        "end": 0,
        "score": 0,
        # 上游生成的标记:下次再生成时整批替换,不会越攒越多。用户双击改过这张
        # 卡之后,编辑路径写回的是不带标记的新词条,于是它按手工卡片保留下来。
        "llm": True,
    }


def _write_cards(path, rows: list[dict]) -> dict:
    by_id: dict[int, list[dict]] = {}
    for row in rows:
        raw = row.get("cards")
        if not isinstance(raw, list):
            continue
        cards: list[dict] = []
        seen: set[str] = set()
        for item in raw:
            if not isinstance(item, dict):
                continue
            card = _card(item)
            # 同一行不重复出现同一个词
            if card is None or card["text"] in seen:
                continue
            seen.add(card["text"])
            cards.append(card)
            if len(cards) == MAX_CARDS:
                break
        if cards:
            by_id[row["id"]] = cards

    written = {"lines": 0, "cards": 0}

    def mutate(data: dict) -> None:
        for seg in data.get("segments", []):
            cards = by_id.get(seg.get("id"))
            if not cards:
                continue
            ov = dict(seg.get("vocab_override") or {})
            # 新生成的排在最前,一行放不下 4 张时它们不会被自动卡片挤掉;
            # 手工添加的卡片保留在后面,不因为这次生成而丢失。
            picked = {c["text"] for c in cards}
            kept = []
            for item in ov.get("extra") or []:
                # 带 `llm` 标记的是上一次生成的,这次整批替换掉
                if not isinstance(item, dict) or item.get("llm"):
                    continue
                text = _text(item.get("text"))
                if text and text not in picked:
                    picked.add(text)
                    kept.append(item)
            extra = cards + kept

            order = [f"wx{i}" for i in range(len(extra))]
            order += [k for k in (ov.get("order") or [])
                      if not (isinstance(k, str) and k.startswith("wx"))]
            seg["vocab_override"] = {**ov, "extra": extra, "order": order}
            written["lines"] += 1
            written["cards"] += len(cards)

    repo.update(path, mutate, None, APP_VERSION)
    return written


def _write_translations(path, rows: list[dict]) -> dict:
    by_id = {row["id"]: _text(row.get("zh"), 500) for row in rows}
    by_id = {k: v for k, v in by_id.items() if v}
    written = {"lines": 0}

    def mutate(data: dict) -> None:
        for seg in data.get("segments", []):
            zh = by_id.get(seg.get("id"))
            if not zh:
                continue
            seg["translation_zh"] = zh
            # 舞台上改过的译文优先级更高,不一起更新的话点了生成看不到变化
            ov = seg.get("lyric_override")
            if isinstance(ov, dict) and ov.get("translation_zh") is not None:
                ov["translation_zh"] = zh
            written["lines"] += 1

    repo.update(path, mutate, None, APP_VERSION)
    return written


def _generate(name: str, kind: str, progress, cfg: dict | None = None) -> dict:
    """分批发给上游，每批收到回复就写一次盘。"""
    path = _song_path(name)
    lines = llm.lyric_lines(repo.read(path))
    if not lines:
        raise llm.LlmError("这首歌没有可发送的歌词")
    batch = CARD_BATCH if kind == "cards" else TRANSLATE_BATCH
    total = {"lines": 0, "cards": 0}
    for start in range(0, len(lines), batch):
        chunk = lines[start:start + batch]
        # progress() 同时是取消检查点:长歌要能中途停掉
        progress(start / len(lines),
                 f"处理第 {start + 1}–{start + len(chunk)} 行…")
        if kind == "cards":
            written = _write_cards(path, llm.request_cards(chunk, cfg))
        else:
            written = _write_translations(path, llm.request_translations(chunk, cfg))
        total["lines"] += written["lines"]
        total["cards"] += written.get("cards", 0)
    progress(1.0, "完成")
    return {"song": name, "kind": kind, "sent": len(lines), **total}


def _start(payload: GenerateRequest, kind: str) -> dict:
    name = payload.song
    if not name:
        raise HTTPException(status_code=400, detail="缺少歌名")
    cfg = llm.merge_config(payload.base_url, payload.api_key,
                           payload.model, payload.effort)
    if not cfg["base_url"] or not cfg["model"]:
        raise HTTPException(status_code=400,
                            detail="请先在设置里填写 Base URL 和模型 ID")
    _song_path(name)
    jid = jobs.create("llm", "net")

    def work(progress):
        try:
            return _generate(name, kind, progress, cfg)
        except repo.SchemaTooNew as e:
            raise RuntimeError(
                f"这首歌由更新版本保存（schema {e.found}），请升级后再生成"
            ) from e

    jobs.run(jid, work)
    return {"job_id": jid}


@router.post("/api/llm/cards")
def api_llm_cards(payload: GenerateRequest):
    """为当前曲目生成词条卡片，收到回复后写入 song_data.json。"""
    return _start(payload, "cards")


@router.post("/api/llm/translate")
def api_llm_translate(payload: GenerateRequest):
    """为当前曲目生成中文翻译，收到回复后写入 song_data.json。"""
    return _start(payload, "translate")
