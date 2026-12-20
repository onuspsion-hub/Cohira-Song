#!/usr/bin/env python3
"""
install_plugin.py — Install the SONG Spyder bridge plugin into Spyder's env.

SONG runs this during `.songtool` installation (via the manifest's installHook).
It locates the Spyder runtime environment cross-platform and pip-installs the
``spyder_song_bridge`` package into it, so Spyder discovers the plugin through
its ``spyder.plugins`` entry-point group.

Usage:
    python install_plugin.py <toolDir>

Exit code 0 = success, non-zero = failure (with a clear message on stderr).
"""

import os
import shutil
import subprocess
import sys
from pathlib import Path


def _candidate_pythons():
    """Yield candidate Spyder Python interpreter paths in priority order."""
    override = os.environ.get("SONG_SPYDER_PYTHON")
    if override:
        yield override

    home = Path.home()
    base = home / ".local" / "spyder-6" / "envs" / "spyder-runtime"

    if sys.platform == "win32":
        yield str(base / "python.exe")
    else:
        yield str(base / "bin" / "python")

    conda = shutil.which("conda")
    if conda:
        yield f"{conda} run -n spyder-runtime python"


def find_spyder_python():
    for cand in _candidate_pythons():
        if " " in cand and not Path(cand).exists():
            return cand  # compound command (conda run ...)
        if cand and Path(cand).exists():
            return cand
    return None


def main():
    if len(sys.argv) < 2:
        print("Usage: python install_plugin.py <toolDir>", file=sys.stderr)
        sys.exit(2)

    tool_dir = Path(sys.argv[1]).resolve()
    plugin_dir = tool_dir / "spyder_song_bridge"
    if not plugin_dir.is_dir():
        print(f"Plugin directory not found: {plugin_dir}", file=sys.stderr)
        sys.exit(1)

    python = find_spyder_python()
    if not python:
        print(
            "ERROR: Could not locate the Spyder runtime Python. "
            "Set SONG_SPYDER_PYTHON, or install Spyder 6 via the "
            "conda-constructor installer (default ~/.local/spyder-6).",
            file=sys.stderr,
        )
        sys.exit(1)

    print(f"[Spyder Install] Using Spyder Python: {python}")
    print(f"[Spyder Install] Installing plugin from: {plugin_dir}")

    if " " in python and not Path(python).exists():
        py_cmd = python.split()
    else:
        py_cmd = [python]

    # The conda-constructor Spyder env ships WITHOUT pip. Bootstrap it via
    # ensurepip if `python -m pip` is unavailable.
    pip_check = subprocess.run(py_cmd + ["-m", "pip", "--version"], capture_output=True, text=True)
    if pip_check.returncode != 0:
        print("[Spyder Install] pip not found — bootstrapping via ensurepip...")
        boot = subprocess.run(py_cmd + ["-m", "ensurepip", "--upgrade"], capture_output=True, text=True)
        if boot.returncode != 0:
            print(f"[Spyder Install] ensurepip failed:\n{boot.stdout}\n{boot.stderr}", file=sys.stderr)
            sys.exit(boot.returncode)

    cmd = py_cmd + ["-m", "pip", "install", "--no-deps", str(plugin_dir)]

    print(f"[Spyder Install] Running: {' '.join(cmd)}")
    result = subprocess.run(cmd, capture_output=True, text=True)

    if result.returncode != 0:
        print(f"[Spyder Install] pip install failed:\n{result.stdout}\n{result.stderr}", file=sys.stderr)
        sys.exit(result.returncode)

    print("[Spyder Install] Plugin installed successfully.")
    print("[Spyder Install] Verify with: spyder --debug-info minimal  (look for 'song_bridge')")


if __name__ == "__main__":
    main()
