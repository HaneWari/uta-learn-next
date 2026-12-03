"""Swap a staged update in before the rest of the app is imported.

`updater.apply_pending()` used to run from the FastAPI lifespan, which is too
late: `main`, the routers and `app.version` are imported before the lifespan
starts, so the process kept serving the *old* modules and the new version only
appeared on the *next* start — users had to restart twice to see an update.

This module is imported before anything else from `app`, and uses nothing but
the standard library, so the files can be replaced before any of them is read
from disk. `updater` delegates here so there is one implementation.
"""
from __future__ import annotations

import json
import shutil
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[2]
STAGING = APP_ROOT / "_update"
BACKUP = APP_ROOT / "app.prev"

# The two halves of the app layer a patch may replace. `python/`, `bin/`,
# `models/`, `browsers/` and `localdata/` are never touched.
LAYERS = ("backend", "frontend/dist")


def copy_over(src: Path, dst: Path) -> None:
    """Copy every file of `src` onto `dst`, creating folders as needed.

    Windows refuses to rename a directory that any process uses as its CWD
    (`WinError 32`), and the app starts in the folder being replaced. Copying
    file by file needs no directory move.
    """
    for item in src.rglob("*"):
        target = dst / item.relative_to(src)
        if item.is_dir():
            target.mkdir(parents=True, exist_ok=True)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, target)


def pending_version(staging: Path | None = None) -> str | None:
    try:
        state = json.loads(((staging or STAGING) / "state.json")
                           .read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return state.get("version") if state.get("ready") else None


def apply_pending(app_root: Path | None = None, staging: Path | None = None,
                  backup: Path | None = None) -> str | None:
    """Copy `_update/pending` over the live app layer; return its version.

    The previous layer is copied to `app.prev/` first so `rollback()` can
    restore it. Returns None when nothing is staged.
    """
    root = app_root or APP_ROOT
    stage = staging or STAGING
    prev = backup or BACKUP
    pending = stage / "pending"
    if not pending.is_dir():
        return None
    version = pending_version(stage)

    for rel in LAYERS:
        new = pending / rel
        if not new.exists():
            continue
        live = root / rel
        saved = prev / rel
        saved.parent.mkdir(parents=True, exist_ok=True)
        shutil.rmtree(saved, ignore_errors=True)
        if live.exists():
            copy_over(live, saved)
        copy_over(new, live)

    shutil.rmtree(stage, ignore_errors=True)
    return version
