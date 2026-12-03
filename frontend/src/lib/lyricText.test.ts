import { describe, expect, it } from "vitest";
import { stripMarks } from "./lyricText";

describe("stripMarks", () => {
  it("keeps the base text and drops ASCII reading marks", () => {
    expect(stripMarks("この[一歩](いっぽ)が明日を染める")).toBe(
      "この一歩が明日を染める",
    );
  });

  it("accepts full-width brackets and parentheses", () => {
    expect(stripMarks("この【一歩】（いっぽ）が明日を染める")).toBe(
      "この一歩が明日を染める",
    );
  });

  it("leaves a bracket or parenthesis on its own as ordinary lyrics", () => {
    expect(stripMarks("この[一歩]が明日を染める")).toBe(
      "この[一歩]が明日を染める",
    );
    expect(stripMarks("この一歩(いっぽ)が明日を染める")).toBe(
      "この一歩(いっぽ)が明日を染める",
    );
  });

  it("drops the spacing typed after a mark", () => {
    expect(stripMarks("【投】(na) げ【捨】(su) てられた")).toBe("投げ捨てられた");
  });
});
