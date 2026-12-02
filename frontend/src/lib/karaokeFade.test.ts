import { describe, expect, it } from "vitest";
import { karaokeFadePlan } from "./karaokeFade";
import type { Segment } from "../types";

const seg = (start: number, end: number): Segment =>
  ({ id: start, start, end }) as Segment;
const noSplit = () => false;

describe("karaokeFadePlan", () => {
  it("fades the whole subtitle in 6.3s before the first line", () => {
    const segments = [seg(10, 12), seg(12, 14)];
    expect(karaokeFadePlan(segments, 3, noSplit).global).toBe(0);
    expect(karaokeFadePlan(segments, 3.85, noSplit).global).toBeCloseTo(0.5);
    expect(karaokeFadePlan(segments, 4.1, noSplit).global).toBe(1);
  });

  it("fades the whole subtitle out 3s after the last line", () => {
    const segments = [seg(0, 10)];
    expect(karaokeFadePlan(segments, 12.9, noSplit).global).toBe(1);
    expect(karaokeFadePlan(segments, 13.15, noSplit).global).toBeCloseTo(0.5);
    expect(karaokeFadePlan(segments, 13.4, noSplit).global).toBe(0);
  });

  it("keeps the penultimate line on screen with the last one", () => {
    // 4 句:最后一句唱响时,另一栏应保留第 3 句,两栏一起被片尾淡出
    const segments = [seg(0, 2), seg(2, 4), seg(4, 6), seg(6, 8)];
    const during = karaokeFadePlan(segments, 7, noSplit);
    expect([during.a?.index, during.b?.index].sort()).toEqual([2, 3]);
    expect(during.a?.opacity ?? 1).toBe(1);
    expect(during.b?.opacity ?? 1).toBe(1);

    const fading = karaokeFadePlan(segments, 10.5, noSplit);
    expect(fading.global).toBe(1);
    const off = karaokeFadePlan(segments, 11.15, noSplit);
    expect(off.global).toBeCloseTo(0.5);
    expect([off.a?.index, off.b?.index].sort()).toEqual([2, 3]);
  });

  it("fades the previous line out then the next same-slot line in", () => {
    const segments = [seg(0, 2), seg(2, 4), seg(4, 6), seg(6, 8)];
    const out = karaokeFadePlan(segments, 4.15, noSplit);
    expect(out.a?.index).toBe(2);
    expect(out.a?.opacity).toBe(1);
    expect(out.b?.index).toBe(1);
    expect(out.b?.opacity).toBeCloseTo(0.5);

    const mid = karaokeFadePlan(segments, 4.45, noSplit);
    expect(mid.b?.index).toBe(3);
    expect(mid.b?.opacity).toBeCloseTo(0.5);

    expect(karaokeFadePlan(segments, 4.8, noSplit).b?.opacity).toBe(1);
  });

  it("freezes the two pre-interlude lines and never shows the next two", () => {
    // 第 3 句(下栏)后空 22 秒
    const segments = [
      seg(0, 2),
      seg(2, 4),
      seg(4, 6),
      seg(6, 8),
      seg(30, 32),
      seg(32, 34),
    ];
    const held = karaokeFadePlan(segments, 20, noSplit);
    expect(held.global).toBe(0);
    expect(held.a?.index).toBe(2);
    expect(held.b?.index).toBe(3);
    expect([held.a?.index, held.b?.index]).not.toContain(4);
    expect([held.a?.index, held.b?.index]).not.toContain(5);
  });

  it("keeps the pre-interlude line visible for 3s then fades it out", () => {
    const segments = [
      seg(0, 2),
      seg(2, 4),
      seg(4, 6),
      seg(6, 8),
      seg(30, 32),
      seg(32, 34),
    ];
    expect(karaokeFadePlan(segments, 8.5, noSplit).global).toBe(1);
    expect(karaokeFadePlan(segments, 11.15, noSplit).global).toBeCloseTo(0.5);
    expect(karaokeFadePlan(segments, 11.4, noSplit).global).toBe(0);
  });

  it("handles a pre-interlude line that sits in the top slot", () => {
    // 第 4 句(上栏)后空 20 秒
    const segments = [
      seg(0, 2),
      seg(2, 4),
      seg(4, 6),
      seg(6, 8),
      seg(8, 10),
      seg(30, 32),
      seg(32, 34),
    ];
    const held = karaokeFadePlan(segments, 20, noSplit);
    expect(held.a?.index).toBe(4);
    expect(held.b?.index).toBe(3);
    expect([held.a?.index, held.b?.index]).not.toContain(5);
  });

  it("fades in both post-interlude lines 6.3s before the next start", () => {
    const segments = [
      seg(0, 2),
      seg(2, 4),
      seg(4, 6),
      seg(6, 8),
      seg(30, 32),
      seg(32, 34),
    ];
    const start = 30 - 6.3;
    expect(karaokeFadePlan(segments, start, noSplit).global).toBe(0);
    const mid = karaokeFadePlan(segments, start + 0.15, noSplit);
    expect(mid.global).toBeCloseTo(0.5);
    expect(mid.a?.index).toBe(4);
    expect(mid.b?.index).toBe(5);
    expect(karaokeFadePlan(segments, start + 0.3, noSplit).global).toBe(1);
  });

  it("restarts the top slot after an interlude instead of keeping parity", () => {
    // 前一句在第 3 句(上栏),间奏后的第 4 句是奇数索引;
    // 它必须重新出现在上栏,而不是延续全曲奇偶位落到下栏。
    const segments = [
      seg(0, 2),
      seg(2, 4),
      seg(4, 6),
      seg(30, 32),
      seg(32, 34),
    ];
    const start = 30 - 6.3;
    const mid = karaokeFadePlan(segments, start + 0.15, noSplit);
    expect(mid.a?.index).toBe(3);
    expect(mid.b?.index).toBe(4);
  });

  it("keeps a split pre-interlude line in its two halves", () => {
    const segments = [
      seg(0, 2),
      seg(2, 4),
      seg(4, 6),
      seg(6, 8),
      seg(30, 32),
      seg(32, 34),
    ];
    const plan = karaokeFadePlan(segments, 20, (i) => i === 3);
    expect(plan.a).toMatchObject({ index: 3, part: 0, active: true });
    expect(plan.b).toMatchObject({ index: 3, part: 1, active: true });
  });

  it("keeps the other slot's half when the split line is one before the interlude", () => {
    // 第 3 句被拆成上下半句,第 4 句(下栏)唱完后进入长间奏:
    // 上栏不能把拆开的整句塞回来,也不能出现间奏后的第 5 句。
    const segments = [
      seg(0, 2),
      seg(2, 4),
      seg(4, 6),
      seg(6, 8),
      seg(30, 32),
      seg(32, 34),
    ];
    const plan = karaokeFadePlan(segments, 20, (i) => i === 2);
    expect(plan.a).toMatchObject({ index: 2, part: 0, active: true });
    expect(plan.b).toMatchObject({ index: 3, part: null, active: true });
    expect([plan.a?.index, plan.b?.index]).not.toContain(4);
  });

  it("previews the half of a split line that matches its slot", () => {
    const segments = [seg(0, 2), seg(2, 4), seg(4, 6)];
    const plan = karaokeFadePlan(segments, 0.5, (i) => i === 1);
    expect(plan.a).toMatchObject({ index: 0, part: null, active: true });
    // 第 1 句在下栏预告时放第二半,起唱后仍然留在下栏。
    expect(plan.b).toMatchObject({ index: 1, part: 1, active: false });
  });

  it("keeps the current line until it ends when the next line overlaps", () => {
    // 英文歌词里相邻行的时间轴经常轻微重叠:不能因为下一行 start 已到
    // 就提前把拆句搬到画面位,否则到上一行结束时还会再淡入一次。
    const segments = [seg(0, 2), seg(1.8, 4), seg(4, 6)];
    const split = (i: number) => i === 1;

    const during = karaokeFadePlan(segments, 1.9, split);
    expect(during.a).toMatchObject({ index: 0, part: null, active: true });
    expect(during.b).toMatchObject({ index: 1, part: 1, active: false });

    const out = karaokeFadePlan(segments, 2.15, split);
    expect(out.a?.index).toBe(0);
    expect(out.a?.opacity).toBeCloseTo(0.5);
    expect(out.b).toMatchObject({ index: 1, part: 1 });
    // 下栏的预告半句在起唱后仍在下栏,不应该跟着淡出。
    expect(out.b?.opacity).toBe(1);
  });

  it("cross-fades both slots when a split line takes over", () => {
    const segments = [seg(0, 2), seg(2, 4), seg(4, 6)];
    const split = (i: number) => i === 1;
    const out = karaokeFadePlan(segments, 2.15, split);
    expect(out.a?.index).toBe(0);
    expect(out.a?.opacity).toBeCloseTo(0.5);
    expect(out.b).toMatchObject({ index: 1, part: 1 });
    expect(out.b?.opacity).toBe(1);

    const mid = karaokeFadePlan(segments, 2.45, split);
    expect(mid.a).toMatchObject({ index: 1, part: 0 });
    expect(mid.a?.opacity).toBeCloseTo(0.5);
    expect(mid.b).toMatchObject({ index: 1, part: 1 });
    expect(mid.b?.opacity).toBe(1);
    expect(karaokeFadePlan(segments, 2.8, split).a?.opacity).toBe(1);
  });

  it("cross-fades both slots when the split line hands over", () => {
    const segments = [seg(0, 2), seg(2, 4), seg(4, 6), seg(6, 8)];
    const split = (i: number) => i === 1;
    const out = karaokeFadePlan(segments, 4.15, split);
    expect(out.a).toMatchObject({ index: 1, part: 0 });
    expect(out.a?.opacity).toBeCloseTo(0.5);
    expect(out.b).toMatchObject({ index: 1, part: 1 });
    expect(out.b?.opacity).toBeCloseTo(0.5);

    const mid = karaokeFadePlan(segments, 4.45, split);
    expect(mid.a?.index).toBe(2);
    expect(mid.a?.opacity).toBeCloseTo(0.5);
    expect(mid.b?.index).toBe(3);
    expect(mid.b?.opacity).toBeCloseTo(0.5);
    expect(karaokeFadePlan(segments, 4.8, split).a?.opacity).toBe(1);
  });
});
