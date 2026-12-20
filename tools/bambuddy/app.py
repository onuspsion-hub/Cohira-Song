#!/usr/bin/env python3
"""
app.py — SONG Bambuddy Tool Launcher

Launches the Bambuddy self-hosted 3D printer dashboard (FastAPI + React) and
keeps it running so SONG can embed it in the tool panel.

Bambuddy is a separate self-hosted app (https://github.com/maziggy/bambuddy).
This launcher finds an existing Bambuddy checkout, starts its uvicorn server
on the SONG-assigned port, waits for it to become healthy, and then stays alive
so SONG can track and stop the process.

If no checkout is found, it prints clear setup instructions and exits — the
model (guided by the systemPrompt) can then clone and prepare Bambuddy via the
shell, after which the tool can be restarted.

Environment variables:
  BAMBUDDY_DIR — Path to a Bambuddy checkout (default: auto-detect)
  Cohira_BRIDGE_PORT — Port to run Bambuddy on (default: 8000)
"""

import os
import shutil
import sys
import time
import signal
import subprocess
import urllib.request
import urllib.error
from pathlib import Path

# ── Configuration ──────────────────────────────────────────────────────────

DEFAULT_PORT = int(os.environ.get("Cohira_BRIDGE_PORT", "8000"))

# Common locations for a Bambuddy checkout
BAMBUDDY_PATHS = [
    os.environ.get("BAMBUDDY_DIR"),
    os.path.expanduser("~/bambuddy"),
    os.path.expanduser("~/Bambuddy"),
]
if sys.platform != "win32":
    BAMBUDDY_PATHS += ["/opt/bambuddy", "/srv/bambuddy"]


def find_bambuddy():
    """Find a Bambuddy checkout directory."""
    for p in BAMBUDDY_PATHS:
        if p and Path(p).exists():
            # A checkout has backend/app/main.py
            if (Path(p) / "backend" / "app" / "main.py").exists():
                return str(Path(p).resolve())
    return None


def find_venv_python(bambuddy_dir):
    """Find the Python interpreter to run Bambuddy with.

    Prefers the checkout's own venv, falls back to the system Python.
    """
    venv = Path(bambuddy_dir) / "venv"
    for rel in (("Scripts", "python.exe"), ("bin", "python"), ("bin", "python3")):
        venv_python = venv.joinpath(*rel)
        if venv_python.exists():
            return str(venv_python)

    # Fall back to the system Python on PATH.
    for name in ("python3", "python"):
        found = shutil.which(name)
        if found:
            return found
    return "python3"


def health_check(port, timeout=2.0):
    """Return True if Bambuddy responds on the given port."""
    url = f"http://127.0.0.1:{port}/health"
    try:
        with urllib.request.urlopen(url, timeout=timeout) as resp:
            return resp.status == 200
    except (urllib.error.URLError, urllib.error.HTTPError, OSError):
        return False


def print_setup_instructions():
    """Print clear, model-readable setup instructions when no checkout exists."""
    print("[Bambuddy Launcher] ERROR: Bambuddy checkout not found.")
    print("[Bambuddy Launcher] Bambuddy is a separate self-hosted app that must")
    print("[Bambuddy Launcher] be cloned and prepared before this tool can run.")
    print("[Bambuddy Launcher]")
    print("[Bambuddy Launcher] To set it up, run:")
    print("[Bambuddy Launcher]   git clone https://github.com/maziggy/bambuddy.git ~/bambuddy")
    print("[Bambuddy Launcher]   cd ~/bambuddy && python3 -m venv venv")
    print("[Bambuddy Launcher]   source venv/bin/activate && pip install -r requirements.txt")
    print("[Bambuddy Launcher]")
    print("[Bambuddy Launcher] Then restart this tool. Alternatively, set BAMBUDDY_DIR")
    print("[Bambuddy Launcher] to an existing checkout path.")


def main():
    # Parse --port if provided (SONG injects this at launch)
    port = DEFAULT_PORT
    if "--port" in sys.argv:
        try:
            port = int(sys.argv[sys.argv.index("--port") + 1])
        except (ValueError, IndexError):
            print("[Bambuddy Launcher] Invalid --port value; using default")
            port = DEFAULT_PORT

    # Already running? Just monitor it.
    if health_check(port):
        print(f"[Bambuddy Launcher] Bambuddy already running on http://127.0.0.1:{port}")
        print("[Bambuddy Launcher] Monitoring (Ctrl+C to stop)")
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            print("\n[Bambuddy Launcher] Stopping monitor")
        return

    # Find a Bambuddy checkout
    bambuddy_dir = find_bambuddy()
    if not bambuddy_dir:
        print_setup_instructions()
        sys.exit(1)

    python = find_venv_python(bambuddy_dir)
    print(f"[Bambuddy Launcher] Using Bambuddy checkout: {bambuddy_dir}")
    print(f"[Bambuddy Launcher] Using Python: {python}")

    # Launch uvicorn (Bambuddy's backend) on the assigned port
    cmd = [
        python, "-m", "uvicorn", "backend.app.main:app",
        "--host", "127.0.0.1",
        "--port", str(port),
        "--loop", "asyncio",
    ]

    print(f"[Bambuddy Launcher] Starting: {' '.join(cmd)}")

    proc = subprocess.Popen(
        cmd,
        cwd=bambuddy_dir,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    # Wait for health (up to 60s — Bambuddy can be slow to boot)
    print("[Bambuddy Launcher] Waiting for Bambuddy to become healthy...")
    for _ in range(120):
        if proc.poll() is not None:
            print(f"[Bambuddy Launcher] ERROR: Bambuddy exited early (code {proc.returncode})")
            print("[Bambuddy Launcher] Check that dependencies are installed:")
            print("[Bambuddy Launcher]   cd ~/bambuddy && source venv/bin/activate && pip install -r requirements.txt")
            sys.exit(1)
        if health_check(port):
            print(f"[Bambuddy Launcher] Bambuddy ready on http://127.0.0.1:{port}")
            break
        time.sleep(0.5)
    else:
        print("[Bambuddy Launcher] WARNING: Bambuddy did not respond within 60s")
        print("[Bambuddy Launcher] It may still be starting; check its logs.")

    # Stay alive so SONG can track and stop the process
    def _shutdown(signum, frame):
        print("\n[Bambuddy Launcher] Stopping Bambuddy...")
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        sys.exit(0)

    # SIGTERM/SIGINT handlers: register only the signals this platform defines
    # (Windows has no SIGTERM; SONG terminates the process instead).
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    try:
        while True:
            if proc.poll() is not None:
                print(f"[Bambuddy Launcher] Bambuddy exited (code {proc.returncode})")
                sys.exit(proc.returncode or 0)
            time.sleep(1)
    except KeyboardInterrupt:
        _shutdown(None, None)


if __name__ == "__main__":
    main()
