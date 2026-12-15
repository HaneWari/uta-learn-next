import type { Segment } from "../types";
import { INTRO_CUE_SECONDS } from "./karaokeFade";

/**
 * 起唱提示:上句结束到下句起唱之间空出至少 6 秒时,在下句开头放 3 个
 * 实心圆点,并按固定 6 秒(每点 2 秒)走完高亮。
 *
 * 圆点是装饰层,不参与分词;这里只负责“该不该出现”和“走到第几秒”。
 */
export const CUE_SECONDS = 6;
export const CUE_DOTS = 3;

/**
 * 返回圆点窗口的起点(与歌词时间同一坐标系),没有提示时返回 null。
 *
 * 间隙按“实际显示时间”计算:逐行微调会把整句加在 `line_offset` 上,
 * 只比较原始 start/end 会让有微调的句子误判。
 */
export function cueWindowStart(
  segments: Segment[],
  index: number,
  /** 首句前没有上一句,前奏够长时同样给起唱提示 */
  allowIntro = false,
): number | null {
  const seg = segments[index];
  const prev = segments[index - 1];
  if (!seg) return null;
  if (!prev) {
    if (!allowIntro) return null;
    const start = seg.start + (seg.line_offset ?? 0);
    // 前奏刚好 6.3 秒时,字幕在起唱前 6.3 秒淡入,圆点从 6 秒处开始走。
    // 消费方会从当前时间减去 line_offset,所以这里返回不含逐行偏移的
    // 原始时间坐标,否则首句微调会让圆点起点被叠加两次。
    return start >= INTRO_CUE_SECONDS ? seg.start - CUE_SECONDS : null;
  }
  const gap =
    seg.start +
    (seg.line_offset ?? 0) -
    (prev.end + (prev.line_offset ?? 0));
  return gap >= CUE_SECONDS ? seg.start - CUE_SECONDS : null;
}

/** 第 `dot` 个圆点在 `now` 时刻的填充进度(0-1)。 */
export function cueDotProgress(
  now: number,
  windowStart: number,
  dot: number,
): number {
  const span = CUE_SECONDS / CUE_DOTS;
  const from = windowStart + dot * span;
  return Math.min(1, Math.max(0, (now - from) / span));
}
