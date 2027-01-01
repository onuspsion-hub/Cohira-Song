#!/usr/bin/env python3
"""
app.py — SONG FreeCAD Tool Launcher

Launches FreeCAD with the SONG JSON-RPC bridge enabled.
The bridge starts a JSON-RPC 2.0 HTTP server on the port SONG assigns.

This launcher is intentionally OS-agnostic:
  * The FreeCAD executable path is resolved ONCE at install time by
    install_hook.py (which writes it to song-env.json). SONG injects it into
    this process as the FREECAD_PATH environment variable.
  * Port assignment, stale-process detection, and shutdown are SONG's
    responsibility — this launcher does none of that.
  * Temp files use the platform temp directory (tempfile), never /tmp.

Environment variables (injected by SONG):
  FREECAD_PATH        — Path to the FreeCAD executable (resolved at install time)
  Cohira_BRIDGE_PORT  — Bridge port (default: 7333)
  SONG_WINDOW_X/Y/WIDTH/HEIGHT — Window geometry
  SONG_WINDOW_STATE   — normal | maximized | fullscreen | no-focus
"""

import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# ── Configuration ──────────────────────────────────────────────────────────

DEFAULT_PORT = int(os.environ.get("Cohira_BRIDGE_PORT", "7333"))

# Cross-platform executable names, checked via PATH as a last resort.
EXECUTABLE_NAMES = ("freecad", "FreeCAD", "FreeCADCmd", "freecadcmd")


def _parse_port(argv):
    """Read --port <n> from argv if present, else fall back to the env var."""
    try:
        idx = argv.index("--port")
        return int(argv[idx + 1])
    except (ValueError, IndexError):
        return DEFAULT_PORT


def find_freecad():
    """Locate the FreeCAD executable.

    Resolution order:
      1. FREECAD_PATH — injected by SONG from the install-time resolution.
      2. PATH lookup via shutil.which — cross-platform last resort.

    OS-specific discovery (registry, Program Files, snap, flatpak, macOS app
    bundle) lives in install_hook.py and is resolved once at install time, not
    here.
    """
    injected = os.environ.get("FREECAD_PATH")
    if injected and Path(injected).exists():
        return injected

    for name in EXECUTABLE_NAMES:
        found = shutil.which(name)
        if found:
            return found

    return None


def _build_startup_script(addon_dir, port):
    """Build the Python script FreeCAD runs on startup to start the bridge.

    FreeCAD executes positional startup scripts before `MainWindow.delayedStartup`
    finishes (and on a non-main thread in some builds), so creating QTimers
    directly here causes cross-thread QTimer crashes. We defer bridge startup
    onto the Qt main thread via a singleShot timer posted to the main thread's
    event loop once `delayedStartup` runs.
    """
    return f'''# -*- coding: utf-8 -*-
import sys
sys.path.insert(0, r"{addon_dir}")

from freecad_http_server import import_qt_core, import_qt_widgets
from freecad_methods import get_public_methods, start_job_timer
from freecad_http_server import start_in_freecad

_server = None

def _start_bridge():
    global _server
    if _server is not None and _server.is_running():
        return
    methods = get_public_methods()
    _server = start_in_freecad(methods, port={port})
    start_job_timer()
    print(f"[SONG Bridge] JSON-RPC server started on http://127.0.0.1:{port}", flush=True)

QtCore = import_qt_core()
QtWidgets = import_qt_widgets()
qapp = QtWidgets.QApplication.instance() if QtWidgets is not None else None
if qapp is not None and QtCore is not None:
    # QTimer.singleShot with a Python callable on the QApplication instance
    # runs on the QApplication's thread (FreeCAD's main thread).
    QtCore.QTimer.singleShot(1500, _start_bridge)
else:
    _start_bridge()
'''


def main():
    port = _parse_port(sys.argv)

    freecad_path = find_freecad()
    if not freecad_path:
        print("[FreeCAD Launcher] ERROR: Could not find FreeCAD executable.")
        print("[FreeCAD Launcher] Set FREECAD_PATH, or reinstall the tool so its")
        print("[FreeCAD Launcher] install hook can resolve the FreeCAD location.")
        sys.exit(1)

    print(f"[FreeCAD Launcher] Using FreeCAD: {freecad_path}")

    addon_dir = Path(__file__).parent.resolve()
    print(f"[FreeCAD Launcher] Addon directory: {addon_dir}")

    # Write the startup script into the platform temp directory (never /tmp).
    startup_script = _build_startup_script(addon_dir, port)
    script_path = Path(tempfile.gettempdir()) / "freecad_song_startup.py"
    script_path.write_text(startup_script, encoding="utf-8")

    # FreeCAD 1.x removed the `--execute` flag; a startup script is now passed
    # as a positional argument (FreeCAD detects the .py extension and runs it as
    # a script/macro on startup). This also works on 0.20/0.21.
    cmd = [
        freecad_path,
        str(script_path),
    ]

    print(f"[FreeCAD Launcher] Starting: {' '.join(cmd)}")
    print(f"[FreeCAD Launcher] JSON-RPC server will start on port {port}")
    print("[FreeCAD Launcher] Press Ctrl+C to stop")

    try:
        subprocess.run(cmd)
    except KeyboardInterrupt:
        print("\n[FreeCAD Launcher] Interrupted by user")
    except Exception as e:
        print(f"[FreeCAD Launcher] Error: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
