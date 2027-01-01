#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
app.py — OpenShot SONG tool launcher (JSON-RPC bridge over HTTP).

Two modes share one action surface (`openshot.execute(action, params)`):

  * **Live GUI mode (default)** — launches the real OpenShot window through
    `openshot_gui_child.py`, which injects the JSON-RPC server *inside* the
    OpenShot process (the FreeCAD `InitGui` pattern). Edits go through
    `app.updates`, so the user watches the timeline change live.

  * **Headless mode** (`--headless`, or `OPENSHOT_HEADLESS=1`, or no display) —
    runs the server without a window; edits the `.osp` document directly and
    renders with libopenshot. Used for bulk/background work and CI.

  * **Background job worker** (`--headless --job <json>`) — a short-lived
    headless process that renders one project snapshot (used by
    `export_video(..., background=True)` from the live session).

Environment variables:
  Cohira_BRIDGE_PORT     — bridge port (SONG-assigned; also --port <n>)
  OPENSHOT_HEADLESS      — "1" forces headless mode
  OPENSHOT_BINDINGS_PATH — dir containing the `openshot` bindings module
  OPENSHOT_QT_PATH       — dir of the `openshot_qt` package (assets)
  OPENSHOT_QT_EXE        — openshot-qt executable (resolved at install time)
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

DEFAULT_PORT = 7341


def _parse_port(argv):
    try:
        index = argv.index("--port")
        return int(argv[index + 1])
    except (ValueError, IndexError):
        try:
            return int(os.environ.get("Cohira_BRIDGE_PORT", DEFAULT_PORT))
        except Exception:
            return DEFAULT_PORT


def _has_display() -> bool:
    if sys.platform.startswith("win") or sys.platform == "darwin":
        return True
    return bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))


def _should_use_gui(argv) -> bool:
    if "--headless" in argv or "--no-gui" in argv:
        return False
    if os.environ.get("OPENSHOT_HEADLESS", "").strip() in ("1", "true", "yes"):
        return False
    if not _has_display():
        return False
    from openshot_env import gui_executable
    return gui_executable() is not None


def _run_job(argv) -> int:
    """Render a single project snapshot in a short-lived headless worker."""
    cleanup_path = None
    try:
        if "--job-file" in argv:
            index = argv.index("--job-file")
            job_file = Path(argv[index + 1])
            payload = json.loads(job_file.read_text(encoding="utf-8"))
            cleanup_path = job_file
        else:
            index = argv.index("--job")
            payload = json.loads(argv[index + 1])
    except Exception as exc:
        print(f"[OpenShot Bridge] Invalid --job payload: {exc}", file=sys.stderr)
        return 2
    finally:
        if cleanup_path is not None:
            try:
                cleanup_path.unlink(missing_ok=True)
            except Exception:
                pass
    from openshot_env import ensure_qt_app
    ensure_qt_app()

    import openshot_engine

    def _progress(stage, current, total):
        print(json.dumps({"progress": {"stage": stage, "current": current, "total": total}}),
              flush=True)

    try:
        result = openshot_engine.render_video(
            payload.get("project") or {}, payload["path"],
            codec=payload.get("codec") or openshot_engine._DEFAULT_VIDEO_CODEC,
            audio_codec=payload.get("audio_codec") or "aac",
            bit_rate=int(payload.get("bit_rate") or 2_000_000),
            fps=payload.get("fps"),
            width=payload.get("width"), height=payload.get("height"),
            start_frame=payload.get("start_frame"),
            end_frame=payload.get("end_frame"),
            progress=_progress,
            project_path=payload.get("project_path"),
        )
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), flush=True)
        return 1
    print(json.dumps({"ok": True, "result": result}), flush=True)
    return 0


def serve(port: int, host: str = "127.0.0.1"):
    """Start the headless HTTP JSON-RPC server and return it (used by tests)."""
    from openshot_env import ensure_qt_app
    ensure_qt_app()  # create QApplication on the main thread before serving

    import openshot_http_server
    import openshot_methods

    server = openshot_http_server.OpenShotHTTPJSONRPCServer(host=host, port=port)
    server.register_many(openshot_methods.get_public_methods())
    server.register("rpc.list_methods", server.list_methods)
    server.register("rpc.get_method_info", server.get_method_info)
    server.register("rpc.discover", lambda: {
        "methods": openshot_http_server._build_method_descriptions(),
        "transport": ["http", "websocket"],
    })
    from openshot_methods import register_completion_callback
    register_completion_callback(
        lambda job_id, status, result: server.broadcast({
            "method": "openshot.job_completed",
            "params": {"job_id": job_id, "status": status, "result": result},
        })
    )
    server.start()
    return server


def _run_headless(port: int) -> int:
    server = serve(port)
    print(f"[OpenShot Bridge] Headless JSON-RPC server on http://127.0.0.1:{port}")

    import signal
    stopping = {"done": False}

    def _shutdown(*_args):
        if stopping["done"]:
            return
        stopping["done"] = True
        server.stop()
        sys.exit(0)

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    try:
        while True:
            time.sleep(1.0)
    except KeyboardInterrupt:
        _shutdown()
    return 0


def _run_gui(port: int) -> int:
    """Launch OpenShot with the bridge injected in-process (default mode)."""
    child = HERE / "openshot_gui_child.py"
    if not child.is_file():
        print("[OpenShot Bridge] openshot_gui_child.py missing; falling back to headless.")
        return _run_headless(port)

    from openshot_env import ensure_openshot, gui_executable, openshot_qt_path

    # Make sure the GUI child can import OpenShot's own modules.
    env = dict(os.environ)
    bindings = os.environ.get("OPENSHOT_BINDINGS_PATH", "")
    qt_path = openshot_qt_path() or ""
    extra_paths = [p for p in (bindings, qt_path) if p]
    if extra_paths:
        existing = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = os.pathsep.join(extra_paths + ([existing] if existing else []))
    # Mixed-Qt fix on machines with a user-site PyQt5 shadowing the system one.
    env.setdefault("PYTHONNOUSERSITE", "1")
    env["OPENSHOT_BRIDGE_PORT"] = str(port)
    env["OPENSHOT_HEADLESS"] = "0"
    if qt_path:
        env["PATH_OPENSHOT_INSTALL"] = qt_path

    # Prefer the system python that matches OpenShot's Qt (the venv python can
    # pull a different PyQt5 from the user site if PYTHONNOUSERSITE is unset).
    interpreter = sys.executable or str(gui_executable() or "")
    print(f"[OpenShot Bridge] Launching live GUI bridge on port {port}")
    try:
        process = subprocess.Popen([interpreter, str(child), "--port", str(port)], env=env)
    except Exception as exc:
        print(f"[OpenShot Bridge] Could not launch the GUI child: {exc}")
        return _run_headless(port)

    import signal

    def _shutdown(*_args):
        try:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
        finally:
            sys.exit(0)

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    return process.wait()


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    port = _parse_port(argv)

    if "--job" in argv or "--job-file" in argv:
        return _run_job(argv)

    if "--headless" in argv or "--no-gui" in argv:
        return _run_headless(port)

    if _should_use_gui(argv):
        return _run_gui(port)

    return _run_headless(port)


if __name__ == "__main__":
    sys.exit(main())
