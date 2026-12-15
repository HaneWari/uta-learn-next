import { useEffect, useRef, useState } from "react";
import { SPEEDS } from "../hooks/usePlayback";
import type { RefObject } from "react";

interface PlayerProps {
  audioRef: RefObject<HTMLAudioElement | null>;
  audioSrc: string;
  hasAudio?: boolean;
  /** 导出页(`?render=1`):不挂音频元素,进度条读导出器给的虚拟时钟 */
  render?: boolean;
  clockRef?: RefObject<number>;
  /** 导出页里进度条的分母:音频时长(虚拟时钟走的是歌词时间轴) */
  totalDuration?: number;
  /** 导出页把虚拟歌词时钟换算回音频时间,进度条仍显示实际播放位置 */
  timeOffset?: number;
  /** current speed, owned by the stage so `[` / `]` can change it too */
  rate?: number;
  onRate?: (value: number) => void;
  /** single-line loop is on */
  looping?: boolean;
  onToggleLoop?: () => void;
  /** 跟读 mode is on */
  shadow?: boolean;
  onToggleShadow?: () => void;
  /** dragged AB loop range, if any */
  abLoop?: { start: number; end: number } | null;
  onAbLoop?: (range: { start: number; end: number } | null) => void;
}

function fmt(t: number) {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function Player({
  audioRef,
  audioSrc,
  hasAudio = true,
  render = false,
  clockRef,
  totalDuration,
  timeOffset = 0,
  rate: controlledRate,
  onRate,
  looping = false,
  onToggleLoop,
  shadow = false,
  onToggleShadow,
  abLoop = null,
  onAbLoop,
}: PlayerProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const [paused, setPaused] = useState(true);
  const [localRate, setLocalRate] = useState(1);
  const rate = controlledRate ?? localRate;
  const [speedOpen, setSpeedOpen] = useState(false);

  /* Pointer drag on the progress bar:
     - a plain drag scrubs in real time (live audio seek + time bubble);
     - Shift + drag still defines an AB loop range;
     - pointer capture keeps the gesture alive after the pointer leaves the
       bar, so the user can drag anywhere on the page until they let go. */
  const dragMode = useRef<"seek" | "ab" | null>(null);
  const dragStart = useRef<number | null>(null);
  const abDragging = useRef(false);
  const pointerId = useRef<number | null>(null);
  const scrubbing = useRef(false);
  const previewRef = useRef<{ start: number; end: number } | null>(null);
  const [scrub, setScrub] = useState<{ pct: number; time: number } | null>(null);
  const [preview, setPreview] = useState<{ start: number; end: number } | null>(null);
  // 指针停在已设置的播放区间里时,提示可以右键撤销
  const [abHover, setAbHover] = useState<{ pct: number } | null>(null);
  const abRange = abLoop ?? preview;

  // the duration lives in state as well as the element: reading it during
  // render would touch a ref, which the hooks lint rejects (and React may
  // render before the media element has metadata anyway)
  const [duration, setDuration] = useState(0);
  const total = render ? (totalDuration ?? 0) : duration;
  const ratio = (t: number) =>
    total ? Math.min(100, Math.max(0, (t / total) * 100)) : 0;

  const timeAt = (clientX: number, el: HTMLElement) => {
    const d = duration;
    const r = el.getBoundingClientRect();
    const pct = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    return pct * d;
  };

  const paint = (t: number) => {
    const pct = ratio(t);
    if (barRef.current) barRef.current.style.width = `${pct}%`;
    if (knobRef.current) knobRef.current.style.left = `${pct}%`;
    if (timeRef.current) timeRef.current.textContent = `${fmt(t)} / ${fmt(total)}`;
  };

  const seekTo = (t: number) => {
    const a = audioRef.current;
    if (!a) return;
    a.currentTime = Math.max(0, Math.min(duration || a.duration || 0, t));
  };

  const beginDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const a = audioRef.current;
    if (!a || !duration) return;
    // 右键不参与拖动:以前右键也会走 beginDrag,看起来像“右键跳转”
    if (e.button !== 0) return;
    const el = e.currentTarget;
    // capture is what keeps pointermove/pointerup coming after the pointer
    // leaves the bar; without it the drag died at the edge
    el.setPointerCapture?.(e.pointerId);
    pointerId.current = e.pointerId;
    setAbHover(null);
    const t = timeAt(e.clientX, el);
    if (e.shiftKey) {
      dragMode.current = "ab";
      dragStart.current = t;
      abDragging.current = false;
      return;
    }
    dragMode.current = "seek";
    scrubbing.current = true;
    setScrub({ pct: ratio(t), time: t });
    paint(t);
    seekTo(t);
    e.preventDefault();
  };

  const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragMode.current) return;
    const el = e.currentTarget;
    const t = timeAt(e.clientX, el);
    if (dragMode.current === "seek") {
      setScrub({ pct: ratio(t), time: t });
      paint(t);
      seekTo(t);
      return;
    }
    if (dragStart.current === null) return;
    if (Math.abs(t - dragStart.current) < 0.4) return;
    abDragging.current = true;
    const next = {
      start: Math.min(dragStart.current, t),
      end: Math.max(dragStart.current, t),
    };
    previewRef.current = next;
    setPreview(next);
  };

  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragMode.current) return;
    const el = e.currentTarget;
    if (pointerId.current !== null) {
      try {
        el.releasePointerCapture(pointerId.current);
      } catch {
        // capture was already lost (window blur, element unmount)
      }
      pointerId.current = null;
    }
    if (dragMode.current === "ab") {
      const moved = abDragging.current;
      const range = previewRef.current;
      dragStart.current = null;
      abDragging.current = false;
      previewRef.current = null;
      if (moved && range) onAbLoop?.(range);
      setPreview(null);
    } else {
      scrubbing.current = false;
      setScrub(null);
    }
    dragMode.current = null;
  };

  /* 悬停在已设置的区间内时给出撤销提示;右键落在区间内直接撤销。 */
  const hoverRange = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragMode.current) {
      moveDrag(e);
      return;
    }
    if (!abLoop) {
      setAbHover((prev) => (prev ? null : prev));
      return;
    }
    const t = timeAt(e.clientX, e.currentTarget);
    const inside = t >= abLoop.start && t <= abLoop.end;
    const pct = ratio(t);
    setAbHover((prev) => {
      if (!inside) return prev ? null : prev;
      if (prev && Math.abs(prev.pct - pct) < 0.4) return prev;
      return { pct };
    });
  };

  const rangeContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    // 进度条上不弹系统菜单;区间内右键撤销播放区间
    e.preventDefault();
    if (!abLoop) return;
    const t = timeAt(e.clientX, e.currentTarget);
    if (t < abLoop.start || t > abLoop.end) return;
    setAbHover(null);
    onAbLoop?.(null);
  };

  // the controlled value can change from a shortcut, so mirror it onto the
  // element rather than relying on the click handler alone
  useEffect(() => {
    const a = audioRef.current;
    if (a) a.playbackRate = rate;
  }, [audioRef, rate]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      if (render) {
        // 导出页不挂音频:读导出器逐帧给的虚拟时钟,否则进度条永远停在 0
        const d = totalDuration ?? 0;
        const t = (clockRef?.current ?? 0) + timeOffset;
        const pct = d ? Math.min(100, Math.max(0, (t / d) * 100)) : 0;
        if (barRef.current) barRef.current.style.width = `${pct}%`;
        if (knobRef.current) knobRef.current.style.left = `${pct}%`;
        if (timeRef.current) {
          timeRef.current.textContent = `${fmt(t)} / ${fmt(d)}`;
        }
      } else {
        const a = audioRef.current;
        if (a && !scrubbing.current) {
          const d = a.duration || 0;
          const pct = d ? Math.min(100, (a.currentTime / d) * 100) : 0;
          if (barRef.current) barRef.current.style.width = `${pct}%`;
          if (knobRef.current) knobRef.current.style.left = `${pct}%`;
          if (timeRef.current) {
            timeRef.current.textContent = `${fmt(a.currentTime)} / ${fmt(d)}`;
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [audioRef, render, totalDuration, clockRef, timeOffset]);

  const changeRate = (r: number) => {
    setLocalRate(r);
    onRate?.(r);
  };

  const toggle = () => {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) a.play();
    else a.pause();
  };

  return (
    <>
      {/* 导出页不挂音频:它只会停在 0 秒,舞台各处会把“当前时间”读成 0 */}
      {hasAudio && !render && (
        <audio
          ref={audioRef}
          src={audioSrc}
          preload="auto"
          onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
          onPlay={() => setPaused(false)}
          onPause={() => setPaused(true)}
        />
      )}

      <div className="dock">
        {hasAudio ? (
          <>
            <div className="dock-row">
              <button className="playbtn" onClick={toggle} aria-label="play/pause">
                <span className={`glyph ${paused ? "play" : "pause"}`} />
              </button>
              <span className="hint">
                ← → 上/下一句 · Shift + ← → 后退/前进 3 秒 · Shift +
                左键拖动 设置播放区间
              </span>
              <button
                className={`modetoggle${looping ? " on" : ""}`}
                onClick={onToggleLoop}
                aria-pressed={looping}
                title="单句循环 (R)"
              >
                单句循环
              </button>
              <button
                className={`modetoggle${shadow ? " on" : ""}`}
                onClick={onToggleShadow}
                aria-pressed={shadow}
                title="跟读模式 (F)"
              >
                跟读
              </button>
              <div className={`speeds${speedOpen ? " open" : ""}`}>
                <button
                  className="speed-toggle"
                  onClick={() => setSpeedOpen((v) => !v)}
                  aria-expanded={speedOpen}
                  aria-label="播放速度"
                  title="播放速度"
                >
                  {rate}×
                </button>
                <div className="speed-list" role="group" aria-label="播放速度选项">
                  {SPEEDS.map((r) => (
                    <button
                      key={r}
                      className={`speed${rate === r ? " on" : ""}`}
                      onClick={() => {
                        changeRate(r);
                        setSpeedOpen(false);
                      }}
                      title={`${r} 倍速`}
                    >
                      {r}×
                    </button>
                  ))}
                </div>
              </div>
              <span className="time" ref={timeRef}>
                0:00 / 0:00
              </span>
            </div>
            {/* drag across the bar to loop that range (AB 循环). A plain click
                still seeks, so the two gestures do not fight. */}
            <div
              className={`progress${scrub ? " scrubbing" : ""}`}
              onPointerDown={beginDrag}
              onPointerMove={hoverRange}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              onPointerLeave={() => setAbHover(null)}
              onContextMenu={rangeContextMenu}
              onLostPointerCapture={(e) => {
                if (dragMode.current) endDrag(e);
              }}
            >
              <div className="track" />
              {abRange && (
                <div
                  className="ab-band"
                  style={{
                    left: `${ratio(abRange.start)}%`,
                    width: `${Math.max(0.4, ratio(abRange.end) - ratio(abRange.start))}%`,
                  }}
                />
              )}
              <div className="fill" ref={barRef} />
              <div className="knob" ref={knobRef} />
              {scrub && (
                <div
                  className="scrub-tip"
                  style={{ left: `${Math.min(96, Math.max(4, scrub.pct))}%` }}
                >
                  {fmt(scrub.time)}
                </div>
              )}
              {abHover && !scrub && (
                <div
                  className="ab-hint"
                  style={{ left: `${Math.min(92, Math.max(8, abHover.pct))}%` }}
                >
                  右键撤销播放区间
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="dock-row">
            <span className="no-audio">
              这个数据集只有歌词，没有音频 —— 回到「配置」上传音频后重新生成
            </span>
          </div>
        )}
      </div>
    </>
  );
}
