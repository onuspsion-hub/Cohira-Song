"""
whisper_server.py — manage a local whisper.cpp server process.

Lets the user start/stop a local whisper.cpp server from within Vocal, and query
its status. The server is spawned as a subprocess (whisper-server binary) and
tracked so it can be stopped cleanly.

Config (from store): whisper_server_binary, whisper_server_model,
whisper_server_port.
"""

from __future__ import annotations

import logging
import os
import subprocess
import threading
from typing import Any, Dict, Optional

logger = logging.getLogger("vocal.whisper_server")

_lock = threading.Lock()
_proc: Optional[subprocess.Popen] = None


def _binary(config: Dict[str, Any]) -> str:
    return config.get("whisper_server_binary") or os.environ.get("WHISPER_SERVER_BINARY", "whisper-server")


def _model(config: Dict[str, Any]) -> Optional[str]:
    return config.get("whisper_server_model") or os.environ.get("WHISPER_SERVER_MODEL")


def _port(config: Dict[str, Any]) -> int:
    try:
        return int(config.get("whisper_server_port") or os.environ.get("WHISPER_SERVER_PORT", "8080"))
    except (TypeError, ValueError):
        return 8080


def status() -> Dict[str, Any]:
    """Return the current server status."""
    global _proc
    with _lock:
        running = _proc is not None and _proc.poll() is None
        return {
            "running": running,
            "pid": _proc.pid if running else None,
        }


def start(config: Dict[str, Any]) -> Dict[str, Any]:
    """Start the whisper.cpp server. Returns a status/error dict."""
    global _proc
    with _lock:
        if _proc is not None and _proc.poll() is None:
            return {"ok": True, "already_running": True, "pid": _proc.pid}

        model = _model(config)
        if not model:
            return {"error": "No whisper server model configured.",
                    "hint": "Call set_config with whisper_server_model (path to a .bin model)."}

        binary = _binary(config)
        port = _port(config)
        cmd = [binary, "-m", model, "--host", "127.0.0.1", "--port", str(port)]

        try:
            _proc = subprocess.Popen(
                cmd,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except FileNotFoundError:
            _proc = None
            return {"error": f"whisper-server binary not found ('{binary}').",
                    "hint": "Install whisper.cpp or set whisper_server_binary."}

        logger.info("started whisper-server pid=%s port=%s", _proc.pid, port)
        return {"ok": True, "pid": _proc.pid, "port": port}


def stop() -> Dict[str, Any]:
    """Stop the whisper.cpp server if running."""
    global _proc
    with _lock:
        if _proc is None:
            return {"ok": True, "was_running": False}
        if _proc.poll() is None:
            try:
                _proc.terminate()
                _proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                _proc.kill()
            except Exception:
                pass
        pid = _proc.pid
        _proc = None
        logger.info("stopped whisper-server pid=%s", pid)
        return {"ok": True, "was_running": True, "pid": pid}
