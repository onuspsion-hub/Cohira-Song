# -*- coding: utf-8 -*-
"""
openshot_probe.py — media inspection helpers (ffprobe + file checks).

Used by `import_media` and `probe_media` to read duration, dimensions, fps,
audio presence, and codec from a media file before registering it in the
project. Falls back to file-stat heuristics when ffprobe is unavailable.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, Optional

IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".bmp", ".gif", ".webp", ".tif", ".tiff", ".svg", ".ppm"}
VIDEO_SUFFIXES = {".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v", ".mpg", ".mpeg", ".wmv", ".flv"}
AUDIO_SUFFIXES = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".opus", ".wma"}


def ffprobe_path() -> Optional[str]:
    return shutil.which("ffprobe")


def ffmpeg_path() -> Optional[str]:
    return shutil.which("ffmpeg")


def _run_ffprobe(path: str) -> Optional[dict]:
    exe = ffprobe_path()
    if not exe:
        return None
    cmd = [
        exe, "-v", "error", "-print_format", "json",
        "-show_format", "-show_streams", str(path),
    ]
    try:
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
    except Exception:
        return None
    if result.returncode != 0:
        return None
    try:
        return json.loads(result.stdout or "{}")
    except Exception:
        return None


def _fraction(value: Any) -> Optional[Dict[str, int]]:
    """Parse an ffprobe rational string like '30000/1001' into {num, den}."""
    if not value or value in ("0/0", "0"):
        return None
    if isinstance(value, (int, float)):
        return {"num": int(value), "den": 1}
    try:
        num, _, den = str(value).partition("/")
        num_i = int(num)
        den_i = int(den) if den else 1
        if num_i <= 0 or den_i <= 0:
            return None
        return {"num": num_i, "den": den_i}
    except Exception:
        return None


def probe_media(path: str) -> Dict[str, Any]:
    """Inspect a media file. Always returns a dict; `error` set when missing."""
    if not isinstance(path, str) or not path.strip():
        return {"error": "A media path is required."}
    resolved = Path(path).expanduser()
    if not resolved.exists():
        return {"error": f"File not found: {path}"}
    if not resolved.is_file():
        return {"error": f"Not a file: {path}"}

    suffix = resolved.suffix.lower()
    kind = (
        "image" if suffix in IMAGE_SUFFIXES
        else "audio" if suffix in AUDIO_SUFFIXES
        else "video" if suffix in VIDEO_SUFFIXES
        else "unknown"
    )
    info: Dict[str, Any] = {
        "path": str(resolved.resolve()),
        "name": resolved.name,
        "suffix": suffix,
        "kind": kind,
        "size_bytes": resolved.stat().st_size,
        "duration": 0.0,
        "width": None,
        "height": None,
        "fps": None,
        "has_video": kind in ("image", "video"),
        "has_audio": kind in ("audio", "video"),
        "video_codec": None,
        "audio_codec": None,
        "sample_rate": None,
        "channels": None,
    }

    if kind == "image":
        # libopenshot's ImageReader/QtImageReader gives the true pixel size.
        try:
            import openshot  # type: ignore
            reader = openshot.QtImageReader(str(resolved))
            info["width"] = reader.info.width
            info["height"] = reader.info.height
            info["duration"] = 0.0
            return info
        except Exception:
            pass
        try:
            from openshot_env import ensure_openshot
            module = ensure_openshot()
            reader = module.ImageReader(str(resolved))
            info["width"] = reader.info.width
            info["height"] = reader.info.height
            return info
        except Exception:
            info["note"] = "image dimensions unavailable without a reader; set width/height explicitly if needed."
            return info

    data = _run_ffprobe(str(resolved))
    if data:
        fmt = data.get("format") or {}
        if fmt.get("duration"):
            try:
                info["duration"] = round(float(fmt["duration"]), 3)
            except Exception:
                pass
        for stream in data.get("streams") or []:
            codec_type = stream.get("codec_type")
            if codec_type == "video" and info["width"] is None:
                info["width"] = int(stream.get("width") or 0) or None
                info["height"] = int(stream.get("height") or 0) or None
                info["fps"] = _fraction(stream.get("avg_frame_rate")) or _fraction(stream.get("r_frame_rate"))
                info["video_codec"] = stream.get("codec_name")
                info["has_video"] = True
            elif codec_type == "audio":
                info["has_audio"] = True
                info["audio_codec"] = stream.get("codec_name")
                try:
                    info["sample_rate"] = int(stream.get("sample_rate") or 0) or None
                except Exception:
                    pass
                try:
                    info["channels"] = int(stream.get("channels") or 0) or None
                except Exception:
                    pass
        if info["fps"] is None and info["kind"] == "video":
            info["fps"] = {"num": 30, "den": 1}
        return info

    if kind == "audio":
        info["fps"] = None
    return info
