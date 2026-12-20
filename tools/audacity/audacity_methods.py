"""
audacity_methods.py — the unified action table for the Audacity bridge.

Follows the SONG RPC tool convention: one ``execute(action, params)`` entry point
plus ``list_actions()``. Each action maps to one (or a few) Audacity scripting
commands sent over the named pipe.

Audacity scripting commands are ``Name: Param=Value ...`` (newline-terminated).
See tooldocs/audacity_reference.md for the full command catalog.
"""

from __future__ import annotations

import logging
import threading
from typing import Any, Callable, Dict, List, Optional

from audacity_pipe import AudacityPipe, PipeError, PipeNotFound, PipeTimeout

logger = logging.getLogger("audacity.methods")

# ── shared pipe ──────────────────────────────────────────────────────────────

_pipe: Optional[AudacityPipe] = None
_pipe_lock = threading.Lock()


def _get_pipe() -> AudacityPipe:
    """Return the shared, lazily-connected pipe (thread-safe)."""
    global _pipe
    with _pipe_lock:
        if _pipe is None or not _pipe.is_connected:
            _pipe = AudacityPipe()
            _pipe.connect()
        return _pipe


def close_pipe() -> None:
    """Close the shared pipe (called on shutdown)."""
    global _pipe
    with _pipe_lock:
        if _pipe is not None:
            _pipe.close()
            _pipe = None


# ── errors ────────────────────────────────────────────────────────────────────

def _err(message: str, **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"error": message}
    out.update(extra)
    return out


# ── command helpers ────────────────────────────────────────────────────────────

def _send(command: str) -> str:
    """Send a raw command and return the response text."""
    return _get_pipe().send(command)


def _fmt(value: Any) -> str:
    """Format a Python value as an Audacity scripting parameter."""
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        return str(value)
    return str(value)


def _cmd(name: str, **params: Any) -> str:
    """Build a scripting command string from a name and params."""
    parts = [name]
    for k, v in params.items():
        if v is None:
            continue
        parts.append(f"{k}={_fmt(v)}")
    return " ".join(parts)


def _parse_batch_response(raw: str) -> Dict[str, Any]:
    """Parse Audacity's plain-text response into a small dict.

    Audacity replies with lines like ``BatchCommand finished: OK``. We surface
    the raw text plus a success flag.
    """
    ok = "BatchCommand finished: OK" in raw
    return {"ok": ok, "raw": raw.strip()}


# ── connection / diagnostics ──────────────────────────────────────────────────

def ping() -> Dict[str, Any]:
    """Verify the pipe is live by sending a harmless Help: command."""
    try:
        raw = _send("Help:")
        return {"ok": True, "pipe": _get_pipe().to_path, "raw": raw.strip()}
    except PipeNotFound as e:
        return _err(str(e), hint="Enable mod-script-pipe and restart Audacity.")
    except PipeTimeout as e:
        return _err(str(e), hint="Audacity may be busy or unresponsive.")
    except PipeError as e:
        return _err(str(e))


def get_info() -> Dict[str, Any]:
    """Return Audacity's GetInfo: response (raw text)."""
    try:
        raw = _send("GetInfo:")
        return {"ok": True, "info": raw.strip()}
    except PipeError as e:
        return _err(str(e))


def send_command(command: str) -> Dict[str, Any]:
    """Send an arbitrary scripting command verbatim (escape hatch)."""
    if not command or not isinstance(command, str):
        return _err("send_command requires a 'command' string.")
    try:
        raw = _send(command)
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


# ── project / file ─────────────────────────────────────────────────────────────

def import_audio(path: str) -> Dict[str, Any]:
    """Import an audio file into the current project."""
    if not path:
        return _err("import_audio requires 'path'.")
    try:
        raw = _send(_cmd("Import2", Filename=f'"{path}"'))
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


def export_audio(path: str, format: str = "mp3", num_channels: int = 2) -> Dict[str, Any]:
    """Export the current project to a file."""
    if not path:
        return _err("export_audio requires 'path'.")
    try:
        raw = _send(_cmd("Export2", Filename=f'"{path}"', NumChannels=num_channels))
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


def new_project() -> Dict[str, Any]:
    try:
        raw = _send("New:")
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


def save_project(path: str) -> Dict[str, Any]:
    if not path:
        return _err("save_project requires 'path'.")
    try:
        raw = _send(_cmd("SaveProject2", Filename=f'"{path}"'))
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


def open_project(path: str) -> Dict[str, Any]:
    if not path:
        return _err("open_project requires 'path'.")
    try:
        raw = _send(_cmd("OpenProject2", Filename=f'"{path}"'))
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


# ── selection & navigation ─────────────────────────────────────────────────────

def select_all() -> Dict[str, Any]:
    return _simple("SelectAll:")


def select_none() -> Dict[str, Any]:
    return _simple("SelectNone:")


def select_time(start: float, end: float) -> Dict[str, Any]:
    """Select a time range (seconds)."""
    try:
        raw = _send(_cmd("SelectTime", Start=start, End=end))
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


def zoom_in() -> Dict[str, Any]:
    return _simple("ZoomIn:")


def zoom_out() -> Dict[str, Any]:
    return _simple("ZoomOut:")


def zoom_to_selection() -> Dict[str, Any]:
    return _simple("ZoomSel:")


def _simple(command: str) -> Dict[str, Any]:
    try:
        raw = _send(command)
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


# ── effects (the 10 most common) ───────────────────────────────────────────────

def apply_effect(name: str, **params: Any) -> Dict[str, Any]:
    """Apply a named effect. `name` is the scripting command name (e.g.
    "Normalize", "Amplify", "Reverb"). Extra kwargs become parameters."""
    if not name:
        return _err("apply_effect requires 'name'.")
    try:
        raw = _send(_cmd(f"{name}:", **params))
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


def normalize(peak_level: float = -1.0, remove_dc: bool = True) -> Dict[str, Any]:
    return apply_effect("Normalize", PeakLevel=peak_level, RemoveDcOffset=remove_dc)


def amplify(ratio: float = 1.0) -> Dict[str, Any]:
    return apply_effect("Amplify", Ratio=ratio)


def noise_reduction(noise_reduction: float = 12.0, sensitivity: float = 6.0,
                    frequency_smoothing: float = 3.0) -> Dict[str, Any]:
    return apply_effect("NoiseReduction", NoiseReduction=noise_reduction,
                        Sensitivity=sensitivity, FrequencySmoothing=frequency_smoothing)


def reverb(room_size: float = 75.0, damping: float = 50.0, wet_level: float = -1.0,
           dry_level: float = -1.0, stereo_width: float = 100.0) -> Dict[str, Any]:
    return apply_effect("Reverb", RoomSize=room_size, Damping=damping,
                        WetLevel=wet_level, DryLevel=dry_level, StereoWidth=stereo_width)


def echo(delay: float = 1.0, decay: float = 0.5) -> Dict[str, Any]:
    return apply_effect("Echo", Delay=delay, Decay=decay)


def equalization(**params: Any) -> Dict[str, Any]:
    return apply_effect("Equalization", **params)


def compressor(threshold: float = -12.0, ratio: float = 2.0) -> Dict[str, Any]:
    return apply_effect("Compressor", Threshold=threshold, Ratio=ratio)


def fade_in() -> Dict[str, Any]:
    return apply_effect("FadeIn")


def fade_out() -> Dict[str, Any]:
    return apply_effect("FadeOut")


def change_speed(percentage: float = 100.0) -> Dict[str, Any]:
    return apply_effect("ChangeSpeed", Percentage=percentage)


# ── generators ────────────────────────────────────────────────────────────────

def generate(name: str, **params: Any) -> Dict[str, Any]:
    """Generate audio (tone, noise, chirp, silence). `name` is the generator
    command name (e.g. "Tone", "Noise", "Chirp", "Silence")."""
    if not name:
        return _err("generate requires 'name'.")
    try:
        raw = _send(_cmd(f"{name}:", **params))
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


def tone(frequency: float = 440.0, amplitude: float = 0.8, duration: float = 30.0) -> Dict[str, Any]:
    return generate("Tone", Frequency=frequency, Amplitude=amplitude, Duration=duration)


def noise(amplitude: float = 0.8, duration: float = 30.0) -> Dict[str, Any]:
    return generate("Noise", Amplitude=amplitude, Duration=duration)


def silence(duration: float = 30.0) -> Dict[str, Any]:
    return generate("Silence", Duration=duration)


# ── labels ─────────────────────────────────────────────────────────────────────

def add_label(text: str, start: float = 0.0, end: float = 0.0) -> Dict[str, Any]:
    """Add a label at a time position."""
    if text is None:
        return _err("add_label requires 'text'.")
    try:
        raw = _send(_cmd("AddLabel", Text=f'"{text}"', Start=start, End=end))
        return _parse_batch_response(raw)
    except PipeError as e:
        return _err(str(e))


# ── dispatch table ─────────────────────────────────────────────────────────────

ACTIONS: Dict[str, Callable[..., Any]] = {
    # connection / diagnostics
    "ping": ping,
    "get_info": get_info,
    "send_command": send_command,
    # project / file
    "import_audio": import_audio,
    "export_audio": export_audio,
    "new_project": new_project,
    "save_project": save_project,
    "open_project": open_project,
    # selection & navigation
    "select_all": select_all,
    "select_none": select_none,
    "select_time": select_time,
    "zoom_in": zoom_in,
    "zoom_out": zoom_out,
    "zoom_to_selection": zoom_to_selection,
    # effects
    "apply_effect": apply_effect,
    "normalize": normalize,
    "amplify": amplify,
    "noise_reduction": noise_reduction,
    "reverb": reverb,
    "echo": echo,
    "equalization": equalization,
    "compressor": compressor,
    "fade_in": fade_in,
    "fade_out": fade_out,
    "change_speed": change_speed,
    # generators
    "generate": generate,
    "tone": tone,
    "noise": noise,
    "silence": silence,
    # labels
    "add_label": add_label,
}


def execute(action: str, params: Optional[Dict[str, Any]] = None) -> Any:
    """Dispatch an action by name. Returns a JSON-serializable result."""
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
    """Return every available action name."""
    return sorted(ACTIONS.keys())
