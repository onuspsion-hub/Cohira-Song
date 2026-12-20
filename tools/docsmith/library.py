"""library.py — the document library.

A rendered document is one logical item that may exist in several formats
sharing a stem:

    2026-12-15_executive_memo_email_support-backlog.html
    2026-12-15_executive_memo_email_support-backlog.docx
    2026-12-15_executive_memo_email_support-backlog.source.json   <- sidecar

The sidecar holds the template_id, title, metadata and the section markdown
that produced them. It is what the UI edits, and what re-rendering reads.
Without it a rendered .docx cannot be edited (you cannot round-trip a .docx
back to sections reliably) — so the sidecar is what makes the whole
human-in-the-loop editing story possible.

Confined by construction: callers pass a *stem*, never a path. The stem is
looked up in a scan of the output directory and the Path comes from that
scan, so there is no path arithmetic on client input to get wrong.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

SOURCE_SUFFIX = ".source.json"
RENDER_EXTS = (".html", ".docx", ".md")
FORMAT_EXTS = ("html", "docx", "md")


def source_path_for(target: Path) -> Path:
    """The sidecar path for a rendered file: foo.html -> foo.source.json."""
    return target.with_suffix(SOURCE_SUFFIX)


def read_source(path: Path) -> dict | None:
    """Read a sidecar, or None if it is missing or unreadable."""
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def write_source(target: Path, record: dict) -> Path:
    """Write/merge the sidecar for a rendered file.

    Merges rather than replaces: rendering the same document as .docx after
    .html must not lose the format list or the original created timestamp.
    """
    path = source_path_for(target)
    existing = read_source(path) or {}
    now = time.strftime("%Y-%m-%dT%H:%M:%S")

    formats = set(existing.get("formats") or [])
    if record.get("format"):
        formats.add(str(record["format"]).lower())
    ext = target.suffix.lstrip(".").lower()
    if ext in FORMAT_EXTS:
        formats.add(ext)

    out = {
        "docsmith": 1,
        "template_id": record.get("template_id") or existing.get("template_id"),
        "title": record.get("title") or existing.get("title"),
        "metadata": record.get("metadata") or existing.get("metadata") or {},
        "sections": record.get("sections") or existing.get("sections") or {},
        "formats": sorted(formats),
        "created": existing.get("created") or now,
        "updated": now,
    }
    path.write_text(json.dumps(out, indent=2, ensure_ascii=False) + "\n",
                    encoding="utf-8")
    return path


def _scan(output_dir: Path) -> dict:
    """Group the files in output_dir by stem.

    Returns {stem: {formats: set, source: Path|None, mtime: float, path: Path|None}}.
    """
    groups: dict = {}
    try:
        entries = list(os.scandir(output_dir))
    except OSError:
        return groups

    for entry in entries:
        try:
            if not entry.is_file():
                continue
            mtime = entry.stat().st_mtime
        except OSError:
            continue
        name = entry.name

        if name.endswith(SOURCE_SUFFIX):
            stem = name[: -len(SOURCE_SUFFIX)]
            g = groups.setdefault(stem, {"formats": set(), "source": None,
                                         "mtime": 0.0, "path": None})
            g["source"] = Path(entry.path)
            g["mtime"] = max(g["mtime"], mtime)
            continue

        ext = Path(name).suffix.lower()
        if ext not in RENDER_EXTS:
            continue
        stem = Path(name).stem
        g = groups.setdefault(stem, {"formats": set(), "source": None,
                                     "mtime": 0.0, "path": None})
        g["formats"].add(ext.lstrip("."))
        g["mtime"] = max(g["mtime"], mtime)
        if g["path"] is None:
            g["path"] = Path(entry.path)
    return groups


def list_documents(output_dir: Path) -> list[dict]:
    """Every document in the output directory, newest first.

    Documents rendered before the sidecar existed still appear — they are
    listed with editable=False so the UI can show them read-only rather than
    pretending they don't exist.
    """
    rows = []
    for stem, g in _scan(output_dir).items():
        src = read_source(g["source"]) if g["source"] else None
        rows.append({
            "stem": stem,
            "title": (src or {}).get("title") or stem,
            "template_id": (src or {}).get("template_id") or "",
            "formats": sorted(g["formats"]),
            "editable": src is not None,
            "mtime": g["mtime"],
            "updated": (src or {}).get("updated") or "",
        })
    rows.sort(key=lambda r: r["mtime"], reverse=True)
    return rows


def find(output_dir: Path, stem: str) -> dict | None:
    """Full record for one document, or None.

    The stem is matched against a directory scan — never joined to a path —
    so a stem containing '..' or a separator simply does not match anything.
    """
    if not stem or "/" in stem or "\\" in stem:
        return None
    g = _scan(output_dir).get(stem)
    if not g:
        return None
    src = read_source(g["source"]) if g["source"] else None
    paths = {}
    for ext in RENDER_EXTS:
        candidate = output_dir / f"{stem}{ext}"
        if candidate.exists():
            paths[ext.lstrip(".")] = str(candidate)
    return {
        "stem": stem,
        "title": (src or {}).get("title") or stem,
        "template_id": (src or {}).get("template_id") or "",
        "metadata": (src or {}).get("metadata") or {},
        "sections": (src or {}).get("sections") or {},
        "formats": sorted(g["formats"]),
        "paths": paths,
        "editable": src is not None,
        "mtime": g["mtime"],
        "updated": (src or {}).get("updated") or "",
    }


def format_path(output_dir: Path, stem: str, fmt: str) -> Path | None:
    """The path of one format file for a document, if it exists."""
    if fmt not in FORMAT_EXTS:
        return None
    if not stem or "/" in stem or "\\" in stem:
        return None
    candidate = output_dir / f"{stem}.{fmt}"
    return candidate if candidate.is_file() else None
