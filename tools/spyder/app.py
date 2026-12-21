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


def _spyder_env_site_packages(spyder_exe):
    """Return the site-packages of the Spyder runtime env, or None.

    Why this matters: a conda-constructor Spyder env does NOT isolate itself
    from the user site-packages (~/.local/lib/pythonX.Y/site-packages). On this
    machine the user site ships PyQt5-Qt5 5.15.18 while the env ships Qt
    5.15.15, and the user site is searched FIRST — so importing PyQt5 from the
    user site loads Qt 5.15.18 alongside the env's 5.15.15 libraries:

        Cannot mix incompatible Qt library (5.15.15) with this library (5.15.18)

    which aborts/segfaults Spyder before its window ever appears. Prepending
    the env's own site-packages to PYTHONPATH makes the env win the import
    while leaving user packages (torch, sklearn, ...) reachable.
    """
    try:
        p = Path(spyder_exe)
    except (TypeError, ValueError):
        return None
    if not p.is_absolute():
        return None
    # <env>/bin/spyder  ->  <env>/lib/pythonX.Y/site-packages
    env_root = p.parent.parent
    # Resolve symlinks and dedupe: a conda env can carry a `python3.1 -> python3.12`
    # style alias, so the same site-packages shows up under two names and a plain
    # sorted() would pick the alias. Prefer the real, non-symlinked path.
    real = set()
    for cand in env_root.glob("lib/python*/site-packages"):
        if cand.is_dir():
            real.add(cand.resolve())
    if not real:
        return None
    return sorted(real)[-1]          # canonical, highest version e.g. python3.12


def _parse_port():
    """SONG passes ``--port <n>``; fall back to Cohira_BRIDGE_PORT, then 7333."""
    argv = sys.argv
    if "--port" in argv:
        try:
            return int(argv[argv.index("--port") + 1])
        except (IndexError, ValueError):
            pass
    try:
        return int(os.environ.get("Cohira_BRIDGE_PORT", "7333"))
    except (TypeError, ValueError):
        return 7333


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
    env.setdefault("Cohira_BRIDGE_PORT", str(_parse_port()))

    # Make the Spyder env's own site-packages win over the user site-packages,
    # otherwise PyQt5 can resolve to the user-site copy with a different Qt and
    # Spyder dies at startup with "Cannot mix incompatible Qt library".
    sp = _spyder_env_site_packages(spyder)
    if sp is not None:
        existing = env.get("PYTHONPATH", "")
        parts = [p for p in existing.split(os.pathsep) if p]
        if str(sp) not in parts:
            parts.insert(0, str(sp))
            env["PYTHONPATH"] = os.pathsep.join(parts)
            print(f"[Spyder Launcher] PYTHONPATH prepended with: {sp}")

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
