"""
obs_methods.py — the unified action table for the OBS bridge.

Follows the SONG RPC tool convention: one ``execute(action, params)`` entry point
plus ``list_actions()``. Each action maps to one (or a few) obs-websocket request
types. See tooldocs/obs_reference.md for the full request-type catalog.
"""

from __future__ import annotations

import logging
import os
import threading
from typing import Any, Callable, Dict, List, Optional

from obs_client import ObsClient, ObsConnectionError, ObsError, ObsRequestError

logger = logging.getLogger("obs.methods")

# ── shared client ────────────────────────────────────────────────────────────

_client: Optional[ObsClient] = None
_client_lock = threading.Lock()


def _get_client() -> ObsClient:
    """Return the shared client, creating it lazily (thread-safe)."""
    global _client
    with _client_lock:
        if _client is None:
            _client = ObsClient(
                host=os.environ.get("OBS_WS_HOST", "127.0.0.1"),
                port=int(os.environ.get("OBS_WS_PORT", "4455")),
                password=os.environ.get("OBS_WS_PASSWORD", ""),
            )
            _client.start()
        return _client


def stop_client() -> None:
    global _client
    with _client_lock:
        if _client is not None:
            _client.stop()
            _client = None


# ── errors ────────────────────────────────────────────────────────────────────

def _err(message: str, **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"error": message}
    out.update(extra)
    return out


def _call(request_type: str, **params: Any) -> Dict[str, Any]:
    """Send a request and normalize the result/error."""
    try:
        return _get_client().request(request_type, **params)
    except ObsConnectionError as e:
        return _err(str(e), hint="Enable obs-websocket (Tools → WebSocket Server Settings) and check the password.")
    except ObsAuthError as e:
        return _err(str(e), hint="Check OBS_WS_PASSWORD.")
    except ObsRequestError as e:
        return _err(str(e))
    except ObsError as e:
        return _err(str(e))


# ── connection / diagnostics ──────────────────────────────────────────────────

def get_version() -> Dict[str, Any]:
    return _call("GetVersion")


def get_stats() -> Dict[str, Any]:
    return _call("GetStats")


def get_stream_status() -> Dict[str, Any]:
    return _call("GetStreamStatus")


def get_record_status() -> Dict[str, Any]:
    return _call("GetRecordStatus")


# ── scenes ────────────────────────────────────────────────────────────────────

def list_scenes() -> Dict[str, Any]:
    return _call("GetSceneList")


def get_current_scene() -> Dict[str, Any]:
    return _call("GetCurrentProgramScene")


def set_current_scene(name: str) -> Dict[str, Any]:
    if not name:
        return _err("set_current_scene requires 'name'.")
    return _call("SetCurrentProgramScene", sceneName=name)


# ── sources ───────────────────────────────────────────────────────────────────

def list_sources() -> Dict[str, Any]:
    return _call("GetInputList")


def set_source_visible(name: str, visible: bool) -> Dict[str, Any]:
    if not name:
        return _err("set_source_visible requires 'name'.")
    # Find the scene item id for this source in the current scene.
    items = _call("GetSceneItemList", sceneName=_current_scene_name())
    if "error" in items:
        return items
    item_id = None
    for it in items.get("sceneItems", []):
        if it.get("sourceName") == name:
            item_id = it.get("sceneItemId")
            break
    if item_id is None:
        return _err(f"Source '{name}' not found in the current scene.",
                    hint="Call list_sources to see available sources.")
    return _call("SetSceneItemEnabled", sceneName=_current_scene_name(),
                 sceneItemId=item_id, sceneItemEnabled=visible)


def set_source_muted(name: str, muted: bool) -> Dict[str, Any]:
    if not name:
        return _err("set_source_muted requires 'name'.")
    return _call("SetInputMute", inputName=name, inputMuted=muted)


def set_source_volume(name: str, volume: float) -> Dict[str, Any]:
    if not name:
        return _err("set_source_volume requires 'name'.")
    return _call("SetInputVolume", inputName=name, inputVolumeMul=volume)


def _current_scene_name() -> str:
    """Best-effort current scene name (for scene-item lookups)."""
    try:
        data = _get_client().request("GetCurrentProgramScene")
        return data.get("currentProgramSceneName", "")
    except ObsError:
        return ""


# ── recording / streaming / replay ────────────────────────────────────────────

def start_recording() -> Dict[str, Any]:
    return _call("StartRecord")


def stop_recording() -> Dict[str, Any]:
    return _call("StopRecord")


def toggle_recording() -> Dict[str, Any]:
    return _call("ToggleRecord")


def start_stream() -> Dict[str, Any]:
    return _call("StartStream")


def stop_stream() -> Dict[str, Any]:
    return _call("StopStream")


def toggle_stream() -> Dict[str, Any]:
    return _call("ToggleStream")


def start_replay_buffer() -> Dict[str, Any]:
    return _call("StartReplayBuffer")


def stop_replay_buffer() -> Dict[str, Any]:
    return _call("StopReplayBuffer")


def save_replay_buffer() -> Dict[str, Any]:
    return _call("SaveReplayBuffer")


# ── transitions ───────────────────────────────────────────────────────────────

def list_transitions() -> Dict[str, Any]:
    return _call("GetSceneTransitionList")


def set_transition(name: str) -> Dict[str, Any]:
    if not name:
        return _err("set_transition requires 'name'.")
    return _call("SetCurrentSceneTransition", transitionName=name)


# ── raw escape hatch ──────────────────────────────────────────────────────────

def send_request(request_type: str, **params: Any) -> Dict[str, Any]:
    """Send any obs-websocket request type verbatim."""
    if not request_type:
        return _err("send_request requires 'request_type'.")
    return _call(request_type, **params)


# ── dispatch table ────────────────────────────────────────────────────────────

ACTIONS: Dict[str, Callable[..., Any]] = {
    # connection / diagnostics
    "get_version": get_version,
    "get_stats": get_stats,
    "get_stream_status": get_stream_status,
    "get_record_status": get_record_status,
    # scenes
    "list_scenes": list_scenes,
    "get_current_scene": get_current_scene,
    "set_current_scene": set_current_scene,
    # sources
    "list_sources": list_sources,
    "set_source_visible": set_source_visible,
    "set_source_muted": set_source_muted,
    "set_source_volume": set_source_volume,
    # recording / streaming / replay
    "start_recording": start_recording,
    "stop_recording": stop_recording,
    "toggle_recording": toggle_recording,
    "start_stream": start_stream,
    "stop_stream": stop_stream,
    "toggle_stream": toggle_stream,
    "start_replay_buffer": start_replay_buffer,
    "stop_replay_buffer": stop_replay_buffer,
    "save_replay_buffer": save_replay_buffer,
    # transitions
    "list_transitions": list_transitions,
    "set_transition": set_transition,
    # raw
    "send_request": send_request,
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
