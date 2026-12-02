import type { Segment } from "../types";

/**
 * 卡拉OK字幕的整段淡入/淡出时间轴。
 *
 * 所有时间都与歌词时间同坐标系(调用方已减去歌曲级 offset);逐行
 * `line_offset` 在这里叠加到每句的起止上。返回的是“两个工位此刻该显示
 * 哪一句、透明度多少”,组件据此只更新内容和 CSS 变量,不做 React 每帧重绘。
 */
export const FADE_SECONDS = 0.3;
export const INTRO_CUE_SECONDS = 6.3;
export const INTERLUDE_SECONDS = 17;
export const HOLD_SECONDS = 3;

export interface SlotSpec {
  index: number;
  /** 长句拆成上下半句时的半句序号;整句为 null */
  part: 0 | 1 | null;
  /** 是否走完整扫字层(已唱/正在唱),否则是静态预告 */
  active: boolean;
  opacity: number;
}

export interface FadePlan {
  a: SlotSpec | null;
  b: SlotSpec | null;
  /** 整屏字幕的可见度(片头/间奏/片尾),与每工位透明度相乘 */
  global: number;
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const startAt = (s: Segment) => s.start + (s.line_offset ?? 0);
const endAt = (s: Segment) => s.end + (s.line_offset ?? 0);

function slot(
  index: number,
  part: 0 | 1 | null,
  active: boolean,
  opacity = 1,
): SlotSpec {
  return { index, part, active, opacity };
}

const withOpacity = (s: SlotSpec | null, opacity: number): SlotSpec | null =>
  s ? { ...s, opacity } : null;

/**
 * 长间奏会把字幕切成新的“段”。间奏后的第一句重新落在上栏 A,而不是
 * 延续全曲的奇偶位;否则前一句在上栏时,间奏后第一句会跑到下栏。
 */
function epochStartAt(segments: Segment[], index: number): number {
  let origin = 0;
  for (let i = 0; i < index && i < segments.length - 1; i += 1) {
    if (startAt(segments[i + 1]) - endAt(segments[i]) >= INTERLUDE_SECONDS) {
      origin = i + 1;
    }
  }
  return origin;
}

const localSlot = (index: number, origin: number) =>
  ((index - origin) % 2 + 2) % 2;

/** 常规两工位:本段第 1 句在上栏 A,第 2 句在下栏 B,依次交替。 */
function pairAt(
  segments: Segment[],
  index: number,
  isSplit: (i: number) => boolean,
  origin = epochStartAt(segments, index),
): { a: SlotSpec | null; b: SlotSpec | null } {
  const seg = segments[index];
  if (!seg) return { a: null, b: null };
  if (isSplit(index)) {
    return { a: slot(index, 0, true), b: slot(index, 1, true) };
  }
  const next = index + 1 < segments.length ? index + 1 : null;
  const parity = localSlot(index, origin);
  let a: number | null = parity === 0 ? index : next;
  let b: number | null = parity === 1 ? index : next;
  /*
   * 最后一句唱响时,另一栏保留倒数第二句,让上下两栏在片尾一起淡出。
   * 否则上一句会在自己结束的那一刻直接消失,片尾只剩孤零零一句。
   */
  const tailPrev =
    index === segments.length - 1 && index > 0 ? index - 1 : null;
  if (tailPrev !== null) {
    if (a === null) a = tailPrev;
    else if (b === null) b = tailPrev;
  }
  // 预告一句超长歌词时只放半句:整句放进去会横向溢出。选哪一半跟着
  // 工位走 —— 上栏预告第一半、下栏预告第二半,起唱时这一半留在原处,
  // 不会出现“下栏的歌词突然跳到上栏”。
  const content = (
    i: number | null,
    key: "a" | "b",
  ): SlotSpec | null => {
    if (i === null) return null;
    if (i === index) return slot(i, null, true);
    if (i === tailPrev) {
      return slot(i, isSplit(i) ? (key === "a" ? 0 : 1) : null, true);
    }
    return slot(i, isSplit(i) ? (key === "a" ? 0 : 1) : null, false);
  };
  return { a: content(a, "a"), b: content(b, "b") };
}

/** 间奏冻结时强制显示“上两句”,不显示间奏后的歌词。 */
function frozenPair(
  segments: Segment[],
  index: number,
  isSplit: (i: number) => boolean,
  origin = epochStartAt(segments, index),
): { a: SlotSpec | null; b: SlotSpec | null } {
  if (isSplit(index)) return pairAt(segments, index, isSplit, origin);
  // 上一句被拆成上下半句时,两个工位都被它占用。它唱完后不能把整句
  // 塞回一个工位(会横向溢出),也不能让另一工位预告间奏后的歌词;
  // 保留各工位原来的半句,只把该属于当前句的工位换成当前句。
  if (index > 0 && isSplit(index - 1)) {
    const prev = index - 1;
    return localSlot(index, origin) === 0
      ? { a: slot(index, null, true), b: slot(prev, 1, true) }
      : { a: slot(prev, 0, true), b: slot(index, null, true) };
  }
  if (index === origin) {
    return { a: slot(index, null, true), b: null };
  }
  const prev = index - 1;
  const prevParity = localSlot(prev, origin);
  const a = prevParity === 0 ? prev : index;
  const b = prevParity === 1 ? prev : index;
  return { a: slot(a, null, true), b: slot(b, null, true) };
}

/**
 * 当前句的选择规则:唱完当前句就滚到下一句,但不能被下一句的起点
 * 抢跑。英文歌词的时间轴里经常出现相邻两行轻微重叠,如果一看到
 * 下一行的 start 就切过去,拆句的双工位会先跳一次,等上一行真正
 * 结束时又交叉淡化一次,视觉上就是同一句淡入两遍、上下栏互换。
 */
function displayIndexAt(segments: Segment[], t: number): number {
  if (!segments.length) return 0;
  if (t < startAt(segments[0])) return 0;
  let index = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const start = startAt(segments[i]);
    if (t >= start) index = i;
    // 先唱完的那一句仍然占着画面时,后面已经开始的句子不能抢当前位。
    if (t >= start && t < endAt(segments[i])) return i;
  }
  return Math.min(index + 1, segments.length - 1);
}

export function karaokeFadePlan(
  segments: Segment[],
  t: number,
  isSplit: (index: number) => boolean,
): FadePlan {
  const n = segments.length;
  if (!n) return { a: null, b: null, global: 0 };

  const firstStart = startAt(segments[0]);
  const lastEnd = endAt(segments[n - 1]);

  // 1) 长间奏:冻结间奏前的两个工位,等 3 秒淡出,再提前 6.3 秒淡入后两句。
  for (let i = 0; i < n - 1; i += 1) {
    if (startAt(segments[i + 1]) - endAt(segments[i]) < INTERLUDE_SECONDS) {
      continue;
    }
    const freezeStart =
      i > 0
        ? endAt(segments[i - 1])
        : firstStart >= INTRO_CUE_SECONDS
          ? firstStart - INTRO_CUE_SECONDS
          : 0;
    const postStart = startAt(segments[i + 1]) - INTRO_CUE_SECONDS;
    if (t < freezeStart || t >= postStart + FADE_SECONDS) continue;

    if (t < postStart) {
      const pair = frozenPair(segments, i, isSplit);
      let global = 1;
      if (i === 0 && firstStart >= INTRO_CUE_SECONDS && t < firstStart) {
        global = clamp01(
          (t - (firstStart - INTRO_CUE_SECONDS)) / FADE_SECONDS,
        );
      } else if (t > endAt(segments[i]) + HOLD_SECONDS) {
        global = clamp01(
          1 -
            (t - (endAt(segments[i]) + HOLD_SECONDS)) / FADE_SECONDS,
        );
      }
      return { ...pair, global };
    }

    return {
      ...pairAt(segments, i + 1, isSplit),
      global: clamp01((t - postStart) / FADE_SECONDS),
    };
  }

  // 2) 片头淡入 / 片尾淡出。
  let global = 1;
  if (firstStart >= INTRO_CUE_SECONDS && t < firstStart) {
    global = clamp01((t - (firstStart - INTRO_CUE_SECONDS)) / FADE_SECONDS);
  }
  if (t > lastEnd + HOLD_SECONDS) {
    global = clamp01(1 - (t - (lastEnd + HOLD_SECONDS)) / FADE_SECONDS);
  }

  // 3) 正常段落:每句唱完后,该工位先淡出,再淡入同位置的下下句。
  const index = displayIndexAt(segments, t);

  // 超长句会同时占用两个工位,前后两句的工位映射会整体换位。这里把
  // “前一对 → 这一对”当成一次双工位交叉淡化,避免拆句边界硬切。
  if (index > 0 && (isSplit(index) || isSplit(index - 1))) {
    const at = endAt(segments[index - 1]);
    if (t >= at && t < at + FADE_SECONDS * 2) {
      const before = pairAt(segments, index - 1, isSplit);
      const after = pairAt(segments, index, isSplit);
      // 拆句换位时,有一栏可能只是从“预告”变成“起唱”,歌词本身没变。
      // 这一栏必须保持常亮,否则同一句会在 0.6 秒里淡出再淡入一遍。
      const same = (x: SlotSpec | null, y: SlotSpec | null) =>
        !!x && !!y && x.index === y.index && x.part === y.part;
      const next: { a: SlotSpec | null; b: SlotSpec | null } = {
        a: null,
        b: null,
      };
      if (t < at + FADE_SECONDS) {
        const opacity = 1 - (t - at) / FADE_SECONDS;
        next.a = same(before.a, after.a)
          ? before.a
          : withOpacity(before.a, opacity);
        next.b = same(before.b, after.b)
          ? before.b
          : withOpacity(before.b, opacity);
        return { ...next, global };
      }
      const opacity = (t - at - FADE_SECONDS) / FADE_SECONDS;
      next.a = same(before.a, after.a)
        ? after.a
        : withOpacity(after.a, opacity);
      next.b = same(before.b, after.b)
        ? after.b
        : withOpacity(after.b, opacity);
      return { ...next, global };
    }
  }

  const plan = pairAt(segments, index, isSplit);
  if (!isSplit(index)) {
    for (const key of ["a", "b"] as const) {
      const current = plan[key];
      if (!current || current.index < 2) continue;
      const prev = current.index - 2;
      // 拆句边界的工位换位由上面的双工位交叉淡化处理。
      if (isSplit(prev)) continue;
      const at = endAt(segments[prev]);
      if (t < at || t >= at + FADE_SECONDS * 2) continue;
      if (t < at + FADE_SECONDS) {
        plan[key] = slot(prev, null, true, 1 - (t - at) / FADE_SECONDS);
      } else {
        plan[key] = {
          ...current,
          opacity: (t - at - FADE_SECONDS) / FADE_SECONDS,
        };
      }
    }
  }
  return { ...plan, global };
}
