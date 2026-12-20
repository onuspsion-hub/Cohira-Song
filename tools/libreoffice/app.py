#!/usr/bin/env python3
"""
app.py — SONG LibreOffice Tool Launcher

Launches LibreOffice (soffice) with a UNO socket acceptor, connects via pyuno,
and starts a JSON-RPC 2.0 HTTP server on the port SONG assigns.

This launcher is intentionally OS-agnostic:
  * The soffice executable path is resolved ONCE at install time by
    install_hook.py (which writes it to song-env.json). SONG injects it into
    this process as the SOFFICE_PATH environment variable.
  * Port assignment, stale-process detection, and shutdown are SONG's
    responsibility — this launcher does none of that.

Environment variables (injected by SONG):
  SOFFICE_PATH       — Path to the soffice executable (resolved at install time)
  Cohira_BRIDGE_PORT — Bridge port (default: 7337)
  UNO_PORT           — UNO socket port (default: 2002)
"""

import atexit
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

# ── Configuration ──────────────────────────────────────────────────────────

DEFAULT_PORT = int(os.environ.get("Cohira_BRIDGE_PORT", "7337"))
UNO_PORT = int(os.environ.get("UNO_PORT", "2002"))
UNO_HOST = "localhost"

EXECUTABLE_NAMES = ("soffice", "soffice.exe", "libreoffice", "libreoffice.exe")


def find_soffice():
    """Locate the soffice executable.

    Resolution order:
      1. SOFFICE_PATH — injected by SONG from the install-time resolution.
      2. PATH lookup via shutil.which — cross-platform last resort.

    OS-specific discovery (Program Files, /usr/lib, snap, the macOS app bundle)
    lives in install_hook.py and is resolved once at install time, not here.
    """
    injected = os.environ.get("SOFFICE_PATH")
    if injected and Path(injected).exists():
        return injected

    for name in EXECUTABLE_NAMES:
        found = shutil.which(name)
        if found:
            return found

    return None


_soffice_process = None


def _shutdown_soffice():
    """Gracefully terminate the soffice process."""
    global _soffice_process
    if _soffice_process and _soffice_process.poll() is None:
        print("[LibreOffice Launcher] Shutting down soffice...")
        _soffice_process.terminate()
        try:
            _soffice_process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            _soffice_process.kill()
            _soffice_process.wait()


atexit.register(_shutdown_soffice)


def start_soffice(port=UNO_PORT):
    """Start soffice with a UNO socket acceptor (visible mode)."""
    global _soffice_process

    soffice = find_soffice()
    if not soffice:
        raise RuntimeError(
            "LibreOffice not found. Install it or set SOFFICE_PATH.\n"
            "Windows/macOS: install from https://www.libreoffice.org/download/ | "
            "Linux: sudo apt install libreoffice"
        )

    accept_str = f"socket,host={UNO_HOST},port={port};urp;"
    cmd = [
        soffice,
        f"--accept={accept_str}",
        "--norestore",
        "--nologo",
        "--quickstart=no",
    ]

    print(f"[LibreOffice Launcher] Starting: {' '.join(cmd)}")

    _soffice_process = subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    for _ in range(30):
        probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        probe.settimeout(0.5)
        try:
            probe.connect((UNO_HOST, port))
            probe.close()
            print(f"[LibreOffice Launcher] soffice ready on port {port}")
            return
        except (ConnectionRefusedError, OSError):
            time.sleep(0.5)

    raise RuntimeError(f"soffice did not open UNO socket on port {port} within 15s")


def main():
    soffice = find_soffice()
    if not soffice:
        print("[LibreOffice Launcher] ERROR: Could not find soffice executable.")
        print("[LibreOffice Launcher] Set SOFFICE_PATH, or reinstall the tool so its")
        print("[LibreOffice Launcher] install hook can resolve the LibreOffice location.")
        sys.exit(1)

    print(f"[LibreOffice Launcher] Using soffice: {soffice}")

    # 1. Start LibreOffice with UNO acceptor
    start_soffice(UNO_PORT)

    # 2. Connect via UNO
    from libreoffice_methods import connect, get_public_methods
    connect(UNO_PORT, UNO_HOST)
    print("[LibreOffice Launcher] Connected to LibreOffice via UNO")

    # 3. Start JSON-RPC server
    from libreoffice_http_server import start_in_libreoffice
    methods = get_public_methods()
    server = start_in_libreoffice(methods, port=DEFAULT_PORT)
    print(f"[LibreOffice Launcher] JSON-RPC server started on http://127.0.0.1:{DEFAULT_PORT}")
    print("[LibreOffice Launcher] Press Ctrl+C to stop")

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\n[LibreOffice Launcher] Stopping...")
        server.stop()
        _shutdown_soffice()


if __name__ == "__main__":
    main()
