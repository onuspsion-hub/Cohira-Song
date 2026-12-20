"""paths.py — output directory resolution and filename sanitisation.

All path handling goes through pathlib.Path so Windows paths with spaces
(C:\\Users\\First Last\\Documents\\DocSmith) and Android paths
(/storage/emulated/0/Documents/DocSmith) work without special cases.

The output directory is a *candidate chain*, not a single hardcoded path:
~/Documents can be redirected (OneDrive on Windows) or absent (a locked-down
container, a fresh Android install). First writable candidate wins.
"""

from __future__ import annotations

import os
import re
import unicodedata
from datetime import date
from pathlib import Path

# Windows reserves these device names regardless of extension. A file called
# "con.docx" cannot be created on Windows at all.
_WINDOWS_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}

_SLUG_STRIP = re.compile(r"[^a-z0-9]+")


def _writable(directory: Path) -> bool:
    """True if we can create (or already have) a writable directory here."""
    try:
        directory.mkdir(parents=True, exist_ok=True)
        probe = directory / ".docsmith_write_probe"
        probe.write_text("", encoding="utf-8")
        probe.unlink()
        return True
    except (OSError, PermissionError):
        return False


def output_dir_chain() -> list[Path]:
    """Candidate output directories, in preference order.

    Exposed so the resolution can be inspected/tested without touching disk.
    """
    home = Path.home()
    chain: list[Path] = []

    override = os.environ.get("DOCSMITH_OUTPUT_DIR", "").strip()
    if override:
        chain.append(Path(override).expanduser())

    chain.append(home / "Documents" / "DocSmith")
    chain.append(home / "DocSmith")
    chain.append(Path(__file__).resolve().parent / "out")
    return chain


def default_output_dir() -> Path:
    """Resolve the first writable directory in the chain.

    Raises RuntimeError only if *every* candidate is unwritable, which means
    the filesystem itself is unusable — not something a retry fixes.
    """
    for candidate in output_dir_chain():
        if _writable(candidate):
            return candidate
    raise RuntimeError(
        "No writable output directory. Tried: "
        + ", ".join(str(c) for c in output_dir_chain())
    )


def resolve_output_dir(output_dir: str | None) -> Path:
    """Resolve a caller-supplied output_dir, or fall back to the default.

    A caller-supplied directory is used as-is (created if missing) — we do not
    silently relocate a directory the model or user explicitly asked for.
    """
    if not output_dir:
        return default_output_dir()
    path = Path(str(output_dir)).expanduser()
    path.mkdir(parents=True, exist_ok=True)
    return path


def slugify(text: str, max_length: int = 60) -> str:
    """Turn a document title into a filesystem-safe slug.

    ASCII-fold where possible, then keep only [a-z0-9-]. Returns "document"
    for input that yields nothing usable.
    """
    normalized = unicodedata.normalize("NFKD", str(text or ""))
    ascii_only = normalized.encode("ascii", "ignore").decode("ascii").lower()
    slug = _SLUG_STRIP.sub("-", ascii_only).strip("-")
    slug = re.sub(r"-{2,}", "-", slug)
    if len(slug) > max_length:
        slug = slug[:max_length].rstrip("-")
    return slug or "document"


def sanitize_filename(name: str) -> str:
    """Make a single filename safe on Windows, macOS, Linux, and Android.

    Strips path separators, control characters, and the characters Windows
    forbids; collapses whitespace; removes trailing dots/spaces (Windows
    silently drops them, which then breaks path round-tripping).
    """
    name = unicodedata.normalize("NFKC", str(name or ""))
    # Strip anything that could escape the directory.
    name = name.replace("/", "-").replace("\\", "-")
    # Control characters and the Windows-forbidden set.
    name = re.sub(r"[\x00-\x1f\x7f]", "", name)
    name = re.sub(r'[<>:"|?*]', "-", name)
    name = re.sub(r"\s+", " ", name).strip()
    # Windows drops trailing dots and spaces; do it ourselves so the name we
    # report is the name on disk.
    name = name.rstrip(". ")
    if not name:
        name = "document"

    stem, dot, ext = name.rpartition(".")
    if not dot:
        stem, ext = name, ""
    if stem.upper() in _WINDOWS_RESERVED:
        stem = f"{stem}_file"
    if len(stem) > 90:
        stem = stem[:90].rstrip(". ")
    return f"{stem}.{ext}" if ext else stem


def build_filename(template_id: str, title: str, fmt: str,
                   when: date | None = None) -> str:
    """Build the default filename: YYYY-MM-DD_<template_id>_<slug>.<ext>."""
    stamp = (when or date.today()).isoformat()
    slug = slugify(title)
    ext = {"docx": "docx", "html": "html", "md": "md"}.get(fmt, "docx")
    return sanitize_filename(f"{stamp}_{template_id}_{slug}.{ext}")


def unique_path(directory: Path, filename: str) -> Path:
    """Return a non-colliding path by appending -2, -3, ... to the stem."""
    target = directory / filename
    if not target.exists():
        return target
    stem, ext = target.stem, target.suffix
    for n in range(2, 1000):
        candidate = directory / f"{stem}-{n}{ext}"
        if not candidate.exists():
            return candidate
    raise RuntimeError(f"Could not find a free filename in {directory}")
