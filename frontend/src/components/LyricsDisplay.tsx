import { useEffect, useRef } from "react";
import type { CSSProperties, RefObject } from "react";
import type { Segment, WordTiming } from "../types";
import type { SyncState } from "../hooks/useSyncEngine";
import { displayRomaji } from "../lib/romaji";
import { JP_FONT_STACK, ZH_FONT_STACK } from "../lib/fonts";
import { useSettings } from "../lib/settings";
import { effectiveWords } from "../lib/words";
import { lookupWordCard } from "../lib/cards";
import { shownRomaji, shownText, shownZh } from "../lib/lyricText";
import { charState } from "../lib/charState";
import type { WordHit } from "./WordPopover";
import { LineEditBox } from "./LineEditBox";
import { TranslationText } from "./TranslationText";
import { useLineEditor } from "./LineEditor";
import { RubySurface } from "./RubySurface";
import { CueBox } from "./CueDots";
import { cueWindowStart } from "../lib/cue";

interface LyricsDisplayProps {
  segments: Segment[];
  syncState: SyncState;
  audioRef: RefObject<HTMLAudioElement | null>;
  /** timeline position when the dataset has no audio element */
  clockRef: RefObject<number>;
  /** song-wide lyric delay against the audio, in seconds */
  offset?: number;
  /** stage edits: save a corrected line or hide it (disabled in render mode) */
  onPatch?: (segId: number, body: Partial<Segment>) => Segment | undefined;
  /** hide the Chinese gloss; the dataset flag is the default, the URL wins */
  transHidden?: boolean;
  /** click a word to look it up (disabled in render mode) */
  onWordClick?: (hit: WordHit) => void;
  /** dataset name, used to scope the undo stack per song */
  song?: string;
  /** per-song display layers (furigana / romaji / next line) */
  layers?: { showFurigana?: boolean; showRomaji?: boolean; showNext?: boolean };
  /** 5.3.3: move this line ±0.1 s against the audio (global offset stays) */
  onNudgeLine?: (segmentId: number, delta: number) => void;
  /** 5.3.3: re-align only this line (needs the whisper pack) */
  onRealign?: (segmentId: number) => void;
  /** false when the custom-lyrics pack is missing; the button greys out */
  canRealign?: boolean;
  /** a realign job is running for this song */
  realigning?: boolean;
  /** 点击歌词行空白处跳到这一行开头播放 (§5.2.2) */
  onSeekLine?: (segment: Segment) => void;
}

interface WordViewProps {
  word: WordTiming;
  segmentId: number;
  wordIndex: number;
  syncState: SyncState;
  activeRef: RefObject<HTMLSpanElement | null>;
  romaji: string;
  showFurigana?: boolean;
  showRomaji?: boolean;
  /** null in export mode: the recorder must render, not interact */
  onPick?: (word: WordTiming, e: React.MouseEvent) => void;
  /** the pending lookup timer, so a dblclick can cancel it outright */
  pickTimerRef?: RefObject<number | null>;
  /** 注音/罗马音是否跟随已唱/当前词变色 */
  rubyHighlight?: boolean;
}

function WordView({
  word,
  segmentId,
  wordIndex,
  syncState,
  activeRef,
  romaji,
  showFurigana = true,
  showRomaji = true,
  onPick,
  pickTimerRef,
  rubyHighlight = false,
}: WordViewProps) {
  // 注音/罗马音要等这个词的最后一个字唱完才切到“已唱”色。只看第 0 个字
  // 会让整个词在首字结束时突然跳色。
  const lastChar = Math.max(0, (word.chars?.length ?? 1) - 1);
  const rubyState =
    rubyHighlight
      ? syncState.activeSegmentId === segmentId &&
        syncState.activeWordIndex === wordIndex
        ? "active"
        : charState(syncState, segmentId, wordIndex, lastChar) === "sung"
          ? "sung"
          : undefined
      : undefined;
  const pick = onPick
    ? (e: React.MouseEvent) => {
        // a click on a glyph is a lookup; a double click is the line editor.
        // The browser fires `click` before `dblclick`, and the first click's
        // timer can expire before `dblclick` arrives. Cancelling it from the
        // dblclick handler (`startEdit`) is the only reliable order — a
        // "was a dblclick seen?" flag was set too late and also swallowed the
        // *next* legitimate single click.
        e.stopPropagation();
        const { clientX, clientY } = e;
        if (pickTimerRef?.current) window.clearTimeout(pickTimerRef.current);
        const timer = window.setTimeout(() => {
          if (pickTimerRef) pickTimerRef.current = null;
          onPick(word, { clientX, clientY } as React.MouseEvent);
        }, 220);
        if (pickTimerRef) pickTimerRef.current = timer;
      }
    : undefined;
  return (
    <span className="wordbox" onClick={pick}>
      <RubySurface
        word={word}
        showFurigana={showFurigana}
        highlight={rubyState}
        renderChar={(ch, ci) => {
          const st = charState(syncState, segmentId, wordIndex, ci);
          return (
            <span
              key={ci}
              className={`ch ${st}`}
              // 走字后发光要跟着锋面一起出现,叠在字形上的阴影层靠这个属性
              // 拿到同一个字(见 App.css 的 .ch.sung::after)。
              data-ch={ch}
              ref={st === "active" ? (el) => { activeRef.current = el; } : undefined}
            >
              {ch}
            </span>
          );
        }}
      />
      {showRomaji && (
        <span className={`romaji${rubyState ? ` ${rubyState}` : ""}`}>
          {romaji}
        </span>
      )}
    </span>
  );
}

/** The upcoming line: same ruby treatment, no timing state. */
function NextLine({
  segment,
  showFurigana = true,
}: {
  segment: Segment;
  showFurigana?: boolean;
}) {
  // an edited line previews its *override* words, not the stale source tokens —
  // otherwise the upcoming lyric still shows the text the user just corrected
  const words = effectiveWords(segment);
  return (
    <span className="next-line" lang="ja">
      {words.map((w, i) => (
        <span className="wordbox" key={i}>
          <RubySurface word={w} showFurigana={showFurigana} renderChar={(ch, ci) => (
            <span className="ch" key={ci}>{ch}</span>
          )} />
        </span>
      ))}
    </span>
  );
}

export function LyricsDisplay({ segments, syncState, audioRef, clockRef, offset = 0, onPatch, transHidden = false, onWordClick, song, layers, onNudgeLine, onRealign, canRealign = false, realigning = false, onSeekLine }: LyricsDisplayProps) {
  const [settings] = useSettings();
  // the three presentation layers are per-song switches in `meta.view`;
  // the shell passes them down so a change is visible without a reload
  const { showFurigana = true, showRomaji = true, showNext = true } =
    layers ?? {};
  const activeRef = useRef<HTMLSpanElement | null>(null);
  const lineRef = useRef<HTMLDivElement | null>(null);
  const cur = segments[syncState.displayIndex];
  const next = segments[syncState.displayIndex + 1] ?? null;
  // 两种样式共用起唱提示:首句前同样适用,前奏达到 6.3 秒就显示。
  const curCue = cueWindowStart(segments, syncState.displayIndex, true);
  // one word list for both the render and the highlight index
  const lineWords = effectiveWords(cur);
  /* ---- lyric editing: double-click to fix the line, right-click to hide it.
     Only the sung text and its Chinese gloss are editable — romaji and the
     word timings come from alignment and are left alone. ---- */
  // a dblclick always starts with a click; the pending lookup is cancelled
  // here so entering the editor never flashes a word card
  const pickTimerRef = useRef<number | null>(null);
  const { editing, draft, setDraft, startEdit, commitEdit } = useLineEditor({
    cur,
    song,
    onPatch,
    beforeStart: () => {
      if (pickTimerRef.current) {
        window.clearTimeout(pickTimerRef.current);
        pickTimerRef.current = null;
      }
    },
  });

  // drive the fill of the single active glyph, nothing else re-renders
  useEffect(() => {
    const el = activeRef.current;
    const audio = audioRef.current;
    const aw = syncState.activeWordIndex;
    const ak = syncState.activeKanaIndex;
    if (!el || !cur || aw === null || ak === null) return;

    const word = effectiveWords(cur)[aw];
    const ch = word?.chars?.[ak];
    if (!ch) return;

    let raf = 0;
    // 逐行微调 shifts the whole line on the timeline (useSyncEngine adds it to
    // every kana), so the fill has to compare against the same shifted clock.
    // Without this the wipe finished in one frame — "高亮变成瞬发".
    const shift = cur.line_offset ?? 0;
    const span = Math.max(0.001, ch.end - ch.start);
    const wordSpan = Math.max(0.001, word.end - word.start);
    // 每个注音组有自己的一组首末字时间;只按整词进度推,会让词内先唱完
    // 的那组注音一直停在半亮。这里一次取好,每帧只写 CSS 变量。
    const rubies = lineRef.current
      ? Array.from(
          lineRef.current.querySelectorAll<HTMLElement>(".furi[data-rs]"),
        )
      : [];
    const loop = () => {
      // no audio element (lyrics-only dataset): follow the synthetic clock
      const now = (audio ? audio.currentTime - offset : clockRef.current ?? 0) - shift;
      const p = Math.min(1, Math.max(0, (now - ch.start) / span));
      el.style.setProperty("--p", p.toFixed(3));
      // 罗马音按整词进度从左向右扫过,和卡拉OK的锋面一致。
      const wp = Math.min(1, Math.max(0, (now - word.start) / wordSpan));
      lineRef.current?.style.setProperty("--ruby-p", wp.toFixed(3));
      for (const furi of rubies) {
        const gs = Number(furi.dataset.rs);
        const ge = Number(furi.dataset.re);
        if (!Number.isFinite(gs) || !Number.isFinite(ge) || ge <= gs) continue;
        const gp = Math.min(1, Math.max(0, (now - gs) / (ge - gs)));
        furi.style.setProperty("--rp", gp.toFixed(3));
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [cur, syncState.activeSegmentId, syncState.activeWordIndex, syncState.activeKanaIndex, audioRef, clockRef, offset]);

  if (!cur) return null;

  return (
    <div
      className="stage"
      data-glow={settings.default_glow ? "on" : "off"}
      style={
        {
          "--lyric-size": `${settings.default_lyric_size}px`,
          "--furi-size": `${settings.default_furigana_size}px`,
          "--romaji-size": `${settings.default_romaji_size}px`,
          "--trans-size": `${settings.default_translation_size}px`,
          "--lyric-font": JP_FONT_STACK[settings.default_jp_font],
          "--trans-font": ZH_FONT_STACK[settings.default_zh_font],
        } as CSSProperties
      }
    >
      {/* the 下一句 layer is a per-song switch; hiding it also stops the row
          from reserving vertical space, so the current line can breathe */}
      <div className={`next-block${next && showNext ? "" : " blank"}`}>
        <span className="next-label">{next && showNext ? "next" : ""}</span>
        {next && showNext ? (
          <div className="next-body" key={`n-${next.id}`}>
            {next.words.length ? (
              <NextLine
                segment={next}
                showFurigana={showFurigana}
              />
            ) : (
              <span className="next-line" lang="ja">{shownText(next)}</span>
            )}
            {showRomaji && (
              <span className="next-romaji">{shownRomaji(next, settings)}</span>
            )}
          </div>
        ) : (
          <div className="next-body" />
        )}
      </div>

      <div
        className="cur-block"
        key={`c-${cur.id}`}
        onDoubleClick={startEdit}
        onClick={(e) => {
          // a click that did not land on a word means "jump to this line";
          // a word has its own handler and stops propagation
          if (editing) return;
          if ((e.target as HTMLElement).closest(".wordbox")) return;
          onSeekLine?.(cur);
        }}
      >
        {editing ? (
          <LineEditBox
            cur={cur}
            draft={draft}
            setDraft={setDraft}
            onNudgeLine={onNudgeLine}
            onRealign={(id) => {
              commitEdit();
              onRealign?.(id);
            }}
            canRealign={canRealign}
            realigning={realigning}
          />
        ) : (
          <>
            {/* a cleared lyric keeps its timing but shows no text or wipe */}
            {shownText(cur).trim() === "" ? (
              // empty by the listener's own edit — keep a faint, still
              // double-clickable placeholder so the line can be brought back
              onPatch && (
                <span className="cur-line-empty" title="双击恢复歌词">
                  ···
                </span>
              )
            ) : (
              <div className="cur-line" lang="ja" ref={lineRef}>
                {curCue !== null && (
                  <CueBox
                    windowStart={curCue}
                    active
                    withRomaji={showRomaji}
                    audioRef={audioRef}
                    clockRef={clockRef}
                    offset={offset}
                    lineOffset={cur.line_offset ?? 0}
                  />
                )}
                {lineWords.length ? (
                  // an edited line carries its re-tokenised words: furigana,
                  // romaji and a re-estimated wipe, not the stale alignment
                  lineWords.map((w, i) => (
                    <WordView
                      key={i}
                      word={w}
                      segmentId={cur.id}
                      wordIndex={i}
                      syncState={syncState}
                      activeRef={activeRef}
                      romaji={displayRomaji(w, settings)}
                      showFurigana={showFurigana}
                      showRomaji={showRomaji}
                      rubyHighlight={settings.default_ruby_highlight}
                      pickTimerRef={pickTimerRef}
                      onPick={
                        onWordClick && cur
                          ? (word, e) => {
                              const resolved = lookupWordCard(cur, word, i);
                              onWordClick({
                                word: resolved,
                                segment: cur,
                                x: e.clientX,
                                y: e.clientY,
                              });
                            }
                          : undefined
                      }
                    />
                  ))
                ) : cur.lyric_override?.text != null ? (
                  // override exists but no words were rebuilt (very short or
                  // unanalysable text) — show it verbatim, still clickable
                  <span className="cur-line-text" lang="ja">{shownText(cur)}</span>
                ) : null}
              </div>
            )}
            {shownZh(cur) && !transHidden && (
              <div className="zh-line" lang="zh-CN">
                <TranslationText
                  text={shownZh(cur) ?? ""}
                  start={cur.start}
                  end={cur.end}
                  active
                  enabled={settings.default_translation_highlight}
                  audioRef={audioRef}
                  clockRef={clockRef}
                  offset={offset}
                  lineOffset={cur.line_offset ?? 0}
                />
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
