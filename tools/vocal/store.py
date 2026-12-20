"""
store.py — config + conversation log for Vocal.

A single JSON file under ~/.song_vocal/ (override VOCAL_DATA_DIR) holds:

  * config — Whisper server info, TTS engine, piper model, listen mode.
  * log    — an append-only list of {speaker, text, timestamp} entries.

Both the AI (via get_log) and the user (via the webview) read the log; it is the
shared record of the conversation.
"""

from __future__ import annotations

import json
import os
import threading
import time
from typing import Any, Dict, List, Optional

DEFAULT_DATA_DIR = os.path.expanduser("~/.song_vocal")

_lock = threading.Lock()


def data_dir() -> str:
    path = os.environ.get("VOCAL_DATA_DIR", DEFAULT_DATA_DIR)
    os.makedirs(path, exist_ok=True)
    return path


def _path() -> str:
    return os.path.join(data_dir(), "vocal.json")


def _load() -> Dict[str, Any]:
    try:
        with open(_path(), "r", encoding="utf-8") as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return {"config": {}, "log": []}


def _save(data: Dict[str, Any]) -> None:
    with open(_path(), "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)


# ── config ──────────────────────────────────────────────────────────────────

DEFAULT_CONFIG = {
    "whisper_url": "",
    "whisper_type": "openai",       # "openai" | "whispercpp"
    "whisper_model": "whisper-1",
    "whisper_api_key": "",
    "tts_engine": "browser",        # "browser" | "piper"
    "piper_model": None,            # path to a .onnx voice model
    "listen_mode": "push-to-talk",  # "push-to-talk" | "vad"
    # Local whisper.cpp server management
    "whisper_server_binary": None,  # path to whisper-server (default "whisper-server")
    "whisper_server_model": None,   # path to a .bin model
    "whisper_server_port": 8080,    # port to run the local server on
}


def get_config() -> Dict[str, Any]:
    with _lock:
        data = _load()
        cfg = dict(DEFAULT_CONFIG)
        cfg.update(data.get("config", {}))
        return cfg


def set_config(**fields: Any) -> Dict[str, Any]:
    with _lock:
        data = _load()
        cfg = data.setdefault("config", {})
        for k, v in fields.items():
            if k in DEFAULT_CONFIG and v is not None:
                cfg[k] = v
        _save(data)
        return dict(DEFAULT_CONFIG, **cfg)


# ── conversation log ────────────────────────────────────────────────────────

def append_log(speaker: str, text: str) -> Dict[str, Any]:
    """Append a log entry and return it."""
    entry = {"speaker": speaker, "text": text, "timestamp": time.time()}
    with _lock:
        data = _load()
        data.setdefault("log", []).append(entry)
        _save(data)
    return entry


def get_log(limit: int = 50) -> List[Dict[str, Any]]:
    with _lock:
        data = _load()
        log = data.get("log", [])
    return log[-limit:]


def clear_log() -> None:
    with _lock:
        data = _load()
        data["log"] = []
        _save(data)


def get_last_transcript() -> Optional[Dict[str, Any]]:
    """Return the most recent user transcript, or None."""
    log = get_log(limit=100)
    for entry in reversed(log):
        if entry.get("speaker") == "user":
            return entry
    return None
