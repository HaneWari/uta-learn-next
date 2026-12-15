/**
 * 分享卡片的状态、默认值,以及 `song_data.json` 到渲染器的桥接。
 * 桥接集中在这里,canvas 代码就永远不直接读原始数据集字段,也不会在
 * 覆盖字段上和舞台各读一套。
 */

import type { AppSettings, Segment, SongData } from "../../types";
import { rubyGroups } from "../../furigana";
import { cardHead, visibleWordCards } from "../cards";
import { JP_FONT_ORDER, ZH_FONT_ORDER } from "../fonts";
import { shownRomaji, shownText, shownZh } from "../lyricText";
import { effectiveWords } from "../words";
import { FALLBACK_SEED } from "./color";
import type {
  ShareBlur,
  ShareCardState,
  ShareDark,
  ShareDoc,
  ShareExtras,
  ShareLine,
  ShareLineGap,
  ShareProgressStyle,
  ShareRatio,
  ShareRun,
  ShareStyle,
  ShareTemplate,
  ShareVocab,
} from "./types";

export interface TemplateInfo {
  label: string;
  hint: string;
  ratios: ShareRatio[];
  defaultRatio: ShareRatio;
  photo: boolean;
  blur: boolean;
  crop: boolean;
  progress: boolean;
  qr: boolean;
  note: boolean;
  vocab: boolean;
}

export const TEMPLATE_INFO: Record<ShareTemplate, TemplateInfo> = {
  compact: {
    label: "紧凑",
    hint: "小封面顶栏 + 大字号歌词,长歌词也不挤",
    ratios: ["auto", "1:1", "4:5", "3:4", "9:16"],
    defaultRatio: "auto",
    photo: false,
    blur: false,
    crop: false,
    progress: true,
    qr: true,
    note: true,
    vocab: true,
  },
  classic: {
    label: "经典",
    hint: "封面做头图,文字顺着封面边缘自然溶入",
    ratios: ["auto", "1:1", "4:5", "3:4", "9:16"],
    defaultRatio: "auto",
    photo: false,
    blur: false,
    crop: false,
    progress: true,
    qr: true,
    note: true,
    vocab: true,
  },
  immersive: {
    label: "沉浸",
    hint: "整张封面轻模糊做背景,歌词压在画面下缘",
    ratios: ["1:1", "4:5", "3:4", "9:16"],
    defaultRatio: "9:16",
    photo: true,
    blur: true,
    crop: false,
    progress: true,
    qr: true,
    note: true,
    vocab: false,
  },
  depth: {
    label: "景深",
    hint: "上清下柔,取景位置可调",
    ratios: ["1:1", "4:5", "3:4", "9:16"],
    defaultRatio: "9:16",
    photo: true,
    blur: true,
    crop: true,
    progress: true,
    qr: true,
    note: true,
    vocab: false,
  },
  quiet: {
    label: "留白",
    hint: "纸张质感、竖排歌名,给短句留出呼吸",
    ratios: ["auto", "1:1", "4:5", "3:4", "9:16"],
    defaultRatio: "auto",
    photo: false,
    blur: false,
    crop: false,
    progress: true,
    qr: true,
    note: true,
    vocab: true,
  },
  stage: {
    label: "舞台",
    hint: "点歌机气质的深色卡,重点句发光",
    ratios: ["auto", "1:1", "4:5", "3:4", "9:16"],
    defaultRatio: "9:16",
    photo: false,
    blur: false,
    crop: false,
    progress: true,
    qr: true,
    note: true,
    vocab: false,
  },
};

export const TEMPLATE_ORDER: ShareTemplate[] = [
  "quiet",
  "compact",
  "classic",
  "immersive",
  "depth",
  "stage",
];

export const STYLE_ORDER: ShareStyle[] = [
  "content",
  "tonal",
  "vibrant",
  "mono",
  "paper",
];

export const STYLE_LABEL: Record<ShareStyle, string> = {
  content: "忠实",
  tonal: "柔和",
  vibrant: "鲜明",
  mono: "单色",
  paper: "纸感",
};

export const RATIO_LABEL: Record<ShareRatio, string> = {
  auto: "长图",
  "1:1": "1:1",
  "4:5": "4:5",
  "3:4": "3:4",
  "9:16": "9:16",
};

export const RATIO_HEIGHT: Record<Exclude<ShareRatio, "auto">, number> = {
  "1:1": 540,
  "4:5": 675,
  "3:4": 720,
  "9:16": 960,
};

export function ratioFor(template: ShareTemplate, ratio: ShareRatio): ShareRatio {
  const info = TEMPLATE_INFO[template];
  return info.ratios.includes(ratio) ? ratio : info.defaultRatio;
}

export function defaultShareState(): ShareCardState {
  return {
    template: "compact",
    ratio: "auto",
    style: "tonal",
    dark: "auto",
    jpFont: "klee",
    zhFont: "wenkai",
    align: "left",
    scale: 1,
    lineGap: "normal",
    blur: "mid",
    cropX: null,
    seed: FALLBACK_SEED,
    showTrans: true,
    showRomaji: false,
    showRuby: true,
    showTitle: true,
    showArtist: true,
    watermark: true,
    pick: null,
    focus: [],
    extras: {
      date: false,
      dateText: "",
      note: false,
      noteText: "",
      noteSign: "",
      progress: false,
      progressStyle: "wave",
      cur: "0:00",
      dur: "0:00",
      qr: false,
      link: "",
      source: "",
      vocab: false,
    },
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const pickEnum = <T extends string>(
  v: unknown,
  allowed: readonly T[],
  fallback: T,
): T => (typeof v === "string" && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);

const clamp = (n: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, n));

const ids = (v: unknown): number[] =>
  Array.isArray(v)
    ? [...new Set(v.filter((n): n is number => Number.isInteger(n) && n > 0))]
    : [];

export function normalizeState(raw: unknown): ShareCardState {
  const base = defaultShareState();
  if (!isRecord(raw)) return base;
  const ex = isRecord(raw.extras) ? raw.extras : {};
  const legacyFont = pickEnum(
    raw.font,
    ["klee", "hand", "round", "serif", "sans"] as const,
    "klee",
  );
  const legacyZh =
    legacyFont === "klee" || legacyFont === "sans" ? "wenkai" : legacyFont;
  return {
    ...base,
    template: pickEnum(raw.template, TEMPLATE_ORDER, base.template),
    ratio: pickEnum(
      raw.ratio,
      ["auto", "1:1", "4:5", "3:4", "9:16"] as const,
      base.ratio,
    ),
    style: pickEnum(raw.style, STYLE_ORDER, base.style),
    dark: pickEnum(raw.dark, ["auto", "light", "dark"] as const, base.dark),
    jpFont: pickEnum(raw.jpFont, JP_FONT_ORDER, legacyFont),
    zhFont: pickEnum(
      raw.zhFont,
      ZH_FONT_ORDER,
      legacyZh,
    ),
    align: pickEnum(raw.align, ["left", "center"] as const, base.align),
    scale:
      typeof raw.scale === "number" && Number.isFinite(raw.scale)
        ? clamp(raw.scale, 0.7, 1.4)
        : base.scale,
    lineGap: pickEnum(
      raw.lineGap,
      ["tight", "normal", "loose"] as const,
      base.lineGap,
    ),
    blur: pickEnum(raw.blur, ["light", "mid", "heavy"] as const, base.blur),
    cropX:
      typeof raw.cropX === "number" && Number.isFinite(raw.cropX)
        ? clamp(raw.cropX, 0, 1)
        : null,
    seed:
      typeof raw.seed === "string" && /^#[0-9a-f]{6}$/i.test(raw.seed)
        ? raw.seed.toUpperCase()
        : base.seed,
    showTrans: typeof raw.showTrans === "boolean" ? raw.showTrans : base.showTrans,
    showRomaji:
      typeof raw.showRomaji === "boolean" ? raw.showRomaji : base.showRomaji,
    showRuby: typeof raw.showRuby === "boolean" ? raw.showRuby : base.showRuby,
    showTitle:
      typeof raw.showTitle === "boolean" ? raw.showTitle : base.showTitle,
    showArtist:
      typeof raw.showArtist === "boolean" ? raw.showArtist : base.showArtist,
    watermark:
      typeof raw.watermark === "boolean" ? raw.watermark : base.watermark,
    pick: raw.pick === null ? null : ids(raw.pick),
    focus: ids(raw.focus),
    extras: {
      date: typeof ex.date === "boolean" ? ex.date : base.extras.date,
      dateText:
        typeof ex.dateText === "string" ? ex.dateText : base.extras.dateText,
      note: typeof ex.note === "boolean" ? ex.note : base.extras.note,
      noteText:
        typeof ex.noteText === "string" ? ex.noteText : base.extras.noteText,
      noteSign:
        typeof ex.noteSign === "string" ? ex.noteSign : base.extras.noteSign,
      progress:
        typeof ex.progress === "boolean" ? ex.progress : base.extras.progress,
      progressStyle: pickEnum(
        ex.progressStyle,
        ["wave", "line"] as const,
        base.extras.progressStyle,
      ),
      cur: typeof ex.cur === "string" ? ex.cur : base.extras.cur,
      dur: typeof ex.dur === "string" ? ex.dur : base.extras.dur,
      qr: typeof ex.qr === "boolean" ? ex.qr : base.extras.qr,
      link: typeof ex.link === "string" ? ex.link : base.extras.link,
      source: typeof ex.source === "string" ? ex.source : base.extras.source,
      vocab: typeof ex.vocab === "boolean" ? ex.vocab : base.extras.vocab,
    },
  };
}

export function todayText(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}.${p(now.getMonth() + 1)}.${p(now.getDate())}`;
}

export function clockText(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function mergeRuns(runs: ShareRun[]): ShareRun[] {
  const out: ShareRun[] = [];
  for (const run of runs) {
    if (!run.text) continue;
    const last = out[out.length - 1];
    if (!run.reading && last && !last.reading) last.text += run.text;
    else out.push({ ...run });
  }
  return out;
}

function runsFor(seg: Segment, showRuby: boolean): ShareRun[] {
  const text = shownText(seg);
  if (!text) return [];
  const words = effectiveWords(seg);
  if (!showRuby || !words.length) return [{ text }];

  const runs: ShareRun[] = [];
  let cursor = 0;
  for (const word of words) {
    const surface = word.text ?? "";
    if (!surface) continue;
    const at = text.indexOf(surface, cursor);
    if (at < 0) continue;
    if (at > cursor) runs.push({ text: text.slice(cursor, at) });
    for (const group of rubyGroups(word)) {
      const chars = group.chars.map((c) => c.ch).join("");
      if (group.reading) runs.push({ text: chars, reading: group.reading });
      else runs.push({ text: chars });
    }
    cursor = at + surface.length;
  }
  if (cursor < text.length) runs.push({ text: text.slice(cursor) });
  const merged = mergeRuns(runs);
  return merged.length ? merged : [{ text }];
}

function vocabOf(seg: Segment, jlptMax = 0): ShareVocab[] {
  const out: ShareVocab[] = [];
  const seen = new Set<string>();
  // 分享卡读的是舞台上真正显示的那一行卡:LLM 生成后整行以它为准,
  // 不能再从旧分词里挑,否则会把 LLM 替换掉的词又画回来。
  for (const card of visibleWordCards(seg, 4, jlptMax)) {
    const word = card.w;
    // 与舞台卡片一致:有原形时显示原形和原形读音,而不是歌中形
    const { head, kana } = cardHead(word);
    const zh = (word.zh ?? "").trim();
    const text = head.trim();
    if (!zh || !text || seen.has(text)) continue;
    seen.add(text);
    out.push({
      text,
      kana: kana?.trim() || undefined,
      zh,
      jlpt: word.jlpt?.trim() || undefined,
    });
    if (out.length >= 3) break;
  }
  return out;
}

/** 卡片需要的全部内容,每次数据集变化时解析一次。 */
export function buildShareDoc(
  data: SongData,
  settings: Pick<AppSettings, "particle_reading" | "long_vowel"> &
    Partial<Pick<AppSettings, "jlpt_max">>,
): ShareDoc {
  const lines: ShareLine[] = [];
  data.segments.forEach((seg) => {
    if (seg.hidden) return;
    const plain = shownText(seg).trim();
    if (!plain) return;
    lines.push({
      id: seg.id,
      index: lines.length,
      plain,
      runs: runsFor(seg, true),
      translation: shownZh(seg)?.trim() || undefined,
      romaji: shownRomaji(seg, settings).trim() || undefined,
      vocab: vocabOf(seg, settings.jlpt_max ?? 0),
    });
  });
  return {
    title: (data.meta.title ?? "").trim(),
    artist: (data.meta.artist ?? "").trim(),
    lines,
    youtubeUrl: (data.meta.youtube_url ?? "").trim(),
    duration: data.meta.duration_seconds ?? 0,
  };
}

export function selectedLines(doc: ShareDoc, state: ShareCardState): ShareLine[] {
  if (state.pick === null || state.pick.length === 0) return doc.lines;
  const wanted = new Set(state.pick);
  const out = doc.lines.filter((line) => wanted.has(line.id));
  return out.length ? out : doc.lines;
}

export function focusedIds(doc: ShareDoc, state: ShareCardState): Set<number> {
  const selected = new Set(selectedLines(doc, state).map((line) => line.id));
  return new Set(state.focus.filter((id) => selected.has(id)));
}

export function anchorId(doc: ShareDoc, preferred?: number | null): number | null {
  if (preferred != null && doc.lines.some((line) => line.id === preferred)) {
    return preferred;
  }
  return doc.lines[0]?.id ?? null;
}

/** 编辑器里的快捷范围:仅这一句 / 当前及后两句 / 全曲。 */
export type ShareScope = "one" | "near" | "all";

export function scopeIds(
  doc: ShareDoc,
  scope: ShareScope,
  anchor: number | null,
): number[] | null {
  if (scope === "all" || anchor === null) return null;
  const at = doc.lines.findIndex((line) => line.id === anchor);
  if (at < 0) return null;
  if (scope === "one") return [doc.lines[at].id];
  return doc.lines.slice(at, at + 3).map((line) => line.id);
}

/** 只保留模板真正支持的附加项,避免隐藏的开关影响输出。 */
export function effectiveExtras(
  template: ShareTemplate,
  extras: ShareExtras,
): ShareExtras {
  const info = TEMPLATE_INFO[template];
  return {
    ...extras,
    progress: extras.progress && info.progress,
    qr: extras.qr && info.qr,
    note: extras.note && info.note,
    vocab: extras.vocab && info.vocab,
  };
}

export const LINE_GAP_MULT: Record<ShareLineGap, number> = {
  tight: 0.84,
  normal: 1,
  loose: 1.24,
};

export const BLUR_LABEL: Record<ShareBlur, string> = {
  light: "轻",
  mid: "中",
  heavy: "重",
};

export const DARK_LABEL: Record<ShareDark, string> = {
  auto: "自动",
  light: "浅色",
  dark: "深色",
};

export const PROGRESS_STYLE_LABEL: Record<ShareProgressStyle, string> = {
  wave: "波浪",
  line: "直线",
};
