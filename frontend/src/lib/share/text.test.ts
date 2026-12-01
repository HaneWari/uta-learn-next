import { describe, expect, it } from "vitest";
import {
  NO_START_CHARS,
  atomsFromRuns,
  atomsFromText,
  plainOfAtoms,
  wrapAtoms,
} from "./text";
import type { Atom } from "./text";

const perChar = (atom: Atom) => Array.from(atom.text).length * 10;

describe("atoms", () => {
  it("keeps a Latin word together but splits CJK per character", () => {
    const atoms = atomsFromText("hello 東京");
    expect(atoms.map((a) => a.text)).toEqual(["hello", " ", "東", "京"]);
  });

  it("keeps a ruby group indivisible", () => {
    const atoms = atomsFromRuns([{ text: "東京", reading: "とうきょう" }]);
    expect(atoms).toHaveLength(1);
    expect(atoms[0].reading).toBe("とうきょう");
  });

  it("treats a hard newline as its own atom", () => {
    const atoms = atomsFromText("あ\nい");
    expect(atoms.some((a) => a.break)).toBe(true);
  });
});

describe("wrapAtoms", () => {
  it("never starts a line with closing punctuation", () => {
    const lines = wrapAtoms(perChar, atomsFromText("あいうえお、"), 20);
    for (const line of lines) {
      expect(NO_START_CHARS.has(line[0].text)).toBe(false);
    }
    expect(lines.map(plainOfAtoms).join("")).toBe("あいうえお、");
  });

  it("breaks at a late space and drops the space", () => {
    const lines = wrapAtoms(perChar, atomsFromText("hello world"), 60);
    expect(lines.map(plainOfAtoms)).toEqual(["hello", "world"]);
  });

  it("keeps a ruby atom whole even when it is wider than the line", () => {
    const atoms = atomsFromRuns([{ text: "東京", reading: "とうきょう" }]);
    const lines = wrapAtoms(perChar, atoms, 12);
    expect(lines).toHaveLength(1);
    expect(plainOfAtoms(lines[0])).toBe("東京");
  });

  it("honours hard newlines", () => {
    const lines = wrapAtoms(perChar, atomsFromText("あ\nい"), 100);
    expect(lines.map(plainOfAtoms)).toEqual(["あ", "い"]);
  });

  it("does not emit empty lines for blank paragraphs", () => {
    const lines = wrapAtoms(perChar, atomsFromText("あ\n\nい"), 100);
    expect(lines.map(plainOfAtoms)).toEqual(["あ", "い"]);
  });
});
