# -*- coding: utf-8 -*-
"""
openshot_engine.py — libopenshot wrappers (headless rendering, snapshots).

Takes a project document (the `.osp` dict, or the timeline JSON string) and
drives `openshot.Timeline` + `openshot.FFmpegWriter` / `openshot.ImageWriter`
to render video and still frames without a GUI.

Verified against libopenshot 0.3.2:
  * Timeline(width, height, Fraction(fps), sample_rate, channels, layout)
  * Timeline(project_path, convert_absolute_paths)   (needs PATH_OPENSHOT_INSTALL)
  * FFmpegWriter.SetVideoOptions(has_video, codec, fps, w, h, pixel_ratio,
                                interlaced, top_field_first, bit_rate)
  * FFmpegWriter.SetAudioOptions(has_audio, codec, sample_rate, channels,
                                channel_layout, bit_rate)
  * ImageWriter(path).Open() / WriteFrame(frame) / Close()
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from openshot_env import ensure_openshot

# ── writer / codec helpers ─────────────────────────────────────────────────

_DEFAULT_VIDEO_CODEC = "libx264"
_DEFAULT_AUDIO_CODEC = "aac"
_DEFAULT_BIT_RATE = 2_000_000


def _fraction(module, fps: Any) -> Any:
    if isinstance(fps, dict):
        return module.Fraction(int(fps.get("num") or 30), int(fps.get("den") or 1))
    if isinstance(fps, (list, tuple)):
        return module.Fraction(int(fps[0]), int(fps[1] or 1))
    if isinstance(fps, (int, float)):
        return module.Fraction(int(round(fps * 1000)), 1000)
    return module.Fraction(30, 1)


def _fps_value(fps: Any) -> float:
    if isinstance(fps, dict):
        return float(fps.get("num") or 30) / float(fps.get("den") or 1)
    if isinstance(fps, (list, tuple)):
        return float(fps[0]) / float(fps[1] or 1)
    if isinstance(fps, (int, float)):
        return float(fps)
    return 30.0


def list_codecs() -> Dict[str, Any]:
    """Report which common video/audio codecs this libopenshot build accepts."""
    module = ensure_openshot()
    video = ["libx264", "libx265", "mpeg4", "libvpx", "libvpx-vp9", "h264", "prores"]
    audio = ["aac", "libmp3lame", "pcm_s16le", "opus", "libvorbis"]
    result = {"video": {}, "audio": {}}
    temp_dir = Path(os.environ.get("TMPDIR") or os.environ.get("TEMP") or "/tmp")
    probe_file = temp_dir / f"song_openshot_codec_probe_{os.getpid()}.mp4"
    try:
        writer = module.FFmpegWriter(str(probe_file))
        for codec in video:
            try:
                result["video"][codec] = bool(writer.IsValidCodec(codec))
            except Exception:
                result["video"][codec] = False
        for codec in audio:
            try:
                result["audio"][codec] = bool(writer.IsValidCodec(codec))
            except Exception:
                result["audio"][codec] = False
    finally:
        try:
            probe_file.unlink(missing_ok=True)
        except Exception:
            pass
    return result


def _build_timeline(module, doc: Dict[str, Any]):
    """Create and open a libopenshot Timeline for a project document dict."""
    fps = doc.get("fps") or {"num": 30, "den": 1}
    width = int(doc.get("width") or 1280)
    height = int(doc.get("height") or 720)
    sample_rate = int(doc.get("sample_rate") or 48000)
    channels = int(doc.get("channels") or 2)
    layout = int(doc.get("channel_layout") or module.LAYOUT_STEREO)

    timeline = module.Timeline(width, height, _fraction(module, fps),
                               sample_rate, channels, layout)
    # SetJson expects the timeline-only subset, but extra keys are ignored.
    payload = _timeline_payload(doc)
    timeline.SetJson(json.dumps(payload))
    timeline.Open()
    return timeline


def _timeline_payload(doc: Dict[str, Any]) -> Dict[str, Any]:
    """Strip GUI-only keys, keep the timeline-relevant subset."""
    payload = {k: v for k, v in doc.items() if k not in (
        "history", "version", "profile", "layers", "markers", "files",
        "progress", "settings", "scale", "tick_pixels", "id",
    )}
    return payload


def render_video(
    doc: Dict[str, Any],
    output_path: str,
    *,
    codec: str = _DEFAULT_VIDEO_CODEC,
    audio_codec: str = _DEFAULT_AUDIO_CODEC,
    bit_rate: int = _DEFAULT_BIT_RATE,
    fps: Any = None,
    width: Optional[int] = None,
    height: Optional[int] = None,
    start_frame: Optional[int] = None,
    end_frame: Optional[int] = None,
    progress: Optional[Callable[[str, int, int], None]] = None,
    should_abort: Optional[Callable[[], bool]] = None,
) -> Dict[str, Any]:
    """Render a project document to a video file with FFmpegWriter.

    Returns {path, frames, width, height, fps, seconds, bytes}.
    """
    module = ensure_openshot()
    output = Path(output_path).expanduser()
    output.parent.mkdir(parents=True, exist_ok=True)

    doc = dict(doc)
    if fps is not None:
        doc["fps"] = fps if isinstance(fps, dict) else None
    if width:
        doc["width"] = int(width)
    if height:
        doc["height"] = int(height)

    fps_obj = _fraction(module, doc.get("fps") or {"num": 30, "den": 1})
    fps_value = _fps_value(doc.get("fps") or {"num": 30, "den": 1})
    out_w = int(doc.get("width") or 1280)
    out_h = int(doc.get("height") or 720)

    started = time.time()
    timeline = _build_timeline(module, doc)
    max_frame = int(timeline.GetMaxFrame())
    first = 0 if start_frame is None else max(0, int(start_frame))
    last = max_frame if end_frame is None else min(int(end_frame), max_frame)
    if last <= first:
        timeline.Close()
        raise ValueError(
            f"Nothing to render: the timeline is {max_frame} frames long "
            f"(start_frame={first}, end_frame={last})."
        )

    writer = module.FFmpegWriter(str(output))
    writer.SetVideoOptions(
        True, codec, fps_obj, out_w, out_h, module.Fraction(1, 1),
        False, False, int(bit_rate),
    )
    try:
        writer.SetAudioOptions(
            True, audio_codec, int(doc.get("sample_rate") or 48000),
            int(doc.get("channels") or 2),
            int(doc.get("channel_layout") or module.LAYOUT_STEREO),
            int(bit_rate),
        )
    except Exception:
        pass  # audio-less projects / codecs still render video

    frames_written = 0
    try:
        writer.Open()
        for frame_index in range(first, last):
            if should_abort is not None and should_abort():
                raise RuntimeError("Render cancelled.")
            writer.WriteFrame(timeline.GetFrame(frame_index))
            frames_written += 1
            if progress is not None and (frame_index % 25 == 0 or frame_index == last - 1):
                progress("rendering", frames_written, last - first)
    finally:
        try:
            writer.Close()
        except Exception:
            pass
        try:
            timeline.Close()
        except Exception:
            pass

    return {
        "path": str(output),
        "frames": frames_written,
        "width": out_w,
        "height": out_h,
        "fps": round(fps_value, 3),
        "seconds": round((last - first) / fps_value, 2) if fps_value else None,
        "bytes": output.stat().st_size if output.exists() else 0,
        "elapsed_seconds": round(time.time() - started, 2),
    }


def export_frame(doc: Dict[str, Any], frame_number: int, output_path: str,
                 width: Optional[int] = None, height: Optional[int] = None) -> Dict[str, Any]:
    """Write a single timeline frame to a PNG/JPG image."""
    module = ensure_openshot()
    output = Path(output_path).expanduser()
    output.parent.mkdir(parents=True, exist_ok=True)

    doc = dict(doc)
    if width:
        doc["width"] = int(width)
    if height:
        doc["height"] = int(height)

    timeline = _build_timeline(module, doc)
    try:
        max_frame = int(timeline.GetMaxFrame())
        frame_index = max(0, min(int(frame_number), max(1, max_frame) - 1))
        frame = timeline.GetFrame(frame_index)
        writer = module.ImageWriter(str(output))
        writer.Open()
        try:
            writer.WriteFrame(frame)
        finally:
            writer.Close()
    finally:
        timeline.Close()

    return {
        "path": str(output),
        "frame": frame_index,
        "width": frame.GetWidth() if 'frame' in locals() else None,
        "height": frame.GetHeight() if 'frame' in locals() else None,
        "bytes": output.stat().st_size if output.exists() else 0,
    }


def preview_png(doc: Dict[str, Any], frame_number: int) -> bytes:
    """Return a PNG preview of a frame as bytes (for preview_frame with no path)."""
    module = ensure_openshot()
    import tempfile

    with tempfile.TemporaryDirectory(prefix="song_openshot_preview_") as temp_dir:
        target = Path(temp_dir) / "frame.png"
        export_frame(doc, frame_number, str(target))
        return target.read_bytes()


def render_preview(doc: Dict[str, Any], output_path: str, *, duration_seconds: float = 5.0,
                   width: int = 480) -> Dict[str, Any]:
    """Quick low-res preview render of the first N seconds."""
    height = int(round(width * (int(doc.get("height") or 720) / int(doc.get("width") or 1280))))
    fps_value = _fps_value(doc.get("fps") or {"num": 30, "den": 1})
    end_frame = max(1, int(round(duration_seconds * fps_value)))
    return render_video(doc, output_path, width=width, height=height,
                        bit_rate=800_000, end_frame=end_frame)
