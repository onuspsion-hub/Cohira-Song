"""
whisper_client.py — Whisper speech-to-text client.

Posts audio to a configurable Whisper server and returns the transcript. Two
server types are supported:

  * "openai"    — OpenAI-compatible /v1/audio/transcriptions (multipart).
  * "whispercpp" — whisper.cpp /inference (multipart).

The server info comes from the store config (whisper_url, whisper_type,
whisper_model, whisper_api_key).
"""

from __future__ import annotations

import io
import logging
import os
import subprocess
import tempfile
from typing import Any, Dict, Optional

logger = logging.getLogger("vocal.whisper")


class WhisperError(Exception):
    """Base class for Whisper errors."""


class WhisperConnectionError(WhisperError):
    """Could not reach the Whisper server."""


def _convert_to_wav(audio_bytes: bytes) -> bytes:
    """Convert arbitrary audio (webm/ogg/mp3/…) to 16kHz mono WAV via ffmpeg.

    whisper.cpp expects 16kHz mono WAV. The webview's MediaRecorder produces
    webm/ogg, so we convert before sending to a whisper.cpp server. OpenAI's API
    accepts webm directly, so this is only used for the whispercpp path.
    """
    ffmpeg = os.environ.get("FFMPEG_BINARY", "ffmpeg")
    with tempfile.NamedTemporaryFile(suffix=".in", delete=False) as src:
        src.write(audio_bytes)
        src_path = src.name
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as dst:
        dst_path = dst.name

    try:
        proc = subprocess.run(
            [ffmpeg, "-y", "-i", src_path, "-ar", "16000", "-ac", "1",
             "-c:a", "pcm_s16le", dst_path],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            timeout=60,
        )
        if proc.returncode != 0:
            raise WhisperError(
                f"ffmpeg conversion failed: {proc.stderr.decode('utf-8', 'replace')[:200]}"
            )
        with open(dst_path, "rb") as f:
            return f.read()
    except FileNotFoundError:
        raise WhisperError(
            f"ffmpeg not found ('{ffmpeg}'). Install ffmpeg or set FFMPEG_BINARY."
        )
    finally:
        for p in (src_path, dst_path):
            try:
                os.unlink(p)
            except OSError:
                pass


def transcribe(audio_bytes: bytes, filename: str, config: Dict[str, Any]) -> Dict[str, Any]:
    """Transcribe audio and return {"text": "..."} (or an error dict)."""
    import requests

    url = (config.get("whisper_url") or "").rstrip("/")
    if not url:
        return {"error": "No Whisper server configured.",
                "hint": "Call set_config with whisper_url."}

    wtype = config.get("whisper_type", "openai")
    model = config.get("whisper_model", "whisper-1")
    api_key = config.get("whisper_api_key", "")

    if wtype == "whispercpp":
        endpoint = f"{url}/inference"
        # whisper.cpp expects 16kHz mono WAV — convert webm/ogg/etc. first.
        try:
            wav = _convert_to_wav(audio_bytes)
        except WhisperError as e:
            return {"error": str(e)}
        files = {"file": (filename, io.BytesIO(wav), "audio/wav")}
        data = {}
        headers = {}
    else:  # openai
        endpoint = f"{url}/v1/audio/transcriptions"
        files = {"file": (filename, io.BytesIO(audio_bytes), "audio/webm")}
        data = {"model": model}
        headers = {"Authorization": f"Bearer {api_key}"} if api_key else {}

    try:
        resp = requests.post(endpoint, files=files, data=data, headers=headers, timeout=60)
    except requests.exceptions.ConnectionError as e:
        return {"error": f"Cannot reach Whisper server at {url}.",
                "hint": "Check whisper_url and that the server is running."}

    if resp.status_code >= 400:
        return {"error": f"Whisper returned HTTP {resp.status_code}: {resp.text[:200]}"}

    try:
        data = resp.json()
    except ValueError:
        return {"error": "Whisper returned non-JSON response."}

    # OpenAI returns {"text": "..."}; whisper.cpp returns {"text": "..."} too.
    text = data.get("text", "")
    if not text:
        return {"error": "Whisper returned no transcript.", "raw": data}
    return {"text": text.strip()}
