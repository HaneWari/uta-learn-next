import { describe, expect, it } from "vitest";
import type { Segment, SongData, WordTiming } from "../../types";
import {
  buildShareDoc,
  effectiveExtras,
  normalizeState,
  scopeIds,
  selectedLines,
} from "./model";
import { defaultShareState } from "./model";

const word = (
  text: string,
  kana: string,
  romaji: string,
  start: number,
  end: number,
  extra: Partial<WordTiming> = {},
): WordTiming => ({
  text,
  kana,
  romaji,
  start,
  end,
  score: 1,
  content: true,
  chars: Array.from(text).map((ch, i) => ({
    ch,
    start: start + i * 0.1,
    end: start + (i + 1) * 0.1,
  })),
  ...extra,
});

const seg = (
  id: number,
  text: string,
  words: WordTiming[],
  extra: Partial<Segment> = {},
): Segment => ({
  id,
  start: id,
  end: id + 1,
  text,
  romaji: words.map((w) => w.romaji).join(" "),
  words,
  ...extra,
});

const data = (): SongData => ({
  meta: {
    title: "東京の夜",
    artist: "测试歌手",
    youtube_url: "https://www.youtube.com/watch?v=abc",
    language: "ja",
    duration_seconds: 125,
    generated_at: "",
    whisperx_model: "",
    align_model: "",
  },
  segments: [
    seg(0, "東京へ行く", [
      word("東京", "とうきょう", "toukyou", 0, 0.8, { jlpt: "N3", zh: "东京" }),
      word("へ", "へ", "he", 0.8, 1, {
        romaji_literal: "he",
        pos1: "助詞",
        content: false,
        zh: "往",
      }),
      word("行く", "いく", "iku", 1, 1.6, { jlpt: "N5", zh: "去" }),
    ], { translation_zh: "去东京" }),
    seg(1, "隠れた行", [word("隠れた", "かくれた", "kakureta", 2, 3)], {
      hidden: true,
    }),
    seg(2, "また明日", [
      word("また", "また", "mata", 3, 3.4, { content: false }),
      word("明日", "あした", "ashita", 3.4, 4.2, { jlpt: "N4", zh: "明天" }),
    ], { translation_zh: "明天见" }),
  ],
});

describe("buildShareDoc", () => {
  const doc = buildShareDoc(data(), { particle_reading: "pron", long_vowel: "ou" });

  it("skips hidden lines and keeps the visible ones in order", () => {
    expect(doc.lines.map((line) => line.id)).toEqual([0, 2]);
    expect(doc.lines[0].plain).toBe("東京へ行く");
    expect(doc.lines[0].translation).toBe("去东京");
  });

  it("turns word readings into ruby runs", () => {
    const ruby = doc.lines[0].runs.filter((run) => run.reading);
    expect(ruby.map((run) => `${run.text}/${run.reading}`)).toContain(
      "東京/とうきょう",
    );
    expect(doc.lines[0].runs.map((run) => run.text).join("")).toBe("東京へ行く");
  });

  it("uses the sung particle reading", () => {
    expect(doc.lines[0].romaji).toContain("e");
    expect(doc.lines[0].romaji).not.toContain("he");
  });

  it("collects vocabulary from the line", () => {
    expect(doc.lines[0].vocab.map((v) => v.text)).toContain("東京");
    expect(doc.lines[0].vocab.length).toBeLessThanOrEqual(3);
  });

  it("uses the LLM row instead of the replaced dictionary cards", () => {
    const words = [
      word("生き", "いき", "iki", 0, 0.5),
      word("る", "る", "ru", 0.5, 1),
    ];
    const line = seg(0, "生きる", words, {
      vocab_override: {
        hide: [0, 1],
        extra: [
          {
            text: "生きる",
            kana: "いきる",
            romaji: "ikiru",
            zh: "活着",
            jlpt: "N5",
            content: true,
            start: 0,
            end: 1,
            score: 0,
          },
        ],
        order: ["wx0"],
      },
    });
    const body = buildShareDoc(
      { ...data(), segments: [line] },
      { particle_reading: "pron", long_vowel: "ou" },
    );
    expect(body.lines[0].vocab.map((v) => v.text)).toEqual(["生きる"]);
  });

  it("shows the dictionary form and its own reading on a vocab tile", () => {
    const line = seg(0, "抱いていこう", [
      word("抱いていこう", "いだいていこう", "idaiteikou", 0, 1, {
        lemma: "抱く",
        lemma_kana: "だく",
        zh: "拥抱",
      }),
    ]);
    const body = buildShareDoc(
      { ...data(), segments: [line] },
      { particle_reading: "pron", long_vowel: "ou" },
    );
    expect(body.lines[0].vocab.map((v) => [v.text, v.kana])).toEqual([
      ["抱く", "だく"],
    ]);
  });

  it("reflects manual cards and ordering added on an LLM row", () => {
    const words = [
      word("生き", "いき", "iki", 0, 0.5),
      word("る", "る", "ru", 0.5, 1),
    ];
    const line = seg(0, "生きる", words, {
      vocab_override: {
        hide: [0, 1],
        extra: [
          {
            ...word("生きる", "いきる", "ikiru", 0, 1, { zh: "活着" }),
            llm: true,
          } as WordTiming,
          word("手動", "しゅどう", "shudou", 0, 1, { zh: "手动" }),
        ],
        order: ["wx1", "wx0"],
      },
    });
    const body = buildShareDoc(
      { ...data(), segments: [line] },
      { particle_reading: "pron", long_vowel: "ou" },
    );
    expect(body.lines[0].vocab.map((v) => v.text)).toEqual(["手動", "生きる"]);
  });

  it("carries song metadata for the QR default", () => {
    expect(doc.title).toBe("東京の夜");
    expect(doc.artist).toBe("测试歌手");
    expect(doc.youtubeUrl).toContain("youtube.com");
    expect(doc.duration).toBe(125);
  });
});

describe("scope and extras", () => {
  const doc = buildShareDoc(data(), { particle_reading: "pron", long_vowel: "ou" });

  it("selects the requested segment ids", () => {
    const state = { ...defaultShareState(), pick: [2] };
    expect(selectedLines(doc, state).map((line) => line.id)).toEqual([2]);
  });

  it("falls back to every line when the saved pick is empty", () => {
    const state = { ...defaultShareState(), pick: [] };
    expect(selectedLines(doc, state)).toHaveLength(2);
  });

  it("builds one / near / all scopes around an anchor", () => {
    expect(scopeIds(doc, "one", 0)).toEqual([0]);
    expect(scopeIds(doc, "near", 0)).toEqual([0, 2]);
    expect(scopeIds(doc, "all", 0)).toBeNull();
  });

  it("keeps QR available in every template and hides unsupported extras", () => {
    const extras = {
      ...defaultShareState().extras,
      qr: true,
      note: true,
      progress: true,
      vocab: true,
    };
    const immersive = effectiveExtras("immersive", extras);
    expect(immersive.qr).toBe(true);
    expect(immersive.note).toBe(true);
    expect(immersive.progress).toBe(true);
    expect(immersive.vocab).toBe(false);
    const compact = effectiveExtras("compact", extras);
    expect(compact.qr).toBe(true);
    expect(compact.vocab).toBe(true);
  });
});

describe("normalizeState", () => {
  it("clamps the scale and rejects unknown options", () => {
    const state = normalizeState({
      scale: 9,
      template: "nonexistent",
      style: "neon",
      extras: { cur: 12 },
    });
    expect(state.scale).toBe(1.4);
    expect(state.template).toBe("compact");
    expect(state.style).toBe("tonal");
    expect(state.extras.cur).toBe("0:00");
  });

  it("keeps valid pick and focus ids", () => {
    const state = normalizeState({ pick: [1, 1, 2, -1, 1.5], focus: [3] });
    expect(state.pick).toEqual([1, 2]);
    expect(state.focus).toEqual([3]);
  });

  it("defaults the progress bar to wave and keeps the note signature", () => {
    expect(normalizeState(null).extras.progressStyle).toBe("wave");
    const state = normalizeState({
      extras: { progressStyle: "line", noteSign: "小歌" },
    });
    expect(state.extras.progressStyle).toBe("line");
    expect(state.extras.noteSign).toBe("小歌");
  });

  it("splits the old single font into jp and zh choices", () => {
    expect(normalizeState(null).jpFont).toBe("klee");
    expect(normalizeState(null).zhFont).toBe("wenkai");
    const sans = normalizeState({ font: "sans" });
    expect(sans.jpFont).toBe("sans");
    expect(sans.zhFont).toBe("wenkai");
    const hand = normalizeState({ font: "hand" });
    expect(hand.jpFont).toBe("hand");
    expect(hand.zhFont).toBe("hand");
  });
});
