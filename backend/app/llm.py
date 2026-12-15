"""外部 LLM 接入（实验性功能）。

OpenAI 兼容的 `/chat/completions` 与 `/models`：Base URL 填到 `/v1` 一级
（OpenAI、DeepSeek、Moonshot、硅基流动、本地 Ollama / LM Studio 都是这个
形状）。歌词只发给用户自己配置的地址，不经过任何第三方中转。

写回数据集只走 `repo.update`，和舞台上的卡片/歌词编辑同一条路；API Key
存在 `settings.json` 里，诊断包会把它脱敏掉。
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx

from app import settings
from app.sources import resolve_proxy

MAX_CARDS = 4
TIMEOUT = 180.0
PROBE_TIMEOUT = 20.0

# 推理强度由用户自己填,原样发给上游:不同厂商的取值不一样(OpenAI 用
# low/medium/high,Anthropic 兼容端口的 thinking 用 budget_tokens,还有
# none/minimal/xhigh 之类),我们不替用户猜。两种主流写法都带上,上游不认识
# 的那一个会被忽略。
#
# 只有 Anthropic 那一路需要把强度换算成 token 预算;换算不了(自定义取值)
# 时就不发 `thinking`,免得带上一个对不上的数字。
_KNOWN_BUDGETS = {"minimal": 0, "none": 0, "low": 1024, "medium": 4096, "high": 8192}
_LOOPBACK = ("127.0.0.1", "localhost", "::1")


class LlmError(RuntimeError):
    """任何会显示给用户的上游失败。"""


def config() -> dict[str, Any]:
    """当前生效的接入配置。"""
    return {
        "base_url": str(settings.get("llm_base_url", "") or "").strip(),
        "api_key": str(settings.get("llm_api_key", "") or "").strip(),
        "model": str(settings.get("llm_model", "") or "").strip(),
        "effort": str(settings.get("llm_effort", "medium") or "medium"),
    }


def _endpoint(base_url: str, path: str) -> str:
    return base_url.rstrip("/") + "/" + path.lstrip("/")


def _headers(api_key: str) -> dict[str, str]:
    headers = {"content-type": "application/json"}
    if api_key:
        headers["authorization"] = f"Bearer {api_key}"
    return headers


def _proxy_for(url: str) -> str | None:
    """本机地址（Ollama / LM Studio）不能走代理，否则请求会被送出去再绕回来。"""
    if (urlsplit(url).hostname or "").lower() in _LOOPBACK:
        return None
    return resolve_proxy()


def _effort_fields(effort: str) -> dict[str, Any]:
    """把用户填的推理强度原样发给上游。"""
    effort = (effort or "").strip()
    if not effort:
        return {}
    fields: dict[str, Any] = {"reasoning_effort": effort}
    if effort in _KNOWN_BUDGETS:
        budget = _KNOWN_BUDGETS[effort]
        fields["thinking"] = ({"type": "enabled", "budget_tokens": budget}
                              if budget > 0 else {"type": "disabled"})
    return fields


def _brief(text: str, limit: int = 300) -> str:
    text = (text or "").strip().replace("\n", " ")
    return text[:limit] + ("…" if len(text) > limit else "")


def list_models(base_url: str = "", api_key: str = "") -> list[str]:
    """探测上游可用的模型 ID。留空则用已保存的配置。"""
    cfg = config()
    url = base_url.strip() or cfg["base_url"]
    key = api_key.strip() or cfg["api_key"]
    if not url:
        raise LlmError("请先填写 Base URL")
    try:
        with httpx.Client(proxy=_proxy_for(url), timeout=PROBE_TIMEOUT,
                          follow_redirects=True) as client:
            r = client.get(_endpoint(url, "models"), headers=_headers(key))
    except httpx.HTTPError as e:
        raise LlmError(f"请求失败：{e}") from e
    if r.status_code >= 400:
        raise LlmError(f"上游返回 {r.status_code}：{_brief(r.text)}")
    try:
        body = r.json()
    except ValueError as e:
        raise LlmError("上游没有返回 JSON，请确认 Base URL 是否指向 /v1") from e
    items = body.get("data") if isinstance(body, dict) else body
    if not isinstance(items, list):
        raise LlmError("上游返回的模型列表格式无法识别")
    out: list[str] = []
    for item in items:
        name = item.get("id") if isinstance(item, dict) else item
        if isinstance(name, str) and name and name not in out:
            out.append(name)
    return out


def chat(messages: list[dict], *, json_mode: bool = True,
         max_tokens: int = 4096, cfg: dict[str, Any] | None = None) -> str:
    """一次 chat/completions 调用，返回助手消息的文本。"""
    conf = cfg or config()
    if not conf["base_url"]:
        raise LlmError("请先填写 Base URL")
    if not conf["model"]:
        raise LlmError("请先填写模型 ID")
    body: dict[str, Any] = {
        "model": conf["model"],
        "messages": messages,
        "temperature": 0.2,
        "max_tokens": max_tokens,
        **_effort_fields(conf.get("effort", "medium")),
    }
    if json_mode:
        body["response_format"] = {"type": "json_object"}
    url = _endpoint(conf["base_url"], "chat/completions")
    try:
        with httpx.Client(proxy=_proxy_for(url), timeout=TIMEOUT,
                          follow_redirects=True) as client:
            r = client.post(url, headers=_headers(conf["api_key"]), json=body)
    except httpx.HTTPError as e:
        raise LlmError(f"请求失败：{e}") from e
    if r.status_code >= 400:
        raise LlmError(f"上游返回 {r.status_code}：{_brief(r.text)}")
    try:
        data = r.json()
    except ValueError as e:
        raise LlmError("上游没有返回 JSON") from e
    try:
        return data["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, TypeError) as e:
        raise LlmError("上游返回的响应里没有消息内容") from e


def merge_config(base_url: str = "", api_key: str = "",
                 model: str = "", effort: str = "") -> dict[str, Any]:
    """已保存的配置上叠加表单里刚填的值。

    设置页是乐观写入的，填完立刻点「测试连接」时 PATCH 可能还在路上；
    路由把表单值一起传进来，就不必依赖那一次保存是否已经落盘。
    """
    conf = config()
    for key, value in (("base_url", base_url), ("api_key", api_key),
                       ("model", model), ("effort", effort)):
        text = str(value or "").strip()
        if text:
            conf[key] = text
    return conf


def test_connection(cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """发一句最短的请求，确认 Base URL / Key / 模型三者都可用。"""
    conf = merge_config(**(cfg or {}))
    if not conf["base_url"]:
        raise LlmError("请先填写 Base URL")
    if not conf["model"]:
        raise LlmError("请先填写模型 ID")
    text = chat([{"role": "user", "content": "请只回复 OK"}],
                json_mode=False, max_tokens=64, cfg=conf)
    return {"ok": True, "model": conf["model"], "reply": text.strip()[:200]}


def parse_json(text: str) -> Any:
    """解析上游返回的 JSON。

    很多模型即使要求 JSON 也会包一层 ```json 代码块，或者在 JSON 前后带
    一句说明，所以先剥掉围栏，再退回到第一对花括号/方括号。
    """
    raw = (text or "").strip()
    fence = re.search(r"```(?:json)?\s*(.+?)```", raw, re.S)
    if fence:
        raw = fence.group(1).strip()
    try:
        return json.loads(raw)
    except ValueError:
        pass
    for opener, closer in (("{", "}"), ("[", "]")):
        start, end = raw.find(opener), raw.rfind(closer)
        if start >= 0 and end > start:
            try:
                return json.loads(raw[start:end + 1])
            except ValueError:
                continue
    raise LlmError("上游没有返回可解析的 JSON")


@dataclass
class Line:
    """一句歌词的输入表示：只带发给上游需要的字段。"""

    id: int
    text: str


_ANNO_RE = re.compile(r"[【[]([^】\]]+)[】\]]\s*[（(]([^（）()]*)[）)]")


def lyric_lines(data: dict) -> list[Line]:
    """当前显示的歌词行（跳过隐藏行和空行），按出现顺序。

    读音标注 `[汉字](よみ)` 只是注记，发给上游之前要剥掉。
    """
    out: list[Line] = []
    for seg in data.get("segments", []):
        if seg.get("hidden"):
            continue
        override = seg.get("lyric_override") or {}
        text = (override.get("text") if override.get("text") is not None
                else seg.get("text")) or ""
        text = _ANNO_RE.sub(r"\1", text).strip()
        if not text:
            continue
        out.append(Line(id=int(seg.get("id", len(out))), text=text))
    return out


CARD_SYSTEM = """你是日语歌词教学助手。用户会给你一首日文歌的歌词，每行一个 JSON 对象。
请为每一行挑选最值得学习的词条，做成词条卡片。

输出约束（必须严格遵守）：
- 只输出一个完整的 JSON 对象。不要 Markdown 代码块，不要解释、前言、后记或注释。
- 所有键和字符串都用英文双引号；不要尾随逗号；JSON 必须闭合。
- 每行最多 4 个词条，按学习价值排序；优先实词（名词、动词、形容词、副词），不要选助词、补助动词。
- 词条必须是该行歌词里连续出现的完整词或词组。不要把完整词拆成片断；如果同时选中一个词和它的子串，只保留完整词。
- 宁可少选词条，也不要在输出到一半时截断 JSON。

字段要求：
- text：歌词中实际出现的形式（歌中形）；kana：歌中形的平假名读音；romaji：歌中形的罗马音。
- lemma：词典原形（与 text 相同时填相同值）；lemma_kana：词典原形的平假名读音。
  当 lemma 与 text 不同时，必须分别写出两者的读音，不能把歌中形的读音抄到
  lemma_kana 上。例如：text=抱いていこう、kana=いだいていこう、
  lemma=抱く、lemma_kana=いだく。相同时 lemma_kana 可与 kana 相同。
- pos：词性（如 名词 / 动词 / 形容词 / 副词）；
  zh：简明中文释义；jlpt：N1–N5 或留空。

只按这个结构输出：
{"lines":[{"id":0,"cards":[{"text":"","lemma":"","kana":"","lemma_kana":"","romaji":"","pos":"","zh":"","jlpt":""}]}]}
每行都要出现在 lines 里；某行没有值得学的词就返回 "cards":[]。"""

TRANSLATE_SYSTEM = """你是日语歌词翻译。用户会给你一首日文歌的歌词，每行一个 JSON 对象。
请把每一行翻译成自然流畅的简体中文（歌词语气，不要逐词直译）。

输出约束（必须严格遵守）：
- 只输出一个完整的 JSON 对象。不要 Markdown 代码块，不要解释、前言、后记或注释。
- 所有键和字符串都用英文双引号；不要尾随逗号；JSON 必须闭合。
- 每行都要出现在结果里，并且只翻译对应的这一行；宁可翻译得短一些，也不要截断 JSON。

只按这个结构输出：
{"lines":[{"id":0,"zh":"中文翻译"}]}"""


def _line_payload(lines: list[Line]) -> str:
    return json.dumps([{"id": ln.id, "text": ln.text} for ln in lines],
                      ensure_ascii=False)


def _request_json(system: str, payload: str, *, max_tokens: int,
                  cfg: dict[str, Any] | None = None) -> Any:
    """请求并解析 JSON；格式错误时带着明确的修复要求重试一次。

    推理强度调低后，部分模型会省掉 JSON 结构或把回复截断。一次重试比直接
    把“没有可解析的 JSON”抛给用户更稳，也不会把上一段坏输出继续喂回去。
    """
    messages = [
        {"role": "system", "content": system},
        {"role": "user", "content": payload},
    ]
    first_error: LlmError | None = None
    for attempt in range(2):
        # 第一次按常规输出上限;只有真的解析失败才把上限翻倍重试。这样
        # 不认识更大 max_tokens 的旧接口不会在第一次就拒绝请求。
        limit = max_tokens if attempt == 0 else min(8192, max_tokens * 2)
        text = chat(messages, max_tokens=limit, cfg=cfg)
        try:
            return parse_json(text)
        except LlmError as e:
            first_error = e
            if attempt:
                break
            messages = messages + [{
                "role": "user",
                "content": (
                    "你上一次回复无法解析为 JSON。请只重新输出完整的 JSON 对象，"
                    "不要任何解释或代码块；如果内容较长，可以减少词条数量，"
                    "但必须保证 JSON 完整闭合。"
                ),
            }]
    raise LlmError(str(first_error) if first_error else "上游没有返回可解析的 JSON")


def request_cards(lines: list[Line], cfg: dict[str, Any] | None = None) -> list[dict]:
    """让上游为每行挑选词条，返回 `[{id, cards:[...]}]`。"""
    parsed = _request_json(
        CARD_SYSTEM, _line_payload(lines), max_tokens=4096, cfg=cfg)
    return _rows(parsed, "cards")


def request_translations(lines: list[Line],
                         cfg: dict[str, Any] | None = None) -> list[dict]:
    """让上游翻译每一行，返回 `[{id, zh}]`。"""
    parsed = _request_json(
        TRANSLATE_SYSTEM, _line_payload(lines), max_tokens=4096, cfg=cfg)
    return _rows(parsed, "zh")


def _rows(parsed: Any, field: str) -> list[dict]:
    rows = parsed.get("lines") if isinstance(parsed, dict) else parsed
    if not isinstance(rows, list):
        raise LlmError("上游返回的 JSON 里没有 lines 数组")
    out: list[dict] = []
    for row in rows:
        if not isinstance(row, dict) or "id" not in row:
            continue
        try:
            seg_id = int(row["id"])
        except (TypeError, ValueError):
            continue
        out.append({"id": seg_id, field: row.get(field)})
    return out
