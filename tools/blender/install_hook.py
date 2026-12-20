#!/usr/bin/env python3
"""
install_hook.py — Blender SONG tool install hook.

SONG runs this at install/update time as:

    <venv-python> install_hook.py <installed-tool-directory>

It does two things, once, at install time:

  1. Resolves the Blender executable (Windows Program Files / registry, Linux
     paths, macOS app bundle, then PATH) and hands it back to SONG by writing
     song-env.json. SONG injects BLENDER_PATH into the launcher at every launch,
     so app.py stays OS-agnostic.
  2. Installs the SONG JSON-RPC extension (song_jsonrpc_bridge-*.zip) into
     Blender's user_default repository, so the bridge actually starts when
     Blender launches. Without this the extension has to be installed by hand
     and the JSON-RPC server never comes up.
"""

import glob
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

RESOLVED_ENV_NAME = "song-env.json"
EXTENSION_ZIP_GLOB = "song_jsonrpc_bridge-*.zip"
EXECUTABLE_NAMES = ("blender", "Blender")


# ── OS-specific discovery ───────────────────────────────────────────────────

def _windows_candidates():
    candidates = []
    roots = [
        os.environ.get("ProgramFiles", r"C:\Program Files"),
        os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)"),
        os.path.join(os.environ.get("LocalAppData", ""), "Programs"),
    ]
    for root in roots:
        if not root or not os.path.isdir(root):
            continue
        # Blender installs to "Blender Foundation\Blender <version>\blender.exe"
        foundation = os.path.join(root, "Blender Foundation")
        search_root = foundation if os.path.isdir(foundation) else root
        try:
            for entry in os.listdir(search_root):
                if entry.lower().startswith("blender"):
                    d = os.path.join(search_root, entry)
                    candidates.append(os.path.join(d, "blender.exe"))
                    candidates.append(os.path.join(d, "Blender.exe"))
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
                                    if "blender" not in str(display).lower():
                                        continue
                                    try:
                                        loc = winreg.QueryValueEx(item, "InstallLocation")[0]
                                    except OSError:
                                        loc = ""
                                    if loc:
                                        candidates.append(os.path.join(loc, "blender.exe"))
                            except OSError:
                                continue
                except OSError:
                    continue
    except Exception:
        pass

    return candidates


def _linux_candidates():
    return [
        "/usr/bin/blender",
        "/usr/local/bin/blender",
        "/snap/bin/blender",
        "/opt/blender/blender",
        "/var/lib/flatpak/exports/bin/org.blender.Blender",
    ]


def _macos_candidates():
    return [
        "/Applications/Blender.app/Contents/MacOS/Blender",
        os.path.expanduser("~/Applications/Blender.app/Contents/MacOS/Blender"),
    ]


def _os_candidates():
    if sys.platform.startswith("win"):
        return _windows_candidates()
    if sys.platform == "darwin":
        return _macos_candidates()
    return _linux_candidates()


def find_blender():
    """Resolve the Blender executable, or return None."""
    for var in ("BLENDER_PATH", "SONG_BLENDER_PATH"):
        explicit = os.environ.get(var)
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


# ── Extension installation ──────────────────────────────────────────────────

def install_extension(blender_path, tool_dir):
    """Install the SONG JSON-RPC extension into Blender's user_default repo.

    Returns True if the extension was installed (or is already present),
    False otherwise.
    """
    zips = sorted(glob.glob(str(Path(tool_dir) / EXTENSION_ZIP_GLOB)))
    if not zips:
        print("[install_hook] No extension .zip found — skipping extension install.")
        return False

    zip_path = zips[-1]  # newest version if several are present
    print(f"[install_hook] Installing extension: {zip_path}")

    # Blender 4.2+: `--command extension install-file -r user_default -e <zip>`
    # `-e` enables it so it auto-registers on the next launch.
    try:
        result = subprocess.run(
            [blender_path, "--command", "extension", "install-file",
             "-r", "user_default", "-e", zip_path],
            capture_output=True, text=True, timeout=120,
        )
        if result.returncode == 0:
            print("[install_hook] Extension installed into user_default.")
            return True
        # Already-installed is not a failure — check the output.
        out = (result.stdout or "") + (result.stderr or "")
        if "already" in out.lower() or "exists" in out.lower():
            print("[install_hook] Extension already installed.")
            return True
        print(f"[install_hook] Extension install returned {result.returncode}:")
        print(out.strip()[:800])
        return False
    except Exception as e:
        print(f"[install_hook] Extension install failed: {e}")
        return False


def main():
    tool_dir = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).parent.resolve()
    env_path = tool_dir / RESOLVED_ENV_NAME

    blender = find_blender()
    if not blender:
        print("[install_hook] WARNING: could not locate Blender. "
              "Set BLENDER_PATH before installing, or ensure Blender is on PATH.")
        return 0

    print(f"[install_hook] Resolved Blender: {blender}")

    resolved = {"BLENDER_PATH": blender}
    env_path.write_text(json.dumps(resolved, indent=2), encoding="utf-8")
    print(f"[install_hook] Wrote {env_path}")

    # Install the extension so the JSON-RPC bridge actually starts on launch.
    install_extension(blender, tool_dir)

    return 0


if __name__ == "__main__":
    sys.exit(main())
