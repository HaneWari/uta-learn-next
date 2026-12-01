import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DragEvent, MouseEvent as ReactMouseEvent } from "react";
import { createPortal } from "react-dom";
import type { SongData } from "../types";
import {
  JP_FONT_LABEL,
  JP_FONT_ORDER,
  ZH_FONT_LABEL,
  ZH_FONT_ORDER,
  ensureUiFontsLoaded,
} from "../lib/fonts";
import { useSettings } from "../lib/settings";
import { analyzeCover, syntheticAnalysis } from "../lib/share/color";
import type { CoverAnalysis } from "../lib/share/color";
import {
  BLUR_LABEL,
  DARK_LABEL,
  LINE_GAP_MULT,
  PROGRESS_STYLE_LABEL,
  RATIO_LABEL,
  STYLE_LABEL,
  STYLE_ORDER,
  TEMPLATE_INFO,
  TEMPLATE_ORDER,
  anchorId,
  buildShareDoc,
  clockText,
  defaultShareState,
  scopeIds,
  todayText,
} from "../lib/share/model";
import {
  loadImage,
  loadShareCover,
  loadShareState,
  saveShareCover,
  saveShareState,
  coverFromFile,
} from "../lib/share/storage";
import {
  renderShareCard,
  renderShareThumb,
} from "../lib/share/render";
import type {
  ShareCardState,
  ShareExtras,
  ShareRenderResult,
  ShareTemplate,
} from "../lib/share/types";
import "./ShareCardModal.css";

type Tab = "content" | "template" | "color" | "type" | "extra";

interface Props {
  songData: SongData;
  song: string;
  /** 从歌词列表的「分享这一句」进入时,要重点标出的行 id */
  initialFocusId?: number | null;
  /** 打开时舞台正在唱的那一行,用于快捷范围里的「这一句」 */
  anchorSegmentId?: number | null;
  /** 播放位置,让进度条从用户听到的地方开始 */
  currentTime?: number;
  onClose: () => void;
}

const TABS: { id: Tab; label: string }[] = [
  { id: "content", label: "内容" },
  { id: "template", label: "模板" },
  { id: "color", label: "配色" },
  { id: "type", label: "文字" },
  { id: "extra", label: "附加" },
];

const EXPORT_SIZES = [1080, 1620, 2160];

const PRESETS: { name: string; hex: string }[] = [
  { name: "朱砂", hex: "#D9552B" },
  { name: "夜蓝", hex: "#315A8C" },
  { name: "苔绿", hex: "#4F7458" },
  { name: "墨灰", hex: "#5A5450" },
  { name: "樱", hex: "#D98A9A" },
  { name: "暮金", hex: "#B58A45" },
];

function initialState(
  songData: SongData,
  song: string,
  focusId: number | null,
  currentTime: number,
): ShareCardState {
  const saved = loadShareState(song);
  const duration = songData.meta.duration_seconds ?? 0;
  const hasFocus = focusId != null && songData.segments.some((s) => s.id === focusId);
  return {
    ...saved,
    ratio: TEMPLATE_INFO[saved.template].ratios.includes(saved.ratio)
      ? saved.ratio
      : TEMPLATE_INFO[saved.template].defaultRatio,
    pick: hasFocus ? [focusId] : null,
    focus: hasFocus ? [focusId] : [],
    extras: {
      ...saved.extras,
      dateText: saved.extras.dateText || todayText(),
      cur:
        saved.extras.cur && saved.extras.cur !== "0:00"
          ? saved.extras.cur
          : clockText(currentTime),
      dur:
        saved.extras.dur && saved.extras.dur !== "0:00"
          ? saved.extras.dur
          : clockText(duration),
      link: saved.extras.link || (songData.meta.youtube_url ?? "").trim(),
      source: saved.extras.source || (songData.meta.artist ?? "").trim(),
    },
  };
}

function safeName(title: string): string {
  const base = title
      .replace(/[\\/:*?"<>|\p{Cc}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);
  return base || "歌词卡片";
}

function readError(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function Toggle({
  label,
  checked,
  onChange,
  hint,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  hint?: string;
}) {
  return (
    <label className="sc-toggle" title={hint}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span className="sc-toggle-track" aria-hidden>
        <span />
      </span>
      <span className="sc-toggle-label">{label}</span>
    </label>
  );
}

function Seg<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
  ariaLabel: string;
}) {
  return (
    <div className="sc-seg" role="group" aria-label={ariaLabel}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          className={option.value === value ? "on" : ""}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function TemplateThumb({
  template,
  canvasRef,
}: {
  template: ShareTemplate;
  canvasRef: (el: HTMLCanvasElement | null) => void;
}) {
  return (
    <canvas
      ref={canvasRef}
      className="sc-thumb"
      width={160}
      height={200}
      aria-hidden
      data-template={template}
    />
  );
}

export function ShareCardModal({
  songData,
  song,
  initialFocusId = null,
  anchorSegmentId = null,
  currentTime = 0,
  onClose,
}: Props) {
  const [settings] = useSettings();
  const doc = useMemo(() => buildShareDoc(songData, settings), [songData, settings]);
  const [state, setState] = useState<ShareCardState>(() =>
    initialState(songData, song, initialFocusId, currentTime),
  );
  const [tab, setTab] = useState<Tab>("content");
  const [cover, setCover] = useState<HTMLImageElement | null>(null);
  const [coverDataUrl, setCoverDataUrl] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<CoverAnalysis | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [exportSize, setExportSize] = useState(1080);
  const [result, setResult] = useState<ShareRenderResult | null>(null);
  const [fontEpoch, setFontEpoch] = useState(0);

  const previewRef = useRef<HTMLCanvasElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const thumbRefs = useRef<Partial<Record<ShareTemplate, HTMLCanvasElement | null>>>({});
  const renderFrame = useRef<number | null>(null);

  const patch = useCallback((next: Partial<ShareCardState>) => {
    setState((prev) => ({ ...prev, ...next }));
  }, []);

  const patchExtra = useCallback((next: Partial<ShareExtras>) => {
    setState((prev) => ({ ...prev, extras: { ...prev.extras, ...next } }));
  }, []);

  const data = useMemo(
    () => (analysis ? { cover, analysis } : { cover, analysis: null }),
    [cover, analysis],
  );

  // 分享卡的非歌词文字固定用 Klee One / 霞鹜文楷;canvas 不会因为字体名
  // 出现在 ctx.font 里就自动加载 @font-face,加载完成后再重绘一次预览。
  useEffect(() => {
    let alive = true;
    void ensureUiFontsLoaded().then(() => {
      if (alive) setFontEpoch((n) => n + 1);
    });
    return () => {
      alive = false;
    };
  }, []);

  // 恢复这首歌上次用的封面,但不改动已保存的配色。
  useEffect(() => {
    const saved = loadShareCover(song);
    if (!saved) return;
    let alive = true;
    void loadImage(saved)
      .then((image) => {
        if (!alive) return;
        setCover(image);
        setCoverDataUrl(saved);
        setAnalysis(analyzeCover(image));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [song]);

  // 设计状态等滑块停下来再写,不跟着每一帧保存。
  useEffect(() => {
    const timer = window.setTimeout(() => saveShareState(song, state), 300);
    return () => window.clearTimeout(timer);
  }, [song, state]);

  // 同一帧里渲染大预览和六个模板缩略图。
  useEffect(() => {
    if (renderFrame.current !== null) cancelAnimationFrame(renderFrame.current);
    renderFrame.current = requestAnimationFrame(() => {
      const canvas = previewRef.current;
      if (!canvas) return;
      try {
        setResult(
          renderShareCard(canvas, doc, state, data, {
            scale: 1.6,
            maxArea: 3_600_000,
          }),
        );
      } catch (e) {
        setNote(`预览失败:${readError(e)}`);
      }
      for (const template of TEMPLATE_ORDER) {
        const thumb = thumbRefs.current[template];
        if (!thumb) continue;
        try {
          renderShareThumb(thumb, doc, state, data, template);
        } catch {
          /* 缩略图出错不能把编辑器带崩 */
        }
      }
    });
    return () => {
      if (renderFrame.current !== null) cancelAnimationFrame(renderFrame.current);
    };
  }, [doc, state, data, tab, fontEpoch]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const applyCover = useCallback(
    async (file: Blob) => {
      setCoverBusy(true);
      setNote(null);
      try {
        const { dataUrl, image } = await coverFromFile(file);
        const next = analyzeCover(image);
        setCover(image);
        setCoverDataUrl(dataUrl);
        setAnalysis(next);
        saveShareCover(song, dataUrl);
        const swatch = next.swatches[next.defaultIndex] ?? next.swatches[0];
        if (swatch) setState((prev) => ({ ...prev, seed: swatch.hex }));
      } catch (e) {
        setNote(readError(e));
      } finally {
        setCoverBusy(false);
      }
    },
    [song],
  );

  const applyStageBackground = useCallback(async () => {
    setCoverBusy(true);
    setNote(null);
    try {
      const res = await fetch(`/api/ui/background/image?t=${Date.now()}`);
      if (!res.ok) throw new Error("播放页里没有可用的背景图片");
      await applyCover(await res.blob());
    } catch (e) {
      setNote(readError(e));
    } finally {
      setCoverBusy(false);
    }
  }, [applyCover]);

  const removeCover = useCallback(() => {
    setCover(null);
    setCoverDataUrl(null);
    setAnalysis(null);
    saveShareCover(song, null);
  }, [song]);

  const onDrop = useCallback(
    (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      setDragOver(false);
      const file = Array.from(e.dataTransfer.files).find((f) =>
        f.type.startsWith("image/"),
      );
      if (file) void applyCover(file);
    },
    [applyCover],
  );

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = Array.from(e.clipboardData?.items ?? []).find((i) =>
        i.type.startsWith("image/"),
      );
      const file = item?.getAsFile();
      if (!file) return;
      e.preventDefault();
      void applyCover(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [applyCover]);

  const toggleFocus = useCallback(
    (id: number) => {
      setState((prev) => {
        const focused = prev.focus.includes(id);
        const focus = focused
          ? prev.focus.filter((x) => x !== id)
          : [...prev.focus, id];
        const current =
          prev.pick ?? doc.lines.map((line) => line.id);
        const pick = current.includes(id) ? prev.pick : [...current, id];
        return { ...prev, focus, pick };
      });
    },
    [doc.lines],
  );

  const onPreviewClick = useCallback(
    (e: ReactMouseEvent<HTMLCanvasElement>) => {
      const canvas = previewRef.current;
      if (!canvas || !result) return;
      const rect = canvas.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * result.width;
      const y = ((e.clientY - rect.top) / rect.height) * result.height;
      const hit = result.hits.find(
        (h) => x >= h.x && x <= h.x + h.w && y >= h.y && y <= h.y + h.h,
      );
      if (hit) toggleFocus(hit.id);
    },
    [result, toggleFocus],
  );

  const exportBlob = useCallback(
    async (size: number): Promise<Blob> => {
      const canvas = document.createElement("canvas");
      renderShareCard(canvas, doc, state, data, {
        scale: size / 540,
        maxArea: 26_000_000,
      });
      return new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error("图片生成失败"))),
          "image/png",
        );
      });
    },
    [data, doc, state],
  );

  const download = useCallback(async () => {
    setBusy(true);
    setNote(null);
    try {
      const blob = await exportBlob(exportSize);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${safeName(doc.title)}-${todayText().replace(/\./g, "")}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      setNote(`已导出 ${Math.round(blob.size / 1024)} KB`);
    } catch (e) {
      setNote(readError(e));
    } finally {
      setBusy(false);
    }
  }, [doc.title, exportBlob, exportSize]);

  const copy = useCallback(async () => {
    setBusy(true);
    setNote(null);
    try {
      if (
        typeof ClipboardItem === "undefined" ||
        !navigator.clipboard?.write
      ) {
        throw new Error("当前窗口不支持复制图片,请使用下载");
      }
      const blob = await exportBlob(exportSize);
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
      setNote("已复制到剪贴板");
    } catch (e) {
      setNote(readError(e));
    } finally {
      setBusy(false);
    }
  }, [exportBlob, exportSize]);

  const share = useCallback(async () => {
    setBusy(true);
    setNote(null);
    try {
      const blob = await exportBlob(exportSize);
      const file = new File(
        [blob],
        `${safeName(doc.title)}.png`,
        { type: "image/png" },
      );
      if (!navigator.canShare?.({ files: [file] })) {
        throw new Error("当前系统不支持图片分享,请使用下载");
      }
      await navigator.share({ files: [file], title: doc.title });
    } catch (e) {
      setNote(readError(e));
    } finally {
      setBusy(false);
    }
  }, [doc.title, exportBlob, exportSize]);

  const canShare =
    typeof navigator !== "undefined" &&
    typeof navigator.canShare === "function" &&
    typeof navigator.share === "function";

  const focused = useMemo(() => new Set(state.focus), [state.focus]);
  const included = useMemo(
    () =>
      state.pick === null || state.pick.length === 0
        ? null
        : new Set(state.pick),
    [state.pick],
  );
  const anchor = anchorId(
    doc,
    initialFocusId ?? anchorSegmentId ?? state.focus[0] ?? null,
  );
  const info = TEMPLATE_INFO[state.template];
  const extras = state.extras;
  const swatches = analysis?.swatches ?? syntheticAnalysis(state.seed).swatches;

  const setTemplate = (template: ShareTemplate) => {
    const nextInfo = TEMPLATE_INFO[template];
    patch({
      template,
      // 舞台模板本来就是居中卡,标题栏也居中;切过去时保持左对齐会像事故。
      align:
        template === "stage" && state.template !== "stage"
          ? "center"
          : state.align,
      ratio: nextInfo.ratios.includes(state.ratio)
        ? state.ratio
        : nextInfo.defaultRatio,
    });
  };

  const setScope = (scope: "one" | "near" | "all") => {
    const ids = scopeIds(doc, scope, anchor);
    setState((prev) => ({
      ...prev,
      pick: ids,
      focus: scope === "all" || anchor === null ? [] : [anchor],
    }));
  };

  const toggleLine = (id: number, next: boolean) => {
    setState((prev) => {
      const current = prev.pick ?? doc.lines.map((line) => line.id);
      const ids = next
        ? [...current, id]
        : current.filter((x) => x !== id);
      if (!ids.length) return prev;
      return {
        ...prev,
        pick: ids,
        focus: prev.focus.filter((x) => ids.includes(x)),
      };
    });
  };

  const resetDesign = () => {
    const base = defaultShareState();
    setState((prev) => ({
      ...base,
      seed: analysis?.swatches[0]?.hex ?? base.seed,
      pick: prev.pick,
      focus: prev.focus,
      extras: {
        ...base.extras,
        dateText: todayText(),
        cur: prev.extras.cur,
        dur: prev.extras.dur,
        link: prev.extras.link,
        source: prev.extras.source,
      },
    }));
    setNote("已恢复默认样式");
  };

  return createPortal(
    <div
      className="share-card-modal"
      role="dialog"
      aria-modal="true"
      aria-label="歌词分享卡片"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="share-card-dialog">
        <header className="share-card-head">
          <div className="sc-head-title">
            <span className="sc-head-mark">唄</span>
            <div>
              <h2>歌词分享卡片</h2>
              <p>
                {doc.title || "未命名"}
                {doc.artist ? ` · ${doc.artist}` : ""} · 本机生成,不上传
              </p>
            </div>
          </div>
          <div className="sc-head-actions">
            <button type="button" className="sc-ghost" onClick={resetDesign}>
              恢复默认
            </button>
            <button
              type="button"
              className="sc-close"
              onClick={onClose}
              aria-label="关闭分享卡片"
            >
              ×
            </button>
          </div>
        </header>

        <div className="share-card-body">
          <section className="share-card-preview-pane">
            <div
              className={`share-card-preview-wrap${dragOver ? " drop" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={onDrop}
            >
              <canvas
                ref={previewRef}
                className="share-card-preview"
                onClick={onPreviewClick}
                aria-label="歌词卡片预览,点击句子设为重点"
              />
              {!doc.lines.length && (
                <p className="sc-empty">这首歌没有可分享的歌词</p>
              )}
              {coverBusy && <div className="sc-preview-busy">正在处理封面…</div>}
            </div>
            <div className="sc-preview-meta">
              <span className="sc-mono">
                {result ? `${result.pixelWidth} × ${result.pixelHeight} px` : "—"}
              </span>
              {result && result.dropped > 0 && (
                <span className="sc-warn">
                  固定比例放不下,已自动省略 {result.dropped} 句
                </span>
              )}
              <span className="sc-hint">点击图上句子可设为重点</span>
            </div>
            <div className="sc-export-row">
              <select
                value={exportSize}
                onChange={(e) => setExportSize(Number(e.target.value))}
                aria-label="导出尺寸"
              >
                {EXPORT_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size} px
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="sc-primary"
                disabled={busy}
                onClick={() => void download()}
              >
                {busy ? "处理中…" : "下载 PNG"}
              </button>
              <button
                type="button"
                className="sc-secondary"
                disabled={busy}
                onClick={() => void copy()}
              >
                复制图片
              </button>
              {canShare && (
                <button
                  type="button"
                  className="sc-secondary"
                  disabled={busy}
                  onClick={() => void share()}
                >
                  分享
                </button>
              )}
            </div>
            {note && (
              <p className="sc-note" role="status">
                {note}
              </p>
            )}
          </section>

          <section className="share-card-panel">
            <div className="sc-tabs" role="tablist" aria-label="卡片设置">
              {TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  className={tab === item.id ? "on" : ""}
                  onClick={() => setTab(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="sc-panel-body">
              {tab === "content" && (
                <>
                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>收录范围</h3>
                      <span className="sc-count">
                        {included ? included.size : doc.lines.length} 句
                      </span>
                    </div>
                    <div className="sc-quick">
                      <button type="button" onClick={() => setScope("all")}>
                        全曲
                      </button>
                      <button
                        type="button"
                        onClick={() => setScope("one")}
                        disabled={anchor === null}
                      >
                        仅这一句
                      </button>
                      <button
                        type="button"
                        onClick={() => setScope("near")}
                        disabled={anchor === null}
                      >
                        当前及后两句
                      </button>
                      <button
                        type="button"
                        onClick={() => patch({ focus: [] })}
                        disabled={!state.focus.length}
                      >
                        清除重点
                      </button>
                    </div>
                    <div className="sc-line-list">
                      {doc.lines.map((line, index) => {
                        const checked =
                          included === null || included.has(line.id);
                        const isFocus = focused.has(line.id);
                        return (
                          <div
                            key={line.id}
                            className={`sc-line-row${checked ? "" : " off"}${isFocus ? " focus" : ""}`}
                          >
                            <label className="sc-line-check">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  toggleLine(line.id, e.target.checked)
                                }
                              />
                            </label>
                            <button
                              type="button"
                              className="sc-line-main"
                              onClick={() => toggleFocus(line.id)}
                              title="设为/取消重点句"
                            >
                              <span className="sc-line-num">{index + 1}</span>
                              <span className="sc-line-text">
                                {line.plain}
                                {line.translation && (
                                  <small>{line.translation}</small>
                                )}
                              </span>
                            </button>
                            <button
                              type="button"
                              className={`sc-star${isFocus ? " on" : ""}`}
                              onClick={() => toggleFocus(line.id)}
                              aria-label={isFocus ? "取消重点句" : "设为重点句"}
                              title={isFocus ? "取消重点句" : "设为重点句"}
                            >
                              ★
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  <div className="sc-section">
                    <h3>显示内容</h3>
                    <div className="sc-toggle-grid">
                      <Toggle
                        label="中文翻译"
                        checked={state.showTrans}
                        onChange={(showTrans) => patch({ showTrans })}
                      />
                      <Toggle
                        label="罗马音"
                        checked={state.showRomaji}
                        onChange={(showRomaji) => patch({ showRomaji })}
                      />
                      <Toggle
                        label="振假名"
                        checked={state.showRuby}
                        onChange={(showRuby) => patch({ showRuby })}
                      />
                      <Toggle
                        label="歌名"
                        checked={state.showTitle}
                        onChange={(showTitle) => patch({ showTitle })}
                      />
                      <Toggle
                        label="歌手"
                        checked={state.showArtist}
                        onChange={(showArtist) => patch({ showArtist })}
                      />
                      <Toggle
                        label="生词卡"
                        checked={extras.vocab}
                        onChange={(vocab) => patchExtra({ vocab })}
                        hint="从重点句里挑最多 3 个生词"
                      />
                    </div>
                    {!info.vocab && extras.vocab && (
                      <p className="sc-help">当前模板不绘制生词卡。</p>
                    )}
                  </div>

                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>封面</h3>
                      {coverDataUrl && (
                        <button
                          type="button"
                          className="sc-link"
                          onClick={removeCover}
                        >
                          移除封面
                        </button>
                      )}
                    </div>
                    <div className="sc-cover-row">
                      <button
                        type="button"
                        className="sc-cover-card"
                        onClick={() => fileRef.current?.click()}
                        disabled={coverBusy}
                      >
                        {coverDataUrl ? (
                          <img src={coverDataUrl} alt="" />
                        ) : (
                          <span className="sc-cover-empty">默认封面</span>
                        )}
                        <span>
                          <strong>{coverDataUrl ? "更换封面" : "选择封面"}</strong>
                          <small>点此选图,也可以拖入或 Ctrl+V 粘贴</small>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="sc-secondary"
                        onClick={() => void applyStageBackground()}
                        disabled={coverBusy}
                      >
                        用播放页背景
                      </button>
                    </div>
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/*"
                      hidden
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) void applyCover(file);
                        e.target.value = "";
                      }}
                    />
                    <p className="sc-help">
                      封面只用于本机取色与绘图。没有封面时,会按歌名生成一张默认画面。
                    </p>
                  </div>
                </>
              )}

              {tab === "template" && (
                <>
                  <div className="sc-section">
                    <h3>模板</h3>
                    <div className="sc-tile-grid">
                      {TEMPLATE_ORDER.map((template) => (
                        <button
                          key={template}
                          type="button"
                          className={`sc-tile${state.template === template ? " on" : ""}`}
                          onClick={() => setTemplate(template)}
                        >
                          <TemplateThumb
                            template={template}
                            canvasRef={(el) => {
                              thumbRefs.current[template] = el;
                            }}
                          />
                          <span>{TEMPLATE_INFO[template].label}</span>
                        </button>
                      ))}
                    </div>
                    <p className="sc-help">{info.hint}</p>
                  </div>

                  <div className="sc-section">
                    <h3>图片比例</h3>
                    <Seg
                      ariaLabel="图片比例"
                      value={state.ratio}
                      options={info.ratios.map((ratio) => ({
                        value: ratio,
                        label: RATIO_LABEL[ratio],
                      }))}
                      onChange={(ratio) => patch({ ratio })}
                    />
                    {info.photo && (
                      <p className="sc-help">
                        沉浸和景深以封面画面为背景,只提供固定比例。
                      </p>
                    )}
                  </div>

                  {info.blur && (
                    <div className="sc-section">
                      <h3>背景模糊</h3>
                      <Seg
                        ariaLabel="背景模糊"
                        value={state.blur}
                        options={(["light", "mid", "heavy"] as const).map(
                          (blur) => ({ value: blur, label: BLUR_LABEL[blur] }),
                        )}
                        onChange={(blur) => patch({ blur })}
                      />
                    </div>
                  )}

                  {info.crop && (
                    <div className="sc-section">
                      <div className="sc-section-head">
                        <h3>取景位置</h3>
                        <button
                          type="button"
                          className="sc-link"
                          onClick={() => patch({ cropX: null })}
                        >
                          自动对准
                        </button>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={Math.round((state.cropX ?? analysis?.focus.x ?? 0.5) * 100)}
                        onChange={(e) =>
                          patch({ cropX: Number(e.target.value) / 100 })
                        }
                      />
                      <p className="sc-help">
                        默认对准封面的视觉重心,也可以左右拖动滑块。
                      </p>
                    </div>
                  )}
                </>
              )}

              {tab === "color" && (
                <>
                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>风格</h3>
                      <span className="sc-help">从封面取的颜色</span>
                    </div>
                    <div className="sc-style-grid">
                      {STYLE_ORDER.map((style) => (
                        <button
                          key={style}
                          type="button"
                          className={state.style === style ? "on" : ""}
                          onClick={() => patch({ style })}
                        >
                          {STYLE_LABEL[style]}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="sc-section">
                    <h3>明暗</h3>
                    <Seg
                      ariaLabel="明暗"
                      value={state.dark}
                      options={(["auto", "light", "dark"] as const).map(
                        (dark) => ({ value: dark, label: DARK_LABEL[dark] }),
                      )}
                      onChange={(dark) => patch({ dark })}
                    />
                    {state.template === "stage" && (
                      <p className="sc-help">舞台模板固定使用深色底。</p>
                    )}
                  </div>

                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>色板</h3>
                      {analysis && (
                        <button
                          type="button"
                          className="sc-link"
                          onClick={() => {
                            const swatch =
                              analysis.swatches[analysis.defaultIndex] ??
                              analysis.swatches[0];
                            if (swatch) patch({ seed: swatch.hex });
                          }}
                        >
                          自动
                        </button>
                      )}
                    </div>
                    <div className="sc-swatches">
                      {swatches.map((swatch) => (
                        <button
                          key={swatch.hex + swatch.role}
                          type="button"
                          className={
                            state.seed.toUpperCase() === swatch.hex.toUpperCase()
                              ? "on"
                              : ""
                          }
                          style={{ background: swatch.hex }}
                          onClick={() => patch({ seed: swatch.hex })}
                          title={`${swatch.hex} · ${swatch.role}`}
                          aria-label={`使用颜色 ${swatch.hex}`}
                        />
                      ))}
                      <label className="sc-color-pick" title="自选颜色">
                        <input
                          type="color"
                          value={state.seed}
                          onChange={(e) =>
                            patch({ seed: e.target.value.toUpperCase() })
                          }
                        />
                        <span>+</span>
                      </label>
                    </div>
                  </div>

                  <div className="sc-section">
                    <h3>预设</h3>
                    <div className="sc-preset-grid">
                      {PRESETS.map((preset) => (
                        <button
                          key={preset.hex}
                          type="button"
                          onClick={() => patch({ seed: preset.hex })}
                        >
                          <i style={{ background: preset.hex }} />
                          {preset.name}
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}

              {tab === "type" && (
                <>
                  <div className="sc-section">
                    <h3>日文歌词字体</h3>
                    <div className="sc-font-grid sc-font-grid-5">
                      {JP_FONT_ORDER.map((font) => (
                        <button
                          key={font}
                          type="button"
                          className={`sc-font sc-font-${font}${state.jpFont === font ? " on" : ""}`}
                          onClick={() => patch({ jpFont: font })}
                        >
                          <strong>唄</strong>
                          <span>{JP_FONT_LABEL[font]}</span>
                        </button>
                      ))}
                    </div>
                    <p className="sc-help">
                      影响歌词、歌名、歌手和生词;Klee One 是随包的日文手写字体。
                    </p>
                  </div>

                  <div className="sc-section">
                    <h3>中文翻译字体</h3>
                    <div className="sc-font-grid sc-font-grid-5">
                      {ZH_FONT_ORDER.map((font) => (
                        <button
                          key={font}
                          type="button"
                          className={`sc-font sc-font-${font}${state.zhFont === font ? " on" : ""}`}
                          onClick={() => patch({ zhFont: font })}
                        >
                          <strong>文</strong>
                          <span>{ZH_FONT_LABEL[font]}</span>
                        </button>
                      ))}
                    </div>
                    <p className="sc-help">
                      影响翻译、感言和生词释义;霞鹜文楷是随包的中文字体。
                    </p>
                  </div>

                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>字号</h3>
                      <span className="sc-count">
                        {Math.round(state.scale * 100)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={72}
                      max={138}
                      step={1}
                      value={Math.round(state.scale * 100)}
                      onChange={(e) =>
                        patch({ scale: Number(e.target.value) / 100 })
                      }
                    />
                  </div>

                  <div className="sc-section">
                    <h3>行距</h3>
                    <Seg
                      ariaLabel="行距"
                      value={state.lineGap}
                      options={[
                        { value: "tight", label: "紧" },
                        { value: "normal", label: "中" },
                        { value: "loose", label: "松" },
                      ]}
                      onChange={(lineGap) => patch({ lineGap })}
                    />
                    <p className="sc-help">
                      当前行距系数 {LINE_GAP_MULT[state.lineGap].toFixed(2)}×
                    </p>
                  </div>

                  <div className="sc-section">
                    <h3>对齐</h3>
                    <Seg
                      ariaLabel="对齐"
                      value={state.align}
                      options={[
                        { value: "left", label: "左对齐" },
                        { value: "center", label: "居中" },
                      ]}
                      onChange={(align) => patch({ align })}
                    />
                  </div>

                </>
              )}

              {tab === "extra" && (
                <>
                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>日期</h3>
                      <Toggle
                        label="显示"
                        checked={extras.date}
                        onChange={(date) => patchExtra({ date })}
                      />
                    </div>
                    <input
                      type="text"
                      value={extras.dateText}
                      onChange={(e) => patchExtra({ dateText: e.target.value })}
                      placeholder="2026.11.30"
                      disabled={!extras.date}
                    />
                  </div>

                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>进度条</h3>
                      <Toggle
                        label="显示"
                        checked={extras.progress}
                        onChange={(progress) => patchExtra({ progress })}
                      />
                    </div>
                    <div className="sc-grid2">
                      <label>
                        <span>当前</span>
                        <input
                          type="text"
                          value={extras.cur}
                          onChange={(e) => patchExtra({ cur: e.target.value })}
                          placeholder="1:52"
                          disabled={!extras.progress}
                        />
                      </label>
                      <label>
                        <span>总长</span>
                        <input
                          type="text"
                          value={extras.dur}
                          onChange={(e) => patchExtra({ dur: e.target.value })}
                          placeholder="4:05"
                          disabled={!extras.progress}
                        />
                      </label>
                    </div>
                    <div className="sc-style-row">
                      <span className="sc-style-label">样式</span>
                      <Seg
                        ariaLabel="进度条样式"
                        value={extras.progressStyle}
                        options={(["wave", "line"] as const).map((style) => ({
                          value: style,
                          label: PROGRESS_STYLE_LABEL[style],
                        }))}
                        onChange={(progressStyle) => patchExtra({ progressStyle })}
                      />
                    </div>
                  </div>

                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>二维码</h3>
                      <Toggle
                        label="显示"
                        checked={extras.qr}
                        onChange={(qr) => patchExtra({ qr })}
                        hint="手机扫码打开歌曲链接"
                      />
                    </div>
                    <div className="sc-grid2">
                      <label className="sc-wide">
                        <span>链接</span>
                        <input
                          type="text"
                          value={extras.link}
                          onChange={(e) => patchExtra({ link: e.target.value })}
                          placeholder="https://..."
                          disabled={!extras.qr}
                        />
                      </label>
                      <label>
                        <span>角标</span>
                        <input
                          type="text"
                          value={extras.source}
                          onChange={(e) =>
                            patchExtra({ source: e.target.value })
                          }
                          placeholder="歌手 / 专辑"
                          disabled={!extras.qr}
                        />
                      </label>
                    </div>
                    {doc.youtubeUrl && (
                      <button
                        type="button"
                        className="sc-link"
                        onClick={() =>
                          patchExtra({
                            qr: true,
                            link: doc.youtubeUrl,
                            source: extras.source || doc.artist,
                          })
                        }
                      >
                        用歌曲链接
                      </button>
                    )}
                    {!info.qr && (
                      <p className="sc-help">当前模板不绘制二维码。</p>
                    )}
                  </div>

                  <div className="sc-section">
                    <div className="sc-section-head">
                      <h3>感言</h3>
                      <Toggle
                        label="显示"
                        checked={extras.note}
                        onChange={(noteOn) => patchExtra({ note: noteOn })}
                      />
                    </div>
                    <textarea
                      rows={3}
                      value={extras.noteText}
                      onChange={(e) =>
                        patchExtra({ noteText: e.target.value })
                      }
                      placeholder="例如:今天也在慢慢学日语。"
                      disabled={!extras.note}
                    />
                    <label className="sc-field">
                      <span>签名(可选)</span>
                      <input
                        type="text"
                        value={extras.noteSign}
                        onChange={(e) =>
                          patchExtra({ noteSign: e.target.value })
                        }
                        placeholder="你的名字"
                        disabled={!extras.note}
                      />
                    </label>
                    <p className="sc-help">
                      感言会自动包上中文双引号放在卡片底部;填写签名后,右下角会显示「—— 签名」。
                    </p>
                  </div>

                  <div className="sc-section">
                    <h3>署名水印</h3>
                    <Toggle
                      label="显示 UTA LEARN NEXT 水印"
                      checked={state.watermark}
                      onChange={(watermark) => patch({ watermark })}
                    />
                  </div>
                </>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>,
    document.body,
  );
}
