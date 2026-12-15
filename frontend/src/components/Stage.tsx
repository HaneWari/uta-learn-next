import {
  useCallback,
  useRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import type { CSSProperties } from "react";
import type { Segment, SongData, StageBackground } from "../types";
import { useSyncEngine } from "../hooks/useSyncEngine";
import { usePlayback } from "../hooks/usePlayback";
import { resolveShortcut } from "../lib/shortcuts";
import type { ShortcutAction } from "../lib/shortcuts";
import { popUndo } from "../lib/saveQueue";
import { ShortcutHelp } from "./ShortcutHelp";
import { WordPopover } from "./WordPopover";
import type { WordHit } from "./WordPopover";
import { LyricsRail } from "./LyricsRail";
import { ShareCardModal } from "./ShareCardModal";
import { useViewStore } from "../store/viewStore";
import type { LayerKey } from "../store/viewStore";
import { Player } from "./Player";
import { LyricsDisplay } from "./LyricsDisplay";
import { VocabCards } from "./VocabCards";
import { KaraokeStage } from "./KaraokeStage";
import { useSettings } from "../lib/settings";
import { startFrameLoop } from "../lib/renderClock";

const SEEK_STEP = 3;

/** 谢幕卡:离结尾 6 秒开始,3 秒淡入后停留 3 秒(与 useSyncEngine 一致)。 */
const OUTRO_LEAD = 6;
const CURTAIN_FADE = 3;

/** CSS 动画跑的是墙上时钟,导出只能按虚拟时间逐帧推进,所以渲染模式下
 *  谢幕卡的淡入和舞台的退场改成由这里按虚拟时间写两个 CSS 变量。 */
const easeOut = (p: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, p)), 3);

/** URL flag names the export recorder uses for each layer. */
const LAYER_URL: Record<"furigana" | "romaji" | "next_line", string> = {
  furigana: "hidefurigana",
  romaji: "hideromaji",
  next_line: "hidenext",
};

interface Props {
  songData: SongData;
  song: string;
  /** video export: no chrome, no interaction affordances */
  render?: boolean;
  /** whether this dataset actually has an audio file */
  hasAudio?: boolean;
  /** paper theme, or the user's own image behind the stage */
  background?: StageBackground;
  /** persist card edits (disabled in render mode) */
  onPatchSegment?: (
    segId: number,
    body: Partial<Segment>,
  ) => Segment | undefined;
  /** persist the translation visibility flag (disabled in render mode) */
  onPatchTrans?: (hidden: boolean) => void;
  /** persist any other display layer (disabled in render mode) */
  onPatchView?: (view: Record<string, boolean>) => void;
  /** called after Ctrl+Z restores something, so the shell can toast it */
  onUndo?: (label: string) => void;
  /** 5.3.3 逐行微调: move the current line ±0.1 s */
  onNudgeLine?: (segmentId: number, delta: number) => void;
  /** 5.3.3 单行重新对齐 */
  onRealignLine?: (segmentId: number) => void;
  /** whether the whisper pack is installed (greys the realign button) */
  canRealign?: boolean;
  /** a realign job is running for this song */
  realigning?: boolean;
}

export function Stage({ songData, song, render = false, hasAudio, background, onPatchSegment, onPatchTrans, onPatchView, onUndo, onNudgeLine, onRealignLine, canRealign, realigning }: Props) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  /* Song-wide view state. It lives in `meta.view` on the server rather than in
     localStorage: a second browser, the pywebview window, or a copied dataset
     would otherwise disagree, and the export would silently use another
     layer set than the stage. The export page still accepts URL overrides
     because its recorder profile has no access to the dataset's own state. */
  const view = songData.meta.view ?? {};
  const url = new URLSearchParams(window.location.search);
  const bgProxy = render && url.get("bgproxy") === "1";
  const urlDuration = Number(url.get("duration") || 0);
  const renderTotal =
    render && Number.isFinite(urlDuration) && urlDuration > 0
      ? urlDuration
      : 0;
  const urlFlag = (name: string) => {
    const q = url.get(name);
    return q === null ? undefined : q === "1";
  };
  // the session state lives in the store now (§5.7); the priority order is
  // unchanged: this session's click → URL (recorder) → dataset → visible
  const storeHidden = useViewStore((s) => s.hidden);
  const toggleLayer = useViewStore((s) => s.toggle);
  const resetForSong = useViewStore((s) => s.resetForSong);
  useEffect(() => {
    resetForSong(song);
  }, [song, resetForSong]);

  const layerHidden = (
    key: LayerKey,
    urlName: string,
    hiddenByDefault = false,
  ): boolean => {
    const fromUrl = urlFlag(urlName);
    if (fromUrl !== undefined) return fromUrl;
    // 卡拉OK样式默认不显示罗马音,不沿用新歌默认显示里的“开”。
    // 用户手动切换后 store 里的 choice 优先,meta.view 只记录“关”。
    const fromDataset = hiddenByDefault ? true : view[key] === false;
    return storeHidden(song, key, fromDataset);
  };
  const cardsHidden = layerHidden("cards", "hidecards");
  const transFromUrl = urlFlag("hidetrans");
  const transHidden =
    transFromUrl !== undefined
      ? transFromUrl
      : layerHidden("translation", "hidetrans") ||
        !!songData.meta.trans_hidden;
  /* 卡拉OK样式默认隐藏罗马音，但用户在右键菜单里打开后要能跨刷新和导出
     保留下来。它和默认样式的 `romaji` 分开存一个显式开关。 */
  const karaokeRomajiHidden = (): boolean => {
    const fromUrl = urlFlag("hideromaji");
    if (fromUrl !== undefined) return fromUrl;
    const fromDataset =
      (songData.meta.view as Record<string, boolean> | undefined)
        ?.karaoke_romaji !== true;
    return storeHidden(song, "romaji", fromDataset);
  };

  // the refs keep the handlers stable while still reading the current
  // visibility — otherwise the keyboard listener is rebuilt every render.
  // Assigning inside an effect (not during render) keeps the hooks lint happy.
  const cardsHiddenRef = useRef(cardsHidden);
  const transHiddenRef = useRef(transHidden);
  useEffect(() => {
    cardsHiddenRef.current = cardsHidden;
    transHiddenRef.current = transHidden;
  }, [cardsHidden, transHidden]);

  // plain functions: they read the refs above, so the keyboard listener stays
  // stable without the memoisation the compiler could not preserve
const toggleCards = () => {
  const next = toggleLayer(song, "cards", cardsHiddenRef.current);
  onPatchView?.({ cards: !next });
};

const toggleTrans = () => {
  const next = toggleLayer(song, "translation", transHiddenRef.current);
  onPatchTrans?.(next);
};
  // hidden lines are left in the dataset but skipped everywhere the timeline
  // is consumed — the sync engine, the lyric display and the vocab row all
  // see the same filtered segment list, so a removed line just never plays.
  /* The sync engine keys its clock on `songData`. A fresh object on every
     render re-ran its effect and reset the virtual clock to 0, which made
     `?render=1` screenshot the first line for every frame of an export.
     Both values come straight from the dataset, so memoising on it is exact. */
  const visibleSegments = useMemo(
    () => songData.segments.filter((s) => !s.hidden),
    [songData],
  );
  const visibleData: SongData = useMemo(
    () => ({ ...songData, segments: visibleSegments }),
    [songData, visibleSegments],
  );
  /* 逐帧导出时把虚拟时钟同时交给背景视频:seek 返回 Promise,导出器会等
     seeked 后再截图,否则每一帧都可能截到上一帧的画面。 */
  const seekBgVideo = useCallback(async (t: number) => {
    const v = bgVideoRef.current;
    if (!v) return;
    if (v.readyState < 1) {
      await new Promise<void>((resolve) => {
        let done = false;
        let timer = 0;
        const finish = () => {
          if (done) return;
          done = true;
          if (timer) window.clearTimeout(timer);
          v.removeEventListener("loadedmetadata", finish);
          resolve();
        };
        v.addEventListener("loadedmetadata", finish, { once: true });
        timer = window.setTimeout(finish, 1200);
      });
    }
    if (!Number.isFinite(v.duration) || v.duration <= 0) return;
    const target = Math.max(0, t % v.duration);
    // 60 fps output advances time by 1/60 s; the old 0.02 s slack skipped
    // every other frame and made the background video visibly stutter.
    if (Math.abs(v.currentTime - target) < 0.001) return;
    v.pause();
    await new Promise<void>((resolve) => {
      let done = false;
      let timer = 0;
      const finish = () => {
        if (done) return;
        done = true;
        if (timer) window.clearTimeout(timer);
        v.removeEventListener("seeked", finish);
        resolve();
      };
      v.addEventListener("seeked", finish, { once: true });
      try {
        v.currentTime = target;
      } catch {
        finish();
      }
      // Under a parallel export the decoder can be busy; resolving at 150 ms
      // captured the previous frame and looked like dropped frames.
      timer = window.setTimeout(finish, 1000);
    });
  }, []);
  // the export page hands time over to the renderer frame by frame
  const { syncState, clockRef } = useSyncEngine(
    visibleData,
    audioRef,
    render,
    seekBgVideo,
    renderTotal || undefined,
  );
  const audioSrc = `/api/audio/${encodeURIComponent(song)}`;
  const bgUrl = bgProxy ? "/api/ui/background/render-media" : background?.url;
  const custom = background?.mode === "custom" && !!bgUrl;
  const customVideo = custom && background?.kind === "video";
  // The dataset's own flag wins; otherwise use the list endpoint's answer, and
  // only fall back to the timeline length for datasets built before the flag
  // existed. duration_seconds alone proves nothing about an audio file.
  const withAudio =
    hasAudio ?? songData.meta.has_audio ?? songData.meta.duration_seconds > 0;

  /* 播放时让背景视频跟着歌曲走:播放/暂停/跳转都对齐到同一时刻。
     导出模式交给上面的 seek,不使用墙钟。 */
  useEffect(() => {
    if (!customVideo || render) return;
    const audio = audioRef.current;
    const video = bgVideoRef.current;
    if (!video) return;
    if (!audio) {
      void video.play().catch(() => undefined);
      return;
    }
    const align = () => {
      if (!Number.isFinite(video.duration) || video.duration <= 0) return;
      video.currentTime = Math.max(0, audio.currentTime % video.duration);
    };
    const rate = () => {
      video.playbackRate = audio.playbackRate;
    };
    const onPlay = () => {
      align();
      rate();
      void video.play().catch(() => undefined);
    };
    const onPause = () => video.pause();
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("seeked", align);
    audio.addEventListener("ratechange", rate);
    if (!audio.paused) onPlay();
    return () => {
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("seeked", align);
      audio.removeEventListener("ratechange", rate);
      video.pause();
    };
  }, [customVideo, render, bgUrl]);

  const playback = usePlayback(audioRef, visibleSegments);
  const [helpOpen, setHelpOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareFocus, setShareFocus] = useState<number | null>(null);
  const [shareAnchor, setShareAnchor] = useState<number | null>(null);
  const [shareTime, setShareTime] = useState(0);
  const [wordHit, setWordHit] = useState<WordHit | null>(null);
  const [settings] = useSettings();
  const karaoke = settings.play_style === "karaoke";
  const bgDim = Math.min(
    100,
    Math.max(0, Number(karaoke ? settings.karaoke_bg_dim : settings.bg_dim) || 0),
  );
  const bgBlur = Math.min(
    100,
    Math.max(0, Number(karaoke ? settings.karaoke_bg_blur : settings.bg_blur) || 0),
  );
  // 0-100 的模糊强度映射到 0-36px;50 对应旧版默认的 18px。
  const bgBlurPx = bgBlur * 0.36;
  const bgVars = {
    "--bg-dim": String(bgDim / 100),
    "--bg-blur": `${bgBlurPx.toFixed(1)}px`,
    // 3 倍模糊半径刚好遮住高斯模糊的采样边,50% 时约等于旧版的 6% 外扩。
    "--bg-over": `${(bgBlurPx * 3 + 2).toFixed(1)}px`,
  } as CSSProperties;
  /* 渲染模式下谢幕卡的淡入和舞台退场按虚拟时间走(见 App.css 的
     render-mode):播放时它们是 CSS 动画,而导出是逐帧推进的,动画的墙上
     时钟对不上,成片里的谢幕卡会是突然出现的。
     必须留在 rAF 里:谢幕那几秒 React 不会每帧重渲染,只在提交时写值的话
     淡入会停在第一帧。两个变量每帧都写,包括还没进谢幕的时刻,这样
     `.outro` 同步加上的那一帧不会先落到 CSS 回退值上。 */
  const appRef = useRef<HTMLDivElement>(null);
  /* 和 useSyncEngine 算 `.outro` 的口径保持一致:duration_seconds 缺失时
     回退到末句的结束时间,否则两边对"离结尾 6 秒"的起点不一致。 */
  const totalSeconds =
    renderTotal ||
    songData.meta.duration_seconds ||
    songData.segments[songData.segments.length - 1]?.end ||
    0;
  useLayoutEffect(() => {
    if (!render) return;
    const paint = () => {
      const el = appRef.current;
      const since = totalSeconds > 0
        ? clockRef.current - (totalSeconds - OUTRO_LEAD)
        : 0;
      // 默认样式的歌词/卡片淡入也改由虚拟时间驱动:导出时 CSS 动画被整体
      // 停掉,按墙上时钟播放的动画会截到 opacity 0 的那一帧。这里把「这一
      // 句已经唱了多久」写进变量,样式表再换算成透明度。
      const seg = visibleSegments[syncState.displayIndex];
      // 应用内播放时 .cur-block 在 displayIndex 变化的那一刻重新挂载并
      // 播放 riseIn 动画：第一句从 0 开始；后面的句子是在上一句结束
      // （包括逐行偏移）时切过来，而不是等下一句的 start。导出必须用同一
      // 个起点，否则句间有间隙时主歌词淡入会比应用内延迟。
      const displayIndex = syncState.displayIndex;
      const prevSeg =
        displayIndex > 0 ? visibleSegments[displayIndex - 1] : null;
      const entered =
        displayIndex === 0
          ? 0
          : prevSeg
            ? prevSeg.end + (prevSeg.line_offset ?? 0)
            : (seg?.start ?? 0);
      const line = seg ? Math.max(0, clockRef.current - entered) : 0;
      // 下一句在换句瞬间重新挂载并淡入，和应用内 .next-body 的切换同步。
      const nextIn = Math.max(0, clockRef.current - entered);
      // 默认样式的舞台退场是 1.4 秒,卡拉OK样式是 0.3 秒
      const fade = karaoke ? 0.3 : 1.4;
      if (el) {
        el.style.setProperty("--line-in", line.toFixed(3));
        el.style.setProperty("--row-in", line.toFixed(3));
        el.style.setProperty("--next-in", nextIn.toFixed(3));
        el.style.setProperty(
          "--curtain-op",
          since > 0 ? easeOut(since / CURTAIN_FADE).toFixed(3) : "0",
        );
        el.style.setProperty(
          "--stage-op",
          since > 0 ? (1 - Math.min(1, since / fade)).toFixed(3) : "1",
        );
      }
    };
    return startFrameLoop(paint);
  }, [
    render,
    totalSeconds,
    clockRef,
    karaoke,
    visibleSegments,
    syncState.displayIndex,
  ]);
  const [karaokeMenu, setKaraokeMenu] = useState<
    { x: number; y: number } | null
  >(null);
  // 右键菜单要在“点空白处”自动收回,和词条卡片的菜单保持同一交互
  useEffect(() => {
    if (!karaokeMenu) return;
    const close = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest(".ctx-menu")) return;
      setKaraokeMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setKaraokeMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [karaokeMenu]);
  // the whole-song rail is off by default (the stage stays clean), and the
  // store lets the shortcut and the rail button agree
  const railOpen = useViewStore((s) => s.railOpen);
  const setRailOpen = useViewStore((s) => s.setRail);

  // A plain function, refreshed every render through a ref: the keyboard
  // listener then reads the *current* closure without being rebuilt, and the
  // compiler keeps its ability to optimise the component.
  const handleAction = (action: ShortcutAction) => {
      const audio = audioRef.current;
      const at = visibleSegments[syncState.displayIndex];
      switch (action) {
        case "toggle-play":
          if (!audio) return;
          if (audio.paused) void audio.play();
          else audio.pause();
          return;
        case "seek-back":
          if (audio) audio.currentTime = Math.max(0, audio.currentTime - SEEK_STEP);
          return;
        case "seek-forward":
          if (audio) {
            audio.currentTime = Math.min(
              audio.duration || 0,
              audio.currentTime + SEEK_STEP,
            );
          }
          return;
        case "prev-line":
        case "next-line": {
          if (!audio) return;
          const dir = action === "prev-line" ? -1 : 1;
          const index = Math.min(
            visibleSegments.length - 1,
            Math.max(0, syncState.displayIndex + dir),
          );
          audio.currentTime = visibleSegments[index]?.start ?? 0;
          return;
        }
        case "rate-down":
          playback.stepRate(-1);
          return;
        case "rate-up":
          playback.stepRate(1);
          return;
        case "loop-line":
          playback.toggleLoop(at ?? null);
          return;
        case "shadow":
          playback.toggleShadow();
          return;
        case "toggle-trans":
          toggleTrans();
          return;
        case "toggle-cards":
          toggleCards();
          return;
        case "help":
          setHelpOpen(true);
          return;
        case "close":
          setHelpOpen(false);
          return;
        case "undo": {
          // replay the newest snapshot through the same PATCH route the edit
          // went through, so undo can never take a side channel
          const entry = popUndo(song);
          if (!entry || !onPatchSegment) return;
          onPatchSegment(entry.segmentId, entry.restore as Partial<Segment>);
          onUndo?.(entry.label);
          return;
        }
      }
  };

  const actionRef = useRef(handleAction);
  useEffect(() => {
    actionRef.current = handleAction;
  });

  useEffect(() => {
    // 分享卡片是模态编辑器,舞台快捷键在它打开时全部让位。
    if (render || shareOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const action = resolveShortcut(e);
      if (!action) return;
      // Space would otherwise scroll, arrows would scroll, "?" types nothing
      if (action !== "undo") e.preventDefault();
      actionRef.current(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [render, shareOpen]);

  return (
    <div
      ref={appRef}
      className={`app${render ? " render-mode" : ""}${karaoke ? " karaoke-style" : ""}${syncState.outro ? " outro" : ""}`}
      data-bg={custom ? "custom" : "default"}
      style={bgVars}
    >
      {custom &&
        (customVideo ? (
          <video
            ref={bgVideoRef}
            className="bg-photo bg-video"
            src={bgUrl ?? undefined}
            muted
            loop
            playsInline
            preload="auto"
            aria-hidden
          />
        ) : (
          <div
            className="bg-photo"
            style={{ backgroundImage: `url("${bgUrl}")` }}
            aria-hidden
          />
        ))}
      <div className="grain" />

      <div className="stage-title">
        <span className="stage-title-main">{songData.meta.title}</span>
        {songData.meta.artist && (
          <span className="stage-title-artist">{songData.meta.artist}</span>
        )}
      </div>

      {/* 卡拉OK样式在导出时连底部播放控制栏一起消失 */}
      {!(karaoke && render) && (
        <Player
          audioRef={audioRef}
          audioSrc={audioSrc}
          hasAudio={withAudio}
          render={render}
          clockRef={clockRef}
          totalDuration={totalSeconds}
          timeOffset={songData.meta.time_offset ?? 0}
          rate={playback.rate}
          onRate={playback.setRate}
          looping={!!playback.loopSegment}
          shadow={playback.shadow}
          onToggleLoop={() => playback.toggleLoop(visibleSegments[syncState.displayIndex] ?? null)}
          onToggleShadow={playback.toggleShadow}
          abLoop={playback.abLoop}
          onAbLoop={playback.setAbLoop}
        />
      )}

      <main className="main">
        {karaoke ? (
          <KaraokeStage
            segments={visibleSegments}
            syncState={syncState}
            audioRef={audioRef}
            clockRef={clockRef}
            offset={songData.meta.time_offset ?? 0}
            color={settings.karaoke_color}
            showFurigana={!layerHidden("furigana", "hidefurigana")}
            showRomaji={!karaokeRomajiHidden()}
            showTranslation={!transHidden}
            song={song}
            onPatch={render ? undefined : onPatchSegment}
            onNudgeLine={render ? undefined : onNudgeLine}
            onRealignLine={render ? undefined : onRealignLine}
            canRealign={canRealign ?? false}
            realigning={realigning ?? false}
            onWordClick={render ? undefined : setWordHit}
            onContextMenu={
              render
                ? undefined
                : (e) => {
                    // 编辑歌词时保留输入框自己的右键菜单(复制/粘贴)
                    if ((e.target as HTMLElement).closest(".lyr-edit")) return;
                    e.preventDefault();
                    setKaraokeMenu({ x: e.clientX, y: e.clientY });
                  }
            }
          />
        ) : (
        <LyricsDisplay
          segments={visibleSegments}
          syncState={syncState}
          audioRef={audioRef}
          clockRef={clockRef}
          offset={songData.meta.time_offset ?? 0}
          transHidden={transHidden}
          onPatch={render ? undefined : onPatchSegment}
          onWordClick={render ? undefined : setWordHit}
          song={song}
          layers={{
            showFurigana: !layerHidden("furigana", "hidefurigana"),
            showRomaji: !layerHidden("romaji", "hideromaji"),
            showNext: !layerHidden("next_line", "hidenext"),
          }}
          onNudgeLine={render ? undefined : onNudgeLine}
          onRealign={render ? undefined : onRealignLine}
          canRealign={canRealign ?? false}
          realigning={realigning ?? false}
          onSeekLine={
            render
              ? undefined
              : (seg) => {
                  const a = audioRef.current;
                  if (!a) return;
                  a.currentTime = Math.max(0, seg.start - 0.05);
                  void a.play();
                }
          }
        />
        )}
        {/* the export recorder must never carry the collapsed bar, so the
            whole row is unmounted in render mode when cards are hidden */}
        {!karaoke && !(render && cardsHidden) && (
          <VocabCards
            segment={visibleSegments[syncState.displayIndex] ?? null}
            song={song}
            songTitle={songData.meta.title}
            hidden={cardsHidden}
            onToggleHidden={toggleCards}
            transHidden={transHidden}
            onToggleTrans={render ? undefined : toggleTrans}
            layers={{
              furigana: !layerHidden("furigana", "hidefurigana"),
              romaji: !layerHidden("romaji", "hideromaji"),
              next_line: !layerHidden("next_line", "hidenext"),
            }}
            onToggleLayer={
              render
                ? undefined
                : (key) => {
                    const currentHidden = layerHidden(key, LAYER_URL[key]);
                    const nextHidden = toggleLayer(
                      song,
                      key as LayerKey,
                      currentHidden,
                    );
                    if (key === "romaji") {
                      // 两种样式共用同一套会话开关；显式选择也同步写入两边，
                      // 避免切换样式后界面显示罗马音、导出却仍按旧状态隐藏。
                      onPatchView?.({
                        romaji: !nextHidden,
                        karaoke_romaji: !nextHidden,
                      });
                    } else {
                      onPatchView?.({ [key]: !nextHidden });
                    }
                  }
            }
            onPatch={
              render || !onPatchSegment
                ? undefined
                : (patch) =>
                    onPatchSegment(
                      visibleSegments[syncState.displayIndex].id,
                      patch,
                    )
            }
          />
        )}
      </main>

      {!render && (
        <LyricsRail
          segments={visibleSegments}
          activeId={visibleSegments[syncState.displayIndex]?.id ?? null}
          open={railOpen}
          onOpen={() => setRailOpen(true)}
          onClose={() => setRailOpen(false)}
          onShare={(segmentId) => {
            const currentId =
              visibleSegments[syncState.displayIndex]?.id ?? null;
            setShareTime(audioRef.current?.currentTime ?? 0);
            setShareAnchor(segmentId ?? currentId);
            setShareFocus(segmentId ?? currentId);
            setShareOpen(true);
            setRailOpen(false);
          }}
          onSeek={(seg) => {
            const a = audioRef.current;
            if (a) {
              a.currentTime = Math.max(0, seg.start - 0.05);
              void a.play();
            }
          }}
        />
      )}

      {shareOpen && !render && (
        <ShareCardModal
          songData={songData}
          song={song}
          initialFocusId={shareFocus}
          anchorSegmentId={shareAnchor}
          currentTime={shareTime}
          onClose={() => setShareOpen(false)}
        />
      )}

      {karaokeMenu && !render && (
        <div
          className="ctx-menu"
          style={{ left: karaokeMenu.x, top: karaokeMenu.y }}
          role="menu"
        >
          <button
            className="ctx-item"
            onClick={() => {
              const hidden = layerHidden("furigana", "hidefurigana");
              const next = toggleLayer(song, "furigana", hidden);
              onPatchView?.({ furigana: !next });
              setKaraokeMenu(null);
            }}
          >
            {layerHidden("furigana", "hidefurigana") ? "显示注音" : "隐藏注音"}
          </button>
          <button
            className="ctx-item"
            onClick={() => {
              const hidden = karaokeRomajiHidden();
              const next = toggleLayer(song, "romaji", hidden);
              onPatchView?.({ romaji: !next, karaoke_romaji: !next });
              setKaraokeMenu(null);
            }}
          >
            {karaokeRomajiHidden()
              ? "显示罗马音"
              : "隐藏罗马音"}
          </button>
          <button
            className="ctx-item"
            onClick={() => {
              setKaraokeMenu(null);
              toggleTrans();
            }}
          >
            {transHidden ? "显示中文翻译" : "隐藏中文翻译"}
          </button>
        </div>
      )}

      <div className="curtain" aria-hidden={!syncState.outro}>
        <span className="curtain-mark">唄</span>
        <span className="curtain-title">{songData.meta.title}</span>
        <span className="curtain-sub">{songData.meta.artist}</span>
        <span className="curtain-tail">UTA LEARN NEXT</span>
      </div>

      {helpOpen && <ShortcutHelp onClose={() => setHelpOpen(false)} />}
      {wordHit && (
        <WordPopover
          hit={wordHit}
          song={song}
          songTitle={songData.meta.title}
          onClose={() => setWordHit(null)}
          onSeek={() => {
            const a = audioRef.current;
            if (a) {
              a.currentTime = Math.max(0, wordHit.segment.start - 0.05);
              void a.play();
            }
            setWordHit(null);
          }}
        />
      )}
    </div>
  );
}
