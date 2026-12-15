import type {
  AboutInfo,
  AppSettings,
  ExportEnv,
  Job,
  LlmConfig,
  LlmTestResult,
  PackStatus,
  SearchHit,
  SongSummary,
  StageBackground,
  UploadInfo,
  VocabEntry,
} from "./types";

// relative paths: the vite dev server proxies /api and /poc to :8000
const BASE = "";

/**
 * Per-launch token injected into index.html by the backend. The server rejects
 * cross-site writes, and a foreign page cannot read this tag, so attaching it
 * proves the request came from our own page. In dev (Vite serves index.html)
 * the tag is absent and the server skips the check.
 */
function writeHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="uta-token"]');
  return meta?.content ? { ...extra, "X-Uta-Token": meta.content } : extra;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let detail = `${res.status} ${res.statusText}`;
    try {
      const body = await res.json();
      if (body?.detail) detail = String(body.detail);
    } catch {
      /* keep the status text */
    }
    throw new Error(detail);
  }
  return res.json() as Promise<T>;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return fetch(`${BASE}${path}`, {
    method: "POST",
    headers: writeHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(body),
  }).then((r) => json<T>(r));
}

export const api = {
  /* settings live server-side so the export recorder sees the same choices */
  settings: () => fetch(`${BASE}/api/settings`).then((r) => json<AppSettings>(r)),

  saveSettings: (patch: Partial<AppSettings>) =>
    fetch(`${BASE}/api/settings`, {
      method: "PATCH",
      headers: writeHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(patch),
    }).then((r) => json<AppSettings>(r)),

  /* 实验性:自定义 API 接入(外部 LLM) */
  llmTest: (cfg: LlmConfig) => post<LlmTestResult>("/api/llm/test", cfg),

  llmCards: (song: string, cfg: LlmConfig) =>
    post<{ job_id: string }>("/api/llm/cards", { song, ...cfg }),

  llmTranslate: (song: string, cfg: LlmConfig) =>
    post<{ job_id: string }>("/api/llm/translate", { song, ...cfg }),

  llmModels: (baseUrl: string, apiKey: string) =>
    post<{ models: string[] }>("/api/llm/models", {
      base_url: baseUrl,
      api_key: apiKey,
    }),

  testProxy: (proxyUrl?: string) =>
    post<{ ok: boolean; proxy: string | null; status?: number; error?: string }>(
      "/api/settings/test-proxy",
      { proxy_url: proxyUrl ?? "" },
    ),

  about: () => fetch(`${BASE}/api/about`).then((r) => json<AboutInfo>(r)),

  /* find and import a v1.x install sitting next to this one (§5.5.3) */
  scanLegacy: () =>
    fetch(`${BASE}/api/legacy/scan`).then((r) =>
      json<{
        candidates: {
          path: string;
          label: string;
          songs: number;
          song_names: string[];
          packs: Record<string, number>;
          version: string;
        }[];
      }>(r),
    ),

  importLegacy: (path: string, move: boolean) =>
    post<{
      copied: number;
      skipped: number;
      packs: Record<string, string>;
      settings: string;
      vocab: string;
    }>("/api/legacy/import", { path, move }),

  diagnosticsUrl: () => `${BASE}/api/diagnostics`,
  createDiagnostics: () =>
    post<{ name: string; path: string; dir: string }>("/api/diagnostics", {}),
  revealDiagnostics: (file: string) =>
    post<{ opened: string }>("/api/diagnostics/reveal", { file }),

  /* personal word book — global file, so it survives dataset deletion */
  vocab: (song?: string) =>
    fetch(`${BASE}/api/vocab${song ? `?song=${encodeURIComponent(song)}` : ""}`).then(
      (r) => json<{ items: VocabEntry[]; counts: Record<string, number> }>(r),
    ),

  addVocab: (item: Partial<VocabEntry>) =>
    post<VocabEntry>("/api/vocab", item),

  removeVocab: (entry: VocabEntry) =>
    fetch(
      `${BASE}/api/vocab/${encodeURIComponent(entry.song)}/${entry.segment_id}?text=${encodeURIComponent(entry.text)}`,
      { method: "DELETE", headers: writeHeaders() },
    ).then((r) => json<{ deleted: boolean }>(r)),

  /* jobs v2: cancel + the SSE stream (polling stays as the fallback) */
  cancelJob: (id: string) =>
    fetch(`${BASE}/api/jobs/${id}/cancel`, {
      method: "POST",
      headers: writeHeaders(),
    }).then((r) => json<{ canceled: boolean }>(r)),

  jobs: (activeOnly = false) =>
    fetch(`${BASE}/api/jobs${activeOnly ? "?active=true" : ""}`).then((r) =>
      json<Job[]>(r),
    ),

  sources: () =>
    fetch(`${BASE}/api/sources`).then((r) =>
      json<{ name: string; label: string }[]>(r),
    ),

  search: (
    query: string,
    opts: { sources?: string[]; duration?: number; sort?: string } = {},
  ) =>
    post<{
      results: SearchHit[];
      errors: { source: string; error: string }[];
      statuses: Record<string, "ok" | "empty" | "error">;
      sort: string;
    }>(
      "/api/search",
      { query, ...opts },
    ),

  upload: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return fetch(`${BASE}/api/uploads`, {
      method: "POST",
      headers: writeHeaders(),
      body: form,
    }).then((r) => json<UploadInfo>(r));
  },

  buildFromSource: (
    song: SearchHit,
    opts: {
      upload_id?: string;
      title?: string;
      artist?: string;
      lyric_start?: string;
      audio_start?: string;
    },
  ) => post<{ job_id: string; name: string }>("/api/build", { song, ...opts }),

  buildFromText: (payload: {
    upload_id: string;
    lyrics: string;
    title?: string;
    artist?: string;
    translate?: boolean;
  }) => post<{ job_id: string; name: string }>("/api/build-text", payload),

  /* local lyric file: preview first, then build (5.3.2) */
  uploadLyrics: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return fetch(`${BASE}/api/uploads/lyrics`, {
      method: "POST",
      headers: writeHeaders(),
      body: form,
    }).then((r) =>
      json<{
        filename: string;
        kind: "char" | "line";
        lines: number;
        units: number;
        translation: number;
        preview: { start: number; end: number; text: string }[];
        token: string;
      }>(r),
    );
  },

  buildFromLocal: (payload: {
    lyrics_token: string;
    upload_id: string;
    title?: string;
    artist?: string;
  }) => post<{ job_id: string; name: string }>("/api/build-local", payload),

  /* one line re-aligned against ±5 s of its own audio (5.3.3) */
  realignLine: (song: string, segmentId: number) =>
    post<{ job_id: string }>(`/api/songs/${encodeURIComponent(song)}/realign/${segmentId}`, {}),

  /* per-song display layers, same meta channel as the translation flag */
  setView: (name: string, view: Record<string, boolean>) =>
    fetch(`${BASE}/api/songs/${encodeURIComponent(name)}`, {
      method: "PATCH",
      headers: writeHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ view }),
    }).then((r) => json<{ view: Record<string, boolean> }>(r)),

  /* update check + patch apply (5.5.3) */
  updateCheck: (force = false) =>
    fetch(`${BASE}/api/update/check?force=${force ? "true" : "false"}`).then((r) =>
      json<{
        enabled: boolean;
        available: boolean;
        current: string;
        latest?: string;
        kind?: "patch" | "full";
        runtime_changed?: boolean;
        notes?: string;
        /** the asset the updater would download (patch or full package) */
        asset?: { name?: string; size?: number; version?: string };
        /** raw manifest, echoed back when starting the download */
        manifest?: Record<string, unknown>;
        /** set when the latest release predates the updater (no manifest) */
        note?: string;
        error?: string;
      }>(r),
    ),

  updateApply: (manifest?: Record<string, unknown> | null) =>
    post<{ job_id: string; kind: string }>("/api/update/apply", {
      manifest: manifest ?? null,
    }),

  updateRollback: () =>
    post<{ rolled_back: boolean; needs_restart: boolean }>(
      "/api/update/rollback",
      {},
    ),

  job: (id: string) => fetch(`${BASE}/api/jobs/${id}`).then((r) => json<Job>(r)),

  /* whisper model extension pack for the custom-lyrics mode */
  modelStatus: () =>
    fetch(`${BASE}/api/models/status`).then((r) =>
      json<{ installed: boolean; path: string; asset: string }>(r),
    ),
  installModel: () =>
    fetch(`${BASE}/api/models/install`, {
      method: "POST",
      headers: writeHeaders(),
    }).then((r) => json<{ job_id: string | null; installed?: boolean }>(r)),

  /// 两个扩展包的真实安装状态与体积 (设置 → 扩展包)
  packStatus: () =>
    fetch(`${BASE}/api/packs/status`).then((r) => json<{ packs: PackStatus[] }>(r)),

  removePack: (key: "custom_lyrics" | "chromium") =>
    fetch(`${BASE}/api/packs/${key}`, {
      method: "DELETE",
      headers: writeHeaders(),
    }).then((r) => json<PackStatus>(r)),

  songs: () => fetch(`${BASE}/api/songs`).then((r) => json<SongSummary[]>(r)),

  /* deep export-environment probe, run fresh on every 导出视频 click */
  exportEnv: () =>
    fetch(`${BASE}/api/export/env`).then((r) => json<ExportEnv>(r)),

  fixExport: () =>
    post<{ job_id: string }>("/api/export/fix", {}),

  installChromium: () =>
    post<{ job_id: string | null; installed?: boolean }>(
      "/api/export/install-chromium",
      {},
    ),

  exports: () =>
    fetch(`${BASE}/api/exports`).then((r) =>
      json<{ file: string; size: number; created: number; url: string }[]>(r),
    ),

  revealExport: (file?: string) =>
    post<{ opened: string }>("/api/exports/reveal", { file: file ?? null }),

  saveShareCard: (blob: Blob, name: string) =>
    fetch(
      `${BASE}/api/share-cards/save?name=${encodeURIComponent(name)}`,
      {
        method: "POST",
        headers: writeHeaders({
          "content-type": blob.type || "image/png",
        }),
        body: blob,
      },
    ).then((r) =>
      json<{ name: string; path: string; dir: string; size: number }>(r),
    ),

  deleteExport: (file: string) =>
    fetch(`${BASE}/api/exports/${encodeURIComponent(file)}`, {
      method: "DELETE",
      headers: writeHeaders(),
    }).then((r) => json<{ deleted: string }>(r)),

  // `hideCards` rides along so the headless recorder page (a fresh browser
  // profile that can't see this window's localStorage) hides the vocab row
  // exactly like the stage the user is looking at.
  startExport: (
    song: string,
    hideCards = false,
    opts: {
      preset?: string;
      clipStart?: number;
      clipEnd?: number;
      hideLayers?: Record<string, boolean>;
    } = {},
  ) =>
    post<{ job_id: string; file: string }>("/api/export", {
      song,
      hide_cards: hideCards,
      hide_layers: opts.hideLayers,
      preset: opts.preset,
      clip_start: opts.clipStart,
      clip_end: opts.clipEnd,
    }),

  remove: (name: string) =>
    fetch(`${BASE}/api/songs/${encodeURIComponent(name)}`, {
      method: "DELETE",
      headers: writeHeaders(),
    }).then((r) => json<{ deleted: string }>(r)),

  /* persist card edits for one segment of a dataset */
  patchSong: (name: string, patch: { id: number } & Record<string, unknown>) =>
    fetch(`${BASE}/api/songs/${encodeURIComponent(name)}`, {
      method: "PATCH",
      headers: writeHeaders({ "content-type": "application/json" }),
      body: JSON.stringify(patch),
    }).then((r) => json<Record<string, unknown>>(r)),

  /* song-wide lyric/audio offset, kept in the dataset's meta (export reads it) */
  setTimeOffset: (name: string, timeOffset: number) =>
    fetch(`${BASE}/api/songs/${encodeURIComponent(name)}`, {
      method: "PATCH",
      headers: writeHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ time_offset: timeOffset }),
    }).then((r) => json<{ time_offset: number }>(r)),

  /* translation visibility, same meta channel — the export page reads it too */
  setTransHidden: (name: string, hidden: boolean) =>
    fetch(`${BASE}/api/songs/${encodeURIComponent(name)}`, {
      method: "PATCH",
      headers: writeHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ trans_hidden: hidden }),
    }).then((r) => json<{ trans_hidden: boolean }>(r)),

  /* stage background: stored server-side so the export sees it too */
  background: () =>
    fetch(`${BASE}/api/ui/background`).then((r) => json<StageBackground>(r)),

  setBackground: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return fetch(`${BASE}/api/ui/background`, {
      method: "POST",
      headers: writeHeaders(),
      body: form,
    }).then((r) => json<StageBackground>(r));
  },

  resetBackground: () =>
    fetch(`${BASE}/api/ui/background`, {
      method: "DELETE",
      headers: writeHeaders(),
    }).then((r) => json<StageBackground>(r)),
};

export const audioUrl = (name: string) =>
  `${BASE}/api/audio/${encodeURIComponent(name)}`;

export const songUrl = (name: string) =>
  `${BASE}/api/songs/${encodeURIComponent(name)}`;

/**
 * Follow a job until it settles.
 *
 * The plan asks for SSE first and polling as the fallback. The stream ends
 * when the job reaches a terminal state, so the common case costs one
 * connection instead of a request every 600 ms; anything that goes wrong with
 * EventSource (old webview, a proxy that buffers, an immediate close) silently
 * falls back to the polling loop that was there before.
 */
export async function waitForJob(
  id: string,
  onTick?: (job: Job) => void,
  interval = 600,
): Promise<Job> {
  if (typeof EventSource !== "undefined") {
    const viaStream = await followJobStream(id, onTick);
    if (viaStream) return viaStream;
  }

  for (;;) {
    const job = await api.job(id);
    onTick?.(job);
    if (
      job.status === "done" ||
      job.status === "error" ||
      job.status === "canceled" ||
      job.status === "interrupted"
    ) {
      return job;
    }
    await new Promise((res) => setTimeout(res, interval));
  }
}

const TERMINAL = new Set(["done", "error", "canceled", "interrupted"]);

/** SSE side of `waitForJob`; `null` means "use polling instead". */
function followJobStream(
  id: string,
  onTick?: (job: Job) => void,
): Promise<Job | null> {
  return new Promise((resolve) => {
    let settled = false;
    let source: EventSource | null = null;

    const finish = (job: Job | null) => {
      if (settled) return;
      settled = true;
      source?.close();
      resolve(job);
    };

    try {
      source = new EventSource(`${BASE}/api/jobs/${id}/events`);
    } catch {
      finish(null);
      return;
    }

    const onFrame = (e: MessageEvent) => {
      try {
        const job = JSON.parse(e.data) as Job;
        onTick?.(job);
        if (TERMINAL.has(job.status)) finish(job);
      } catch {
        finish(null);
      }
    };

    source.addEventListener("job", onFrame);
    // a failed stream is not an error the user should see: polling picks up
    source.addEventListener("error", () => finish(null));

    // a stream that never delivers a frame would hang the caller forever
    window.setTimeout(() => {
      if (!settled) finish(null);
    }, 15_000);
  });
}
