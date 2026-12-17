# AGENTS.md

Guidance for AI coding agents working on **Uta Learn Next** — a karaoke-style Japanese
learning app (FastAPI backend + React/Vite frontend, packaged as a no-install portable).

---

## Project at a glance

- **Backend** — `backend/`, Python >= 3.12, FastAPI + uvicorn. `main.py` only assembles
  middleware and routers; the routes live in `app/api/` (config, songs, export, packs,
  settings, update, stage, llm). Optional extras: `speech` (whisper + fugashi),
  `export` (playwright), `gpu` (torch), `desktop` (pywebview), `dev` (ruff/pytest).
- **Desktop** — `desktop.py` at the repo root runs the server in-process, picks a free
  port, waits for the API and opens a pywebview window (system browser if WebView2 is
  missing). The portable build ships `UtaLearn Next.exe` (the double-click entry,
  compiled from `tools/launcher/Launcher.cs`) plus a console-only `.cmd` for
  debugging. `desktop.py` sets the extension-pack environment itself, so every
  entry point shares one code path and no `.cmd` wrapper has to duplicate it.
- **Frontend** — `frontend/`, React 19 + TypeScript + Vite 7. Strict TS (`strict`,
  `noUnusedLocals`, `noUnusedParameters`, `erasableSyntaxOnly`). Pure logic lives in
  `src/lib/` so vitest can cover it without mounting React.
- **Data** — `localdata/<song>/song_data.json` is the unit of truth for a dataset
  (segments, word timings, vocab overrides, `meta.view`). Schema v2: every file carries
  `schema_version` and `revision`; all writes go through `app/repo.py`.
  `localdata/` and `exports/` are gitignored.
- **Build** — `tools/build_portable.py` emits the portable core zip and `update.json`
  (the update manifest the app reads — never a human download; the name is fixed
  because the updater fetches `releases/latest/download/update.json`). A patch is
  only built when `--patch-from <version>` says an older build can install it: the
  release that first ships the updater has nothing to patch *from*, so it must not
  carry a patch asset. Whenever one is built it is named `auto-update-patch.zip` —
  no version prefix, same URL shape for every release. The build prunes
  pip/setuptools/wheel/onnxruntime, ships **only** `ffmpeg.exe` (duration comes
  from `binaries.probe_duration`, no ffprobe), and zips `localdata/` only for the
  songs under `tools/preinstall/` — a build folder that was started once carries
  this machine's settings and imports, so everything else under `localdata/` is
  skipped (`make_zip(keep_localdata=…)`).
  Extension packs are version-independent (`models/` and `browsers/` at archive
  root). The app downloads them from `releases/latest/download/<asset>`, so every
  GitHub release must attach both `UtaLearnNext-custom-lyrics.zip` and
  `UtaLearnNext-chromium.zip` (reuse the existing files unless a model/browser
  changed), plus `update.json`, the core zip, and `auto-update-patch.zip` when
  applicable. Rebuild the Chromium pack only when needed (`--no-chromium` skips
  it for app-only builds). When packs are built, `--custom-pack` re-quantises
  whisper to int8 (~237 MB) and the Chromium pack omits Playwright's
  `chrome-headless-shell` (~209 MB).
  On this workstation, builds live under `D:\uta-build`:
  `D:\uta-build\static` holds the two reusable extension packs, `cache/`
  (download cache such as `python-embed.zip`/`get-pip.py`) and
  `ffmpeg\ffmpeg.exe`; `D:\uta-build\release-v<version>` holds only the app
  folder, core zip, `update.json` and patch (no extension packs or cache). The
  build script automatically reuses `static/cache` and `static/ffmpeg`, and
  writes pack zips to `static/` when that sibling directory exists.

## How to run

```bash
# Backend (hot reload) — needs ffmpeg on PATH for audio probing/transcoding
cd backend && python -m uvicorn main:app --reload --port 8000

# Frontend (vite dev server, proxies API to :8000)
cd frontend && npm run dev

# Desktop shell (server in-process + pywebview window)
python desktop.py --port 8000

# Quality gates — the same set CI runs
cd backend && ruff check . && ruff check ../desktop.py ../tools && python -m pytest && python ../tools/gen_api_types.py --check
cd frontend && npx eslint src && npx tsc --noEmit && npx vitest run && npm run build
```

`dev.cmd` / `dev.sh` are the one-shot launchers for source checkouts.

Keep scratch files (screenshots, ad-hoc test scripts, probe data, logs) under
`E:\agent-space\utalearn\tmp/` (gitignored). Don't scatter them in the repo root
or `D:\uta-build`.

## Conventions

- **Language** — the UI, README, user-facing strings and code comments are in
  Chinese (Simplified). Keep it that way; don't translate user-facing strings.
  Commit subjects follow Conventional Commits in English (see Git).
- **Comments** — explain *why*, not *what*. Short paragraph-style comments above a
  block are the house style; no inline trailing comments unless truly needed, and
  never license headers.
- **Naming** — snake_case in Python, camelCase/PascalCase in TS/React. Don't rename
  existing identifiers just for style.
- **Errors** — backend raises `HTTPException` with a Chinese `detail`; frontend shows
  them raw. Don't wrap in extra error envelopes.
- **State** — the karaoke stage derives everything from `song_data.json` + the
  `segments` list. Any edit path (card override, lyric override, hidden flag,
  `meta.view`) must round-trip through `PATCH /api/songs/{name}`, never a side channel.
  Display layers used to be split between localStorage and `meta.trans_hidden`;
  `meta.view` is now the single copy — don't reintroduce a browser-local one.
- **Reading marks** — users annotate a custom reading inline as `[汉字](よみ)`
  (full-width `【】()` also accepted, romaji readings like `[明日](asu)` work).
  `dicts.parse_reading_marks` strips the mark-up *before* tokenisation and
  `apply_reading_marks` re-writes the token `kana`/`romaji` after, so the tagger
  never sees the brackets and the per-glyph wipe survives.
- **Karaoke sweep** — the karaoke style paints one continuous front, never a
  per-glyph fill. `lib/karaokeSweep.buildLine` maps words to `rubyGroups` and a
  flat glyph list; `KaraokeStage` stacks three identical layers (before / after /
  scanline) and moves a single `clip-path` x, interpolating across gaps between
  glyphs. The scanline mask must stay inside glyph shapes — a plain vertical
  bar across the row reads as a bug, not as karaoke. Colours and sizes come from
  `lib/karaokeStyle.ts` (`KaraokeColorState`-style before/after text + stroke),
  scaled off a 1080p baseline so 4K exports keep the same weight.
- **Karaoke slots alternate** — the screen (A) owns segments 0, 2, 4… and the
  bottom band (B) owns 1, 3, 5…. When a line starts singing it stays in the
  slot where it was previewed; the other slot previews the following line.
  Don't always render `displayIndex` in the screen slot.
- **Karaoke long lines split by phrase** — font sizes are fixed settings, never
  shrunk per line. `lib/lineSplit` cuts an overlong line at word/particle
  boundaries and the two halves occupy the A/B slots together; never stack two
  rows in one slot or split inside a word. Translations use `Intl.Segmenter`.
- **Ruby stays static by default** — `.karaoke-stage:not(.ruby-effects)` keeps
  furigana/romaji in the before colours and hides their scan layer;
  `karaoke_ruby_effects` opts them into the wipe, stroke, scanline and glow.
- **Karaoke font must be re-declared on `.surface`** — the global `.surface`
  rule picks `--lyric-font` for the default style, so `--k-font` only wins when
  `.karaoke-text-row .surface` applies it explicitly.
- **Fonts are per stage, not global** — `default_jp_font` / `default_zh_font`
  drive the default stage, `karaoke_jp_font` / `karaoke_zh_font` drive the
  karaoke stage. The share card keeps its own `jpFont` / `zhFont`. Non-subtitle
  text (UI, vocab cards, card titles/notes/signatures) is fixed to WenKai for
  Chinese and Klee One for Japanese via `UI_JP_FONT_STACK` /
  `UI_ZH_FONT_STACK`; never reuse the lyric font for it. Keep every stack in
  `lib/fonts.ts`; canvas must await `ensureUiFontsLoaded()` before drawing.
- **Karaoke rows align at `flex-end`** — `baseline` resolves to the ruby line on
  words that carry furigana, which sinks the kanji one row below the kana.
  Keep `.karaoke-text-row` at `align-items: flex-end`.
- **Romaji has two readings** — `enrich` stores `kana`/`kana_literal` and
  `romaji`/`romaji_literal`; particles differ (は → `ha` literal, `wa` sung). The
  browser picks one per setting (`lib/romaji.ts`). Never bake a single form in.

## Things that bite

- **ffmpeg on PATH** — dev audio probing/transcoding needs `ffmpeg` (ffprobe is
  optional); the portable build bundles `bin/ffmpeg.exe`. Set
  `PATH=D:\uta-build\static\ffmpeg;...` when debugging locally.
- **Vocab row layout** — cards are `flex: 0 0 calc((100% - 3*gap)/4)` on purpose
  (fixed 4-up width). Don't add `flex:1`/`wrap` — it regressed to two rows before.
- **Right-click zone** — `.vocab` has `overflow-y:auto`, so a `::before` bleed for a
  wider context-menu hit area gets clipped. The wide zone lives in a document-level
  `contextmenu` listener in `VocabCards.tsx`, not CSS.
- **Lyric edits & highlight** — only write `lyric_override.text` when the text
  actually changed; a translation-only edit must not kill the per-glyph wipe.
  When `text` *did* change the PATCH route re-tokenises it (`builder.retime_words`)
  into `lyric_override.words` + `grammar`, so an edited line still shows furigana,
  romaji and a re-estimated wipe. Render and highlight must both read
  `lib/words.effectiveWords(seg)` — reading `seg.words` on one side and the override
  on the other desyncs the wipe.
- **Export port** — `api_export` derives the recorder URL from the incoming request.
  Never hardcode 8000: the launcher picks the first free port in 8000–8010, and a
  hardcoded default made every export on :8011 record a dead page.
- **Export output must have video** — ffmpeg happily writes an audio-only MP4 when the
  filter chain produced zero frames. `export._has_video()` guards the final output
  after `_concat()`; keep that check when touching the renderer.
- **Background files are unique per upload** — Windows refuses to unlink a video while
  the old page or modal preview is still streaming it (`WinError 32`). Upload to a fresh
  `background-<id>.<ext>`, atomically replace `background.json`, and clean stale files
  best-effort/delayed instead of overwriting or deleting the active file in place.
- **The update swap copies, never renames** — Windows refuses to rename a directory
  that is any process's working directory (`WinError 32`), and the app used to start
  with CWD = `backend/`, so every real "一键更新" failed to apply. `updater.apply_pending`
  / `rollback` copy file by file and `desktop.py` keeps CWD at the app root; don't go
  back to `Path.rename` for the app layer.
- **The swap runs before the rest of `app` is imported** — `app/patch_boot.py` only
  uses the standard library and `main.py` calls it at the very top, before the
  routers and `app.version`. Applying it from the lifespan (as it used to) replaced
  the files after the process had already loaded the old modules, so users had to
  restart twice to see the new version.
- **Export environment check** — `export.env_check()` requires Playwright, a
  launchable Chromium browser, and ffmpeg; only `no_playwright` / `no_browser` /
  `no_ffmpeg` block an export. Playwright's own video component is unused.
- **Extension packs come from the latest release** — `fallback._transcribe_chunked`
  loads a bundled `models/whisper-small/` straight off disk; it is never pulled
  from HuggingFace. A missing pack is a hard, actionable error. One-click install
  endpoints are `POST /api/models/install` (custom lyrics),
  `POST /api/export/install-chromium` (Chromium), with status at
  `GET /api/models/status` and `GET /api/packs/status`. Build the custom pack with
  `tools/build_portable.py --custom-pack`; both packs are version-independent
  (`UtaLearnNext-custom-lyrics.zip` = whisper int8 + ja-zh translation under
  `models/`, `UtaLearnNext-chromium.zip` = browser under `browsers/`).
- **fallback alignment is chunked + kana-global** — `build_from_audio` runs
  `_transcribe_chunked` (30 s windows, keeps only each window's trusted middle), then
  `_kana_match` does a single Needleman–Wunsch over all lyric kana vs all transcript
  kana (kanji on either side is read through `analyze`), and `_anchor_rows`/`_line_times`
  turn matched kana into per-char times. Lines with no anchors are interpolated; a
  leading run of unmatched lines is clipped (`found[0] > 2`) as is a trailing run past
  `song_end` (the last transcript word's end, not the file duration).
- **Jobs are per-resource** — `jobs.create(kind, resource)` then `jobs.run(jid, fn)`.
  `cpu` / `export` run one at a time, `net` two. Long loops must call `progress()`:
  that is where cancellation is checked.
- **Export is frame-by-frame** — `render=1` installs `window.__utaSeek.seek(t)` and
  `__utaReady`; `app/render_frames.py` screenshots each 60 fps frame through CDP,
  encodes per-page x264 parts, then concats and muxes audio with ffmpeg. Never
  reintroduce a wall-clock/realtime recorder. `export_pages` defaults to 3 (UI
  range 1–10). Each CDP session needs its own `Emulation.setDeviceMetricsOverride`
  with the preset's `deviceScaleFactor`, or 4K capture silently returns 1080p;
  ffmpeg deliberately has no scale filter. Export-mode components must paint through
  `lib/renderClock.startFrameLoop()`; don't restore `--disable-gpu` (it forces
  software blur of background video), and custom background videos use the cached
  short-GOP `ensure_export_bg` proxy while interactive playback keeps the original
  file. Cancelling an export must tear down worker ffmpeg/browser processes and
  clean temporary frame directories.
- **Cards: one rule** — `app/vocab_rules.content_flag` decides whether a token earns a
  card, for both build pipelines. Don't call `dicts.is_content` directly in a pipeline.
- **LLM overrides win** — `api/llm_api.py` replaces a line's cards by hiding all
  original word cards and storing the generated cards in `vocab_override.extra`
  (marked `llm: true`), and clears `grammar_extra`; translations replace
  `translation_zh` and clear `lyric_override.translation_zh`. Manual card edits
  drop the `llm` marker. Don't merge LLM output with local cards.
- **View state** — `store/viewStore.ts` (zustand) holds the session's layer overrides;
  `meta.view` is the persisted truth. Visible layers default on and only store
  `false`; `karaoke_romaji` is special: absent means hidden by default, explicit
  `true` means shown. Store and dataset must agree, and the export reads the URL
  flags derived from them.
- **Generated types** — `frontend/src/api-types.ts` comes from
  `python tools/gen_api_types.py`; CI runs it with `--check`.

## Git

- **Branch model** — `dev` is the working branch; `main` only receives merges that
  are ready to ship. Develop, test and commit on `dev`; merge into `main` when a
  version is verified (or the user asks). Keep both branches pushed after a
  verified release.
- **Remotes** — only `origin` -> `HaneWari/uta-learn-next`. The upstream project
  (`rafaelanobre/utalearn`) is no longer tracked; don't re-add it.
- **Commits** — Conventional Commits (`feat:`, `fix:`, `docs:`, `chore:`, etc.),
  English subject, optional scope (`cards`, `export`, `sources`, `ui`). Body explains
  the *why* when it isn't obvious.
- **Pushing** — push `dev` for work in progress. Push `main` only as part of a
  deliberate release merge. Push only when the task calls for it or the user asks.
- **Don't rewrite** published history.

## Testing

- `npx tsc --noEmit` must pass before touching anything else in the frontend.
- Backend style: `ruff check .` in `backend/` (line length 100, py312), plus
  `ruff check ../desktop.py ../tools` as CI does.
- `python -m pytest` in `backend/` — offline test suite (lyric-source HTTP is mocked).
  `npm test` in `frontend/` — Vitest suite; `npm run build` runs the production build.
- `python tools/gen_api_types.py --check` — generated API types must match routes.
- `tools/check_export_sync.py` is the regression harness for audio-video timing — run
  it when touching `export.py` / the frame renderer.
- `python tools/build_portable.py --ci` builds a folder without zip or Chromium, then
  `python tools/smoke_portable.py` boots it and checks `/api/version`, `/api/songs`
  and the SPA.
- Playwright E2E lives in ad-hoc scripts, not a suite; write one to `*.py` when
  verifying a UI change end-to-end and delete it after.

## Don't touch

- `localdata/`, `exports/`, `_update/`, `app.prev/` — user data and update state.
- `backend/app/data/` dictionaries unless regenerating them on purpose.
- `backend/app/version.py` is the single source of the version number; the API and the
  build script both read it. Don't hardcode a version anywhere else.
- Release tags and published assets on GitHub, unless the user explicitly asks to
  publish or update a release.
