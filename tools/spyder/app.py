#!/usr/bin/env python3
"""
app.py — SONG Spyder Tool Launcher.

Launches Spyder with the SONG JSON-RPC bridge plugin enabled. The plugin starts
a JSON-RPC 2.0 HTTP server on the SONG-assigned port (Cohira_BRIDGE_PORT) that
SONG connects to.

Cross-platform: auto-detects the Spyder executable on Linux, macOS, and Windows
(conda-constructor installs under ~/.local/spyder-6, conda envs, or PATH).

Environment variables:
  Cohira_BRIDGE_PORT — Port the bridge server listens on (SONG-assigned).
  SONG_SPYDER_PATH   — Explicit path to the Spyder executable (override).
  SONG_WINDOW_X/Y/WIDTH/HEIGHT — Window geometry.
  SONG_WINDOW_STATE  — normal | maximized | fullscreen | no-focus.
"""

import os
import shutil
import subprocess
import sys
from pathlib import Path

DEFAULT_PORT = int(os.environ.get("Cohira_BRIDGE_PORT", "7333"))


def _candidates():
    """Yield candidate Spyder executable paths in priority order."""
    override = os.environ.get("SONG_SPYDER_PATH")
    if override:
        yield override

    home = Path.home()
    base = home / ".local" / "spyder-6" / "envs" / "spyder-runtime"

    if sys.platform == "win32":
        yield str(base / "Scripts" / "spyder.exe")
        yield str(base / "Scripts" / "spyder-script.py")
    else:
        yield str(base / "bin" / "spyder")

    # conda on PATH
    conda = shutil.which("conda")
    if conda:
        yield f"{conda} run -n spyder-runtime spyder"

    # plain PATH lookup
    which = shutil.which("spyder")
    if which:
        yield which


def find_spyder():
    """Return the first candidate that exists, or None."""
    for cand in _candidates():
        if " " in cand and not cand.startswith('"'):
            # A command with args (e.g. "conda run -n ...") — trust it.
            return cand
        if cand and Path(cand).exists():
            return cand
    return None


def _build_window_args():
    """Build Spyder CLI window arguments from SONG_WINDOW_* env vars."""
    args = []
    state = os.environ.get("SONG_WINDOW_STATE", "").lower()
    if state == "maximized":
        args.append("--maximized") if False else None  # Spyder has no such flag; handled by WM
    # Spyder does not expose geometry flags; window placement is handled by the
    # OS window manager. We keep this hook for future use and document it.
    return args


def main():
    spyder = find_spyder()
    if not spyder:
        print("[Spyder Launcher] ERROR: Could not find Spyder executable.")
        print("[Spyder Launcher] Set SONG_SPYDER_PATH, or install Spyder 6 via the")
        print("[Spyder Launcher] conda-constructor installer (default ~/.local/spyder-6).")
        sys.exit(1)

    print(f"[Spyder Launcher] Using Spyder: {spyder}")

    # The bridge plugin reads Cohira_BRIDGE_PORT from the environment, which is
    # already set by SONG. Ensure it is exported to the child process.
    env = dict(os.environ)
    env.setdefault("Cohira_BRIDGE_PORT", str(DEFAULT_PORT))

    # Build the command. If the candidate is a compound command (conda run ...),
    # split it; otherwise it's a single executable path.
    if " " in spyder and not Path(spyder).exists():
        cmd = spyder.split()
    else:
        cmd = [spyder]

    cmd += _build_window_args()

    print(f"[Spyder Launcher] Starting: {' '.join(cmd)}")
    print(f"[Spyder Launcher] JSON-RPC bridge will listen on port {env['Cohira_BRIDGE_PORT']}")
    print("[Spyder Launcher] Press Ctrl+C to stop")

    try:
        subprocess.run(cmd, env=env)
    except KeyboardInterrupt:
        print("\n[Spyder Launcher] Interrupted by user")
    except Exception as e:
        print(f"[Spyder Launcher] Error: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
