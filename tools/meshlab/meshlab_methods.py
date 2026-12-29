# -*- coding: utf-8 -*-
"""
meshlab_methods.py — the action surface for the SONG MeshLab tool.

One unified entry point: ``execute(action, params)``. Every action is a thin,
well-named wrapper over a PyMeshLab filter, so the model never has to guess a
filter name or its parameter spelling.
"""

from __future__ import annotations

import queue
import threading
import uuid
from typing import Any, Callable, Dict, Optional

import meshlab_core
from meshlab_core import MeshLabState

STATE = MeshLabState()

# ── async job plumbing ──────────────────────────────────────────────────

_jobs: Dict[str, Dict[str, Any]] = {}
_jobs_lock = threading.Lock()
_job_queue: "queue.Queue" = queue.Queue()
_completion_callbacks = []


def register_completion_callback(cb: Callable) -> None:
    _completion_callbacks.append(cb)


def _notify(job_id: str, status: str, result: Any) -> None:
    for cb in list(_completion_callbacks):
        try:
            cb(job_id, status, result)
        except Exception:
            pass


def _worker() -> None:
    while True:
        item = _job_queue.get()
        if item is None:
            break
        job_id, action, params = item
        with _jobs_lock:
            if _jobs.get(job_id, {}).get("status") == "cancelled":
                _job_queue.task_done()
                continue
            _jobs[job_id]["status"] = "running"
        try:
            fn = ACTIONS.get(action)
            if fn is None:
                raise ValueError(f"Unknown action: {action}")
            result = fn(**(params or {}))
            status = "failed" if isinstance(result, dict) and result.get("error") else "completed"
        except Exception as exc:
            result = {"error": f"{type(exc).__name__}: {exc}"}
            status = "failed"
        with _jobs_lock:
            _jobs[job_id]["status"] = status
            _jobs[job_id]["result"] = result
        _bump_viewer()
        _notify(job_id, status, result)
        _job_queue.task_done()


threading.Thread(target=_worker, daemon=True).start()


# ── error helper ────────────────────────────────────────────────────────

def _err(message: str, **extra: Any) -> Dict[str, Any]:
    out = {"error": message}
    out.update(extra)
    return out


# ── actions: load / inspect / save ──────────────────────────────────────

def check_dependencies() -> Dict[str, Any]:
    """Report whether pymeshlab is importable."""
    return {
        "pymeshlab": bool(STATE.available()),
        "import_error": meshlab_core._IMPORT_ERROR,
        "save_formats": list(meshlab_core.SAVE_FORMATS),
        "load_formats": list(meshlab_core.LOAD_FORMATS),
        "ok": bool(STATE.available()),
    }


def load_mesh(path: str = "") -> Dict[str, Any]:
    """Load a mesh into the working MeshSet. Extracts embedded GLB textures."""
    if not path:
        return _err("load_mesh requires a path.")
    try:
        return STATE.load(path)
    except Exception as exc:
        return _err(f"Could not load mesh: {exc}")


def inspect() -> Dict[str, Any]:
    """Full inspection: bbox, counts, topology, texture state."""
    try:
        out = STATE.summary()
    except Exception as exc:
        return _err(str(exc))
    out["topology"] = STATE.topological()
    out["geometry"] = STATE.geometric()
    out["selection"] = {
        "selected_vertices": STATE.selection_count(),
        "note": "Selection conditions are evaluated in the bbox frame above.",
    }
    try:
        import meshlab_viewer
        out["viewer"] = meshlab_viewer.VIEW.stats()
    except Exception:
        pass
    return out


def save(path: str = "", format: Optional[str] = None) -> Dict[str, Any]:
    """Save the current mesh. Use format='obj' to keep the texture."""
    if not path:
        return _err("save requires a path.")
    try:
        return STATE.save(path, format)
    except Exception as exc:
        return _err(f"Could not save mesh: {exc}")


# ── actions: selection ──────────────────────────────────────────────────

def select_by_condition(condselect: str = "") -> Dict[str, Any]:
    """Select vertices matching a MeshLab coordinate condition.

    Examples:
      "(y < -0.05) && (z > 0.30)"    a region in the upper front
      "(x > 0.1) || (x < -0.1)"      left or right
      "(q < 0.05)"                    low quality
    Variables: x y z (coords), nx ny nz (normals), r g b, q (quality),
    v (vertex index), f (face index). See tooldocs for the full list.
    """
    if not condselect:
        return _err(
            "select_by_condition requires condselect, e.g. \"(y < -0.05) && (z > 0.30)\"."
        )
    try:
        STATE.call("compute_selection_by_condition_per_vertex", condselect=condselect)
        # Remember the expression: pymeshlab has no vertex-selection setter, so
        # the only way to rebuild a selection after a filter clears it is to
        # re-run this same condition.
        STATE.last_condition = condselect
        count = STATE.selection_count()
        total = int(STATE.ms.current_mesh().vertex_number())
        return {
            "condselect": condselect,
            "selected_vertices": count,
            "total_vertices": total,
            "percent": round(count / total * 100, 2) if total else 0.0,
            "hint": (
                "0 selected — check the condition against the bbox frame from "
                "inspect(). MeshLab is Y-up; Blender is Z-up."
            ) if count == 0 else None,
        }
    except Exception as exc:
        return _err(f"Could not select: {exc}")


def _geodesic_grow(distance: float, grow: bool) -> Dict[str, Any]:
    """Grow or shrink the VERTEX selection by a geodesic distance.

    MeshLab's apply_selection_dilatation/erosion act on the FACE selection and
    silently wipe the vertex selection, so they cannot be used here. Instead we
    compute the geodesic distance from the current selection and re-select by a
    distance threshold — this grows/shrinks the VERTEX selection properly.
    """
    before = STATE.selection_count()
    if before == 0:
        return _err("No vertices selected — run select_by_condition first.")

    if not grow:
        # Shrink = everything that is > distance away from the ORIGINAL selection,
        # with the original selection temporarily inverted to act as the seed.
        STATE.call("apply_selection_inverse", invverts=True, invfaces=False)

    STATE.call("compute_scalar_by_geodesic_distance_from_selection_per_vertex")

    if grow:
        # Keep everything within `distance` of the seed.
        STATE.call("compute_selection_by_scalar_per_vertex",
                   minq=0.0, maxq=float(distance), inclusive=True)
    else:
        # Keep everything FARTHER than `distance` (i.e. erode the seed).
        STATE.call("compute_selection_by_scalar_per_vertex",
                   minq=float(distance), maxq=1e9, inclusive=True)
        # Restore orientation: invert back so the selection means what it says.
        STATE.call("apply_selection_inverse", invverts=True, invfaces=False)

    return {
        "selected_vertices": STATE.selection_count(),
        "before": before,
        "distance": float(distance),
        "action": "grow" if grow else "shrink",
    }


def grow_selection(distance: float = 0.15) -> Dict[str, Any]:
    """Grow the vertex selection outward by a geodesic distance."""
    try:
        return _geodesic_grow(distance, True)
    except Exception as exc:
        return _err(f"Could not grow selection: {exc}")


def shrink_selection(distance: float = 0.15) -> Dict[str, Any]:
    """Shrink the vertex selection inward by a geodesic distance."""
    try:
        return _geodesic_grow(distance, False)
    except Exception as exc:
        return _err(f"Could not shrink selection: {exc}")


def invert_selection() -> Dict[str, Any]:
    """Invert the vertex selection."""
    try:
        STATE.call("apply_selection_inverse", invverts=True)
        return {"selected_vertices": STATE.selection_count()}
    except Exception as exc:
        return _err(str(exc))


def clear_selection() -> Dict[str, Any]:
    """Clear the vertex selection."""
    try:
        STATE.ms.set_selection_none()
        return {"selected_vertices": 0}
    except Exception as exc:
        return _err(str(exc))


def select_all() -> Dict[str, Any]:
    """Select every vertex."""
    try:
        STATE.ms.set_selection_all()
        return {"selected_vertices": STATE.selection_count()}
    except Exception as exc:
        return _err(str(exc))


def select_bad_geometry() -> Dict[str, Any]:
    """Select non-manifold vertices, non-manifold edges and self-intersections."""
    try:
        STATE.call("compute_selection_by_non_manifold_per_vertex")
        nm_verts = STATE.selection_count()
        STATE.call("compute_selection_by_non_manifold_edges_per_face")
        STATE.call("compute_selection_by_self_intersections_per_face")
        return {"non_manifold_vertices": nm_verts}
    except Exception as exc:
        return _err(str(exc))


# ── actions: repair / smoothing (selection-aware) ───────────────────────

def smooth_selection(steps: int = 5, method: str = "laplacian",
                     selected: bool = True) -> Dict[str, Any]:
    """Smooth the current selection only (nothing outside moves).

    method: "laplacian" (fast, shrinks), "taubin" (no shrink),
            "hc_laplacian" (no shrink, preserves volume).
    selected: True (default) smooths ONLY the selection. False smooths the
              whole mesh — be careful, it blurs detail everywhere.
    """
    method = (method or "laplacian").lower()
    before = STATE.selection_count()
    # GUARD: with an empty selection, MeshLab's `selected=True` smooths the
    # WHOLE mesh (verified: 532299 verts moved). Refuse instead of silently
    # destroying detail everywhere.
    if selected and before == 0:
        return _err(
            "Nothing selected — refusing to smooth. With an empty selection "
            "MeshLab smooths the ENTIRE mesh. Call select_by_condition first "
            "(check the bbox frame from inspect(): MeshLab is Y-up).",
            selected_vertices=0,
        )
    try:
        if method == "laplacian":
            STATE.call("apply_coord_laplacian_smoothing",
                       stepsmoothnum=int(steps), selected=bool(selected))
        elif method == "taubin":
            STATE.call("apply_coord_taubin_smoothing",
                       stepsmoothnum=int(steps), selected=bool(selected))
        elif method in ("hc_laplacian", "hc"):
            STATE.call("apply_coord_hc_laplacian_smoothing",
                       stepsmoothnum=int(steps), selected=bool(selected))
        else:
            return _err(
                f"Unknown method '{method}'. Use 'laplacian', 'taubin' or 'hc_laplacian'."
            )
        # MeshLab's smoothing filters CLEAR the vertex selection, so a second
        # call would run against an empty selection. Rebuild it from the stored
        # condition so the selection survives for repeated previews/commits.
        restored = STATE.restore_selection(None) if before else False
        return {
            "method": method,
            "steps": int(steps),
            "smooth_scope": "selection" if selected else "whole mesh",
            "selected_vertices": before,
            "selection_restored": bool(restored),
            "selected_after": STATE.selection_count(),
            "vertices_after": int(STATE.ms.current_mesh().vertex_number()),
        }
    except Exception as exc:
        return _err(f"Could not smooth: {exc}")


def preview_clear() -> Dict[str, Any]:
    """Throw away any preview and return to the committed mesh."""
    try:
        if STATE.ms is None:
            return _err("No mesh loaded.")
        had = STATE.has_preview()
        STATE.preview_discard()
        return {"preview": False, "had_preview": had,
                "vertices": int(STATE.ms.current_mesh().vertex_number())}
    except Exception as exc:
        return _err(f"Could not clear preview: {exc}")


def preview_commit() -> Dict[str, Any]:
    """Make the current preview permanent."""
    try:
        if STATE.ms is None:
            return _err("No mesh loaded.")
        if not STATE.has_preview():
            return _err("There is no preview to commit. "
                        "Run preview_smooth (or preview_filter) first.")
        STATE.preview_commit()
        return {"preview": False, "committed": True,
                "vertices": int(STATE.ms.current_mesh().vertex_number()),
                "faces": int(STATE.ms.current_mesh().face_number())}
    except Exception as exc:
        return _err(f"Could not commit preview: {exc}")


def preview_smooth(steps: int = 5, method: str = "taubin",
                   selected: bool = True) -> Dict[str, Any]:
    """PREVIEW a smoothing pass without committing it.

    Works on a duplicate of the committed mesh, so the user sees the result in
    the viewer (highlighted as a preview) while the real mesh is untouched.
    Follow with preview_commit() to keep it, or preview_clear() to discard.

    Calling it again re-runs from the COMMITTED mesh (not on top of the
    previous preview), so you can dial the strength up and down freely.
    """
    try:
        if STATE.ms is None:
            return _err("No mesh loaded.")
        # always start from the committed mesh so repeated calls are not cumulative
        if STATE.has_preview():
            STATE.preview_discard()
        before_verts = int(STATE.ms.current_mesh().vertex_number())
        STATE.preview_begin()
        result = smooth_selection(steps=steps, method=method, selected=selected)
        if isinstance(result, dict) and result.get("error"):
            STATE.preview_discard()
            return result
        STATE.preview_label = f"smooth {method} x{int(steps)}"
        return {
            "preview": True,
            "label": STATE.preview_label,
            "method": method,
            "steps": int(steps),
            "smooth_scope": "selection" if selected else "whole mesh",
            "selected_vertices": STATE.selection_count(),
            "vertices": int(STATE.ms.current_mesh().vertex_number()),
            "committed_vertices": before_verts,
            "next": "Call preview_commit to keep it, or preview_clear to discard.",
        }
    except Exception as exc:
        return _err(f"Could not preview smoothing: {exc}")


def preview_filter(filter_name: str = "", params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """PREVIEW any PyMeshLab filter without committing it.

    Duplicates the committed mesh, runs the filter on the copy, and leaves it
    as the preview for the viewer. Commit or clear as usual.
    """
    if not filter_name:
        return _err("preview_filter requires filter_name.")
    try:
        if STATE.ms is None:
            return _err("No mesh loaded.")
        if STATE.has_preview():
            STATE.preview_discard()
        STATE.preview_begin()
        STATE.call(filter_name, **(params or {}))
        STATE.preview_label = filter_name
        return {
            "preview": True,
            "label": filter_name,
            "vertices": int(STATE.ms.current_mesh().vertex_number()),
            "faces": int(STATE.ms.current_mesh().face_number()),
            "next": "Call preview_commit to keep it, or preview_clear to discard.",
        }
    except Exception as exc:
        try:
            STATE.preview_discard()
        except Exception:
            pass
        return _err(f"Preview of '{filter_name}' failed: {exc}",
                    hint="Call get_filter_params(filter_name) for the exact parameter names.")


def close_holes(max_hole_size: int = 30, selected: bool = False) -> Dict[str, Any]:
    """Fill holes up to max_hole_size edges. selected=True only fills in the selection."""
    try:
        STATE.call("meshing_close_holes",
                   maxholesize=int(max_hole_size), selected=bool(selected))
        return {"max_hole_size": int(max_hole_size), "selected": bool(selected),
                "faces": int(STATE.ms.current_mesh().face_number())}
    except Exception as exc:
        return _err(f"Could not close holes: {exc}")


def remove_spikes() -> Dict[str, Any]:
    """Remove folded/spike faces."""
    try:
        STATE.call("meshing_remove_folded_faces")
        return {"faces": int(STATE.ms.current_mesh().face_number())}
    except Exception as exc:
        return _err(str(exc))


def repair_non_manifold() -> Dict[str, Any]:
    """Repair non-manifold edges and vertices."""
    out: Dict[str, Any] = {}
    try:
        STATE.call("meshing_repair_non_manifold_edges")
        out["edges_repaired"] = True
    except Exception as exc:
        out["edges_error"] = str(exc)
    try:
        STATE.call("meshing_repair_non_manifold_vertices")
        out["vertices_repaired"] = True
    except Exception as exc:
        out["vertices_error"] = str(exc)
    return out


def merge_duplicate_vertices(threshold: float = 0.0001) -> Dict[str, Any]:
    """Weld vertices closer than threshold."""
    try:
        STATE.call("meshing_merge_close_vertices", threshold=meshlab_core.ml.PureValue(float(threshold)))
        return {"vertices": int(STATE.ms.current_mesh().vertex_number())}
    except Exception as exc:
        return _err(str(exc))


def remove_duplicate_faces() -> Dict[str, Any]:
    """Remove duplicate faces."""
    try:
        STATE.call("meshing_remove_duplicate_faces")
        return {"faces": int(STATE.ms.current_mesh().face_number())}
    except Exception as exc:
        return _err(str(exc))


def decimate(target_faces: int = 100000, selected: bool = False) -> Dict[str, Any]:
    """Quadric edge-collapse decimation. selected=True only decimates the selection."""
    try:
        STATE.call("meshing_decimation_quadric_edge_collapse",
                   targetfacenum=int(target_faces), selected=bool(selected))
        return {"target_faces": int(target_faces), "selected": bool(selected),
                "faces": int(STATE.ms.current_mesh().face_number())}
    except Exception as exc:
        return _err(f"Could not decimate: {exc}")


def remesh(cell_size: float = 0.01) -> Dict[str, Any]:
    """Isotropic explicit remeshing to a target cell size."""
    try:
        STATE.call("generate_resampled_uniform_mesh",
                   cellsize=meshlab_core.ml.PureValue(float(cell_size)))
        return {"cell_size": float(cell_size),
                "vertices": int(STATE.ms.current_mesh().vertex_number()),
                "faces": int(STATE.ms.current_mesh().face_number())}
    except Exception as exc:
        return _err(f"Could not remesh: {exc}")


def subdivide(iterations: int = 1, method: str = "midpoint") -> Dict[str, Any]:
    """Subdivide faces. method: midpoint, loop, catmull_clark."""
    method = (method or "midpoint").lower()
    try:
        fn = {
            "midpoint": "meshing_surface_subdivision_midpoint",
            "loop": "meshing_surface_subdivision_loop",
            "catmull_clark": "meshing_surface_subdivision_catmull_clark",
        }.get(method)
        if fn is None:
            return _err(f"Unknown method '{method}'. Use midpoint, loop or catmull_clark.")
        STATE.call(fn, iterations=int(iterations))
        return {"method": method, "faces": int(STATE.ms.current_mesh().face_number())}
    except Exception as exc:
        return _err(str(exc))


def smooth_whole_mesh(steps: int = 3, method: str = "taubin") -> Dict[str, Any]:
    """Smooth the ENTIRE mesh (not just a selection). Use with care."""
    return smooth_selection(steps=steps, method=method, selected=False)


# ── actions: misc ───────────────────────────────────────────────────────

def list_filters() -> Dict[str, Any]:
    """Every PyMeshLab filter name available in this build."""
    names = meshlab_core.filter_names()
    return {"total": len(names), "filters": names}


def get_filter_params(filter_name: str = "") -> Dict[str, Any]:
    """Default parameters for a PyMeshLab filter (use before calling apply_filter)."""
    if not filter_name:
        return _err("get_filter_params requires filter_name.")
    try:
        STATE.require()
        values = STATE.ms.filter_parameter_values(filter_name)
        return {"filter": filter_name,
                "parameters": {k: str(v) for k, v in values.items()}}
    except Exception as exc:
        return _err(f"Could not read filter params: {exc}")


def apply_filter(filter_name: str = "", params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Escape hatch: call any PyMeshLab filter by name with a params dict."""
    if not filter_name:
        return _err("apply_filter requires filter_name.")
    try:
        STATE.call(filter_name, **(params or {}))
        return {"filter": filter_name,
                "vertices": int(STATE.ms.current_mesh().vertex_number()),
                "faces": int(STATE.ms.current_mesh().face_number())}
    except Exception as exc:
        return _err(f"Filter '{filter_name}' failed: {exc}",
                    hint="Call get_filter_params(filter_name) for the exact parameter names.")


# ── async job wrapper ───────────────────────────────────────────────────

def submit_job(action: str = "", params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Queue a long-running action and return a job_id immediately."""
    if action not in ACTIONS:
        return _err(f"Unknown action: {action}", hint="Call list_actions.")
    job_id = str(uuid.uuid4())
    with _jobs_lock:
        _jobs[job_id] = {"status": "queued", "action": action, "result": None}
        position = _job_queue.qsize()
    _job_queue.put((job_id, action, params or {}))
    return {"job_id": job_id, "status": "queued", "position": position}


def get_job_status(job_id: str = "") -> Dict[str, Any]:
    """Status/result for a queued job."""
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id: {job_id}")
        return {"job_id": job_id, **job}


def list_jobs() -> Dict[str, Any]:
    """All jobs with their status."""
    with _jobs_lock:
        return {"total": len(_jobs),
                "jobs": [{"job_id": k, **v} for k, v in _jobs.items()]}


def cancel_job(job_id: str = "") -> Dict[str, Any]:
    """Cancel a queued (not yet running) job."""
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id: {job_id}")
        if job["status"] == "running":
            return _err("Job is already running and cannot be cancelled.")
        job["status"] = "cancelled"
        return {"job_id": job_id, "status": "cancelled"}


# ── dispatch ────────────────────────────────────────────────────────────

ACTIONS: Dict[str, Callable] = {
    "list_actions": None,  # filled in below (defined after ACTIONS)
    "check_dependencies": check_dependencies,
    "load_mesh": load_mesh,
    "inspect": inspect,
    "save": save,
    "select_by_condition": select_by_condition,
    "grow_selection": grow_selection,
    "shrink_selection": shrink_selection,
    "invert_selection": invert_selection,
    "clear_selection": clear_selection,
    "select_all": select_all,
    "select_bad_geometry": select_bad_geometry,
    "smooth_selection": smooth_selection,
    "preview_smooth": preview_smooth,
    "preview_filter": preview_filter,
    "preview_commit": preview_commit,
    "preview_clear": preview_clear,
    "smooth_whole_mesh": smooth_whole_mesh,
    "close_holes": close_holes,
    "remove_spikes": remove_spikes,
    "repair_non_manifold": repair_non_manifold,
    "merge_duplicate_vertices": merge_duplicate_vertices,
    "remove_duplicate_faces": remove_duplicate_faces,
    "decimate": decimate,
    "remesh": remesh,
    "subdivide": subdivide,
    "list_filters": list_filters,
    "get_filter_params": get_filter_params,
    "apply_filter": apply_filter,
    "submit_job": submit_job,
    "get_job_status": get_job_status,
    "list_jobs": list_jobs,
    "cancel_job": cancel_job,
}


def list_actions() -> list:
    """Every available action name."""
    return sorted(k for k, v in ACTIONS.items() if v is not None)


ACTIONS["list_actions"] = list_actions


def _bump_viewer() -> None:
    """Tell the live viewer the mesh changed so it re-fetches."""
    try:
        import meshlab_viewer
        meshlab_viewer.VIEW.bump()
    except Exception:
        pass


# Actions that mutate the mesh — the live viewer is told to re-fetch after any
# of these, so the user watches each step land.
_MUTATING = {
    "load_mesh", "select_by_condition", "grow_selection", "shrink_selection",
    "invert_selection", "clear_selection", "select_all", "select_bad_geometry",
    "smooth_selection", "smooth_whole_mesh", "close_holes", "remove_spikes",
    "repair_non_manifold", "merge_duplicate_vertices", "remove_duplicate_faces",
    "decimate", "remesh", "subdivide", "apply_filter",
    "preview_smooth", "preview_filter", "preview_commit", "preview_clear",
}


def execute(action: str = "", params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Unified entry point: dispatch an action with a params dict."""
    fn = ACTIONS.get(action)
    if fn is None:
        return _err(f"Unknown action: {action}",
                    hint=f"Available actions: {', '.join(list_actions())}")
    try:
        result = fn(**(params or {}))
    except TypeError as exc:
        return _err(f"Invalid parameters for '{action}': {exc}",
                    hint="Check the action's parameter names in the reference doc.")
    except Exception as exc:
        return _err(f"{type(exc).__name__}: {exc}")

    # Tell the live viewer to re-fetch, so the user sees every step.
    if action in _MUTATING and not (isinstance(result, dict) and result.get("error")):
        _bump_viewer()
    return result


def get_public_methods() -> Dict[str, Callable]:
    """JSON-RPC method table exposed to SONG."""
    return {
        "meshlab.execute": execute,
        "meshlab.list_actions": list_actions,
        "meshlab.submit_job": submit_job,
        "meshlab.get_job_status": get_job_status,
        "meshlab.list_jobs": list_jobs,
        "meshlab.cancel_job": cancel_job,
        "rpc.ping": lambda: {"pong": True, "server": "meshlab-jsonrpc", "version": "1.0.0"},
    }
