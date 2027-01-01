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
from pathlib import Path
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
            "duration_frames": _content_duration_frames(doc),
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
            "gui_connected": True,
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
        if _project().needs_save():
            return _err("Project has unsaved changes. Call save_project first.")
        _project().load("")
        if profile:
            self.set_profile(profile)
        try:
            _window().SetWindowTitle()
            _window().refreshFilesSignal.emit()
            _window().refreshFrameSignal.emit()
            _window().SeekSignal.emit(1)
        except Exception:
            pass
        return self.get_state()

    def current_filepath(self) -> Optional[str]:
        try:
            return _project().current_filepath or None
        except Exception:
            return None

    def open_project(self, path: str, force: bool = False) -> Dict[str, Any]:
        target = str(Path(path).expanduser().resolve())
        if not Path(target).is_file():
            return _err(f"Project file not found: {path}")
        # Avoid OpenShot's modal "Unsaved Changes" QMessageBox blocking the RPC
        # thread, and avoid loading twice (load() + OpenProjectSignal).
        if _project().needs_save() and not force:
            return _err(
                "Project has unsaved changes. Call save_project first, or pass force=True to discard them.",
                hint="save_project() or open_project(path, force=True)",
            )
        try:
            _project().has_unsaved_changes = False
        except Exception:
            pass
        _window().open_project(target)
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
        resolved = str(Path(path).expanduser().resolve())
        clip = openshot.Clip(resolved)
        data = json.loads(clip.Json())
        data["id"] = _new_id("C")
        data["layer"] = int(layer)
        data["position"] = float(position)
        data["start"] = float(start)
        reader_duration = float(data.get("duration") or 0.0)
        if end is None:
            end = reader_duration if reader_duration > 0 else float(start) + 5.0
        if float(end) <= float(start):
            raise ValueError(f"Clip end ({end}) must be greater than start ({start}).")
        data["end"] = float(end)
        data["duration"] = float(end) - float(start)
        for key, value in props.items():
            if value is not None:
                data[key] = value
        return data

    def _ensure_file_record(self, clip_data: Dict[str, Any], path: str) -> Optional[str]:
        """Ensure a `files[]` record exists for `path` and return its id.

        OpenShot links every clip to a file record via `clip["file_id"]`; the
        record carries the reader JSON plus `media_type`. Missing this link
        makes OpenShot's save path raise `KeyError: 'file_id'`.
        """
        try:
            resolved = str(Path(path).expanduser().resolve())
        except Exception:
            resolved = str(path)

        files = _project()._data.setdefault("files", [])
        for entry in files:
            if entry.get("path") == resolved:
                return entry.get("id")

        reader = json.loads(json.dumps(clip_data.get("reader") or {}))
        reader["path"] = resolved
        reader["id"] = _new_id("F")
        reader["media_type"] = self._media_type(clip_data)
        _updates().insert(["files"], reader)
        return reader["id"]

    @staticmethod
    def _media_type(clip_data: Dict[str, Any]) -> str:
        from openshot_doc import ProjectDoc
        return ProjectDoc._media_type(clip_data)

    def add_clip(self, path: str = "", layer: int = LAYER_STEP, position: float = 0.0,
                 start: float = 0.0, end: Optional[float] = None, **props: Any) -> Dict[str, Any]:
        if not path:
            return _err("add_clip requires a media path.")
        try:
            data = self._clip_from_doc(path, layer, position, start, end, **props)
        except Exception as exc:
            return _err(f"Could not add clip: {exc}")
        file_id = self._ensure_file_record(data, path)
        if file_id:
            data["file_id"] = file_id
        _updates().insert(["clips"], data)
        self._bump_duration()
        _emit_refresh()
        # Same shape as the headless adapter: a bare clip summary.
        return _clip_summary(data)

    def sync_clip_from_doc(self, clip_id: str, doc) -> Dict[str, Any]:
        """Push a clip built in the local doc model into the live project."""
        clip = doc.find_clip(clip_id)
        if clip is None:
            return _err(f"Unknown clip id {clip_id!r}")
        _updates().insert(["clips"], clip)
        self._bump_duration()
        _emit_refresh()
        return _clip_summary(clip)

    def sync_doc_to_live(self, doc) -> Dict[str, Any]:
        """Push a whole document snapshot into the live project as minimal diffs.

        `openshot_methods._doc_op()` runs an edit on a throwaway `ProjectDoc`
        built from the live project; this method replays only what actually
        changed back through OpenShot's UpdateManager, so the window repaints,
        undo/redo records the edit, and libopenshot re-applies the JSON diff.
        """
        live = self.get_project_json()
        data = doc.to_project_json()
        changes = 0

        for collection in ("files", "layers", "clips", "effects", "markers"):
            live_items = live.get(collection) or []
            new_items = data.get(collection) or []
            live_by_id = {item.get("id"): item for item in live_items if item.get("id")}
            new_ids = set()

            for item in new_items:
                item_id = item.get("id")
                if not item_id:
                    continue
                new_ids.add(item_id)
                if item_id not in live_by_id:
                    _updates().insert([collection], item)
                    changes += 1
                elif live_by_id[item_id] != item:
                    _updates().update([collection, {"id": item_id}], item)
                    changes += 1

            # Anything the edit removed from the snapshot goes too.
            for item_id in live_by_id:
                if item_id not in new_ids:
                    _updates().delete([collection, {"id": item_id}])
                    changes += 1

        # Keep the timeline length in sync with content (OpenShot's rule).
        new_duration = float(data.get("duration", 300.0))
        if abs(float(live.get("duration", 0.0)) - new_duration) > 0.01:
            _updates().update_untracked(["duration"], new_duration)

        if changes:
            _emit_refresh()
        return {"success": True, "result": {"changes": changes}, "error": None}

    def _bump_duration(self, clip: Optional[Dict[str, Any]] = None) -> None:
        doc = self.get_project_json()
        right_edge = 0.0
        for item in list(doc.get("clips") or []) + list(doc.get("effects") or []):
            length = max(0.0, float(item.get("end", 0.0) or 0.0) - float(item.get("start", 0.0) or 0.0))
            right_edge = max(right_edge, float(item.get("position", 0.0) or 0.0) + length)
        target = max(300.0, right_edge + 10.0)
        current = float(_project()._data.get("duration", 0.0))
        if abs(current - target) > 0.01:
            _updates().update_untracked(["duration"], target)

    def list_clips(self, layer: Optional[int] = None) -> List[Dict[str, Any]]:
        doc = self.get_project_json()
        clips = doc.get("clips") or []
        if layer is not None:
            clips = [c for c in clips if int(c.get("layer", 0)) == int(layer)]
        return [_clip_summary(c) for c in clips]

    def get_clip(self, clip_id: str) -> Dict[str, Any]:
        clip = _find_clip(clip_id)
        if clip is None:
            return _err(f"Unknown clip id {clip_id!r}")
        return clip

    def remove_clip(self, clip_id: str) -> Dict[str, Any]:
        clip = _find_clip(clip_id)
        if clip is None:
            return _err(f"Unknown clip id {clip_id!r}")
        _updates().delete(["clips", {"id": clip_id}])
        self._bump_duration()
        _emit_refresh()
        return {"removed": True}

    def move_clip(self, clip_id: str, layer: Optional[int] = None,
                  position: Optional[float] = None) -> Dict[str, Any]:
        clip = _find_clip(clip_id)
        if clip is None:
            return _err(f"Unknown clip id {clip_id!r}")
        # Copy before editing: mutating project data in place corrupts undo's
        # old_values snapshot.
        updated = json.loads(json.dumps(clip))
        if layer is not None:
            updated["layer"] = int(layer)
            _doc_op_ensure_layer(self, int(layer))
        if position is not None:
            updated["position"] = float(position)
        _updates().update(["clips", {"id": clip_id}], updated)
        self._bump_duration()
        _emit_refresh()
        return _clip_summary(updated)

    def trim_clip(self, clip_id: str, start: Optional[float] = None,
                  end: Optional[float] = None) -> Dict[str, Any]:
        clip = _find_clip(clip_id)
        if clip is None:
            return _err(f"Unknown clip id {clip_id!r}")
        updated = json.loads(json.dumps(clip))
        if start is not None:
            updated["start"] = float(start)
        if end is not None:
            updated["end"] = float(end)
        if float(updated["end"]) <= float(updated["start"]):
            return _err(f"trim_clip end ({updated['end']}) must be greater than start ({updated['start']}).")
        updated["duration"] = float(updated["end"]) - float(updated["start"])
        _updates().update(["clips", {"id": clip_id}], updated)
        self._bump_duration()
        _emit_refresh()
        return _clip_summary(updated)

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
        for key, value in properties.items():
            if value is not None and key in effect:
                effect[key] = value
        updated = json.loads(json.dumps(clip))
        updated.setdefault("effects", []).append(effect)
        _updates().update(["clips", {"id": clip_id}], updated)
        _emit_refresh()
        return {"id": effect["id"], "class_name": class_name,
                "name": effect.get("name")}

    # -- playback / GUI controls ----------------------------------------

    def get_playhead(self) -> Dict[str, Any]:
        try:
            current = getattr(_window().preview_thread, "current_frame", None)
            if current is None:
                current = 1
            frame_0 = max(0, int(current) - 1)
            return {"frame": frame_0, "gui_connected": True}
        except Exception:
            return {"frame": 0, "gui_connected": True}

    def render_frame(self, frame: int, path: str, width: Optional[int] = None,
                     height: Optional[int] = None) -> Dict[str, Any]:
        """Render a 0-based timeline frame using the live timeline reader.

        Reuses OpenShot's already-open `timeline_sync.timeline` (the same
        object the preview window renders from), so it's fast and reflects
        live edits immediately.
        """
        import openshot
        frame_0 = max(0, int(frame))
        target = Path(path).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        timeline = _window().timeline_sync.timeline
        lib_frame = timeline.GetFrame(frame_0 + 1)
        if (width and height) and (lib_frame.GetWidth() != int(width) or lib_frame.GetHeight() != int(height)):
            lib_frame = lib_frame.Thumbnail(str(target), int(width), int(height), "", "", "#000", False, "png", 100, 0.0)
            return {"path": str(target), "frame": frame_0,
                    "width": int(width), "height": int(height),
                    "bytes": target.stat().st_size if target.exists() else 0}
        lib_frame.Save(str(target), 1.0)
        return {"path": str(target), "frame": frame_0,
                "width": lib_frame.GetWidth(), "height": lib_frame.GetHeight(),
                "bytes": target.stat().st_size if target.exists() else 0}

    def set_playhead(self, frame: int) -> Dict[str, Any]:
        # SeekSignal expects a 1-based frame number (SeekSignal.emit(1) = start).
        frame_0 = max(0, int(frame))
        try:
            _window().SeekSignal.emit(frame_0 + 1)
        except Exception:
            pass
        return {"frame": frame_0, "gui_connected": True}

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
        frame_0 = max(0, int(frame))
        try:
            _window().SeekSignal.emit(frame_0 + 1)
        except Exception:
            pass
        return {"frame": frame_0, "gui_connected": True}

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


# ── native window control (SONG docking / panel embedding) ─────────────────
#
# SONG embeds a native-window tool by calling these JSON-RPC methods on the
# tool's own endpoint (see packages/song/src/main/nativeEmbedding.js):
#
#     window.embed            -> frameless + always-on-top + exact bounds
#     window.set_position     -> move/resize only
#     window.set_decorations  -> title bar on/off
#     window.set_always_on_top
#     window.release          -> undo the embed
#
# Without them SONG's embedNativeWindow() retries window.embed 40 times and
# gives up, leaving the OpenShot window floating unmanaged. The FreeCAD tool
# exposes the same set, which is why that one docks.


def _frame_margins(window):
    """(left, top, right, bottom) of the window frame, or zeros."""
    try:
        frame = window.frameGeometry()
        geo = window.geometry()
        left = max(0, geo.left() - frame.left())
        top = max(0, geo.top() - frame.top())
        right = max(0, frame.right() - geo.right())
        bottom = max(0, frame.bottom() - geo.bottom())
        return left, top, right, bottom
    except Exception:
        return 0, 0, 0, 0


def _set_window_flags(window, pairs) -> None:
    """Apply several (Qt flag, enabled) pairs to the window.

    OpenShot runs on PyQt5, which silently ignores QWindow.setFlags() for
    decoration/stacking hints (FramelessWindowHint, WindowStaysOnTopHint) on an
    already-mapped window: the window manager is never asked to re-map, so the
    titlebar stays and the on-top hint never takes effect. The only reliable
    runtime way to change these flags on PyQt5 is to hide the widget, set the
    flags (which recreates the native window), and show it again.
    """
    try:
        from PyQt5.QtWidgets import QApplication
    except Exception:
        return

    flags = window.windowFlags()
    for flag, enabled in pairs:
        flags = (flags | flag) if enabled else (flags & ~flag)

    was_visible = window.isVisible()
    if was_visible:
        window.hide()
    window.setWindowFlags(flags)   # recreates the native window
    if was_visible:
        window.show()
    QApplication.processEvents()


def _qt_flag(name: str):
    from PyQt5.QtCore import Qt
    return getattr(Qt, name)


def _is_frameless(window) -> bool:
    """True when the window currently has no frame (decoration) to compensate for.

    _set_window_flags() flips the flag on the QWindow handle, and the widget's
    own windowFlags() does not always reflect that change, so check both.
    """
    flag = _qt_flag("FramelessWindowHint")
    try:
        handle = window.windowHandle()
        if handle is not None and (handle.flags() & flag):
            return True
    except Exception:
        pass
    try:
        return bool(window.windowFlags() & flag)
    except Exception:
        return False


def _move_window(window, x, y, width, height) -> Dict[str, Any]:
    """Place the window so its OUTER rect matches the requested bounds.

    setGeometry() sets the CLIENT rect, so while a title bar is present the
    outer rect lands a title bar below/right of the request; compensate with
    the current frame margins. Skip the compensation when the window is
    frameless — Qt's cached margins stay stale (32px) after the frame is
    stripped, and applying them would push the window off by exactly that
    much. Compensating only when a frame actually exists keeps both paths
    (embed, then later reposition) exact.
    """
    tx, ty = int(x), int(y)
    tw, th = max(1, int(width)), max(1, int(height))
    compensate = not _is_frameless(window)

    def _apply():
        left, top, right, bottom = _frame_margins(window) if compensate else (0, 0, 0, 0)
        window.setGeometry(tx + left, ty + top,
                           max(1, tw - left - right), max(1, th - top - bottom))

    def _pump():
        try:
            from PyQt5.QtWidgets import QApplication
            QApplication.processEvents()
        except Exception:
            pass

    _apply()
    _pump()
    # A WM can nudge the first placement; re-assert once with fresh margins.
    if compensate:
        _apply()
        _pump()
    try:
        window.raise_()
    except Exception:
        pass
    try:
        window.show()
    except Exception:
        pass
    _pump()
    # frameGeometry() is the OUTER rect, but Qt's cached frame margins go stale
    # after a flag change; prefer the client rect when frameless.
    geo = window.geometry() if not compensate else window.frameGeometry()
    return {
        "success": True,
        "x": int(geo.x()),
        "y": int(geo.y()),
        "width": int(geo.width()),
        "height": int(geo.height()),
    }


def window_embed(x: int = 0, y: int = 0, width: int = 1024, height: int = 768,
                 frameless: bool = True, alwaysOnTop: bool = True) -> Dict[str, Any]:
    """Configure the OpenShot window for panel embedding.

    Frame and stacking are applied in ONE in-place flag change, then the
    geometry: with no frame the client rect IS the outer rect, so the bounds
    land exactly. Order matters — the frame must be off before the geometry is
    set, or the title bar shifts the position.
    """
    try:
        window = _window()
    except Exception as exc:
        return {"success": False, "error": str(exc)}

    result: Dict[str, Any] = {"success": True, "embed_config": {
        "x": int(x), "y": int(y), "width": int(width), "height": int(height),
        "frameless": bool(frameless), "alwaysOnTop": bool(alwaysOnTop),
    }}
    try:
        _set_window_flags(window, [
            (_qt_flag("FramelessWindowHint"), bool(frameless)),
            (_qt_flag("WindowStaysOnTopHint"), bool(alwaysOnTop)),
        ])
    except Exception as exc:
        result["flags_error"] = str(exc)

    try:
        placed = _move_window(window, x, y, width, height)
        result.update({k: placed[k] for k in ("x", "y", "width", "height") if k in placed})
    except Exception as exc:
        result["position_error"] = str(exc)
    return result


def window_set_position(x: int = 0, y: int = 0, width: int = 1024,
                        height: int = 768) -> Dict[str, Any]:
    """Move and resize the OpenShot window (outer rect = the given bounds)."""
    try:
        return _move_window(_window(), x, y, width, height)
    except Exception as exc:
        return {"success": False, "error": str(exc)}


def window_set_decorations(hidden: bool = False) -> Dict[str, Any]:
    """Show or hide the title bar/borders, in place."""
    try:
        window = _window()
        _set_window_flags(window, [(_qt_flag("FramelessWindowHint"), bool(hidden))])
        return {"success": True, "decorations_hidden": bool(hidden)}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


def window_set_always_on_top(enabled: bool = False) -> Dict[str, Any]:
    """Set or clear the always-on-top flag, in place."""
    try:
        window = _window()
        _set_window_flags(window, [(_qt_flag("WindowStaysOnTopHint"), bool(enabled))])
        return {"success": True, "always_on_top": bool(enabled)}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


def window_release() -> Dict[str, Any]:
    """Restore the window to a normal decorated state (undo embed)."""
    try:
        window = _window()
        _set_window_flags(window, [
            (_qt_flag("FramelessWindowHint"), False),
            (_qt_flag("WindowStaysOnTopHint"), False),
        ])
        return {"success": True, "released": True}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


def window_set_visible(visible: bool = True) -> Dict[str, Any]:
    """Show or hide the OpenShot main window using portable Qt calls."""
    try:
        window = _window()
        visible = bool(visible)
        if visible:
            if window.isMinimized():
                window.showNormal()
            else:
                window.show()
        else:
            window.hide()
        return {"success": True, "visible": visible}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


def window_set_minimized(minimized: bool = True) -> Dict[str, Any]:
    """Minimize or restore the OpenShot main window using portable Qt calls."""
    try:
        window = _window()
        minimized = bool(minimized)
        if minimized:
            window.showMinimized()
        else:
            # showNormal() alone can leave a frameless window stuck iconified on
            # some window managers. Follow it with show() + raise_() to force
            # the native window to re-map.
            window.showNormal()
            window.show()
            try:
                window.raise_()
            except Exception:
                pass
        return {"success": True, "minimized": minimized}
    except Exception as exc:
        return {"success": False, "error": str(exc)}


def window_get_state() -> Dict[str, Any]:
    """Return the OpenShot main window's portable Qt state."""
    try:
        from PyQt5.QtCore import Qt
        window = _window()
        flags = window.windowFlags()
        return {
            "success": True,
            "visible": bool(window.isVisible()),
            "minimized": bool(window.isMinimized()),
            "maximized": bool(window.isMaximized()),
            "fullscreen": bool(window.isFullScreen()),
            "active": bool(window.isActiveWindow()),
            "frameless": bool(flags & Qt.FramelessWindowHint),
            "always_on_top": bool(flags & Qt.WindowStaysOnTopHint),
        }
    except Exception as exc:
        return {"success": False, "error": str(exc)}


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


def _err(message: str, **extra: Any) -> Dict[str, Any]:
    """Same error shape the headless adapter returns."""
    out = {"success": False, "result": None, "error": message}
    out.update(extra)
    return out


def _content_duration_frames(doc: Dict[str, Any]) -> int:
    fps = doc.get("fps") or {"num": 30, "den": 1}
    fps_value = float(fps.get("num") or 30) / float(fps.get("den") or 1)
    longest = 0.0
    for item in list(doc.get("clips") or []) + list(doc.get("effects") or []):
        length = max(0.0, float(item.get("end", 0.0) or 0.0) - float(item.get("start", 0.0) or 0.0))
        longest = max(longest, float(item.get("position", 0.0) or 0.0) + length)
    return int(round(longest * fps_value))


def _doc_op_ensure_layer(adapter, layer: int) -> None:
    layers = _project()._data.get("layers") or []
    if any(int(l.get("number", 0)) == int(layer) for l in layers):
        return
    order = max(0, int(layer // LAYER_STEP) - 1)
    _updates().insert(["layers"], {
        "id": f"L{order + 1}", "label": "", "number": int(layer), "y": 0, "lock": False,
    })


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
    # Native window control for SONG's docking/panel embedding.
    server.register("window.embed", window_embed)
    server.register("window.set_position", window_set_position)
    server.register("window.set_decorations", window_set_decorations)
    server.register("window.set_always_on_top", window_set_always_on_top)
    server.register("window.set_visible", window_set_visible)
    server.register("window.set_minimized", window_set_minimized)
    server.register("window.get_state", window_get_state)
    server.register("window.release", window_release)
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
