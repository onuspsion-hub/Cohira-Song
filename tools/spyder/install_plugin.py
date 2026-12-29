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


def _install_roots():
    """Yield the Spyder 6 installer root directories, most likely first.

    The conda-constructor installer does NOT use the same location on every
    platform: on Linux and macOS it installs under ``~/.local/spyder-6``, but
    the Windows installer puts it under ``%LOCALAPPDATA%\\spyder-6``. Looking
    only at the POSIX path is why Windows installs were never found.
    """
    home = Path.home()
    yield home / ".local" / "spyder-6"

    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            yield Path(local_app_data) / "spyder-6"
    else:
        yield home / "Library" / "spyder-6"


def _candidate_pythons():
    """Yield candidate Spyder Python interpreter paths in priority order."""
    override = os.environ.get("SONG_SPYDER_PYTHON")
    if override:
        yield override

    for root in _install_roots():
        base = root / "envs" / "spyder-runtime"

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


HOOK_NAME = "zz_song_env_first.pth"
HOOK_LINE = (
    "import sys, os; p=os.path.realpath(sitedir); "
    "(sys.path.insert(0, p) if p in sys.path else None)\n"
)


def _write_site_hook(py_cmd):
    """Put the Spyder env's own site-packages ahead of the user site-packages.

    See the comment at the call site for why this is a .pth hook and not
    PYTHONPATH. Best effort: a failure here must not fail the install, because
    a machine without a conflicting user-site PyQt5 does not need it at all.
    """
    try:
        probe = subprocess.run(
            py_cmd + ["-c", "import site; print(site.getsitepackages()[0])"],
            capture_output=True, text=True,
        )
        if probe.returncode != 0:
            print("[Spyder Install] Could not locate site-packages for the "
                  "Qt ordering hook; skipping it.", file=sys.stderr)
            return
        site_packages = Path(probe.stdout.strip().splitlines()[-1])
        if not site_packages.is_dir():
            print(f"[Spyder Install] site-packages not found: {site_packages}; "
                  "skipping the Qt ordering hook.", file=sys.stderr)
            return
        hook = site_packages / HOOK_NAME
        hook.write_text(HOOK_LINE, encoding="utf-8")
        print(f"[Spyder Install] Qt ordering hook written: {hook}")
    except Exception as exc:  # noqa: BLE001
        print(f"[Spyder Install] Qt ordering hook skipped: {exc}", file=sys.stderr)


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
            "conda-constructor installer (default ~/.local/spyder-6, or "
            "%LOCALAPPDATA%\\spyder-6 on Windows).",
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

    # -- Qt ordering hook ---------------------------------------------------
    # This conda-constructor env does NOT isolate itself from the user
    # site-packages: site.py adds ~/.local/lib/pythonX.Y/site-packages BEFORE
    # the env's own site-packages, so a PyQt5 installed there (with a different
    # bundled Qt) wins the import and Spyder dies at startup with
    #     Cannot mix incompatible Qt library (5.15.15) with this library (5.15.18)
    # (and a second crash inside libxkbcommon).
    #
    # A .pth hook inside the env re-inserts the env's own site-packages at the
    # front of sys.path right after site initialization. Doing this in a .pth
    # (not via PYTHONPATH) is deliberate: spyder/app/start.py strips every
    # PYTHONPATH entry out of sys.path on purpose.
    _write_site_hook(py_cmd)

    print("[Spyder Install] Verify with: spyder --debug-info minimal  (look for 'song_bridge')")


if __name__ == "__main__":
    main()
