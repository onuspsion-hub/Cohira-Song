"""
vocal_methods.py — the unified action table for Vocal.

Follows the SONG RPC tool convention: one ``execute(action, params)`` entry point
plus ``list_actions()``. Actions cover speaking (TTS), hearing (STT via Whisper),
the conversation log, and config.
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Dict, List, Optional

import store
import whisper_server
from events import push_event
from piper_client import synthesize as piper_synthesize
from whisper_client import transcribe as whisper_transcribe

logger = logging.getLogger("vocal.methods")


def _err(message: str, **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"error": message}
    out.update(extra)
    return out


# ── speak (AI → user) ────────────────────────────────────────────────────────

def speak(text: str) -> Dict[str, Any]:
    """Speak text aloud. Logs it and pushes a vocal.speak event to the webview.

    The webview speaks it via SpeechSynthesis (tts_engine="browser") or plays
    piper audio (tts_engine="piper").
    """
    if not text or not isinstance(text, str):
        return _err("speak requires 'text'.")

    cfg = store.get_config()
    entry = store.append_log("ai", text)

    if cfg.get("tts_engine") == "piper":
        # Synthesize now; push the audio as a data URL to the webview.
        result = piper_synthesize(text, cfg)
        if "error" in result:
            return result
        import base64
        audio_b64 = base64.b64encode(result["audio"]).decode("ascii")
        push_event("vocal.speak", {
            "text": text,
            "engine": "piper",
            "audio": f"data:audio/wav;base64,{audio_b64}",
        }, audience="ui")
    else:
        push_event("vocal.speak", {"text": text, "engine": "browser"}, audience="ui")

    push_event("vocal.log_updated", {"entry": entry}, audience="ui")
    return {"ok": True, "engine": cfg.get("tts_engine", "browser"), "text": text}


# ── hear (user → AI) ─────────────────────────────────────────────────────────

def get_transcript() -> Dict[str, Any]:
    """Return the most recent user transcript (pull fallback)."""
    entry = store.get_last_transcript()
    if not entry:
        return {"transcript": None, "hint": "The user has not spoken yet."}
    return {"transcript": entry["text"], "timestamp": entry["timestamp"]}


def get_log(limit: int = 50) -> Dict[str, Any]:
    """Return the conversation log (both sides)."""
    return {"log": store.get_log(limit=limit)}


def clear_log() -> Dict[str, Any]:
    store.clear_log()
    push_event("vocal.log_updated", {"cleared": True}, audience="ui")
    return {"ok": True}


# ── config ───────────────────────────────────────────────────────────────────

def get_config() -> Dict[str, Any]:
    return store.get_config()


def set_config(**fields: Any) -> Dict[str, Any]:
    cfg = store.set_config(**fields)
    push_event("vocal.config_updated", {"config": cfg}, audience="ui")
    return cfg


def test_whisper() -> Dict[str, Any]:
    """Verify the Whisper server is reachable (transcribe a tiny silent clip)."""
    cfg = store.get_config()
    if not cfg.get("whisper_url"):
        return _err("No Whisper server configured.", hint="Call set_config with whisper_url.")
    # A tiny WAV header + silence is enough to test connectivity.
    import struct
    import io
    buf = io.BytesIO()
    # Minimal 44-byte WAV header + a few samples of silence.
    buf.write(b"RIFF")
    buf.write(struct.pack("<I", 36 + 160))
    buf.write(b"WAVEfmt ")
    buf.write(struct.pack("<IHHIIHH", 16, 1, 1, 16000, 32000, 2, 16))
    buf.write(b"data")
    buf.write(struct.pack("<I", 160))
    buf.write(b"\x00\x00" * 80)
    result = whisper_transcribe(buf.getvalue(), "test.wav", cfg)
    if "error" in result:
        return result
    return {"ok": True, "text": result.get("text", "")}


# ── transcribe (direct) ──────────────────────────────────────────────────────

def transcribe(audio_path: str) -> Dict[str, Any]:
    """Transcribe a local audio file."""
    if not audio_path:
        return _err("transcribe requires 'audio_path'.")
    try:
        with open(audio_path, "rb") as f:
            audio = f.read()
    except OSError as e:
        return _err(f"Cannot read audio file: {e}")
    import os
    filename = os.path.basename(audio_path)
    return whisper_transcribe(audio, filename, store.get_config())


# ── local whisper server management ──────────────────────────────────────────

def whisper_status() -> Dict[str, Any]:
    """Return the local whisper.cpp server status."""
    return whisper_server.status()


def whisper_start() -> Dict[str, Any]:
    """Start the local whisper.cpp server."""
    result = whisper_server.start(store.get_config())
    push_event("vocal.whisper_status", whisper_server.status(), audience="ui")
    return result


def whisper_stop() -> Dict[str, Any]:
    """Stop the local whisper.cpp server."""
    result = whisper_server.stop()
    push_event("vocal.whisper_status", whisper_server.status(), audience="ui")
    return result


# ── dispatch table ────────────────────────────────────────────────────────────

ACTIONS: Dict[str, Callable[..., Any]] = {
    "speak": speak,
    "get_transcript": get_transcript,
    "get_log": get_log,
    "clear_log": clear_log,
    "get_config": get_config,
    "set_config": set_config,
    "test_whisper": test_whisper,
    "transcribe": transcribe,
    "whisper_status": whisper_status,
    "whisper_start": whisper_start,
    "whisper_stop": whisper_stop,
}


def execute(action: str, params: Optional[Dict[str, Any]] = None) -> Any:
    fn = ACTIONS.get(action)
    if fn is None:
        return _err(
            f"Unknown action '{action}'.",
            hint="Call list_actions to see everything available.",
            available=sorted(ACTIONS.keys()),
        )
    try:
        return fn(**(params or {}))
    except TypeError as e:
        return _err(f"Bad params for '{action}': {e}",
                    hint="Check the parameter names against tooldocs.")
    except Exception as e:  # pragma: no cover - defensive
        logger.exception("action %s failed", action)
        return _err(f"'{action}' failed: {e}")


def list_actions() -> List[str]:
    return sorted(ACTIONS.keys())
