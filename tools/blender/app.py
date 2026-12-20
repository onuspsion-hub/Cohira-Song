#!/usr/bin/env python3
"""
app.py — SONG Blender Tool Launcher

Launches Blender with the SONG JSON-RPC extension enabled. The extension starts
a JSON-RPC server on the port SONG assigns and connects to.

This launcher is intentionally OS-agnostic:
  * The Blender executable path is resolved ONCE at install time by
    install_hook.py (which writes it to song-env.json). SONG injects it into
    this process as the BLENDER_PATH environment variable.
  * Port assignment, stale-process detection, and shutdown are SONG's
    responsibility — this launcher does none of that.
  * Blender is left UNDOCKED. Blender's Python API cannot reliably move or
    restyle its own OS window, so SONG does not embed it.

Environment variables (injected by SONG):
  BLENDER_PATH         — Path to the Blender executable (resolved at install time)
  SONG_BLENDER_PATH    — Legacy alias for BLENDER_PATH
  Cohira_BRIDGE_PORT   — Bridge port (default: 7332)
"""

import os
import shutil
import subprocess
import sys
from pathlib import Path

# ── Configuration ──────────────────────────────────────────────────────────

# SONG assigns ports dynamically via the Cohira_BRIDGE_PORT env var
DEFAULT_PORT = int(os.environ.get("Cohira_BRIDGE_PORT", "7332"))

# Cross-platform executable names, checked via PATH as a last resort.
EXECUTABLE_NAMES = ("blender", "Blender")


def find_blender():
    """Locate the Blender executable.

    Resolution order:
      1. BLENDER_PATH / SONG_BLENDER_PATH — injected by SONG from the
         install-time resolution.
      2. PATH lookup via shutil.which — cross-platform last resort.

    OS-specific discovery (Program Files, registry, /usr/bin, snap, the macOS
    app bundle) lives in install_hook.py and is resolved once at install time,
    not here.
    """
    for var in ("BLENDER_PATH", "SONG_BLENDER_PATH"):
        injected = os.environ.get(var)
        if injected and Path(injected).exists():
            return injected

    for name in EXECUTABLE_NAMES:
        found = shutil.which(name)
        if found:
            return found

    return None


def main():
    blender_path = find_blender()
    if not blender_path:
        print("[Blender Launcher] ERROR: Could not find Blender executable.")
        print("[Blender Launcher] Set BLENDER_PATH, or reinstall the tool so its")
        print("[Blender Launcher] install hook can resolve the Blender location.")
        sys.exit(1)

    print(f"[Blender Launcher] Using Blender: {blender_path}")

    # Launch Blender normally. The SONG JSON-RPC Bridge is installed as a
    # proper Blender extension (bl_ext.user_default.song_jsonrpc_bridge), which
    # auto-registers on startup and auto-starts the JSON-RPC server on
    # Cohira_BRIDGE_PORT. We do NOT use --python __init__.py anymore — that
    # script-mode path breaks relative imports (and violates extension policy).
    cmd = [blender_path]

    print(f"[Blender Launcher] Starting: {' '.join(cmd)}")
    print(f"[Blender Launcher] JSON-RPC server will start on port {DEFAULT_PORT} (via the installed extension)")
    print("[Blender Launcher] Press Ctrl+C to stop")

    try:
        subprocess.run(cmd)
    except KeyboardInterrupt:
        print("\n[Blender Launcher] Interrupted by user")
    except Exception as e:
        print(f"[Blender Launcher] Error: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
