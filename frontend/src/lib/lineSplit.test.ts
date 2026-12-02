import { describe, expect, it } from "vitest";
import { splitKaraokeWords, splitKaraokeZh } from "./lineSplit";
import type { WordTiming } from "../types";

const word = (text: string, pos = "名词"): WordTiming => ({
  text,
  romaji: "",
  start: 0,
  end: 1,
  score: 1,
  pos,
});

describe("splitKaraokeWords", () => {
  it("keeps particles with the preceding word and never cuts a word", () => {
    const words = [
      word("君"),
      word("に", "助词·格助詞"),
      word("しか", "助词·副助詞"),
      word("できない", "动词"),
      word("コト"),
      word("が", "助词·格助詞"),
      word("ある", "动词"),
    ];
    const [first, second] = splitKaraokeWords(words, 8);
    expect(first.map((w) => w.text)).toEqual([
      "君",
      "に",
      "しか",
      "できない",
    ]);
    expect(second.map((w) => w.text)).toEqual(["コト", "が", "ある"]);
  });

  it("does not split a line that already fits", () => {
    const words = [word("短い"), word("句")];
    expect(splitKaraokeWords(words, 10)).toEqual([words]);
  });

  it("keeps a single overlong word intact", () => {
    const words = [word("とても長い単語")];
    expect(splitKaraokeWords(words, 2)).toEqual([words]);
  });

  it("does not split a latin line that only looks long by character count", () => {
    // 19 个字母按全角字宽约 10.6em,在 15em 的预算里应该整句保留;
    // 旧实现按 19 个字符计算,会把它误拆成上下两句。
    const words = ["good", "morning", "sunshine"].map((text) => word(text));
    expect(splitKaraokeWords(words, 15)).toEqual([words]);
  });
});

describe("splitKaraokeZh", () => {
  it("splits at Chinese word boundaries instead of the exact midpoint", () => {
    const text = "无论是谁都有想逃避放弃的时候";
    const parts = splitKaraokeZh(text);
    expect(parts).toHaveLength(2);
    expect(parts.join("")).toBe(text);
    expect(parts[0].endsWith("逃")).toBe(false);
    expect(parts[1][0]).not.toBe("避");
  });

  it("leaves a short translation alone", () => {
    expect(splitKaraokeZh("逃跑")).toEqual(["逃跑"]);
  });
});
