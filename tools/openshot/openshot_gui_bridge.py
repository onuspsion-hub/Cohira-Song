# -*- coding: utf-8 -*-
"""
openshot_gui_bridge.py — inject the SONG bridge into the live OpenShot GUI.

Used by `openshot_gui_child.py`, which runs as a child of `app.py`. It patches
`classes.app.OpenShotApp.gui()` so that, right after the main window is built,
a JSON-RPC server is started *inside* the OpenShot process and edits are routed
through OpenShot's own `app.updates` (`UpdateManager`) — so the user sees every
change live and undo/redo keeps working.

The live adapter mirrors the headless action surface in `openshot_methods.py`
via `openshot_methods.set_live_adapter(...)`.
"""

from __future__ import annotations

import json
import os
import queue
import threading
import uuid
from typing import Any, Dict, List, Optional

from openshot_doc import LAYER_STEP, _new_id

# ── module-level state (set once the GUI is up) ────────────────────────────

_gui_state: Dict[str, Any] = {
    "app": None,
    "server": None,
    "port": None,
    "launch_requested": False,
}


def request_gui_launch() -> Dict[str, Any]:
    """Called by `openshot_methods.open_editor()` when no GUI is attached."""
    if _gui_state.get("app") is not None:
        return {"gui_connected": True, "hint": "OpenShot window is already connected."}
    _gui_state["launch_requested"] = True
    return {
        "gui_connected": False,
        "launch_requested": True,
        "hint": (
            "No live OpenShot window is attached. If you launched the tool in "
            "headless mode, restart it without --headless to get the live GUI."
        ),
    }


def is_gui_active() -> bool:
    return _gui_state.get("app") is not None


# ── helpers on the live app ────────────────────────────────────────────────

def _app():
    app = _gui_state.get("app")
    if app is None:
        raise RuntimeError("OpenShot GUI is not initialized.")
    return app


def _window():
    app = _app()
    window = getattr(app, "window", None)
    if window is None:
        raise RuntimeError("OpenShot main window is not available.")
    return window


def _project():
    return _app().project


def _updates():
    return _app().updates


def _timeline():
    """The live libopenshot Timeline owned by the GUI (may be None)."""
    sync = getattr(_window(), "timeline_sync", None)
    return getattr(sync, "timeline", None) if sync is not None else None


def _fps_value() -> float:
    fps = _project().get("fps") or {"num": 30, "den": 1}
    return float(fps.get("num") or 30) / float(fps.get("den") or 1)


def _emit_refresh() -> None:
    """Ask the GUI to repaint the preview after an edit."""
    try:
        _window().refreshFrameSignal.emit()
    except Exception:
        pass


# ── LiveAdapter ────────────────────────────────────────────────────────────

class LiveAdapter:
    """Adapter exposing the same methods as the headless action table."""

    # -- state -----------------------------------------------------------

    def get_project_json(self) -> Dict[str, Any]:
        return json.loads(json.dumps(_project()._data))

    def get_state(self) -> Dict[str, Any]:
        doc = self.get_project_json()
        clips = doc.get("clips") or []
        summary = {
            "id": doc.get("id"),
            "profile": doc.get("profile"),
            "width": doc.get("width"),
            "height": doc.get("height"),
            "fps": doc.get("fps"),
            "sample_rate": doc.get("sample_rate"),
            "channels": doc.get("channels"),
            "duration_frames": int((doc.get("duration") or 0) * _fps_value()),
            "playhead": doc.get("playhead_position", 0),
            "clips": {c.get("id"): {
                "id": c.get("id"),
                "layer": c.get("layer"),
                "position": c.get("position"),
                "start": c.get("start"),
                "end": c.get("end"),
                "duration": c.get("duration"),
                "name": (c.get("reader") or {}).get("path") or c.get("title") or c.get("type"),
                "type": c.get("type"),
                "effects": [e.get("class_name") for e in (c.get("effects") or [])],
            } for c in clips if c.get("id")},
            "tracks": [{"layer": l.get("number"), "label": l.get("label", ""),
                        "locked": bool(l.get("lock", False)),
                        "clip_count": sum(1 for c in clips if int(c.get("layer", 0)) == int(l.get("number", 0)))}
                       for l in doc.get("layers", [])],
            "markers": doc.get("markers", []),
            "file_count": len(doc.get("files", [])),
            "path": _project().current_filepath,
        }
        return summary

    # -- project-level ---------------------------------------------------

    def set_profile(self, profile: str) -> Dict[str, Any]:
        import openshot
        profile_obj = _project().get_profile(profile_desc=profile) or None
        if profile_obj is None:
            # Try by file stem through Profile(path)
            from openshot_doc import find_profile
            found = find_profile(profile)
            if found:
                profile_obj = openshot.Profile(found["file"])
        if profile_obj is None:
            raise ValueError(f"Unknown profile: {profile!r}")
        _project().apply_profile(profile_obj)
        _project()._data["profile"] = profile_obj.info.description
        _updates().update(["profile"], profile_obj.info.description)
        return {"profile": profile_obj.info.description, "width": profile_obj.info.width,
                "height": profile_obj.info.height}

    def new_project(self, profile: str = "HD 720p 30 fps", width=None, height=None,
                    fps=None, sample_rate=None) -> Dict[str, Any]:
        _project().load("")
        if profile:
            self.set_profile(profile)
        return self.get_state()

    def open_project(self, path: str) -> Dict[str, Any]:
        _project().load(path)
        try:
            _window().OpenProjectSignal.emit(path)
        except Exception:
            pass
        return self.get_state()

    def save_project(self, path: Optional[str] = None) -> Dict[str, Any]:
        target = path or _project().current_filepath
        if not target:
            return {"success": False, "result": None, "error": "No project path yet."}
        _project().save(target)
        return {"success": True, "result": {"path": target}, "error": None}

    def import_media(self, path: str, info: Dict[str, Any]) -> Dict[str, Any]:
        # Register the file and add it to the project files list.
        files = _project()._data.setdefault("files", [])
        if not any(f.get("path") == info["path"] for f in files):
            entry = {
                "id": _new_id("F"),
                "path": info["path"],
                "name": info.get("name"),
                "media_type": "video" if info.get("kind") == "video" else info.get("kind", "image"),
                "width": info.get("width"),
                "height": info.get("height"),
                "duration": info.get("duration"),
                "fps": info.get("fps"),
            }
            _updates().insert(["files"], entry)
        return info

    # -- clips -----------------------------------------------------------

    def _clip_from_doc(self, path: str, layer: int, position: float,
                       start: float, end: Optional[float], **props: Any) -> Dict[str, Any]:
        import openshot
        clip = openshot.Clip(path)
        data = json.loads(clip.Json())
        data["id"] = _new_id("C")
        data["layer"] = int(layer)
        data["position"] = float(position)
        data["start"] = float(start)
        reader_duration = float(data.get("duration") or 0.0)
        if end is None:
            end = reader_duration if reader_duration > 0 else 300.0
        data["end"] = float(end)
        if reader_duration > 0:
            data["duration"] = max(1.0, float(end) - float(start))
        for key, value in props.items():
            if value is not None:
                data[key] = value
        return data

    def add_clip(self, path: str = "", layer: int = LAYER_STEP, position: float = 0.0,
                 start: float = 0.0, end: Optional[float] = None, **props: Any) -> Dict[str, Any]:
        if not path:
            return {"success": False, "result": None, "error": "add_clip requires a media path."}
        data = self._clip_from_doc(path, layer, position, start, end, **props)
        _updates().insert(["clips"], data)
        self._bump_duration(data)
        _emit_refresh()
        return {"success": True, "result": {
            "id": data["id"], "layer": data["layer"], "position": data["position"],
            "start": data["start"], "end": data["end"], "duration": data.get("duration"),
            "name": path, "type": data.get("type"), "effects": [],
        }, "error": None}

    def sync_clip_from_doc(self, clip_id: str, doc) -> Dict[str, Any]:
        """Push a clip built in the local doc model into the live project."""
        clip = doc.find_clip(clip_id)
        if clip is None:
            return {"success": False, "result": None, "error": f"Unknown clip {clip_id}"}
        _updates().insert(["clips"], clip)
        self._bump_duration(clip)
        _emit_refresh()
        return {"success": True, "result": doc._clip_summary(clip), "error": None}

    def _bump_duration(self, clip: Dict[str, Any]) -> None:
        end = float(clip.get("position", 0.0)) + float(clip.get("end", 0.0))
        current = float(_project()._data.get("duration", 0.0))
        if end > current:
            _updates().update_untracked(["duration"], int(end) + 50)

    def list_clips(self, layer: Optional[int] = None) -> List[Dict[str, Any]]:
        doc = self.get_project_json()
        clips = doc.get("clips") or []
        if layer is not None:
            clips = [c for c in clips if int(c.get("layer", 0)) == int(layer)]
        return [_clip_summary(c) for c in clips]

    def get_clip(self, clip_id: str) -> Dict[str, Any]:
        clip = _find_clip(clip_id)
        if clip is None:
            return {"success": False, "result": None, "error": f"Unknown clip id {clip_id!r}"}
        return clip

    def remove_clip(self, clip_id: str) -> Dict[str, Any]:
        clip = _find_clip(clip_id)
        if clip is None:
            return {"success": False, "result": None, "error": f"Unknown clip id {clip_id!r}"}
        _updates().delete(["clips", {"id": clip_id}])
        _emit_refresh()
        return {"success": True, "result": {"removed": True}, "error": None}

    def move_clip(self, clip_id: str, layer: Optional[int] = None,
                  position: Optional[float] = None) -> Dict[str, Any]:
        clip = _find_clip(clip_id)
        if clip is None:
            return {"success": False, "result": None, "error": f"Unknown clip id {clip_id!r}"}
        if layer is not None:
            clip["layer"] = int(layer)
        if position is not None:
            clip["position"] = float(position)
        _updates().update(["clips", {"id": clip_id}], clip)
        _emit_refresh()
        return {"success": True, "result": _clip_summary(clip), "error": None}

    def trim_clip(self, clip_id: str, start: Optional[float] = None,
                  end: Optional[float] = None) -> Dict[str, Any]:
        clip = _find_clip(clip_id)
        if clip is None:
            return {"success": False, "result": None, "error": f"Unknown clip id {clip_id!r}"}
        if start is not None:
            clip["start"] = float(start)
        if end is not None:
            clip["end"] = float(end)
        clip["duration"] = max(1.0, float(clip.get("end", 1.0)) - float(clip.get("start", 0.0)))
        _updates().update(["clips", {"id": clip_id}], clip)
        _emit_refresh()
        return {"success": True, "result": _clip_summary(clip), "error": None}

    # -- effects / keyframes ---------------------------------------------

    def _effect_clip_effects(self, clip_id: str) -> List[Dict[str, Any]]:
        clip = _find_clip(clip_id) or {}
        return clip.get("effects") or []

    def add_effect(self, clip_id: str, class_name: str = "Brightness", **properties: Any) -> Dict[str, Any]:
        import openshot
        clip = _find_clip(clip_id)
        if clip is None:
            return {"success": False, "result": None, "error": f"Unknown clip id {clip_id!r}"}
        effect_cls = getattr(openshot, class_name, None)
        if effect_cls is None:
            return {"success": False, "result": None, "error": f"Unknown effect class {class_name!r}"}
        effect = json.loads(effect_cls().Json())
        effect["id"] = _new_id("E")
        effect["layer"] = int(clip.get("layer", 0))
        effect["start"] = float(clip.get("start", 0.0))
        effect["end"] = float(clip.get("end", 0.0))
        effect["duration"] = float(clip.get("duration", 0.0))
        for key, value in properties.items():
            if value is not None and key in effect:
                effect[key] = value
        clip.setdefault("effects", []).append(effect)
        _updates().update(["clips", {"id": clip_id}], clip)
        _emit_refresh()
        return {"success": True, "result": {"id": effect["id"], "class_name": class_name,
                                           "name": effect.get("name")}, "error": None}

    # -- playback / GUI controls ----------------------------------------

    def get_playhead(self) -> int:
        try:
            return int(_window().timeline_sync.timeline.GetMaxFrame() and 0)  # fallback
        except Exception:
            return 0

    def set_playhead(self, frame: int) -> Dict[str, Any]:
        try:
            _window().SeekSignal.emit(int(frame))
        except Exception:
            pass
        return {"frame": int(frame), "gui_connected": True}

    def play(self) -> Dict[str, Any]:
        try:
            _window().PlaySignal.emit()
        except Exception:
            pass
        return {"playing": True, "gui_connected": True}

    def pause(self) -> Dict[str, Any]:
        try:
            _window().PauseSignal.emit()
        except Exception:
            pass
        return {"paused": True, "gui_connected": True}

    def stop(self) -> Dict[str, Any]:
        try:
            _window().StopSignal.emit()
        except Exception:
            pass
        return {"stopped": True, "gui_connected": True}

    def seek(self, frame: int) -> Dict[str, Any]:
        try:
            _window().SeekSignal.emit(int(frame))
        except Exception:
            pass
        return {"frame": int(frame), "gui_connected": True}

    def set_speed(self, speed: float) -> Dict[str, Any]:
        try:
            _window().SpeedSignal.emit(float(speed))
        except Exception:
            pass
        return {"speed": float(speed), "gui_connected": True}

    def undo(self) -> Dict[str, Any]:
        _updates().undo()
        _emit_refresh()
        return {"undo": True, "gui_connected": True}

    def redo(self) -> Dict[str, Any]:
        _updates().redo()
        _emit_refresh()
        return {"redo": True, "gui_connected": True}

    def reload_project(self) -> Dict[str, Any]:
        path = _project().current_filepath
        if path:
            try:
                _window().OpenProjectSignal.emit(path)
            except Exception:
                pass
        return {"reloaded": bool(path), "gui_connected": True}

    def close_editor(self) -> Dict[str, Any]:
        try:
            _app().quit()
        except Exception:
            pass
        return {"gui_connected": False}

    def set_window_geometry(self, x=None, y=None, width=None, height=None,
                            state: str = "") -> Dict[str, Any]:
        try:
            window = _window()
            if all(v is not None for v in (x, y, width, height)):
                window.setGeometry(int(x), int(y), int(width), int(height))
            state = (state or "").lower()
            if state == "maximized":
                window.showMaximized()
            elif state == "fullscreen":
                window.showFullScreen()
            elif state == "minimized":
                window.showMinimized()
            elif state == "normal":
                window.showNormal()
        except Exception as exc:
            return {"success": False, "error": str(exc)}
        return {"success": True, "gui_connected": True}


def _find_clip(clip_id: str) -> Optional[Dict[str, Any]]:
    doc = _project()._data
    for clip in doc.get("clips") or []:
        if clip.get("id") == clip_id:
            return clip
    return None


def _clip_summary(clip: Dict[str, Any]) -> Dict[str, Any]:
    reader = clip.get("reader") or {}
    return {
        "id": clip.get("id"),
        "layer": clip.get("layer"),
        "position": clip.get("position"),
        "start": clip.get("start"),
        "end": clip.get("end"),
        "duration": clip.get("duration"),
        "name": reader.get("path") or clip.get("title") or clip.get("type"),
        "type": clip.get("type"),
        "effects": [e.get("class_name") for e in (clip.get("effects") or [])],
    }


def install_bridge(app, port: int):
    """Install the in-process bridge once the GUI window exists.

    Called from the patched `OpenShotApp.gui()`.
    """
    _gui_state["app"] = app
    _gui_state["port"] = int(port)

    import openshot_methods
    import openshot_http_server

    adapter = LiveAdapter()
    openshot_methods.set_live_adapter(adapter)

    server = openshot_http_server.OpenShotHTTPJSONRPCServer(
        port=int(port), marshal_to_qt=True,
    )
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
    _gui_state["server"] = server
    print(f"[OpenShot Bridge] Live GUI bridge listening on http://127.0.0.1:{port}")
    return server


def stop_bridge() -> None:
    server = _gui_state.get("server")
    if server is not None:
        try:
            server.stop()
        except Exception:
            pass
    import openshot_methods
    openshot_methods.clear_live_adapter()
    _gui_state["app"] = None
    _gui_state["server"] = None
