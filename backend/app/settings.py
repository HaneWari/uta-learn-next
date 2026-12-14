"""User settings: one `settings.json` next to the data.

Settings are read on every use rather than cached at import time. The old
proxy probe cached its answer for the life of the process, so switching a
proxy on (or installing Clash) required restarting the app — and a machine
that started with a dead proxy stayed broken forever.

Unknown keys are preserved: a newer build may have written settings an older
build does not know about, and a downgrade must not silently delete them.
"""
from __future__ import annotations

import json
import os
import threading
from pathlib import Path
from typing import Any

from app.paths import DATA_DIR

SETTINGS_FILE = DATA_DIR / "settings.json"
_LOCK = threading.Lock()

DEFAULTS: dict[str, Any] = {
    # 常规
    "update_check": True,
    "telemetry": True,
    "confirm_close": False,
    # 显示
    "particle_reading": "pron",      # pron | literal
    "long_vowel": "ou",              # ou | macron | oo
    "theme": "light",                # system | light | dark
    "reduce_motion": False,
    "ui_font": "m",                  # s | m | l : 界面字号
    "page_zoom": 1.10,               # 0.8 - 1.5 : 整页缩放
    "play_style": "default",         # default | karaoke : 播放页样式
    # 自定义背景的压暗 / 模糊强度,0 - 100。默认样式保留纸面年代感,
    # 卡拉OK样式默认原样显示;两套值分开存,切换样式不会互相覆盖。
    "bg_dim": 56,
    "bg_blur": 50,
    "karaoke_bg_dim": 0,
    "karaoke_bg_blur": 0,
    # 字幕字体:默认样式和卡拉OK样式各存一组,日文歌词与中文翻译分开。
    # 界面文字固定走霞鹜文楷,日文 UI 固定走 Klee One。
    "default_jp_font": "round",      # klee | hand | round | serif | sans
    "default_zh_font": "wenkai",     # wenkai | hand | round | serif | sans
    "karaoke_jp_font": "hand",       # klee | hand | round | serif | sans
    "karaoke_zh_font": "wenkai",     # wenkai | hand | round | serif | sans
    # 字号以 px 计,全曲固定;超长句由布局折行或分句
    "default_lyric_size": 78,
    "default_furigana_size": 36,
    "default_romaji_size": 24,
    "default_translation_size": 36,
    "default_ruby_highlight": False,        # 注音/罗马音跟随走字高亮
    "default_translation_highlight": False, # 翻译按句时间走字
    "default_glow": False,                  # 走字后的外发光
    "karaoke_lyric_size": 80,
    "karaoke_furigana_size": 36,
    "karaoke_romaji_size": 24,
    "karaoke_translation_size": 38,
    "karaoke_translation_highlight": True,
    "karaoke_translation_stroke_width": 8,
    "karaoke_top_lyric_y": 80,
    "karaoke_top_lyric_x": 60,
    "karaoke_bottom_lyric_y": 30,
    "karaoke_bottom_lyric_x": 60,
    "karaoke_top_zh_y": -15,
    "karaoke_top_zh_x": 0,
    "karaoke_bottom_zh_y": -15,
    "karaoke_bottom_zh_x": 0,
    "karaoke_color": "coral",        # red | coral | blue | green : 卡拉OK字幕主色
    "karaoke_custom_colors": False,  # 用下面的两只颜色替代主题预设
    "karaoke_before_color": "#FFFFFF",
    "karaoke_after_color": "#FF2020",
    "karaoke_before_stroke_color": "#000000",
    "karaoke_after_stroke_color": "#FFFFFF",
    "karaoke_stroke_width": 14,      # 1080p 基准的描边宽度
    "karaoke_shadow": False,         # 字幕文字与描边的投影
    "karaoke_glow": False,           # 走字后的外发光
    "karaoke_scanline_enabled": True,
    "karaoke_scanline_color": "#FFFFFF",
    "karaoke_scanline_width": 16,    # 1080p 基准的高光带宽
    # 旧版的卡拉OK字体字段;只用于把老设置迁移到新的两组字体设置
    "karaoke_font": "rounded",       # mincho | rounded
    "karaoke_ruby_effects": False,   # 注音/罗马音是否跟随走字特效
    "karaoke_ruby_stroke_width": 8,
    "default_layers": {
        "furigana": True,
        "romaji": False,
        "translation": True,
        "next_line": True,
        "cards": True,
    },
    # 新版默认隐藏罗马音;旧设置文件没有这个版本号时迁移一次。
    "layers_version": 2,
    # 歌词
    "jlpt_max": 0,                   # 0 = 不过滤
    # 网络
    "proxy_mode": "auto",            # auto | system | manual | off
    "proxy_url": "",
    # 导出
    "export_preset": "landscape",    # landscape | portrait | 4k
    "export_pages": 5,
    # 实验性:自定义 API 接入(外部 LLM)。Key 只存在本机,诊断包会脱敏。
    "llm_base_url": "",
    "llm_api_key": "",
    "llm_model": "",
    "llm_effort": "medium",          # 用户自填,原样发给上游
    # 匿名统计
    "install_id": "",
    "telemetry_last_day": "",
}


def _read() -> dict:
    try:
        raw = json.loads(SETTINGS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return raw if isinstance(raw, dict) else {}


def load() -> dict:
    """Defaults overlaid with whatever the user saved (unknown keys kept)."""
    merged = dict(DEFAULTS)
    saved = _read()
    for key, value in saved.items():
        if key == "default_layers" and isinstance(value, dict):
            merged[key] = {**DEFAULTS["default_layers"], **value}
        else:
            merged[key] = value
    if "layers_version" not in saved:
        layers = merged.get("default_layers")
        if isinstance(layers, dict):
            merged["default_layers"] = {**layers, "romaji": False}
        merged["layers_version"] = 2
    # 旧版的“黑体”与“圆体”在多数机器上落到同一只日文字体,产品里合并成圆体
    if merged.get("karaoke_font") == "gothic":
        merged["karaoke_font"] = "rounded"
    old_jp = saved.get("stage_jp_font")
    if old_jp is None:
        old_font = saved.get("karaoke_font")
        if old_font == "mincho":
            old_jp = "serif"
        elif old_font in ("rounded", "gothic"):
            old_jp = "round"
    if "default_jp_font" not in saved and old_jp:
        merged["default_jp_font"] = old_jp
    if "karaoke_jp_font" not in saved and old_jp:
        merged["karaoke_jp_font"] = old_jp
    old_zh = saved.get("stage_zh_font")
    if "default_zh_font" not in saved and old_zh:
        merged["default_zh_font"] = old_zh
    if "karaoke_zh_font" not in saved and old_zh:
        merged["karaoke_zh_font"] = old_zh
    return merged


def get(key: str, fallback: Any = None) -> Any:
    return load().get(key, DEFAULTS.get(key, fallback))


def save(patch: dict) -> dict:
    """Merge `patch` into the stored settings and return the result."""
    with _LOCK:
        current = _read()
        if current.get("layers_version") != 2:
            layers = current.get("default_layers")
            if isinstance(layers, dict):
                current["default_layers"] = {**layers, "romaji": False}
            current["layers_version"] = 2
        for key, value in patch.items():
            if key == "default_layers" and isinstance(value, dict):
                layers = current.get("default_layers")
                current["default_layers"] = {
                    **(layers if isinstance(layers, dict) else {}),
                    **value,
                }
            else:
                current[key] = value
        SETTINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = SETTINGS_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(current, ensure_ascii=False, indent=2),
                       encoding="utf-8")
        os.replace(tmp, SETTINGS_FILE)
    return load()


def reset() -> dict:
    SETTINGS_FILE.unlink(missing_ok=True)
    return load()


def data_dir() -> Path:
    return DATA_DIR
