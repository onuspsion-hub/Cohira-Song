#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
install_hook.py — OpenShot SONG tool install hook.

SONG runs this at install/update time as:

    <venv-python> install_hook.py <installed-tool-directory>

Resolves the OpenShot installation once and writes `song-env.json` (SONG
injects those variables into the tool at launch):

  OPENSHOT_BINDINGS_PATH  — dir containing the `openshot` bindings module
  OPENSHOT_QT_PATH        — dir of the `openshot_qt` package (assets)
  OPENSHOT_QT_EXE         — the openshot-qt executable
  OPENSHOT_PROFILES_PATH  — profile definitions dir
  OPENSHOT_TITLES_PATH    — bundled title SVGs
  OPENSHOT_TRANSITIONS_PATH — transition SVGs

Non-fatal: if OpenShot isn't installed yet, print a clear note and exit 0 so
the tool still installs and reports the missing dependency at runtime.
"""

from __future__ import annotations

import json
import os
import shutil
import sys
from pathlib import Path

RESOLVED_ENV_NAME = "song-env.json"
GUI_EXE_NAMES = ("openshot-qt", "openshot")

_BINDINGS_DIRS = (
    "/usr/lib/python3/dist-packages",
    "/usr/local/lib/python3/dist-packages",
    "/usr/lib/python3.12/dist-packages",
    "/usr/lib/python3.11/dist-packages",
    str(Path.home() / ".local/lib/python3/dist-packages"),
)
_QT_DIRS = (
    "/usr/lib/python3/dist-packages/openshot_qt",
    "/usr/local/lib/python3/dist-packages/openshot_qt",
    str(Path.home() / ".local/lib/python3/dist-packages/openshot_qt"),
    "/snap/openshot-qt/current/usr/lib/python3/dist-packages/openshot_qt",
    "/usr/share/openshot-qt",
)
_EXE_CANDIDATES = (
    "/usr/bin/openshot-qt",
    "/usr/local/bin/openshot-qt",
    "/snap/bin/openshot-qt",
    "/var/lib/flatpak/exports/bin/org.openshot.OpenShot",
    "/usr/bin/openshot",
)


def _windows_candidates():
    candidates = []
    roots = [
        os.environ.get("ProgramFiles", r"C:\Program Files"),
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
    ]
    for root in roots:
        try:
            for entry in os.listdir(root):
                if "openshot" in entry.lower():
                    base = os.path.join(root, entry)
                    for exe in ("openshot-qt.exe", "openshot.exe", "OpenShot.exe"):
                        candidates.append(os.path.join(base, exe))
        except OSError:
            pass
    return candidates


def _macos_candidates():
    return [
        "/Applications/OpenShot.app/Contents/MacOS/OpenShot",
        "/Applications/OpenShot.app/Contents/MacOS/openshot-qt",
        os.path.expanduser("~/Applications/OpenShot.app/Contents/MacOS/OpenShot"),
    ]


def _os_candidates():
    if sys.platform.startswith("win"):
        return _windows_candidates()
    if sys.platform == "darwin":
        return _macos_candidates()
    return list(_EXE_CANDIDATES)


def _find_exe():
    explicit = os.environ.get("OPENSHOT_QT_EXE")
    if explicit and Path(explicit).is_file():
        return explicit
    for name in GUI_EXE_NAMES:
        found = shutil.which(name)
        if found:
            return found
    for candidate in _os_candidates():
        if candidate and Path(candidate).is_file():
            return candidate
    return None


def _find_bindings_dir():
    explicit = os.environ.get("OPENSHOT_BINDINGS_PATH")
    if explicit and (Path(explicit) / "openshot.py").is_file():
        return explicit
    for candidate in _BINDINGS_DIRS:
        if (Path(candidate) / "openshot.py").is_file():
            return candidate
    return None


def _find_qt_dir(bindings_dir):
    explicit = os.environ.get("OPENSHOT_QT_PATH")
    if explicit and Path(explicit).is_dir():
        return explicit
    candidates = list(_QT_DIRS)
    if bindings_dir:
        candidates.append(str(Path(bindings_dir) / "openshot_qt"))
    for candidate in candidates:
        if Path(candidate).is_dir() and (Path(candidate) / "classes").is_dir():
            return candidate
    return None


def main():
    tool_dir = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).parent.resolve()
    env_path = tool_dir / RESOLVED_ENV_NAME

    exe = _find_exe()
    bindings_dir = _find_bindings_dir()
    qt_dir = _find_qt_dir(bindings_dir)

    resolved = {}
    if bindings_dir:
        resolved["OPENSHOT_BINDINGS_PATH"] = bindings_dir
    if qt_dir:
        resolved["OPENSHOT_QT_PATH"] = qt_dir
        for key, sub in (("OPENSHOT_PROFILES_PATH", "profiles"),
                         ("OPENSHOT_TITLES_PATH", "titles"),
                         ("OPENSHOT_TRANSITIONS_PATH", "transitions/common")):
            candidate = Path(qt_dir) / sub
            if candidate.is_dir():
                resolved[key] = str(candidate)
    if exe:
        resolved["OPENSHOT_QT_EXE"] = exe

    if not resolved:
        print("[install_hook] WARNING: could not locate OpenShot (bindings, assets "
              "or the openshot-qt executable). Install OpenShot 3.x, or set "
              "OPENSHOT_QT_EXE / OPENSHOT_BINDINGS_PATH before installing.")
        return 0

    print(f"[install_hook] Resolved OpenShot paths:")
    for key, value in resolved.items():
        print(f"  {key} = {value}")
    env_path.write_text(json.dumps(resolved, indent=2), encoding="utf-8")
    print(f"[install_hook] Wrote {env_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
