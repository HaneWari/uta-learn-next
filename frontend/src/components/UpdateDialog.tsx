import { useEffect, useState } from "react";
import { api, waitForJob } from "../api";

export interface UpdateInfo {
  current: string;
  latest?: string;
  kind?: "patch" | "full";
  /** patch/full asset size in bytes, straight from update.json */
  size?: number;
  /** raw manifest from the check, sent back so apply needs no second fetch */
  manifest?: Record<string, unknown>;
}

const RELEASES = "https://github.com/HaneWari/uta-learn-next/releases";

function fileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "大小未知";
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `约 ${mb.toFixed(1)} MB`;
  return `约 ${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * 顶栏「可更新」打开的升级弹窗。
 *
 * 只负责展示与下载补丁;装包后的重启仍然交给用户,因为桌面外壳没有
 * 可靠的自重启入口(和设置页里的更新区块保持一致)。
 */
export function UpdateDialog({
  info,
  onClose,
  onApplied,
}: {
  info: UpdateInfo;
  onClose: () => void;
  onApplied: () => void;
}) {
  const [phase, setPhase] = useState<"idle" | "applying" | "ready">("idle");
  const [pct, setPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const full = info.kind === "full";
  const releaseUrl = info.latest
    ? `${RELEASES}/tag/v${info.latest}`
    : `${RELEASES}/latest`;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && phase !== "applying") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, phase]);

  const apply = async () => {
    setPhase("applying");
    setPct(0);
    setError(null);
    try {
      const { job_id } = await api.updateApply(info.manifest);
      const done = await waitForJob(job_id, (j) =>
        setPct(Math.round(j.progress * 100)),
      );
      if (done.status !== "done") {
        setPhase("idle");
        setError(done.error ?? "更新失败,请稍后重试");
        return;
      }
      setPhase("ready");
      onApplied();
    } catch (e) {
      setPhase("idle");
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="bgmask" role="dialog" aria-modal="true" aria-label="版本更新">
      <div className="bgmodal updatedlg">
        <header className="bghead">
          <h2>{phase === "ready" ? "更新已完成" : "发现新版本"}</h2>
          <button
            className="bgclose"
            onClick={onClose}
            aria-label="关闭"
            disabled={phase === "applying"}
          >
            ×
          </button>
        </header>

        {phase === "ready" ? (
          <>
            <p className="upd-ready">
              新版本已经就绪,<b>重启应用</b>后生效。
            </p>
            <div className="upd-actions">
              <button className="btn primary" onClick={onClose}>
                知道了
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="upd-vers">
              <span className="upd-cur">v{info.current}</span>
              <span className="upd-arrow">→</span>
              <span className="upd-new">v{info.latest ?? "最新版"}</span>
            </div>

            <dl className="upd-meta">
              <div>
                <dt>下载大小</dt>
                <dd>{fileSize(info.size)}</dd>
              </div>
              <div>
                <dt>更新方式</dt>
                <dd>{full ? "完整包(运行时变化)" : "增量补丁"}</dd>
              </div>
            </dl>

            <p className="upd-notes">
              更新内容请查看{" "}
              <a href={releaseUrl} target="_blank" rel="noreferrer">
                v{info.latest ?? "最新版"} 发行说明
              </a>
              。
            </p>

            {full && (
              <p className="upd-note-warn">
                这个版本更换了运行环境,需要下载完整包覆盖安装。
              </p>
            )}

            {phase === "applying" && (
              <div className="upd-progress">
                <div className="upd-bar">
                  <span style={{ width: `${Math.max(2, pct)}%` }} />
                </div>
                <span className="upd-pct">
                  {pct < 92 ? "正在下载" : "正在校验并解压"} {pct}%
                </span>
              </div>
            )}

            {error && <p className="upd-error">{error}</p>}

            <div className="upd-actions">
              {full ? (
                <a
                  className="btn primary"
                  href={releaseUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  下载完整包
                </a>
              ) : (
                <button
                  className="btn primary"
                  onClick={() => void apply()}
                  disabled={phase === "applying"}
                >
                  {phase === "applying" ? `更新中 ${pct}%` : "一键更新"}
                </button>
              )}
              <button
                className="btn"
                onClick={onClose}
                disabled={phase === "applying"}
              >
                暂不升级
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
