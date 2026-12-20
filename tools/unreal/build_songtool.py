#!/usr/bin/env python3
"""build_songtool.py — Package the Unreal Engine bridge as a .songtool archive.

A .songtool is a gzipped tar whose root contains the tool files plus a
`bridge_context.json` manifest. SONG installs it to plugins/<id>/, builds a
venv from requirements.txt, and launches `app.py --port <assigned>`.

We use an explicit ALLOWLIST (not a denylist) so that secrets or dev-only
files can never be packaged by accident.

Usage:
    python3 build_songtool.py [--out DIR]

    --out DIR    Write the archive to DIR (default: the tool directory).
"""

from __future__ import annotations

import argparse
import sys
import tarfile
from pathlib import Path

TOOL_DIR = Path(__file__).resolve().parent
TOOL_ID = "unreal"

# Files shipped at the archive root. Anything not listed here is NOT packaged.
ALLOWED_FILES = [
    "app.py",
    "bridge_context.json",
    "remote_execution.py",
    "unreal_client.py",
    "unreal_http_server.py",
    "unreal_methods.py",
    "unreal_mcp.py",
    "requirements.txt",
    "README.md",
]

# Directories shipped recursively (relative to the tool dir).
ALLOWED_DIRS = [
    "tooldocs",
]

# Hard safety net: these must never appear in the archive, whatever happens.
FORBIDDEN = {".env", ".git", "__pycache__", ".pytest_cache", "tests"}


def collect(tool_dir: Path) -> list[Path]:
    """Return the list of files to package, as paths relative to tool_dir."""
    files: list[Path] = []

    for name in ALLOWED_FILES:
        p = tool_dir / name
        if p.is_file():
            files.append(Path(name))
        else:
            print(f"  ! missing (skipped): {name}")

    for d in ALLOWED_DIRS:
        base = tool_dir / d
        if not base.is_dir():
            print(f"  ! missing dir (skipped): {d}")
            continue
        for p in sorted(base.rglob("*")):
            if p.is_file() and not any(part in FORBIDDEN for part in p.parts):
                files.append(p.relative_to(tool_dir))

    # Final guard — refuse to ship anything forbidden.
    for f in files:
        if any(part in FORBIDDEN for part in f.parts):
            raise SystemExit(f"REFUSING to package forbidden path: {f}")

    return files


def main() -> int:
    ap = argparse.ArgumentParser(description="Build the Unreal .songtool package.")
    ap.add_argument("--out", default=None, help="Output directory (default: tool dir).")
    args = ap.parse_args()

    out_dir = Path(args.out).resolve() if args.out else TOOL_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / f"{TOOL_ID}.songtool"

    files = collect(TOOL_DIR)

    if not (TOOL_DIR / "bridge_context.json").is_file():
        raise SystemExit("bridge_context.json is required at the package root.")

    print(f"Packaging {TOOL_ID}: {len(files)} files -> {out_file}")

    # Deterministic-ish archive: sort names, normalise ownership.
    with tarfile.open(out_file, "w:gz") as tar:
        for rel in sorted(files, key=lambda p: str(p)):
            tar.add(TOOL_DIR / rel, arcname=str(rel), recursive=False)

    size_kb = out_file.stat().st_size / 1024
    print(f"Wrote {out_file} ({size_kb:.1f} KiB)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
