import { describe, expect, it } from "vitest";
import { CUE_SECONDS, cueDotProgress, cueWindowStart } from "./cue";
import type { Segment } from "../types";

const seg = (start: number, end: number, over: Partial<Segment> = {}) =>
  ({ id: start, start, end, ...over }) as Segment;

describe("cueWindowStart", () => {
  it("opens six seconds before a line that follows a long gap", () => {
    const segments = [seg(0, 10), seg(16, 20)];
    expect(cueWindowStart(segments, 1)).toBe(16 - CUE_SECONDS);
  });

  it("ignores a gap shorter than six seconds", () => {
    const segments = [seg(0, 10), seg(15.9, 20)];
    expect(cueWindowStart(segments, 1)).toBeNull();
  });

  it("has no cue before the first line", () => {
    expect(cueWindowStart([seg(0, 10)], 0)).toBeNull();
  });

  it("opens a cue before the first line when the intro is long enough", () => {
    expect(cueWindowStart([seg(8, 20)], 0, true)).toBe(8 - CUE_SECONDS);
    expect(cueWindowStart([seg(8, 20)], 0, true)).toBe(2);
    // 前奏不到 6.3 秒时,首句字幕本来就不会提前淡入,也就不需要圆点
    expect(cueWindowStart([seg(6.2, 20)], 0, true)).toBeNull();
  });

  it("keeps the first-line cue in raw coordinates when the line is nudged", () => {
    const segments = [seg(10, 20, { line_offset: 1.5 })];
    expect(cueWindowStart(segments, 0, true)).toBe(10 - CUE_SECONDS);
    // 前奏被负偏移压到 6.3 秒以下时不再显示起唱提示
    expect(
      cueWindowStart([seg(6.2, 20, { line_offset: -0.5 })], 0, true),
    ).toBeNull();
  });

  it("measures the gap with the per-line offset applied", () => {
    // 上一句显示上延后 2 秒 => 实际只空了 4 秒
    const segments = [seg(0, 10, { line_offset: 2 }), seg(16, 20)];
    expect(cueWindowStart(segments, 1)).toBeNull();
  });
});

describe("cueDotProgress", () => {
  const windowStart = 10;

  it("fills one dot every two seconds", () => {
    expect(cueDotProgress(10, windowStart, 0)).toBe(0);
    expect(cueDotProgress(11, windowStart, 0)).toBe(0.5);
    expect(cueDotProgress(12, windowStart, 0)).toBe(1);
    expect(cueDotProgress(12, windowStart, 1)).toBe(0);
    expect(cueDotProgress(13, windowStart, 1)).toBe(0.5);
    expect(cueDotProgress(16, windowStart, 2)).toBe(1);
  });

  it("stays full after the line starts", () => {
    expect(cueDotProgress(30, windowStart, 2)).toBe(1);
  });
});
