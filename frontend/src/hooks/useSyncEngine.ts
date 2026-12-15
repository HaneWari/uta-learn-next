import { useState, useEffect, useRef, useMemo } from "react";
import { flushSync } from "react-dom";
import type { SongData } from "../types";
import { effectiveWords } from "../lib/words";
import { loadSettings } from "../lib/settings";
import { paintRenderFrame } from "../lib/renderClock";

interface FlatKana {
  segmentId: number;
  wordIndex: number;
  charIndex: number;
  start: number;
  end: number;
}

export interface SyncState {
  /** kana currently sounding (null during gaps / between lines) */
  activeSegmentId: number | null;
  activeWordIndex: number | null;
  activeKanaIndex: number | null;
  /** last kana that finished sounding — keeps the line lit through gaps */
  sungSegmentId: number | null;
  sungWordIndex: number | null;
  sungKanaIndex: number | null;
  /** segment shown on the stage — rolls to the next line once the
   *  current one has fully finished */
  displayIndex: number;
  /** true during the closing seconds, when the stage bows out */
  outro: boolean;
}

const INITIAL: SyncState = {
  activeSegmentId: null,
  activeWordIndex: null,
  activeKanaIndex: null,
  sungSegmentId: null,
  sungWordIndex: null,
  sungKanaIndex: null,
  displayIndex: 0,
  outro: false,
};

/** rightmost index whose `key` is <= time */
function search<T>(items: T[], time: number, key: (item: T) => number): number {
  let lo = 0;
  let hi = items.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (key(items[mid]) <= time) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

export function useSyncEngine(
  songData: SongData | null,
  audioRef: React.RefObject<HTMLAudioElement | null>,
  /** frame-accurate render mode: ignore the audio element, follow the clock */
  virtualClock = false,
  /**
   * 帧渲染时把同一时间点交给页面上的媒体(目前是背景视频)。返回 Promise
   * 时,导出器会等它 resolve 后再截图,避免截到上一帧的画面。
   */
  onSeek?: (t: number) => void | Promise<void>,
  /** export mode passes the real audio/export duration; the lyric timeline
   *  stored in `meta.duration_seconds` often differs by tens of seconds */
  totalDurationOverride?: number,
) {
  const [syncState, setSyncState] = useState<SyncState>(INITIAL);
  const rafRef = useRef<number>(0);
  const lastRef = useRef<SyncState>(INITIAL);
  const lastTimeRef = useRef<number>(-1);
  // the position the stage is following: the audio playhead when there is one,
  // otherwise the synthetic clock. Kept in a ref so reading it per frame does
  // not trigger React renders.
  const clockRef = useRef<number>(0);

  // Flatten every kana of every word into one timeline.
  const flatKana = useMemo<FlatKana[]>(() => {
    if (!songData) return [];
    const out: FlatKana[] = [];
    for (const seg of songData.segments) {
      // the same list the display renders, so an edited line's rebuilt words
      // are what gets highlighted
      const words = effectiveWords(seg);
      // 逐行微调 layers a per-line offset on top of the song-wide one; shifting
      // the kana here means the wipe, the card row and the "next" preview all
      // move together
      const shift = seg.line_offset ?? 0;
      for (let wi = 0; wi < words.length; wi++) {
        const w = words[wi];
        if (w.chars && w.chars.length) {
          for (let ci = 0; ci < w.chars.length; ci++) {
            const c = w.chars[ci];
            out.push({
              segmentId: seg.id,
              wordIndex: wi,
              charIndex: ci,
              start: c.start + shift,
              end: c.end + shift,
            });
          }
        } else {
          out.push({
            segmentId: seg.id,
            wordIndex: wi,
            charIndex: 0,
            start: w.start + shift,
            end: w.end + shift,
          });
        }
      }
    }
    out.sort((a, b) => a.start - b.start);
    return out;
  }, [songData]);

  useEffect(() => {
    if (!flatKana.length || !songData) return;
    const segments = songData.segments;
    const totalDur =
      (totalDurationOverride && totalDurationOverride > 0
        ? totalDurationOverride
        : 0) ||
      songData.meta.duration_seconds ||
      segments[segments.length - 1]?.end ||
      0;
    // The user's per-song correction: the lyric timeline runs `offset` seconds
    // behind the audio (negative = ahead). Only meaningful against a real
    // playhead, so the synthetic clock ignores it.
    const offset = songData.meta.time_offset ?? 0;
    const virt = { t: 0, last: performance.now() };

    // In render mode the exporter drives time by hand: no rAF, no audio, just
    // `seek(t)`. That is what makes a frame depend only on `t` and not on how
    // busy the machine was while it rendered (§5.4.2).
    if (virtualClock) {
      // `t` is the audio playhead position the exporter asks for; the lyric
      // timeline is shifted by the song-wide offset exactly like
      // `audio.currentTime - offset` during interactive playback. Keep the
      // ref on that lyric clock so every downstream wipe/fade/cue sees it.
      clockRef.current = -offset;
      lastTimeRef.current = -offset;
      sync(-offset, totalDur);
      const api = {
        /*
         * 导出器逐帧调用 seek 后立刻截图,而换句这类状态切换要走一遍
         * React 提交,再加上各个 rAF 循环把时间写进 CSS 变量。等待放在这里
         * 而不是导出器那边:这样每一帧都等到“这一秒真的画上屏”为止,
         * 不会截到上一帧的画面(逐字高亮会因此卡顿、整句跳变)。
         */
        seek: (t: number) => {
          const clamped = Math.max(0, Math.min(totalDur, t));
          const time = clamped - offset;
          clockRef.current = time;
          lastTimeRef.current = time;
          // Commit the new line/word synchronously so every component's paint
          // callback sees the new state before the frame is captured.
          flushSync(() => {
            sync(time, totalDur);
          });
          paintRenderFrame();
          // Wait for the background video, then give the compositor two
          // frames to present both the new DOM state and the seeked video.
          const media = Promise.resolve(onSeek?.(clamped));
          return media.then(
            () =>
              new Promise<void>((done) => {
                requestAnimationFrame(() =>
                  requestAnimationFrame(() => done()),
                );
              }),
          );
        },
        duration: () => totalDur,
      };
      (window as unknown as { __utaSeek?: typeof api }).__utaSeek = api;
      /*
       * 导出器截第一帧之前必须等到两件事都完成,否则成片开头会闪一下
       * 回退字体/默认字号:
       *   1. /api/settings 返回并提交到 React(用户选的字幕字体和缩放);
       *   2. 这些字体真正加载完 —— @font-face 是 swap,先画出来的是系统
       *      字体,字体到位后整行会重新排版。
       * 两帧 rAF 留给设置提交后的那次渲染,再等 document.fonts.ready。
       */
      let alive = true;
      void (async () => {
        await loadSettings();
        await new Promise<void>((done) => {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => done()),
          );
        });
        await (document.fonts?.ready ?? Promise.resolve());
        if (alive) {
          (window as unknown as { __utaReady?: boolean }).__utaReady = true;
        }
      })();
      return () => {
        alive = false;
        delete (window as unknown as { __utaReady?: boolean }).__utaReady;
        delete (window as unknown as { __utaSeek?: typeof api }).__utaSeek;
      };
    }

    function tick() {
      const audio = audioRef.current;
      const real = audio && isFinite(audio.duration) && audio.duration > 0;

      if (real) {
        const time = audio.currentTime - offset;
        clockRef.current = time;
        // Recompute whenever the playhead moved — playback, seeking or
        // scrubbing while paused, or a new offset. Skip the work when
        // nothing changed.
        if (time !== lastTimeRef.current) {
          lastTimeRef.current = time;
          sync(time, audio.duration || 0);
        }
      } else if (totalDur > 0) {
        // No audio file: run a synthetic clock so the stage still performs.
        const now = performance.now();
        const dt = Math.min(0.1, (now - virt.last) / 1000);
        virt.last = now;
        virt.t = (virt.t + dt) % totalDur;
        clockRef.current = virt.t;
        sync(virt.t, totalDur);
      }

      rafRef.current = requestAnimationFrame(tick);
    }

    function sync(time: number, total: number) {
        // word being sung right now
        const at = search(flatKana, time, (k) => k.start);
        // last kana that already finished
        const done = search(flatKana, time, (k) => k.end);

        let segId: number | null = null;
        let wordIdx: number | null = null;
        let kanaIdx: number | null = null;

        if (at >= 0) {
          const fk = flatKana[at];
          if (time < fk.end) {
            segId = fk.segmentId;
            wordIdx = fk.wordIndex;
            kanaIdx = fk.charIndex;
          }
        }

        let sungSeg: number | null = null;
        let sungWord: number | null = null;
        let sungKana: number | null = null;
        if (done >= 0) {
          const fk = flatKana[done];
          sungSeg = fk.segmentId;
          sungWord = fk.wordIndex;
          sungKana = fk.charIndex;
        }

        // stage follows the last started kana, rolling over when the
        // current line has fully finished
        let disp = 0;
        if (at >= 0) {
          disp = flatKana[at].segmentId;
          // The line's own offset shifts its displayed end too. Comparing the
          // raw `end` here rolled the stage to the next line at the original
          // time, so nudging a line earlier made the highlight look instant.
          const segEnd = segments[disp]
            ? segments[disp].end + (segments[disp].line_offset ?? 0)
            : null;
          if (segEnd != null && time > segEnd) {
            disp = Math.min(disp + 1, segments.length - 1);
          }
        }

        // 谢幕卡固定在离歌曲结尾 6 秒时淡入:3 秒淡入 + 3 秒停留。
        const lastLineEnd = segments.length
          ? segments[segments.length - 1].end
          : 0;
        const outro = total > 0 && lastLineEnd > 0 && time >= total - 6;

        const last = lastRef.current;
        if (
          segId !== last.activeSegmentId ||
          wordIdx !== last.activeWordIndex ||
          kanaIdx !== last.activeKanaIndex ||
          sungSeg !== last.sungSegmentId ||
          sungWord !== last.sungWordIndex ||
          sungKana !== last.sungKanaIndex ||
          disp !== last.displayIndex ||
          outro !== last.outro
        ) {
          lastRef.current = {
            activeSegmentId: segId,
            activeWordIndex: wordIdx,
            activeKanaIndex: kanaIdx,
            sungSegmentId: sungSeg,
            sungWordIndex: sungWord,
            sungKanaIndex: sungKana,
            displayIndex: disp,
            outro,
          };
          setSyncState(lastRef.current);
        }
    }

    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [
    flatKana,
    audioRef,
    songData,
    virtualClock,
    onSeek,
    totalDurationOverride,
  ]);

  return { syncState, clockRef };
}
