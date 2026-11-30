import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { api } from "../api";
import type { StageBackground } from "../types";
import { useSettings } from "../lib/settings";

interface Props {
  current: StageBackground;
  onClose: () => void;
  onApplied: (bg: StageBackground) => void;
}

/**
 * Stage background picker.
 *
 * The chosen media lives on the server (see /api/ui/background) rather than in
 * the browser, because the video export runs in a fresh headless profile and
 * would otherwise render the default paper theme no matter what the user
 * picked. 图片与视频共用一套状态,`kind` 决定用 <span> 还是 <video> 预览。
 */
export function BackgroundModal({ current, onClose, onApplied }: Props) {
  const [settings, update] = useSettings();
  const karaoke = settings.play_style === "karaoke";
  const dimKey = karaoke ? "karaoke_bg_dim" : "bg_dim";
  const blurKey = karaoke ? "karaoke_bg_blur" : "bg_blur";
  const [mode, setMode] = useState<StageBackground["mode"]>(current.mode);
  const [preview, setPreview] = useState<string | null>(current.url);
  const [kind, setKind] = useState<StageBackground["kind"]>(
    current.kind ?? "image",
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [dim, setDim] = useState(settings[dimKey]);
  const [blur, setBlur] = useState(settings[blurKey]);
  const fileRef = useRef<HTMLInputElement>(null);
  const commitRef = useRef<number | null>(null);
  const pendingRef = useRef<Partial<Record<"bg_dim" | "karaoke_bg_dim" | "bg_blur" | "karaoke_bg_blur", number>>>({});
  const savedDim = settings[dimKey];
  const savedBlur = settings[blurKey];

  // 切换播放样式时,滑块跟着切到那一套值;拖动过程中的乐观更新不会
  // 把正在拖的值弹回去,因为服务端返回的也是同一个数。
  useEffect(() => {
    setDim(savedDim);
    setBlur(savedBlur);
  }, [savedDim, savedBlur]);

  useEffect(
    () => () => {
      if (commitRef.current) window.clearTimeout(commitRef.current);
      // 关闭弹窗时把尚未发出的防抖写回,避免最后一下拖动丢失。
      if (Object.keys(pendingRef.current).length) {
        update(pendingRef.current);
        pendingRef.current = {};
      }
    },
    [update],
  );

  const commitEffect = (
    patch: Partial<Record<"bg_dim" | "karaoke_bg_dim" | "bg_blur" | "karaoke_bg_blur", number>>,
  ) => {
    pendingRef.current = { ...pendingRef.current, ...patch };
    if (commitRef.current) window.clearTimeout(commitRef.current);
    commitRef.current = window.setTimeout(() => {
      commitRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = {};
      update(pending);
    }, 160);
  };

  const onDim = (value: number) => {
    setDim(value);
    commitEffect({ [dimKey]: value });
  };

  const onBlur = (value: number) => {
    setBlur(value);
    commitEffect({ [blurKey]: value });
  };

  // 舞台和预览共用同一组 CSS 变量,避免预览与成片不一致。
  const effectStyle = {
    "--bg-dim": String(dim / 100),
    "--bg-blur": `${(blur * 0.36).toFixed(1)}px`,
    "--bg-over": `${(blur * 0.36 * 3 + 2).toFixed(1)}px`,
    // 预览只有 150px 高,按一半半径模拟全尺寸画面里的观感。
    "--bg-preview-blur": `${(blur * 0.18).toFixed(1)}px`,
  } as CSSProperties;

  // Esc closes; the modal is a hard overlay so nothing behind it is reachable
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const chooseFile = async (file: File) => {
    setBusy(true);
    setErr(null);
    try {
      const bg = await api.setBackground(file);
      setMode("custom");
      setPreview(bg.url);
      setKind(bg.kind ?? "image");
      onApplied(bg);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const resetToDefault = async () => {
    setBusy(true);
    setErr(null);
    try {
      const bg = await api.resetBackground();
      setMode("default");
      setPreview(null);
      setKind("image");
      onApplied(bg);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const previewClass = "bgpreview-img";

  return (
    <div className="bgmask" role="dialog" aria-modal="true" aria-label="设置背景">
      <div className="bgmodal">
        <header className="bghead">
          <h2>设置背景</h2>
          <button className="bgclose" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </header>

        <p className="bghint">
          只改播放页的背景。图片或视频铺满播放页,压暗和模糊按当前播放样式分别保存。
          视频会静音循环。
        </p>

        <div className="bgoptions">
          <button
            className={`bgopt${mode === "default" ? " on" : ""}`}
            onClick={() => void resetToDefault()}
            disabled={busy}
          >
            <span className="bgopt-thumb paper" />
            <span className="bgopt-name">默认背景</span>
            <span className="bgopt-note">纸感米白</span>
          </button>

          <button
            className={`bgopt${mode === "custom" ? " on" : ""}`}
            onClick={() => fileRef.current?.click()}
            disabled={busy}
          >
            {preview ? (
              kind === "video" ? (
                <video
                  className="bgopt-thumb"
                  src={preview}
                  muted
                  loop
                  autoPlay
                  playsInline
                />
              ) : (
                <span
                  className="bgopt-thumb"
                  style={{ backgroundImage: `url("${preview}")` }}
                />
              )
            ) : (
              <span className="bgopt-thumb empty">+</span>
            )}
            <span className="bgopt-name">自定义背景</span>
            <span className="bgopt-note">
              {preview
                ? kind === "video"
                  ? "点击换一个视频"
                  : "点击换一张图"
                : "上传图片或视频"}
            </span>
          </button>
        </div>

        <input
          ref={fileRef}
          className="bgfile"
          type="file"
          accept="image/jpeg,image/png,image/webp,video/mp4,video/webm"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void chooseFile(f);
            e.target.value = "";
          }}
        />

        {mode === "custom" ? (
          <div className="bgeffects" style={effectStyle}>
            <div className="bgeffect-head">
              <b>背景效果</b>
              <span>{karaoke ? "当前调节:卡拉OK样式" : "当前调节:默认样式"}</span>
            </div>
            <label className="bgslider">
              <span className="bgslider-name">压暗</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={dim}
                onChange={(e) => onDim(Number(e.target.value))}
              />
              <span className="bgslider-val">{dim}%</span>
            </label>
            <label className="bgslider">
              <span className="bgslider-name">模糊</span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={blur}
                onChange={(e) => onBlur(Number(e.target.value))}
              />
              <span className="bgslider-val">{blur}%</span>
            </label>
            <p className="bgeffect-note">
              模糊 50% 约等于 18px;压暗 100% 会接近全黑。两套播放样式各自保存。
            </p>
          </div>
        ) : (
          <p className="bgeffect-note separate">
            选择自定义背景后,可以在这里调节压暗与模糊。
          </p>
        )}

        {preview && (
          <div className="bgpreview" style={effectStyle}>
            {kind === "video" ? (
              <video
                className={previewClass}
                src={preview}
                muted
                loop
                autoPlay
                playsInline
              />
            ) : (
              <span
                className={previewClass}
                style={{ backgroundImage: `url("${preview}")` }}
              />
            )}
            <span className="bgpreview-note">
              实时预览:压暗 {dim}% · 模糊 {blur}%;实际效果与导出视频一致
            </span>
          </div>
        )}

        {err && <p className="hint-warn">{err}</p>}

        <footer className="bgfoot">
          <span className="bgfoot-note">
            {busy
              ? "正在处理..."
              : "jpg / png / webp 最大 12MB;mp4 / webm 最大 200MB"}
          </span>
          <button className="btn primary" onClick={onClose} disabled={busy}>
            完成
          </button>
        </footer>
      </div>
    </div>
  );
}
