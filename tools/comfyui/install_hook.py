#!/usr/bin/env python3
"""
install_hook.py — ComfyUI SONG tool install hook.

SONG runs this at install/update time as:

    <venv-python> install_hook.py <installed-tool-directory>

ComfyUI is a separately-installed app, so SONG cannot place this tool's
`custom_nodes` payload by copying the tool directory alone. This hook copies
the bundled `song_canvas_bridge` custom node (the canvas-push routes plus the
`web/song_canvas.js` frontend extension used by `canvas_ping`,
`show_workflow`, `show_template`, `list_workflows`, and `save_workflow`) into
ComfyUI's `custom_nodes/` folder.

ComfyUI may not be installed yet at tool-install time. In that case the hook
prints a clear note and exits 0 — the tool's launcher (`app.py`) also calls
`ensure_canvas_bridge()` every launch, so the node is copied as soon as a
ComfyUI checkout/running server is discovered. Keeping the hook non-fatal
preserves the tool's "install now, set up ComfyUI later" workflow.

Exit code 0 = done (installed or skipped); non-zero = a real copy failure.
"""

import os
import shutil
import sys
import urllib.error
import urllib.request
from pathlib import Path

NODE_NAME = "song_canvas_bridge"
NODE_SOURCE = Path("song_canvas_bridge")

# Mirrors app.py's auto-detection so the hook resolves the same checkout.
COMFYUI_PATHS = [
    os.environ.get("COMFYUI_DIR"),
    os.path.expanduser("~/ComfyUI"),
    os.path.expanduser("~/comfyui"),
]
if sys.platform != "win32":
    COMFYUI_PATHS += ["/opt/ComfyUI", "/srv/ComfyUI"]

# A running ComfyUI may be pointed at a different install; ask it where its
# custom_nodes folder is before falling back to path detection.
DEFAULT_HOST = os.environ.get("COMFYUI_HOST", "127.0.0.1")
DEFAULT_PORT = int(os.environ.get("COMFYUI_PORT", "8188"))


def find_comfyui():
    """Find a ComfyUI checkout directory (has main.py at its root)."""
    for candidate in COMFYUI_PATHS:
        if candidate and (Path(candidate) / "main.py").exists():
            return Path(candidate).resolve()
    return None


def find_comfyui_via_server():
    """Ask a running ComfyUI server for its install path, if it offers one.

    `/system_stats` may include `system.comfyui_path`, or the process `argv`
    (which has `.../main.py`). Treat any failure as "not known" and let the
    caller fall back to path detection.
    """
    try:
        url = f"http://{DEFAULT_HOST}:{DEFAULT_PORT}/system_stats"
        with urllib.request.urlopen(url, timeout=1.5) as resp:
            import json

            data = json.loads(resp.read().decode("utf-8", errors="replace"))
        system = data.get("system") if isinstance(data, dict) else None
        if not isinstance(system, dict):
            return None
        candidates = [system.get("comfyui_path")]
        argv = system.get("argv")
        if isinstance(argv, list):
            for arg in argv:
                if isinstance(arg, str) and arg.replace("\\", "/").endswith("main.py"):
                    candidates.append(str(Path(arg).parent))
        for candidate in candidates:
            if isinstance(candidate, str) and candidate:
                root = Path(candidate)
                if (root / "main.py").exists():
                    return root.resolve()
    except Exception:
        pass
    return None


def install_canvas_bridge(comfyui_dir, node_source):
    """Copy the bundled custom node into `<ComfyUI>/custom_nodes/`.

    Returns "installed" | "unchanged" | "skipped".
    """
    if not node_source.is_dir():
        print(f"[install_hook] Bundled node not found: {node_source} — skipping.")
        return "skipped"
    if not comfyui_dir:
        print(
            "[install_hook] ComfyUI checkout not found — skipping canvas node "
            "install. The tool will install it automatically on launch once "
            "ComfyUI is available (or set COMFYUI_DIR)."
        )
        return "skipped"

    destination = Path(comfyui_dir) / "custom_nodes" / NODE_NAME
    source_files = sorted(
        p.relative_to(node_source)
        for p in node_source.rglob("*")
        if p.is_file() and "__pycache__" not in p.parts
    )

    unchanged = destination.is_dir() and all(
        (destination / rel).exists() and (destination / rel).read_bytes() == (node_source / rel).read_bytes()
        for rel in source_files
    )
    if unchanged:
        print(f"[install_hook] {NODE_NAME} already up to date at {destination}")
        return "unchanged"

    try:
        destination.mkdir(parents=True, exist_ok=True)
        for rel in source_files:
            target = destination / rel
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(node_source / rel, target)
    except OSError as exc:
        print(f"[install_hook] ERROR: could not install {NODE_NAME} to {destination}: {exc}", file=sys.stderr)
        return "failed"

    print(f"[install_hook] Installed {NODE_NAME} to {destination}")
    print("[install_hook] Restart ComfyUI (if running) to activate the canvas bridge.")
    return "installed"


def main():
    tool_dir = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path(__file__).parent.resolve()
    node_source = tool_dir / NODE_SOURCE

    comfyui_dir = find_comfyui() or find_comfyui_via_server()
    if comfyui_dir:
        print(f"[install_hook] Found ComfyUI checkout: {comfyui_dir}")
    else:
        print("[install_hook] No ComfyUI checkout found yet.")

    result = install_canvas_bridge(comfyui_dir, node_source)
    return 1 if result == "failed" else 0


if __name__ == "__main__":
    sys.exit(main())
