"""
piper_client.py — offline neural TTS via piper.

Piper is a fast, fully-offline neural TTS engine. It is a standalone binary
(not a pip package) that takes text on stdin and writes a WAV to stdout:

    echo "Hello" | piper --model en_US-lessac-medium.onnx --output_file out.wav

This module shells out to the piper binary and returns the synthesized WAV
bytes. The binary path and voice model come from the store config (piper_model)
and the PIPER_BINARY env var (default "piper" on PATH).
"""

from __future__ import annotations

import logging
import os
import subprocess
import tempfile
from typing import Any, Dict, Optional

logger = logging.getLogger("vocal.piper")


class PiperError(Exception):
    """Base class for piper errors."""


def synthesize(text: str, config: Dict[str, Any]) -> Dict[str, Any]:
    """Synthesize text to WAV bytes. Returns {"audio": bytes} or an error dict."""
    model = config.get("piper_model")
    if not model:
        return {"error": "No piper voice model configured.",
                "hint": "Call set_config with piper_model (path to a .onnx voice)."}

    binary = os.environ.get("PIPER_BINARY", "piper")

    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
        out_path = tmp.name

    try:
        proc = subprocess.run(
            [binary, "--model", model, "--output_file", out_path],
            input=text.encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=60,
        )
    except FileNotFoundError:
        return {"error": f"piper binary not found ('{binary}').",
                "hint": "Install piper and/or set PIPER_BINARY."}
    except subprocess.TimeoutExpired:
        return {"error": "piper synthesis timed out."}

    if proc.returncode != 0:
        return {"error": f"piper failed: {proc.stderr.decode('utf-8', 'replace')[:200]}"}

    try:
        with open(out_path, "rb") as f:
            audio = f.read()
    finally:
        try:
            os.unlink(out_path)
        except OSError:
            pass

    return {"audio": audio}
