# -*- coding: utf-8 -*-
"""
openshot_methods.py — the unified action table for the OpenShot bridge.

Follows the SONG RPC tool convention: one `execute(action, params)` entry point
plus `list_actions()`. The tool has two adapters behind the same actions:

  * **Headless (default in engine mode)** — `openshot_doc.ProjectDoc` +
    `openshot_engine` render.
  * **Live GUI** — the same action names, routed to `app.updates` / `app.project`
    inside a running OpenShot window (see `openshot_gui_bridge.py`). The live
    adapter is registered by the GUI child process at startup via
    `set_live_adapter()`.

Each action returns a dict (usually with `success`/`result`/`error`, or the
raw result with an `error` key on failure). All actions are safe to call from
the JSON-RPC server thread; live-mode writes are marshaled by the server.
"""

from __future__ import annotations

import json
import os
import queue
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import openshot_doc as doc_mod
import openshot_engine as engine_mod
from openshot_env import describe as env_describe, ensure_openshot, gui_executable

# ── global state ───────────────────────────────────────────────────────────

_doc: Optional[doc_mod.ProjectDoc] = None
_doc_lock = threading.RLock()
_live_adapter = None            # set by openshot_gui_bridge in live mode

# Async job queue (export_video / render_preview run in worker threads; the
# engine is thread-safe in libopenshot, but live-mode edits must be marshaled).
_job_queue: "queue.Queue" = queue.Queue()
_jobs: Dict[str, Dict[str, Any]] = {}
_jobs_lock = threading.Lock()
_completion_callbacks: List[Callable] = []
_worker_started = False

DEFAULT_PROFILE = doc_mod.DEFAULT_PROFILE


def _ok(result: Any = None, **extra: Any) -> Dict[str, Any]:
    out = {"success": True, "result": result, "error": None}
    out.update(extra)
    return out


def _err(message: str, **extra: Any) -> Dict[str, Any]:
    out = {"success": False, "result": None, "error": message}
    out.update(extra)
    return out


# ── live adapter hookup (GUI mode) ─────────────────────────────────────────

def set_live_adapter(adapter) -> None:
    """Register the live-GUI adapter (called by openshot_gui_bridge)."""
    global _live_adapter
    _live_adapter = adapter


def clear_live_adapter() -> None:
    global _live_adapter
    _live_adapter = None


def live_adapter():
    return _live_adapter


def _gui_connected() -> bool:
    return _live_adapter is not None


# ── document access ────────────────────────────────────────────────────────

def get_doc() -> doc_mod.ProjectDoc:
    global _doc
    with _doc_lock:
        if _doc is None:
            _doc = doc_mod.ProjectDoc()
        return _doc


def set_doc(doc: doc_mod.ProjectDoc) -> None:
    global _doc
    with _doc_lock:
        _doc = doc


def _project_json() -> Dict[str, Any]:
    """The current project document (live project if attached, else the doc)."""
    if _live_adapter is not None:
        try:
            data = _live_adapter.get_project_json()
            if isinstance(data, dict):
                return data
        except Exception:
            pass
    return get_doc().to_project_json()


def _project_path() -> Optional[str]:
    """Filesystem path of the current project (used to resolve @assets/...)."""
    if _live_adapter is not None:
        try:
            path = getattr(_live_adapter, "current_filepath", None)
            if callable(path):
                path = path()
            if path:
                return str(path)
        except Exception:
            pass
    return get_doc().path


def _doc_op(operation: Callable[[doc_mod.ProjectDoc], Any]) -> Any:
    """Run a `ProjectDoc` operation, syncing back into the live GUI if attached.

    Effects, keyframes, transitions, tracks and markers only exist on the
    document model (`openshot_doc.ProjectDoc`). In live GUI mode the headless
    document is *not* the project the user is looking at, so an operation run
    against it would fail with "Unknown clip id". Instead we snapshot the live
    project into a temporary ProjectDoc, run the operation there, and push the
    diff back through OpenShot's UpdateManager — the window repaints and
    undo/redo stays in sync, exactly like a GUI-initiated edit.
    """
    if _live_adapter is None:
        return operation(get_doc())
    doc = doc_mod.project_from_json(_live_adapter.get_project_json(),
                                    path=_project_path())
    result = operation(doc)
    _live_adapter.sync_doc_to_live(doc)
    return result


# ── dependency / state ─────────────────────────────────────────────────────

def check_dependencies() -> Dict[str, Any]:
    """Report whether OpenShot bindings / assets / GUI are available."""
    info = env_describe()
    info["gui_connected"] = _gui_connected()
    info["ok"] = bool(info.get("bindings_ok"))
    info["mode"] = "gui" if _gui_connected() else "headless"
    if not info.get("ok"):
        info["hint"] = (
            "OpenShot / libopenshot is not installed or its Python bindings "
            "were not found. Install OpenShot 3.x (or set OPENSHOT_BINDINGS_PATH) "
            "and restart the tool."
        )
    return info


def get_project_state(summary: bool = True) -> Dict[str, Any]:
    """Current project summary: profile, dimensions, clips, tracks, markers."""
    if _live_adapter is not None:
        try:
            state = _live_adapter.get_state()
            state["gui_connected"] = True
            return state
        except Exception as exc:
            return _err(f"Live GUI state read failed: {exc}")
    state = get_doc().summary()
    state["gui_connected"] = False
    return state


def get_project_json() -> Dict[str, Any]:
    return _project_json()


def list_profiles(query: str = "") -> Dict[str, Any]:
    return {"total": len(doc_mod.list_profiles()), "profiles": doc_mod.list_profiles(query)}


def set_profile(profile: str = DEFAULT_PROFILE) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.set_profile(profile)
    return get_doc().set_profile(profile)


def new_project(profile: str = DEFAULT_PROFILE, width: Optional[int] = None,
                height: Optional[int] = None, fps: Optional[Dict[str, int]] = None,
                sample_rate: Optional[int] = None) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.new_project(profile=profile, width=width, height=height,
                                         fps=fps, sample_rate=sample_rate)
    doc = doc_mod.ProjectDoc(profile_name=profile, width=width, height=height,
                             fps=fps, sample_rate=sample_rate)
    set_doc(doc)
    return doc.summary()


def open_project(path: str, force: bool = False) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.open_project(path, force=force)
    doc = doc_mod.ProjectDoc.load(path)
    set_doc(doc)
    return doc.summary()


def save_project(path: Optional[str] = None) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.save_project(path)
    doc = get_doc()
    target = path or doc.path
    if not target:
        return _err("No project path yet. Pass a path to save_project.")
    return {"path": doc.save(target)}


# ── media / probe / discovery ──────────────────────────────────────────────

def probe_media(path: str) -> Dict[str, Any]:
    import openshot_probe
    return openshot_probe.probe_media(path)


def import_media(path: str) -> Dict[str, Any]:
    """Inspect a media file and register it in the project's files list."""
    import openshot_probe
    info = openshot_probe.probe_media(path)
    if info.get("error"):
        return _err(info["error"])
    if _live_adapter is not None:
        return _live_adapter.import_media(path, info)
    get_doc()._register_file({}, info["path"])
    return info


def list_effects() -> Dict[str, Any]:
    """List every effect libopenshot supports (class_name, name, description)."""
    module = ensure_openshot()
    effects = json.loads(module.EffectInfo.Json())
    return {
        "total": len(effects),
        "effects": [
            {
                "class_name": e.get("class_name"),
                "name": e.get("name"),
                "description": e.get("description"),
                "has_video": e.get("has_video"),
                "has_audio": e.get("has_audio"),
            }
            for e in effects
        ],
    }


def get_effect_properties(class_name: str) -> Dict[str, Any]:
    """Describe the animatable properties of an effect class."""
    module = ensure_openshot()
    effect_cls = getattr(module, class_name, None)
    if effect_cls is None:
        return _err(f"Unknown effect class {class_name!r}. Call list_effects.")
    try:
        effect = effect_cls()
        raw = json.loads(effect.Json())
    except Exception as exc:
        return _err(f"Could not instantiate {class_name}: {exc}")
    skip = {"class_name", "description", "name", "type", "id", "layer", "start",
            "end", "duration", "position", "order", "parent_effect_id",
            "has_audio", "has_video", "has_tracked_object"}
    props = {}
    for key, value in raw.items():
        if key in skip:
            continue
        props[key] = {
            "default": value.get("Points", [{}])[0].get("co", {}).get("Y") if isinstance(value, dict) else value,
            "keyframed": isinstance(value, dict) and "Points" in value,
        }
    return {"class_name": class_name, "name": raw.get("name"), "properties": props}


def list_titles() -> Dict[str, Any]:
    titles = doc_mod.list_titles()
    return {"total": len(titles), "titles": titles}


def list_transitions() -> Dict[str, Any]:
    transitions = get_doc().list_transitions()
    return {"total": len(transitions), "transitions": transitions}


def list_codecs() -> Dict[str, Any]:
    return engine_mod.list_codecs()


# ── clips ──────────────────────────────────────────────────────────────────

def add_clip(path: str = "", layer: int = 1000000, position: float = 0.0,
             start: float = 0.0, end: Optional[float] = None, **props: Any) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.add_clip(path=path, layer=layer, position=position,
                                      start=start, end=end, **props)
    if not path:
        return _err("add_clip requires a media path.")
    try:
        return get_doc().add_clip(path, layer=layer, position=position,
                                  start=start, end=end, **props)
    except Exception as exc:
        return _err(f"Could not add clip: {exc}")


def add_color_clip(color: str = "#000000", layer: int = 1000000, position: float = 0.0,
                   duration: float = 5.0, **props: Any) -> Dict[str, Any]:
    return _doc_op(lambda doc: doc.add_color_clip(color=color, layer=layer, position=position,
                                                  duration=duration, **props))


def add_title(template: Optional[str] = None, layer: int = 2000000, position: float = 0.0,
              duration: float = 5.0, text: Optional[str] = None,
              text_color: Optional[str] = None, font_size: Optional[float] = None,
              font_family: Optional[str] = None, **props: Any) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.add_title(template=template, layer=layer, position=position,
                                                 duration=duration, text=text,
                                                 text_color=text_color, font_size=font_size,
                                                 font_family=font_family, **props))
    except Exception as exc:
        return _err(f"Could not add title: {exc}")


def list_clips(layer: Optional[int] = None) -> Dict[str, Any]:
    if _live_adapter is not None:
        return {"clips": _live_adapter.list_clips(layer)}
    clips = get_doc().list_clips(layer)
    return {"total": len(clips), "clips": clips}


def get_clip(clip_id: str) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.get_clip(clip_id)
    try:
        return get_doc().get_clip(clip_id)
    except KeyError as exc:
        return _err(str(exc))


def remove_clip(clip_id: str) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.remove_clip(clip_id)
    try:
        return {"removed": get_doc().remove_clip(clip_id)}
    except KeyError as exc:
        return _err(str(exc))


def update_clip(clip_id: str, **props: Any) -> Dict[str, Any]:
    if _live_adapter is not None and not props:
        return _live_adapter.get_clip(clip_id)
    try:
        return _doc_op(lambda doc: doc.update_clip(clip_id, **props))
    except KeyError as exc:
        return _err(str(exc))


def move_clip(clip_id: str, layer: Optional[int] = None, position: Optional[float] = None) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.move_clip(clip_id, layer=layer, position=position)
    try:
        return get_doc().move_clip(clip_id, layer=layer, position=position)
    except KeyError as exc:
        return _err(str(exc))


def trim_clip(clip_id: str, start: Optional[float] = None, end: Optional[float] = None) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.trim_clip(clip_id, start=start, end=end)
    try:
        return get_doc().trim_clip(clip_id, start=start, end=end)
    except KeyError as exc:
        return _err(str(exc))


def split_clip(clip_id: str, frame: float = 0) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.split_clip(clip_id, frame=frame))
    except Exception as exc:
        return _err(f"Could not split clip: {exc}")


def set_clip_property(clip_id: str, property: str = "alpha", value: Any = None) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.set_clip_property(clip_id, prop=property, value=value))
    except Exception as exc:
        return _err(f"Could not set clip property: {exc}")


# ── effects ────────────────────────────────────────────────────────────────

def add_effect(clip_id: str, class_name: str = "Brightness", **properties: Any) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.add_effect(clip_id, class_name, **properties))
    except Exception as exc:
        return _err(f"Could not add effect: {exc}")


def list_clip_effects(clip_id: str) -> Dict[str, Any]:
    try:
        effects = _doc_op(lambda doc: doc.list_clip_effects(clip_id))
        return {"clip_id": clip_id, "effects": effects}
    except KeyError as exc:
        return _err(str(exc))


def get_effect(clip_id: str, effect_id: str) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.get_effect(clip_id, effect_id))
    except KeyError as exc:
        return _err(str(exc))


def set_effect_property(clip_id: str, effect_id: str, property: str = "", value: Any = None) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.set_effect_property(clip_id, effect_id, prop=property, value=value))
    except Exception as exc:
        return _err(f"Could not set effect property: {exc}")


def add_keyframe(clip_id: str, property: str = "alpha", frame: int = 0, value: Any = None,
                 interpolation: str = "BEZIER", effect_id: Optional[str] = None) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.add_keyframe(clip_id, prop=property, frame=frame, value=value,
                                                    interpolation=interpolation, effect_id=effect_id))
    except Exception as exc:
        return _err(f"Could not add keyframe: {exc}")


def remove_keyframe(clip_id: str, property: str = "alpha", frame: int = 0,
                    effect_id: Optional[str] = None) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.remove_keyframe(clip_id, prop=property, frame=frame,
                                                       effect_id=effect_id))
    except Exception as exc:
        return _err(f"Could not remove keyframe: {exc}")


def remove_effect(clip_id: str, effect_id: str) -> Dict[str, Any]:
    try:
        return {"removed": _doc_op(lambda doc: doc.remove_effect(clip_id, effect_id))}
    except KeyError as exc:
        return _err(str(exc))


def reorder_effect(clip_id: str, effect_id: str, order: int = 0) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.reorder_effect(clip_id, effect_id, order=order))
    except KeyError as exc:
        return _err(str(exc))


# ── transitions / tracks / markers ─────────────────────────────────────────

def add_transition(from_clip_id: str = "", to_clip_id: str = "", kind: str = "fade",
                   duration: Optional[float] = None) -> Dict[str, Any]:
    try:
        return _doc_op(lambda doc: doc.add_transition(from_clip_id, to_clip_id, kind=kind,
                                                      duration=duration))
    except Exception as exc:
        return _err(f"Could not add transition: {exc}")


def list_tracks() -> Dict[str, Any]:
    if _live_adapter is not None:
        try:
            return {"tracks": _live_adapter.get_state().get("tracks", [])}
        except Exception:
            pass
    doc = _project_json()
    clips = doc.get("clips") or []
    tracks = []
    for layer in sorted(doc.get("layers") or [], key=lambda l: l.get("number", 0)):
        number = int(layer.get("number", 0))
        tracks.append({
            "layer": number,
            "label": layer.get("label", ""),
            "locked": bool(layer.get("lock", False)),
            "clip_count": sum(1 for c in clips if int(c.get("layer", 0)) == number),
        })
    return {"tracks": tracks}


def add_track(label: str = "") -> Dict[str, Any]:
    return _doc_op(lambda doc: doc.add_track(label=label))


def remove_track(layer: int = 1000000) -> Dict[str, Any]:
    return {"removed": _doc_op(lambda doc: doc.remove_track(layer))}


def rename_track(layer: int = 1000000, label: str = "") -> Dict[str, Any]:
    return _doc_op(lambda doc: doc.rename_track(layer, label=label))


def lock_track(layer: int = 1000000, locked: bool = True) -> Dict[str, Any]:
    return _doc_op(lambda doc: doc.lock_track(layer, locked=locked))


def add_marker(position: Optional[float] = None, label: str = "",
               frame: Optional[int] = None) -> Dict[str, Any]:
    return _doc_op(lambda doc: doc.add_marker(position=position, label=label, frame=frame))


def list_markers() -> Dict[str, Any]:
    # Read from the unified project JSON so this works in both modes and never
    # silently falls back to the (empty) headless document.
    return {"markers": list(_project_json().get("markers") or [])}


def remove_marker(marker_id: str = "") -> Dict[str, Any]:
    return {"removed": _doc_op(lambda doc: doc.remove_marker(marker_id))}


# ── playhead / playback (GUI signals; headless returns gui_connected: false) ─

def get_playhead() -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.get_playhead()
    return {"frame": get_doc().get_playhead(), "gui_connected": False}


def set_playhead(frame: int = 0) -> Dict[str, Any]:
    frame = max(0, int(frame))
    if _live_adapter is not None:
        return _live_adapter.set_playhead(frame)
    get_doc().set_playhead(frame)
    return {"frame": frame, "gui_connected": False}


def play() -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.play()
    return {"gui_connected": False, "hint": "Playback requires the live OpenShot window."}


def pause() -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.pause()
    return {"gui_connected": False, "hint": "Playback requires the live OpenShot window."}


def stop() -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.stop()
    return {"gui_connected": False, "hint": "Playback requires the live OpenShot window."}


def seek(frame: int = 0) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.seek(frame)
    get_doc().set_playhead(frame)
    return {"frame": int(frame), "gui_connected": False}


def set_speed(speed: float = 1.0) -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.set_speed(speed)
    return {"gui_connected": False}


def undo() -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.undo()
    return {"gui_connected": False, "hint": "Undo is only available in live GUI mode."}


def redo() -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.redo()
    return {"gui_connected": False, "hint": "Redo is only available in live GUI mode."}


# ── preview / export ───────────────────────────────────────────────────────

def preview_frame(frame: int = 0, path: Optional[str] = None) -> Dict[str, Any]:
    """Render one 0-based timeline frame to PNG at full project resolution."""
    try:
        png = engine_mod.preview_png(_project_json(), frame, project_path=_project_path())
        if path:
            target = Path(path).expanduser()
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(png)
            return {"path": str(target), "frame": int(frame), "bytes": len(png)}
        return {"bytes": len(png), "frame": int(frame),
                "hint": "Pass 'path' to save the PNG to disk."}
    except Exception as exc:
        return _err(f"Could not render preview frame: {exc}")


def export_frame(frame: int = 0, path: str = "", width: Optional[int] = None,
                 height: Optional[int] = None) -> Dict[str, Any]:
    if not path:
        return _err("export_frame requires a path.")
    try:
        return engine_mod.export_frame(_project_json(), frame, path, width=width,
                                       height=height, project_path=_project_path())
    except Exception as exc:
        return _err(f"Could not export frame: {exc}")


def _run_subprocess_export(job_id: str, payload: Dict[str, Any]) -> None:
    """Run a background render in a short-lived headless subprocess.

    Keeps heavy libopenshot/FFmpeg encoding out of the live OpenShot GUI
    process so the window stays responsive and stable. Progress is parsed
    from the worker's stdout lines and cancellation terminates the process.
    """
    import subprocess
    import sys

    import tempfile

    app_path = Path(__file__).resolve().parent / "app.py"
    worker_payload = dict(payload)
    # Write payload to a temp file: large projects with many keyframes exceed
    # Linux's MAX_ARG_STRLEN (~128 KB per argv item) if passed as --job <json>.
    fd, job_file = tempfile.mkstemp(prefix=f"song_os_job_{job_id[:8]}_", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(worker_payload, handle)
        proc = subprocess.Popen(
            [sys.executable, str(app_path), "--headless", "--job-file", job_file],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
    except Exception as exc:
        try:
            Path(job_file).unlink(missing_ok=True)
        except Exception:
            pass
        with _jobs_lock:
            _jobs[job_id]["status"] = "failed"
            _jobs[job_id]["error"] = f"Could not start render worker: {exc}"
        _notify_completion(job_id, "failed", {"error": str(exc)})
        return

    with _jobs_lock:
        _jobs[job_id]["process"] = proc
        if _jobs[job_id].get("status") == "cancelled":
            proc.terminate()

    last_line = ""
    try:
        if proc.stdout is not None:
            for line in proc.stdout:
                line = line.strip()
                if not line:
                    continue
                last_line = line
                try:
                    msg = json.loads(line)
                except Exception:
                    continue
                if isinstance(msg, dict) and msg.get("progress"):
                    with _jobs_lock:
                        _jobs[job_id]["progress"] = msg["progress"]
        proc.wait(timeout=3600)
    except Exception:
        proc.kill()
        proc.wait()

    with _jobs_lock:
        _jobs[job_id].pop("process", None)
        cancelled = _jobs[job_id].get("status") == "cancelled"

    result = None
    error = None
    if not cancelled:
        try:
            parsed = json.loads(last_line) if last_line else {}
        except Exception:
            parsed = {}
        if isinstance(parsed, dict) and parsed.get("ok"):
            result = parsed.get("result")
            status = "completed"
        else:
            status = "failed"
            error = (parsed.get("error") if isinstance(parsed, dict) else None) or (
                f"Render worker exited with code {proc.returncode}"
            )
    else:
        status = "cancelled"

    with _jobs_lock:
        if _jobs[job_id].get("status") != "cancelled":
            _jobs[job_id]["status"] = status
            _jobs[job_id]["result"] = result
            _jobs[job_id]["error"] = error
    if status in ("completed", "failed"):
        _notify_completion(job_id, status, result if status == "completed" else {"error": error})


def _run_export_job(job_id: str, payload: Dict[str, Any]) -> None:
    """Worker: render a video for a queued job, then notify."""
    with _jobs_lock:
        if _jobs.get(job_id, {}).get("status") == "cancelled":
            return
        _jobs[job_id]["status"] = "running"

    def progress(stage, current, total):
        with _jobs_lock:
            _jobs[job_id]["progress"] = {"stage": stage, "current": current, "total": total}

    def should_abort():
        with _jobs_lock:
            return _jobs.get(job_id, {}).get("status") == "cancelled"

    try:
        doc = payload.get("project") or _project_json()
        result = engine_mod.render_video(
            doc, payload["path"],
            codec=payload.get("codec") or engine_mod._DEFAULT_VIDEO_CODEC,
            audio_codec=payload.get("audio_codec") or "aac",
            bit_rate=int(payload.get("bit_rate") or 2_000_000),
            fps=payload.get("fps"),
            width=payload.get("width"),
            height=payload.get("height"),
            start_frame=payload.get("start_frame"),
            end_frame=payload.get("end_frame"),
            progress=progress,
            should_abort=should_abort,
            project_path=payload.get("project_path"),
        )
        status = "completed"
        error = None
    except Exception as exc:
        result = None
        status = "failed"
        error = str(exc)

    with _jobs_lock:
        if _jobs.get(job_id, {}).get("status") != "cancelled":
            _jobs[job_id]["status"] = status
            _jobs[job_id]["result"] = result
            _jobs[job_id]["error"] = error
    if status == "completed" or status == "failed":
        _notify_completion(job_id, status, result if status == "completed" else {"error": error})


def _notify_completion(job_id: str, status: str, result: Any) -> None:
    for callback in list(_completion_callbacks):
        try:
            callback(job_id, status, result)
        except Exception:
            pass


def register_completion_callback(callback: Callable) -> None:
    _completion_callbacks.append(callback)


def _ensure_worker() -> None:
    global _worker_started
    if _worker_started:
        return
    _worker_started = True

    def worker():
        while True:
            job_id, payload = _job_queue.get()
            try:
                _run_export_job(job_id, payload)
            finally:
                _job_queue.task_done()

    thread = threading.Thread(target=worker, name="openshot-export-worker", daemon=True)
    thread.start()


def export_video(path: str = "", codec: str = engine_mod._DEFAULT_VIDEO_CODEC, audio_codec: str = "aac",
                 bit_rate: int = 2_000_000, fps: Any = None,
                 width: Optional[int] = None, height: Optional[int] = None,
                 start_frame: Optional[int] = None, end_frame: Optional[int] = None,
                 background: bool = True) -> Dict[str, Any]:
    """Render the project to a video file (async job unless background=False)."""
    if not path:
        return _err("export_video requires a path.")
    payload = {
        "path": str(Path(path).expanduser()),
        "codec": codec, "audio_codec": audio_codec, "bit_rate": int(bit_rate),
        "fps": fps, "width": width, "height": height,
        "start_frame": start_frame, "end_frame": end_frame,
        "project": _project_json(),
        "project_path": _project_path(),
    }
    if not background:
        try:
            return engine_mod.render_video(
                payload["project"], payload["path"], codec=codec,
                audio_codec=audio_codec, bit_rate=int(bit_rate), fps=fps,
                width=width, height=height, start_frame=start_frame,
                end_frame=end_frame, project_path=payload["project_path"],
            )
        except Exception as exc:
            return _err(f"Render failed: {exc}")

    job_id = str(uuid.uuid4())
    with _jobs_lock:
        _jobs[job_id] = {
            "status": "queued", "action": "export_video",
            "result": None, "error": None, "progress": None,
            "path": payload["path"],
        }
    if _live_adapter is not None:
        # Live GUI mode: render in a short-lived headless worker subprocess so
        # the OpenShot window stays responsive (as documented in bridge_context).
        threading.Thread(target=_run_subprocess_export, args=(job_id, payload),
                         daemon=True, name=f"openshot-export-{job_id[:8]}").start()
    else:
        _ensure_worker()
        _job_queue.put((job_id, payload))
    return {"job_id": job_id, "status": "queued", "path": payload["path"]}


def render_preview(path: str = "", duration_seconds: float = 5.0,
                   width: int = 480) -> Dict[str, Any]:
    if not path:
        return _err("render_preview requires a path.")
    try:
        return engine_mod.render_preview(_project_json(), path,
                                         duration_seconds=float(duration_seconds),
                                         width=int(width),
                                         project_path=_project_path())
    except Exception as exc:
        return _err(f"Preview render failed: {exc}")


# ── async job API (JSON-RPC methods) ───────────────────────────────────────

def get_job_status(job_id: str) -> Dict[str, Any]:
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'. Call list_jobs to see active jobs.")
        return {
            "job_id": job_id,
            "status": job["status"],
            "action": job.get("action"),
            "result": job.get("result"),
            "error": job.get("error"),
            "progress": job.get("progress"),
        }


def list_jobs() -> List[Dict[str, Any]]:
    with _jobs_lock:
        return [{"job_id": jid, "status": j["status"], "action": j.get("action"),
                 "path": j.get("path")} for jid, j in _jobs.items()]


def cancel_job(job_id: str) -> Dict[str, Any]:
    proc = None
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'. Call list_jobs to see active jobs.")
        if job["status"] in ("queued", "running"):
            job["status"] = "cancelled"
            proc = job.get("process")
        else:
            return _err(f"Job '{job_id}' is '{job['status']}' and cannot be cancelled.")
    if proc is not None and proc.poll() is None:
        try:
            proc.terminate()
        except Exception:
            pass
    return {"job_id": job_id, "status": "cancelled"}


def reset_jobs() -> Dict[str, Any]:
    with _jobs_lock:
        for job in _jobs.values():
            if job["status"] in ("queued", "running"):
                job["status"] = "cancelled"
        _jobs.clear()
    return {"reset": True}


# ── export presets ─────────────────────────────────────────────────────────

def get_export_presets() -> Dict[str, Any]:
    """List OpenShot's bundled export presets (if the assets are found)."""
    from openshot_env import openshot_qt_path
    import xml.etree.ElementTree as ET

    root = openshot_qt_path()
    presets_dir = Path(root) / "presets" if root else None
    if not (presets_dir and presets_dir.is_dir()):
        return {"total": 0, "presets": []}

    # OpenShot ships its presets as XML (`presets/*.xml`), not JSON.
    presets = []
    for path in sorted(presets_dir.glob("*.xml")):
        entry: Dict[str, Any] = {"name": path.stem, "path": str(path)}
        try:
            node = ET.parse(path).getroot()
            for field in ("title", "videoformat", "videocodec", "audiocodec"):
                value = (node.findtext(field) or "").strip()
                if value:
                    entry[field] = value
            bitrate = node.find("videobitrate")
            if bitrate is not None:
                entry["videobitrate"] = {k: (bitrate.get(k) or "").strip()
                                         for k in ("low", "med", "high") if bitrate.get(k)}
        except Exception:
            pass
        presets.append(entry)
    return {"total": len(presets), "presets": presets}


# ── mode / window controls ─────────────────────────────────────────────────

def is_gui_connected() -> Dict[str, Any]:
    return {"gui_connected": _gui_connected(),
            "mode": "gui" if _gui_connected() else "headless"}


def set_mode(mode: str = "gui") -> Dict[str, Any]:
    requested = str(mode or "").lower()
    if requested == "headless":
        clear_live_adapter()
        return {"mode": "headless", "gui_connected": False}
    if requested == "gui":
        return {"mode": "gui", "gui_connected": _gui_connected(),
                "hint": "GUI mode is started by the launcher (app.py) or open_editor()."}
    return _err("mode must be 'gui' or 'headless'.")


def open_editor() -> Dict[str, Any]:
    """Bring up the live OpenShot window (handled by the launcher / GUI child)."""
    if _live_adapter is not None:
        return {"gui_connected": True, "hint": "OpenShot window is already connected."}
    import openshot_gui_bridge
    return openshot_gui_bridge.request_gui_launch()


def close_editor() -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.close_editor()
    return {"gui_connected": False}


def reload_project() -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.reload_project()
    return {"gui_connected": False, "hint": "reload_project needs the live OpenShot window."}


def set_window_geometry(x: Optional[int] = None, y: Optional[int] = None,
                        width: Optional[int] = None, height: Optional[int] = None,
                        state: str = "") -> Dict[str, Any]:
    if _live_adapter is not None:
        return _live_adapter.set_window_geometry(x=x, y=y, width=width, height=height, state=state)
    return {"gui_connected": False, "hint": "Window geometry needs the live OpenShot window."}


def list_recent_projects() -> Dict[str, Any]:
    return {"projects": []}


# ── action table ───────────────────────────────────────────────────────────

ACTIONS: Dict[str, Callable[..., Any]] = {
    # discovery / state
    "check_dependencies": check_dependencies,
    "get_project_state": get_project_state,
    "get_project_json": get_project_json,
    "list_profiles": list_profiles,
    "set_profile": set_profile,
    "list_effects": list_effects,
    "get_effect_properties": get_effect_properties,
    "list_titles": list_titles,
    "list_transitions": list_transitions,
    "list_codecs": list_codecs,
    "get_export_presets": get_export_presets,
    "is_gui_connected": is_gui_connected,
    # project I/O
    "new_project": new_project,
    "open_project": open_project,
    "save_project": save_project,
    "probe_media": probe_media,
    "import_media": import_media,
    # clips
    "add_clip": add_clip,
    "add_color_clip": add_color_clip,
    "add_title": add_title,
    "list_clips": list_clips,
    "get_clip": get_clip,
    "remove_clip": remove_clip,
    "update_clip": update_clip,
    "move_clip": move_clip,
    "trim_clip": trim_clip,
    "split_clip": split_clip,
    "set_clip_property": set_clip_property,
    # effects / keyframes
    "add_effect": add_effect,
    "list_clip_effects": list_clip_effects,
    "get_effect": get_effect,
    "set_effect_property": set_effect_property,
    "add_keyframe": add_keyframe,
    "remove_keyframe": remove_keyframe,
    "remove_effect": remove_effect,
    "reorder_effect": reorder_effect,
    # transitions / tracks / markers
    "add_transition": add_transition,
    "list_tracks": list_tracks,
    "add_track": add_track,
    "remove_track": remove_track,
    "rename_track": rename_track,
    "lock_track": lock_track,
    "add_marker": add_marker,
    "list_markers": list_markers,
    "remove_marker": remove_marker,
    # playback / preview
    "get_playhead": get_playhead,
    "set_playhead": set_playhead,
    "play": play,
    "pause": pause,
    "stop": stop,
    "seek": seek,
    "set_speed": set_speed,
    "undo": undo,
    "redo": redo,
    "preview_frame": preview_frame,
    "render_preview": render_preview,
    # export
    "export_video": export_video,
    "export_frame": export_frame,
    "get_job_status": get_job_status,
    "list_jobs": list_jobs,
    "cancel_job": cancel_job,
    # mode / window
    "set_mode": set_mode,
    "open_editor": open_editor,
    "close_editor": close_editor,
    "reload_project": reload_project,
    "set_window_geometry": set_window_geometry,
    "list_recent_projects": list_recent_projects,
}


def execute(action: str, params: Optional[Dict[str, Any]] = None) -> Any:
    """Unified entry point: dispatch `action` with `params` to the action table."""
    if not isinstance(action, str) or not action.strip():
        return _err("Invalid action: must be a non-empty string.",
                    hint="Call openshot.list_actions to see available actions.")
    name = action.strip()
    if name.startswith("openshot."):
        name = name[len("openshot."):]
    fn = ACTIONS.get(name)
    if fn is None:
        close = [a for a in ACTIONS if name in a or a in name][:5]
        hint = f"Unknown action '{name}'."
        hint += f" Did you mean: {', '.join(close)}?" if close else " Call openshot.list_actions."
        return _err(f"Unknown action: {name}", hint=hint)
    params = params if isinstance(params, dict) else {}
    try:
        return fn(**params)
    except TypeError as exc:
        return _err(f"Invalid parameters for '{name}': {exc}",
                    hint="Check parameter names/types in openshot_reference.md")
    except Exception as exc:
        return _err(f"{type(exc).__name__}: {exc}", action=name)


def list_actions() -> List[str]:
    """Return every available action name."""
    return sorted(ACTIONS.keys())


def get_public_methods() -> Dict[str, Callable]:
    """JSON-RPC method table exposed to SONG."""
    return {
        "openshot.execute": execute,
        "openshot.list_actions": list_actions,
        "openshot.submit_job": submit_job,
        "openshot.get_job_status": get_job_status,
        "openshot.list_jobs": list_jobs,
        "openshot.cancel_job": cancel_job,
        "rpc.ping": lambda: {"pong": True, "server": "openshot-jsonrpc", "version": "1.0.0"},
    }


def submit_job(action: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Enqueue an arbitrary action on the worker thread and return a job id."""
    job_id = str(uuid.uuid4())
    payload = {"action": action, "params": params or {}}
    with _jobs_lock:
        _jobs[job_id] = {"status": "queued", "action": action, "result": None,
                         "error": None, "progress": None, "path": None}

    def worker():
        with _jobs_lock:
            if _jobs.get(job_id, {}).get("status") == "cancelled":
                return
            _jobs[job_id]["status"] = "running"
        try:
            result = execute(action, params or {})
            is_error = isinstance(result, dict) and (result.get("success") is False or result.get("error"))
            with _jobs_lock:
                _jobs[job_id]["status"] = "failed" if is_error else "completed"
                _jobs[job_id]["result"] = result
                _jobs[job_id]["error"] = result.get("error") if is_error else None
            _notify_completion(job_id, _jobs[job_id]["status"], result)
        except Exception as exc:
            with _jobs_lock:
                _jobs[job_id]["status"] = "failed"
                _jobs[job_id]["error"] = str(exc)
            _notify_completion(job_id, "failed", {"error": str(exc)})

    threading.Thread(target=worker, daemon=True, name="openshot-job").start()
    return {"job_id": job_id, "status": "queued", "action": action}
