#!/usr/bin/env python3
"""
app.py — SONG ComfyUI Bridge Launcher

ComfyUI is a separate, self-hosted node-graph app with its own models,
Python environment, and GPU dependencies — this tool does not bundle or
install it. Instead:

  1. If a ComfyUI server is already running (default http://127.0.0.1:8188,
     or COMFYUI_HOST/COMFYUI_PORT), this bridge just connects to it.
  2. Otherwise, if a checkout is found (COMFYUI_DIR, or a common path like
     ~/ComfyUI), it is launched on that port.
  3. Otherwise, clear setup instructions are printed, and the bridge still
     starts so the model can call comfyui.check_server() and guide the user
     through installing it, instead of the whole tool crashing.

The JSON-RPC bridge itself always runs on the port SONG assigns (--port /
Cohira_BRIDGE_PORT) — a different port from ComfyUI's own server.

Environment variables:
  COMFYUI_DIR   — Path to a ComfyUI checkout (default: auto-detect)
  COMFYUI_HOST  — Host ComfyUI listens on (default: 127.0.0.1)
  COMFYUI_PORT  — Port ComfyUI listens on (default: 8188)
  Cohira_BRIDGE_PORT — Port this JSON-RPC bridge listens on (SONG-assigned)
"""

import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

COMFYUI_HOST = os.environ.get("COMFYUI_HOST", "127.0.0.1")
COMFYUI_PORT = int(os.environ.get("COMFYUI_PORT", "8188"))
BRIDGE_PORT = int(os.environ.get("Cohira_BRIDGE_PORT", "7335"))
CANVAS_NODE_NAME = "song_canvas_bridge"
CANVAS_NODE_SOURCE = Path(__file__).resolve().parent / CANVAS_NODE_NAME

COMFYUI_PATHS = [
    os.environ.get("COMFYUI_DIR"),
    os.path.expanduser("~/ComfyUI"),
    os.path.expanduser("~/comfyui"),
]
if sys.platform != "win32":
    COMFYUI_PATHS += ["/opt/ComfyUI", "/srv/ComfyUI"]


def find_comfyui():
    """Find a ComfyUI checkout directory (has main.py at its root)."""
    for p in COMFYUI_PATHS:
        if p and (Path(p) / "main.py").exists():
            return str(Path(p).resolve())
    return None


def find_venv_python(comfyui_dir):
    for candidate in (
        "venv/Scripts/python.exe", "venv/bin/python", "venv/bin/python3",
        ".venv/Scripts/python.exe", ".venv/bin/python",
    ):
        venv_python = Path(comfyui_dir) / candidate
        if venv_python.exists():
            return str(venv_python)
    for name in ("python3", "python"):
        found = shutil.which(name)
        if found:
            return found
    return "python3"


def ensure_canvas_bridge(comfyui_dir):
    """Install the bundled song_canvas_bridge custom node if it is missing.

    The install hook already copies it when ComfyUI exists at tool-install
    time. ComfyUI is usually set up later, so this is the launch-time fallback:
    copy the node into `<ComfyUI>/custom_nodes/` before ComfyUI is started, so
    it is loaded on this launch. Best-effort — never blocks the bridge.
    """
    if not comfyui_dir or not CANVAS_NODE_SOURCE.is_dir():
        return False
    destination = Path(comfyui_dir) / "custom_nodes" / CANVAS_NODE_NAME
    try:
        source_files = [
            p for p in CANVAS_NODE_SOURCE.rglob("*")
            if p.is_file() and "__pycache__" not in p.parts
        ]
        if destination.is_dir() and all(
            (destination / rel.relative_to(CANVAS_NODE_SOURCE)).exists() and
            (destination / rel.relative_to(CANVAS_NODE_SOURCE)).read_bytes() == rel.read_bytes()
            for rel in source_files
        ):
            return False
        destination.mkdir(parents=True, exist_ok=True)
        for rel in source_files:
            target = destination / rel.relative_to(CANVAS_NODE_SOURCE)
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(rel, target)
        print(f"[ComfyUI Bridge] Installed {CANVAS_NODE_NAME} into {destination}")
        return True
    except OSError as exc:
        print(f"[ComfyUI Bridge] WARNING: could not install {CANVAS_NODE_NAME}: {exc}")
        return False


def health_check(host, port, timeout=2.0):
    try:
        with urllib.request.urlopen(f"http://{host}:{port}/system_stats", timeout=timeout) as resp:
            return resp.status == 200
    except (urllib.error.URLError, urllib.error.HTTPError, OSError):
        return False


def print_setup_instructions():
    print("[ComfyUI Bridge] ComfyUI is not running and no checkout was found.")
    print("[ComfyUI Bridge] ComfyUI must be installed separately (it needs its own")
    print("[ComfyUI Bridge] Python env, PyTorch build, and model files).")
    print("[ComfyUI Bridge]")
    print("[ComfyUI Bridge] To set it up:")
    print("[ComfyUI Bridge]   git clone https://github.com/comfyanonymous/ComfyUI.git ~/ComfyUI")
    print("[ComfyUI Bridge]   cd ~/ComfyUI && python3 -m venv venv")
    print("[ComfyUI Bridge]   source venv/bin/activate && pip install -r requirements.txt")
    print("[ComfyUI Bridge]   (install a matching torch build for your GPU — see")
    print("[ComfyUI Bridge]    https://github.com/comfyanonymous/ComfyUI#installing)")
    print("[ComfyUI Bridge]   Place checkpoints in ~/ComfyUI/models/checkpoints")
    print("[ComfyUI Bridge]")
    print("[ComfyUI Bridge] Then either restart this tool, or set COMFYUI_DIR to an")
    print("[ComfyUI Bridge] existing checkout path. If ComfyUI runs elsewhere (a")
    print("[ComfyUI Bridge] remote GPU box), set COMFYUI_HOST / COMFYUI_PORT instead —")
    print("[ComfyUI Bridge] no local checkout is needed in that case.")
    print("[ComfyUI Bridge]")
    print("[ComfyUI Bridge] The JSON-RPC bridge is starting anyway so the model can")
    print("[ComfyUI Bridge] call comfyui.check_server() and relay this to the user.")


def main():
    port = BRIDGE_PORT
    if "--port" in sys.argv:
        try:
            port = int(sys.argv[sys.argv.index("--port") + 1])
        except (ValueError, IndexError):
            print("[ComfyUI Bridge] Invalid --port value; using default")

    proc = None

    if health_check(COMFYUI_HOST, COMFYUI_PORT):
        print(f"[ComfyUI Bridge] Found ComfyUI already running at http://{COMFYUI_HOST}:{COMFYUI_PORT}")
        ensure_canvas_bridge(find_comfyui())
    else:
        comfyui_dir = find_comfyui()
        if comfyui_dir:
            python = find_venv_python(comfyui_dir)
            print(f"[ComfyUI Bridge] Using ComfyUI checkout: {comfyui_dir}")
            print(f"[ComfyUI Bridge] Using Python: {python}")
            ensure_canvas_bridge(comfyui_dir)
            cmd = [python, "main.py", "--port", str(COMFYUI_PORT), "--listen", COMFYUI_HOST]
            print(f"[ComfyUI Bridge] Starting: {' '.join(cmd)}")
            proc = subprocess.Popen(cmd, cwd=comfyui_dir, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

            print("[ComfyUI Bridge] Waiting for ComfyUI to become healthy (model loading can be slow)...")
            for _ in range(240):
                if proc.poll() is not None:
                    print(f"[ComfyUI Bridge] WARNING: ComfyUI exited early (code {proc.returncode})")
                    proc = None
                    break
                if health_check(COMFYUI_HOST, COMFYUI_PORT):
                    print(f"[ComfyUI Bridge] ComfyUI ready on http://{COMFYUI_HOST}:{COMFYUI_PORT}")
                    break
                time.sleep(0.5)
            else:
                print("[ComfyUI Bridge] WARNING: ComfyUI did not respond within 120s; it may still be starting.")
        else:
            print_setup_instructions()

    import comfyui_http_server

    def _shutdown(*_args):
        if proc is not None and proc.poll() is None:
            print("\n[ComfyUI Bridge] Stopping ComfyUI...")
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        sys.exit(0)

    import signal
    # SIGTERM/SIGINT handlers: register only the signals this platform defines
    # (Windows has no SIGTERM; SONG terminates the process instead).
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    comfyui_http_server.serve(port)


if __name__ == "__main__":
    main()
