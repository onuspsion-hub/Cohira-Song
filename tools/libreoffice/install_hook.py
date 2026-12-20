#!/usr/bin/env python3
"""
install_hook.py — LibreOffice SONG tool install hook.

SONG runs this at install/update time as:

    <venv-python> install_hook.py <installed-tool-directory>

It resolves the soffice executable ONCE, at install time, and hands the result
back to SONG by writing song-env.json in the installed tool directory. SONG then
injects SOFFICE_PATH into the launcher process at every launch, so app.py stays
OS-agnostic and does no discovery of its own.
"""

import json
import os
import shutil
import sys
from pathlib import Path

RESOLVED_ENV_NAME = "song-env.json"
EXECUTABLE_NAMES = ("soffice", "soffice.exe", "libreoffice", "libreoffice.exe")


# ── OS-specific discovery ───────────────────────────────────────────────────

def _windows_candidates():
    candidates = []
    roots = [
        os.environ.get("ProgramFiles", r"C:\Program Files"),
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
    ]
    for root in roots:
        if not root or not os.path.isdir(root):
            continue
        try:
            for entry in os.listdir(root):
                if entry.lower().startswith("libreoffice"):
                    d = os.path.join(root, entry)
                    candidates.append(os.path.join(d, "program", "soffice.exe"))
                    candidates.append(os.path.join(d, "program", "soffice.com"))
        except OSError:
            pass

    # Registry: Uninstall keys record the install location.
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
                                    if "libreoffice" not in str(display).lower():
                                        continue
                                    try:
                                        loc = winreg.QueryValueEx(item, "InstallLocation")[0]
                                    except OSError:
                                        loc = ""
                                    if loc:
                                        candidates.append(os.path.join(loc, "program", "soffice.exe"))
                            except OSError:
                                continue
                except OSError:
                    continue
    except Exception:
        pass

    return candidates


def _linux_candidates():
    return [
        "/usr/lib/libreoffice/program/soffice",
        "/usr/lib64/libreoffice/program/soffice",
        "/opt/libreoffice/program/soffice",
        "/snap/bin/soffice",
        "/usr/bin/soffice",
        "/usr/local/bin/soffice",
        "/var/lib/flatpak/exports/bin/org.libreoffice.LibreOffice",
    ]


def _macos_candidates():
    return [
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        os.path.expanduser("~/Applications/LibreOffice.app/Contents/MacOS/soffice"),
    ]


def _os_candidates():
    if sys.platform.startswith("win"):
        return _windows_candidates()
    if sys.platform == "darwin":
        return _macos_candidates()
    return _linux_candidates()


def find_soffice():
    """Resolve the soffice executable, or return None."""
    explicit = os.environ.get("SOFFICE_PATH")
    if explicit and Path(explicit).exists():
        return explicit

    for candidate in _os_candidates():
        if candidate and Path(candidate).exists():
            return candidate

    for name in EXECUTABLE_NAMES:
        found = shutil.which(name)
        if found:
            return found

    return None


def main():
    tool_dir = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).parent.resolve()
    env_path = tool_dir / RESOLVED_ENV_NAME

    soffice = find_soffice()
    if not soffice:
        print("[install_hook] WARNING: could not locate LibreOffice. "
              "Set SOFFICE_PATH before installing, or ensure LibreOffice is on PATH.")
        return 0

    print(f"[install_hook] Resolved LibreOffice: {soffice}")

    resolved = {"SOFFICE_PATH": soffice}
    env_path.write_text(json.dumps(resolved, indent=2), encoding="utf-8")
    print(f"[install_hook] Wrote {env_path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
