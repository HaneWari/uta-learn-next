import { useEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * 翻译的按句走字。
 *
 * 译文没有逐字时间,所以按整句的起止时间均匀推进一条横向锋面。两层完全
 * 相同的文字叠在一起,上层按锋面裁切;描边色因此也能在走字前/后之间切换。
 */
export function TranslationText({
  text,
  start,
  end,
  active,
  enabled,
  audioRef,
  clockRef,
  offset = 0,
  lineOffset = 0,
  className = "",
}: {
  text: string;
  start: number;
  end: number;
  active: boolean;
  enabled: boolean;
  audioRef: RefObject<HTMLAudioElement | null>;
  clockRef: RefObject<number>;
  offset?: number;
  lineOffset?: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const on = enabled && active;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (!on) {
      el.style.setProperty("--tp-right", "100%");
      el.style.setProperty("--tp-left", "0.18em");
      return;
    }
    let raf = 0;
    const loop = () => {
      const audio = audioRef.current;
      const now =
        (audio && isFinite(audio.duration) && audio.duration > 0
          ? audio.currentTime - offset
          : clockRef.current ?? 0) - lineOffset;
      const span = Math.max(0.001, end - start);
      const p = Math.min(1, Math.max(0, (now - start) / span));
      el.style.setProperty("--tp-right", `${((1 - p) * 100).toFixed(2)}%`);
      el.style.setProperty("--tp-left", p > 0 ? "-0.18em" : "0.18em");
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [on, start, end, offset, lineOffset, audioRef, clockRef]);

  if (!text) return null;

  return (
    <span className={`trans-sweep${on ? " on" : ""}${className ? ` ${className}` : ""}`} ref={ref}>
      {/* before 是唯一对外可读的完整文本;after 只是同一句的着色副本 */}
      <span className="trans-before">{text}</span>
      <span className="trans-after" aria-hidden>
        {text}
      </span>
    </span>
  );
}
