import { describe, expect, it } from "vitest";
import type { WordTiming } from "../types";
import { cardHead, wordToEdit } from "./cardEdit";

function word(overrides: Partial<WordTiming>): WordTiming {
  return {
    text: "",
    romaji: "",
    start: 0,
    end: 0,
    score: 0,
    ...overrides,
  };
}

describe("cardHead", () => {
  it("uses the lemma reading, not the inflected surface reading", () => {
    const w = word({
      text: "抱いていこう",
      lemma: "抱く",
      kana: "いだいていこう",
      lemma_kana: "いだく",
    });
    expect(cardHead(w)).toEqual({
      head: "抱く",
      kana: "いだく",
      isLemma: true,
    });
  });

  it("never falls back to the surface reading when lemma_kana is missing", () => {
    const w = word({
      text: "抱いていこう",
      lemma: "抱く",
      kana: "いだいていこう",
    });
    expect(cardHead(w)).toEqual({
      head: "抱く",
      kana: undefined,
      isLemma: true,
    });
  });

  it("keeps the surface reading for a dictionary-form word", () => {
    expect(cardHead(word({ text: "夢", kana: "ゆめ" }))).toEqual({
      head: "夢",
      kana: "ゆめ",
      isLemma: false,
    });
  });
});

describe("wordToEdit", () => {
  it("shows the lemma reading in the editor for an inflected card", () => {
    const edit = wordToEdit(word({
      text: "抱いていこう",
      lemma: "抱く",
      kana: "いだいていこう",
      lemma_kana: "いだく",
      romaji: "idaiteikou",
    }));
    expect(edit.text).toBe("抱く");
    expect(edit.kana).toBe("いだく");
    expect(edit.used).toBe("抱いていこう");
  });
});
