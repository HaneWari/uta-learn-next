import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { CSSProperties, RefObject } from "react";
import type { Segment, WordTiming } from "../types";
import type { SyncState } from "../hooks/useSyncEngine";
import { useSettings } from "../lib/settings";
import { effectiveWords } from "../lib/words";
import { displayRomaji } from "../lib/romaji";
import { splitKaraokeWords, splitKaraokeZh } from "../lib/lineSplit";
import { shownText, shownZh } from "../lib/lyricText";
import { buildLine, sweepAt } from "../lib/karaokeSweep";
import type { SweepGlyph, SweepWord } from "../lib/karaokeSweep";
import { cueWindowStart } from "../lib/cue";
import { karaokeFadePlan } from "../lib/karaokeFade";
import type { SlotSpec } from "../lib/karaokeFade";
import { karaokePalette } from "../lib/karaokeStyle";
import type { KaraokePalette } from "../lib/karaokeStyle";
import { JP_FONT_STACK, ZH_FONT_STACK } from "../lib/fonts";
import type { WordHit } from "./WordPopover";
import { LineEditBox } from "./LineEditBox";
import { useLineEditor } from "./LineEditor";
import { TranslationText } from "./TranslationText";
import { IS_RENDER_PAGE, startFrameLoop } from "../lib/renderClock";

/**
 * 卡拉OK样式,按经典点歌机的三区结构排版:
 *
 *   1 顶部黑边   —— 整句中文翻译,当前句用主题色、下一句用白色;
 *   2 中间画面区 —— 当前句压在画面上,整行只有一条向右推进的扫字锋面;
 *   3 底部黑边   —— 下一句预告,作为接句视线落点。
 *
 * 参考 karaoke-studio 的 `wipe.py` / `scanline.py`:
 * - 已唱层不是逐字变色,而是用锋面横坐标裁出「从左到当前」的一整条带;
 * - 字与字之间、词与词之间由锋面平滑穿过,不会一格一格跳;
 * - 锋面上再叠一条只在字形内可见的羽化高光带。
 */

/** 工位内容,不含每帧变化的透明度。 */
type SlotContent = Omit<SlotSpec, "opacity">;

const stripSlot = (s: SlotSpec | null): SlotContent | null =>
  s ? { index: s.index, part: s.part, active: s.active } : null;

/** 与 CSS 的 .karaoke-text-row padding-inline 保持一致;给描边留出左右空间。 */
const ROW_PAD_EM = 0.15;

export function KaraokeStage({
  segments,
  syncState,
  audioRef,
  clockRef,
  offset = 0,
  color = "red",
  showFurigana = true,
  showRomaji = true,
  showTranslation = true,
  onWordClick,
  onPatch,
  song,
  onNudgeLine,
  onRealignLine,
  canRealign = false,
  realigning = false,
  onContextMenu,
}: {
  segments: Segment[];
  syncState: SyncState;
  audioRef: RefObject<HTMLAudioElement | null>;
  clockRef: RefObject<number>;
  offset?: number;
  color?: "red" | "coral" | "blue" | "green";
  showFurigana?: boolean;
  showRomaji?: boolean;
  /** 顶部字幕带的翻译;默认样式的翻译开关同样作用于这里 */
  showTranslation?: boolean;
  /** 单击歌词查词;导出模式下为 undefined */
  onWordClick?: (hit: WordHit) => void;
  /** 数据集名,用于撤销栈;render 时为 undefined */
  song?: string;
  /** 与默认样式复用同一个编辑语义;render 时为 undefined */
  onPatch?: (segId: number, body: Partial<Segment>) => Segment | undefined;
  onNudgeLine?: (segmentId: number, delta: number) => void;
  onRealignLine?: (segmentId: number) => void;
  canRealign?: boolean;
  realigning?: boolean;
  /** 右键菜单由外层统一提供(注音 / 罗马音 / 翻译) */
  onContextMenu?: (e: React.MouseEvent) => void;
}) {
  const [settings] = useSettings();
  const pickTimerRef = useRef<number | null>(null);
  /* 两个固定工位,按句序奇偶交替:第 1、3、5…句在画面位(A),第 2、4…句
     在底栏位(B)。一句唱完时下一句就在它原来的位置接唱,空出来的工位
     显示再下一句,而不是整句跳到另一个位置。 */
  const activeIndex = syncState.displayIndex;
  const cur = segments[activeIndex] ?? null;
  const palette = useMemo(() => karaokePalette(settings), [settings]);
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

  // 换句时清掉未触发的查词计时器,避免双击进编辑器后仍弹词卡
  useEffect(() => {
    if (pickTimerRef.current) {
      window.clearTimeout(pickTimerRef.current);
      pickTimerRef.current = null;
    }
  }, [cur?.id]);

  // 分句阈值跟字号和窗口宽度走;导出时视口就是成片尺寸。
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 分句结果只跟窗口宽度、字号和歌词有关,缓存起来供时间轴与渲染共用。
  const lyricPx = Number(settings.karaoke_lyric_size || 84);
  const splits = useMemo(
    () =>
      segments.map((seg, i) => {
        const lead = cueWindowStart(segments, i, true);
        const budget = Math.max(
          4,
          Math.floor(
            (viewportWidth * 0.88 -
              lyricPx * ROW_PAD_EM * 2 -
              (lead !== null ? lyricPx * 1.5 : 0)) /
              (lyricPx * 1.08),
          ),
        );
        const parts = splitKaraokeWords(effectiveWords(seg), budget);
        return {
          parts,
          zh: splitKaraokeZh(shownZh(seg) ?? ""),
          split: parts.length > 1,
        };
      }),
    [segments, viewportWidth, lyricPx],
  );

  const [display, setDisplay] = useState<{
    a: SlotContent | null;
    b: SlotContent | null;
  }>(() => {
    const plan = karaokeFadePlan(
      segments,
      0,
      (i) => splits[i]?.split ?? false,
    );
    return { a: stripSlot(plan.a), b: stripSlot(plan.b) };
  });
  const displayRef = useRef<{
    ka: string;
    kb: string;
    a: SlotContent | null;
    b: SlotContent | null;
  }>({ ka: "", kb: "", a: null, b: null });
  const stageRef = useRef<HTMLDivElement | null>(null);
  /*
   * 音频自然播完后 `currentTime` 不再前进,但片尾还要再等 3 秒才淡出。
   * 这时用墙钟把时间轴往后推,否则尾奏很短、最后一句贴着音频结尾的歌
   * 会永远停在“字幕全亮”的状态(谢幕卡已经起来了)。
   */
  const endedClockRef = useRef<{ base: number; at: number } | null>(null);

  /*
   * 字幕的淡入/淡出全部由音频时间推导,不用 setTimeout/CSS transition:
   * 拖动进度条和逐帧导出都能落到同一帧的状态。每帧只写两个 CSS 变量,
   * 内容真正换句时才 setState,避免整棵字幕树每帧重绘。
   */
  useLayoutEffect(() => {
    const paint = () => {
      const audio = audioRef.current;
      let t =
        audio && isFinite(audio.duration) && audio.duration > 0
          ? audio.currentTime - offset
          : clockRef.current ?? 0;
      if (audio?.ended) {
        const now = performance.now();
        if (!endedClockRef.current) {
          endedClockRef.current = { base: t, at: now };
        }
        t =
          endedClockRef.current.base +
          (now - endedClockRef.current.at) / 1000;
      } else {
        endedClockRef.current = null;
      }
      const el = stageRef.current;
      if (editing) {
        el?.style.setProperty("--a-op", "1");
        el?.style.setProperty("--b-op", "1");
      } else {
        const plan = karaokeFadePlan(
          segments,
          t,
          (i) => splits[i]?.split ?? false,
        );
        el?.style.setProperty(
          "--a-op",
          String((plan.a?.opacity ?? 0) * plan.global),
        );
        el?.style.setProperty(
          "--b-op",
          String((plan.b?.opacity ?? 0) * plan.global),
        );
        const a = stripSlot(plan.a);
        const b = stripSlot(plan.b);
        const ka = a ? `${a.index}:${a.part}:${a.active}` : "none";
        const kb = b ? `${b.index}:${b.part}:${b.active}` : "none";
        if (ka !== displayRef.current.ka || kb !== displayRef.current.kb) {
          displayRef.current = { ka, kb, a, b };
          // 导出页的 paint 由 __utaSeek 驱动;换句后的新字幕必须在截图前
          // 同步提交,否则截到旧的句子。
          if (IS_RENDER_PAGE) flushSync(() => setDisplay({ a, b }));
          else setDisplay({ a, b });
        }
      }
    };
    return startFrameLoop(paint);
  }, [segments, splits, audioRef, clockRef, offset, editing]);

  if (!cur) return null;

  const pickWordFor = (seg: Segment) =>
    onWordClick
      ? (word: WordTiming, e: React.MouseEvent) =>
          onWordClick({ word, segment: seg, x: e.clientX, y: e.clientY })
      : undefined;
  const wordsFor = (s: SlotContent | null): WordTiming[] => {
    if (!s) return [];
    const seg = segments[s.index];
    if (!seg) return [];
    return s.part !== null
      ? splits[s.index]?.parts[s.part] ?? []
      : effectiveWords(seg);
  };
  const zhFor = (s: SlotContent | null): string => {
    if (!s) return "";
    const seg = segments[s.index];
    if (!seg) return "";
    return s.part !== null
      ? splits[s.index]?.zh[s.part] ?? ""
      : shownZh(seg) ?? "";
  };
  const slotA = display.a ? segments[display.a.index] ?? null : null;
  const slotB = display.b ? segments[display.b.index] ?? null : null;
  const slotAWords = wordsFor(display.a);
  const slotBWords = wordsFor(display.b);
  const slotAActive = display.a?.active ?? false;
  const slotBActive = display.b?.active ?? false;
  const zhA = zhFor(display.a);
  const zhB = zhFor(display.b);
  const slotAStart = slotAWords[0]?.start ?? slotA?.start ?? 0;
  const slotAEnd = slotAWords[slotAWords.length - 1]?.end ?? slotA?.end ?? 0;
  const slotBStart = slotBWords[0]?.start ?? slotB?.start ?? 0;
  const slotBEnd = slotBWords[slotBWords.length - 1]?.end ?? slotB?.end ?? 0;
  // 起唱提示挂在“下句”上;长句拆成两半时只给第一半。
  const cueStartFor = (seg: Segment | null, words: WordTiming[]): number | null => {
    if (!seg || !words.length) return null;
    const idx = segments.findIndex((s) => s.id === seg.id);
    if (idx < 0 || effectiveWords(seg)[0] !== words[0]) return null;
    return cueWindowStart(segments, idx, true);
  };
  // `text-shadow: <glow>, none` is invalid, so the browser drops the whole
  // declaration and the glow disappears whenever the shadow switch is off.
  // Compose one valid value instead of combining the two variables in CSS.
  const afterShadow = [
    palette.glow !== "transparent" ? `0 0 12px ${palette.glow}` : "",
    palette.shadow ? "0 3px 6px rgba(0, 0, 0, 0.85)" : "",
  ]
    .filter(Boolean)
    .join(", ") || "none";

  const theme = {
    // 第一帧由 rAF 写入真实透明度;先置 0,避免长前奏时歌词闪一下。
    "--a-op": "0",
    "--b-op": "0",
    "--k-color": palette.after,
    "--k-before": palette.before,
    "--k-after": palette.after,
    "--k-before-stroke": palette.beforeStroke,
    "--k-after-stroke": palette.afterStroke,
    "--k-stroke-w": `${palette.strokeWidth}px`,
    "--k-glow": palette.glow,
    "--k-scan": palette.scanlineColor,
    "--k-font": JP_FONT_STACK[settings.karaoke_jp_font],
    "--trans-font": ZH_FONT_STACK[settings.karaoke_zh_font],
    "--k-lyric-size": `${settings.karaoke_lyric_size}px`,
    "--k-furi-size": `${settings.karaoke_furigana_size}px`,
    "--k-romaji-size": `${settings.karaoke_romaji_size}px`,
    "--k-trans-size": `${settings.karaoke_translation_size}px`,
    "--k-ruby-stroke": `${palette.rubyStrokeWidth}px`,
    "--k-zh-stroke-w": `${settings.karaoke_translation_stroke_width}px`,
    "--k-shadow": palette.shadow
      ? "0 3px 6px rgba(0, 0, 0, 0.85)"
      : "none",
    "--k-shadow-sm": palette.shadow
      ? "0 2px 4px rgba(0, 0, 0, 0.85)"
      : "none",
    "--k-after-shadow": afterShadow,
    "--k-furi-shadow": palette.shadow
      ? "drop-shadow(0 2px 2px rgba(0, 0, 0, 0.95))"
      : "none",
    "--k-zh-shadow": palette.shadow
      ? "drop-shadow(0 2px 3px rgba(0, 0, 0, 0.9))"
      : "none",
  } as CSSProperties;

  /* 一个工位的内容:正在唱的那句走完整三层扫字,另一句是静态预告。 */
  const slotView = (
    seg: Segment | null,
    isActive: boolean,
    words: WordTiming[],
    leadIn: number | null,
  ) => {
    if (!seg) return <span className="karaoke-slot-blank" aria-hidden />;
    if (shownText(seg).trim() === "") {
      return isActive ? (
        <span className="karaoke-empty">···</span>
      ) : (
        <span className="karaoke-slot-blank" aria-hidden />
      );
    }
    return isActive ? (
      <KaraokeLine
        segment={seg}
        words={words}
        palette={palette}
        showFurigana={showFurigana}
        showRomaji={showRomaji}
        settings={settings}
        audioRef={audioRef}
        clockRef={clockRef}
        offset={offset}
        syncState={syncState}
        onPick={pickWordFor(seg)}
        pickTimerRef={pickTimerRef}
        leadIn={leadIn}
      />
    ) : (
      <KaraokeLine
        segment={seg}
        words={words}
        palette={palette}
        showFurigana={showFurigana}
        showRomaji={showRomaji}
        settings={settings}
        audioRef={audioRef}
        clockRef={clockRef}
        offset={offset}
        syncState={syncState}
        onPick={pickWordFor(seg)}
        pickTimerRef={pickTimerRef}
        leadIn={leadIn}
        muted
      />
    );
  };

  return (
    <div
      ref={stageRef}
      className={`karaoke-stage${editing ? " editing" : ""}${
        settings.karaoke_ruby_effects ? " ruby-effects" : ""
      }`}
      data-color={color}
      data-colors={settings.karaoke_custom_colors ? "custom" : "preset"}
      style={theme}
      onContextMenu={onContextMenu}
      onDoubleClick={() => {
        // 编辑框里的双击是选词,不应把正在编辑的草稿重置回原文
        if (!editing) startEdit();
      }}
    >
      {/* 1 顶部黑边:翻译字幕带 */}
      <div className="karaoke-top">
        <div className="karaoke-zh-row" lang="zh-CN">
          <span
            className={`karaoke-zh slot-a${slotAActive ? " cur" : " next"}`}
            key={`zh-a-${slotA?.id ?? "none"}`}
            style={{
              marginLeft: settings.karaoke_top_zh_x,
              transform: `translateY(${settings.karaoke_top_zh_y}px)`,
            }}
          >
            {showTranslation && (
              <TranslationText
                text={zhA}
                start={slotAStart}
                end={slotAEnd}
                active={slotAActive}
                enabled={settings.karaoke_translation_highlight}
                audioRef={audioRef}
                clockRef={clockRef}
                offset={offset}
                lineOffset={slotA?.line_offset ?? 0}
              />
            )}
          </span>
          <span
            className={`karaoke-zh slot-b${slotBActive ? " cur" : " next"}`}
            key={`zh-b-${slotB?.id ?? "none"}`}
            aria-hidden={!zhB}
            style={{
              marginRight: settings.karaoke_bottom_zh_x,
              transform: `translateY(${settings.karaoke_bottom_zh_y}px)`,
            }}
          >
            {showTranslation && (
              <TranslationText
                text={zhB}
                start={slotBStart}
                end={slotBEnd}
                active={slotBActive}
                enabled={settings.karaoke_translation_highlight}
                audioRef={audioRef}
                clockRef={clockRef}
                offset={offset}
                lineOffset={slotB?.line_offset ?? 0}
              />
            )}
          </span>
        </div>
      </div>

      {/* 2 画面位(A):第 1、3、5…句 */}
      <div
        className="karaoke-screen"
        style={{ paddingLeft: settings.karaoke_top_lyric_x }}
      >
        <div
          className="karaoke-cur-wrap"
          style={{
            transform: `translateY(${settings.karaoke_top_lyric_y}px)`,
          }}
        >
          <div
            className="karaoke-cur"
            key={
              editing
                ? `edit-${cur.id}`
                : `a-${display.a?.index ?? "none"}-${display.a?.part ?? ""}`
            }
          >
          {editing ? (
            <LineEditBox
              cur={cur}
              draft={draft}
              setDraft={setDraft}
              onNudgeLine={onNudgeLine}
              onRealign={(id) => {
                commitEdit();
                onRealignLine?.(id);
              }}
              canRealign={canRealign}
              realigning={realigning}
            />
          ) : (
            slotView(slotA, slotAActive, slotAWords, cueStartFor(slotA, slotAWords))
          )}
          </div>
        </div>
      </div>

      {/* 3 底栏位(B):第 2、4、6…句 */}
      <div
        className="karaoke-bottom"
        style={{ paddingRight: settings.karaoke_bottom_lyric_x }}
      >
        <div
          className="karaoke-bottom-wrap"
          style={{
            transform: `translateY(${settings.karaoke_bottom_lyric_y}px)`,
          }}
        >
          {editing ? (
            <span className="karaoke-bottom-blank" aria-hidden />
          ) : (
            slotView(slotB, slotBActive, slotBWords, cueStartFor(slotB, slotBWords))
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * 一整句:三层完全相同的 ruby 排版叠在一起。
 *
 *   before —— 未唱配色,永远完整可见,也是唯一接收点击的层;
 *   after  —— 已唱配色,按整行唯一的锋面横坐标裁切;
 *   scan   —— 白色高光,用一条横向渐变 mask 只露出锋面附近的一小段。
 *
 * 三层共用同一份 DOM 尺寸,所以注音、字距和换行不会错位。
 */
function KaraokeLine({
  segment,
  words,
  palette,
  showFurigana,
  showRomaji,
  settings,
  muted = false,
  audioRef,
  clockRef,
  offset = 0,
  syncState,
  onPick,
  pickTimerRef,
  leadIn = null,
}: {
  segment: Segment;
  words: WordTiming[];
  palette: KaraokePalette;
  showFurigana: boolean;
  showRomaji: boolean;
  settings: ReturnType<typeof useSettings>[0];
  muted?: boolean;
  audioRef?: RefObject<HTMLAudioElement | null>;
  clockRef?: RefObject<number>;
  offset?: number;
  syncState?: SyncState;
  onPick?: (word: WordTiming, e: React.MouseEvent) => void;
  pickTimerRef?: RefObject<number | null>;
  /** 起唱提示窗口起点;null 表示这句前面没有足够长的空档 */
  leadIn?: number | null;
}) {
  const { words: sweepWords, glyphs } = useMemo(
    () => buildLine(words, leadIn),
    [words, leadIn],
  );
  const beforeRef = useRef<HTMLDivElement | null>(null);
  const afterRef = useRef<HTMLDivElement | null>(null);
  const scanRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hasClock = Boolean(syncState);

  // 预告句没有 .karaoke-layer,如果只在当前句测量 --k-scale,它起唱时描边
  // 会从 1x 突然缩到字号比例(例如 84px 下 0.78x),看起来像描边变细。
  // 在整句根节点统一测一次,预告和起唱使用同一个缩放比例。
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const fontPx = parseFloat(getComputedStyle(root).fontSize) || 108;
      root.style.setProperty("--k-scale", (fontPx / 108).toFixed(3));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [settings.karaoke_lyric_size, segment.id]);

  useLayoutEffect(() => {
    if (!audioRef || !clockRef || !hasClock) return;
    // 预告句的 after/scan 层被 CSS 隐藏,不需要每帧裁切锋面。
    if (muted) return;
    const before = beforeRef.current;
    const after = afterRef.current;
    const scan = scanRef.current;
    if (!before || !after || !scan || !glyphs.length) return;

    // 字形盒子只在换行/改字号时变化,不必每一帧都量。
    let boxes: { left: number; right: number; height: number }[] = [];
    const measure = () => {
      const root = before.getBoundingClientRect();
      /*
       * `getBoundingClientRect()` 返回的是页面缩放后的视觉坐标,而
       * `clip-path: inset(...)` 和 `before.clientWidth` 用的是元素布局
       * 坐标。页面缩放 1.1 倍时两者相差 10%,锋面会在起唱的第一帧就
       * 落到第一个字内部。统一乘回布局比例再参与裁切。
       */
      const scale =
        root.width > 0 ? before.clientWidth / root.width : 1;
      /*
       * 注音可能比它覆盖的汉字宽:如果只量 `[data-gi]` 的字形盒,注音在
       * 首字左侧、末字右侧多出来的部分会落在锋面之外,第一帧就被 after
       * 层染成“已唱”。把每个 ruby 组的外接盒并入组内首/末字形即可。
       */
      const measured: typeof boxes = [];
      before
        .querySelectorAll<HTMLElement>(".ruby-group")
        .forEach((group) => {
          const gr = group.getBoundingClientRect();
          const glyphsInGroup = Array.from(
            group.querySelectorAll<HTMLElement>("[data-gi]"),
          );
          glyphsInGroup.forEach((el, index) => {
            const r = el.getBoundingClientRect();
            const left = index === 0 ? Math.min(r.left, gr.left) : r.left;
            const right =
              index === glyphsInGroup.length - 1
                ? Math.max(r.right, gr.right)
                : r.right;
            measured.push({
              left: (left - root.left) * scale,
              right: (right - root.left) * scale,
              height: r.height * scale,
            });
          });
        });
      boxes = measured;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(before);
    void document.fonts?.ready.then(measure);

    const shift = segment.line_offset ?? 0;
    const paint = () => {
      const audio = audioRef.current;
      const now =
        (audio && isFinite(audio.duration) && audio.duration > 0
          ? audio.currentTime - offset
          : clockRef.current ?? 0) - shift;
      const pos = sweepAt(glyphs, now);
      const first = boxes[0];
      const last = boxes[boxes.length - 1];
      if (!first || !last) return;

      let x = first.left;
      if (pos.gap) {
        const a = boxes[pos.index] ?? first;
        const b = boxes[pos.index + 1] ?? last;
        x = a.right + (b.left - a.right) * pos.frac;
      } else {
        const box = boxes[pos.index] ?? first;
        x = box.left + (box.right - box.left) * pos.frac;
      }
      const glyphScale = Math.max(
        0.45,
        Math.min(2.4, (first.height || 96) / 108),
      );
      // 收尾时把锋面推过描边半径,否则 after 层会在最后一个字的描边处
      // 被裁掉,露出下面 before 层的黑色轮廓,看起来像一条竖线。
      const edge = Math.max(2, palette.strokeWidth * glyphScale * 0.75);
      if (now >= glyphs[glyphs.length - 1].end) x = last.right + edge;
      if (now <= glyphs[0].start) x = first.left;

      const width = before.clientWidth;
      const right = Math.max(0, width - x);
      after.style.clipPath = `inset(0 ${right.toFixed(2)}px 0 0)`;

      // 只在锋面真正移动时显示高光带;唱完或还没开始时让它消失。
      const moving =
        now >= glyphs[0].start && now < glyphs[glyphs.length - 1].end;
      if (!moving || !palette.scanline) {
        scan.style.opacity = "0";
      } else {
        const half = (palette.scanlineWidth * glyphScale) / 2;
        const feather = Math.min(half * 0.75, 8 * glyphScale);
        scan.style.opacity = "1";
        scan.style.setProperty("--sweep-l", `${(x - half).toFixed(2)}px`);
        scan.style.setProperty(
          "--sweep-li",
          `${(x - half + feather).toFixed(2)}px`,
        );
        scan.style.setProperty(
          "--sweep-ri",
          `${(x + half - feather).toFixed(2)}px`,
        );
        scan.style.setProperty("--sweep-r", `${(x + half).toFixed(2)}px`);
      }
    };
    const stop = startFrameLoop(paint);
    return () => {
      stop();
      ro.disconnect();
    };
  }, [
    segment.id,
    segment.line_offset,
    glyphs,
    audioRef,
    clockRef,
    offset,
    palette.scanline,
    palette.scanlineWidth,
    palette.strokeWidth,
    hasClock,
    muted,
  ]);

  const pick = (word: WordTiming, e: React.MouseEvent) => {
    if (!onPick) return;
    e.stopPropagation();
    if (pickTimerRef?.current) window.clearTimeout(pickTimerRef.current);
    const { clientX, clientY } = e;
    const timer = window.setTimeout(() => {
      if (pickTimerRef) pickTimerRef.current = null;
      onPick(word, { clientX, clientY } as React.MouseEvent);
    }, 240);
    if (pickTimerRef) pickTimerRef.current = timer;
  };

  return (
    <div
      className={`karaoke-line${muted ? " muted" : ""}`}
      lang="ja"
      ref={rootRef}
    >
      <div className="karaoke-sweep">
        <div className="karaoke-layer before" ref={beforeRef}>
          <SweepLayer
            words={sweepWords}
            glyphs={glyphs}
            wordTimes={words}
            showFurigana={showFurigana}
            showRomaji={showRomaji}
            settings={settings}
            onPick={onPick ? pick : undefined}
          />
        </div>
        <div className="karaoke-layer after" ref={afterRef} aria-hidden>
          <SweepLayer
            words={sweepWords}
            glyphs={glyphs}
            wordTimes={words}
            showFurigana={showFurigana}
            showRomaji={showRomaji}
            settings={settings}
          />
        </div>
        <div className="karaoke-layer scan" ref={scanRef} aria-hidden>
          <SweepLayer
            words={sweepWords}
            glyphs={glyphs}
            wordTimes={words}
            showFurigana={showFurigana}
            showRomaji={showRomaji}
            settings={settings}
          />
        </div>
      </div>
    </div>
  );
}

function SweepLayer({
  words,
  glyphs,
  wordTimes,
  showFurigana,
  showRomaji,
  settings,
  onPick,
}: {
  words: SweepWord[];
  glyphs: SweepGlyph[];
  wordTimes: WordTiming[];
  showFurigana: boolean;
  showRomaji: boolean;
  settings: ReturnType<typeof useSettings>[0];
  onPick?: (word: WordTiming, e: React.MouseEvent) => void;
}) {
  return (
    <div className="karaoke-text-row">
      {words.map((word, wi) => {
        if (word.cue) {
          return (
            <span className="kword kcue" key={`cue-${wi}`} aria-hidden>
              <span className="surface">
                <span className="ruby-group">
                  <span className="furi blank" />
                  <span className="ruby-chars kcue-chars">
                    {word.groups.flatMap((group, gi) =>
                      glyphs.slice(group.from, group.to).map((_, k) => (
                        <span
                          className="kcue-dot"
                          key={`${gi}-${k}`}
                          data-gi={group.from + k}
                        />
                      )),
                    )}
                  </span>
                </span>
              </span>
            </span>
          );
        }
        const timing = wordTimes[word.wordIndex ?? wi];
        return (
          <span
            className="kword"
            key={wi}
            data-wi={word.wordIndex ?? wi}
            onClick={onPick && timing ? (e) => onPick(timing, e) : undefined}
          >
            <span className="surface">
              {word.groups.map((group, gi) => (
                <span className="ruby-group" key={gi}>
                  <span
                    className={`furi${group.reading && showFurigana ? "" : " blank"}`}
                  >
                    {group.reading && showFurigana ? group.reading : ""}
                  </span>
                  <span className="ruby-chars">
                    {glyphs.slice(group.from, group.to).map((ch, k) => (
                      <span
                        className="kch"
                        key={k}
                        data-gi={group.from + k}
                      >
                        {ch.ch}
                      </span>
                    ))}
                  </span>
                </span>
              ))}
            </span>
            {showRomaji && (
              <span className="kroma">{displayRomaji(timing, settings)}</span>
            )}
          </span>
        );
      })}
    </div>
  );
}
