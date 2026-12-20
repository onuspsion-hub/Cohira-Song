#!/usr/bin/env python3
"""
install_hook.py — FreeCAD SONG tool install hook.

SONG runs this at install/update time as:

    <venv-python> install_hook.py <installed-tool-directory>

It resolves the FreeCAD executable ONCE, at install time, and hands the result
back to SONG by writing song-env.json in the installed tool directory. SONG then
injects FREECAD_PATH into the launcher process at every launch, so app.py stays
OS-agnostic and does no discovery of its own.

Resolution order:
  1. FREECAD_PATH environment variable (if already set by the user)
  2. OS-specific discovery (registry / Program Files / PATH / app bundle)
  3. PATH lookup (shutil.which)
"""

import json
import os
import shutil
import sys
from pathlib import Path

RESOLVED_ENV_NAME = "song-env.json"
EXECUTABLE_NAMES = ("freecad", "FreeCAD", "FreeCADCmd", "freecadcmd")


# ── OS-specific discovery ───────────────────────────────────────────────────

def _windows_candidates():
    """Candidate FreeCAD executable paths on Windows."""
    candidates = []
    roots = [
        os.environ.get("ProgramFiles", r"C:\Program Files"),
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
        os.path.join(os.environ.get("LocalAppData", ""), "Programs"),
    ]
    for root in roots:
        if not root or not os.path.isdir(root):
            continue
        try:
            for entry in os.listdir(root):
                if entry.lower().startswith("freecad"):
                    for exe in ("freecad.exe", "FreeCAD.exe", "freecadcmd.exe", "FreeCADCmd.exe"):
                        candidates.append(os.path.join(root, entry, "bin", exe))
        except OSError:
            pass

    # Registry: Uninstall keys often record the install location.
    try:
        import winreg  # type: ignore

        for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
            for sub in (
                r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
                r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
            ):
                try:
                    with winreg.OpenKey(hive, sub) as key:
                        for i in range(winreg.QueryInfoKey(key)[0]):
                            try:
                                name = winreg.EnumKey(key, i)
                                with winreg.OpenKey(key, name) as item:
                                    try:
                                        display = winreg.QueryValueEx(item, "DisplayName")[0]
                                    except OSError:
                                        continue
                                    if "freecad" not in str(display).lower():
                                        continue
                                    try:
                                        loc = winreg.QueryValueEx(item, "InstallLocation")[0]
                                    except OSError:
                                        loc = ""
                                    if loc:
                                        for exe in ("freecad.exe", "FreeCAD.exe"):
                                            candidates.append(os.path.join(loc, "bin", exe))
                                            candidates.append(os.path.join(loc, exe))
                            except OSError:
                                continue
                except OSError:
                    continue
    except Exception:
        pass

    return candidates


def _linux_candidates():
    return [
        "/usr/bin/freecad",
        "/usr/local/bin/freecad",
        "/snap/bin/freecad",
        "/app/bin/freecad",
        "/usr/bin/FreeCAD",
        "/usr/local/bin/FreeCAD",
        "/usr/bin/freecad-daily",
    ]


def _macos_candidates():
    return [
        "/Applications/FreeCAD.app/Contents/MacOS/FreeCAD",
        "/Applications/FreeCAD.app/Contents/MacOS/freecad",
        os.path.expanduser("~/Applications/FreeCAD.app/Contents/MacOS/FreeCAD"),
    ]


def _os_candidates():
    if sys.platform.startswith("win"):
        return _windows_candidates()
    if sys.platform == "darwin":
        return _macos_candidates()
    return _linux_candidates()


def find_freecad():
    """Resolve the FreeCAD executable, or return None."""
    # 1. Explicit override
    explicit = os.environ.get("FREECAD_PATH")
    if explicit and Path(explicit).exists():
        return explicit

    # 2. OS-specific candidates
    for candidate in _os_candidates():
        if candidate and Path(candidate).exists():
            return candidate

    # 3. PATH
    for name in EXECUTABLE_NAMES:
        found = shutil.which(name)
        if found:
            return found

    return None


def main():
    tool_dir = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).parent.resolve()
    env_path = tool_dir / RESOLVED_ENV_NAME

    freecad = find_freecad()
    if not freecad:
        # Non-fatal: SONG will still launch the tool, and app.py falls back to
        # PATH. But the user should know resolution failed.
        print("[install_hook] WARNING: could not locate FreeCAD. "
              "Set FREECAD_PATH before installing, or ensure FreeCAD is on PATH.")
        # Write nothing so SONG keeps the manifest's env (if any).
        return 0

    print(f"[install_hook] Resolved FreeCAD: {freecad}")

    resolved = {"FREECAD_PATH": freecad}
    env_path.write_text(json.dumps(resolved, indent=2), encoding="utf-8")
    print(f"[install_hook] Wrote {env_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
