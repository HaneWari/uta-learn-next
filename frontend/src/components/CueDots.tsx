import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import { CUE_DOTS, cueDotProgress } from "../lib/cue";

/**
 * 起唱提示的 3 个实心圆点。
 *
 * 挂在下一句开头,按固定 6 秒均匀走完(每点 2 秒)。当前句会自己读音频
 * 时钟;下一句的预告是静态的,不跑 rAF。
 */
export function CueBox({
  windowStart,
  active = false,
  withRomaji = false,
  audioRef,
  clockRef,
  offset = 0,
  lineOffset = 0,
}: {
  /** 起唱点前 6 秒(与歌词时间同坐标系) */
  windowStart: number;
  active?: boolean;
  /** 当前句的罗马音开关打开时,圆点也要为它留出同样的底部空间 */
  withRomaji?: boolean;
  audioRef?: RefObject<HTMLAudioElement | null>;
  clockRef?: RefObject<number>;
  offset?: number;
  lineOffset?: number;
}) {
  const dots = useRef<(HTMLSpanElement | null)[]>([]);

  useEffect(() => {
    if (!active || !audioRef || !clockRef) return;
    let raf = 0;
    const loop = () => {
      const audio = audioRef.current;
      const now =
        (audio ? audio.currentTime - offset : clockRef.current ?? 0) - lineOffset;
      for (let i = 0; i < CUE_DOTS; i += 1) {
        const el = dots.current[i];
        if (!el) continue;
        const p = cueDotProgress(now, windowStart, i);
        el.style.setProperty("--p", p.toFixed(3));
        el.dataset.state = p >= 1 ? "sung" : p > 0 ? "active" : "upcoming";
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [active, windowStart, audioRef, clockRef, offset, lineOffset]);

  return (
    <span className="wordbox cue-box" aria-hidden>
      <span className="surface cue-surface">
        <span className="ruby-group">
          <span className="furi blank" />
          <span className="ruby-chars cue-chars">
            {Array.from({ length: CUE_DOTS }, (_, i) => (
              <span
                key={i}
                className="cue-dot"
                ref={(el) => {
                  dots.current[i] = el;
                }}
              />
            ))}
          </span>
        </span>
      </span>
      {withRomaji && <span className="romaji cue-spacer">&nbsp;</span>}
    </span>
  );
}
