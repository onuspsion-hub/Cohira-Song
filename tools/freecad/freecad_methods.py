# -*- coding: utf-8 -*-
"""
freecad_methods.py — FreeCAD API wrappers for the SONG JSON-RPC bridge.

Every wrapper returns a structured dict:
    {"success": bool, "result": any, "error": str or None}

A single unified entry point `freecad.execute(action, params)` dispatches to
these wrappers, so SONG sees ONE tool instead of 40+ individual methods.

Verified against FreeCAD 1.1 (Linux) and the official FreeCAD wiki:
  * Sketcher geometry indices are 0-based; point positions are 1=start,
    2=end, 3=center; Angle constraints take degrees here (converted to radians).
  * PartDesign edge names (`Edge1`..`EdgeN`) are 1-based.
  * Pocket cuts opposite the sketch normal by default (`reversed` flips it).
  * `Part::Scale` uniform scaling uses `Uniform=True` + `UniformScale`.
"""

from __future__ import annotations

import math
import os
import queue
import threading
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import FreeCAD as App
import FreeCADGui as Gui

# ── Globals ──
_doc_counter = 0

# ═══════════════════════════════════════════════════════════════════════════════
#  ASYNC JOB QUEUE
# ═══════════════════════════════════════════════════════════════════════════════

_job_queue = queue.Queue()
_jobs = {}                       # job_id -> {"status", "action", "result", "error"}
_jobs_lock = threading.Lock()
_completion_callbacks = []       # list of callables(job_id, status, result)
_job_timer = None


def _register_completion_callback(cb):
    """Register a callback invoked on every job completion/failure."""
    _completion_callbacks.append(cb)


def _notify_completion(job_id, status, result):
    for cb in list(_completion_callbacks):
        try:
            cb(job_id, status, result)
        except Exception:
            pass


def start_job_timer():
    """Start the QTimer that drains async jobs on FreeCAD's Qt main thread.

    Only starts when a real Qt GUI event loop is running (FreeCAD GUI). In
    `freecadcmd` (no QCoreApplication event loop), QTimer cannot fire — jobs
    are executed inline by `submit_job` instead.
    """
    global _job_timer
    if _job_timer is not None:
        return _job_timer
    try:
        from freecad_http_server import import_qt_core, import_qt_widgets
        QtWidgets = import_qt_widgets()
        if QtWidgets is None or QtWidgets.QApplication.instance() is None:
            return None
        QtCore = import_qt_core()
        if QtCore is None:
            return None
        _job_timer = QtCore.QTimer()
        _job_timer.setInterval(100)
        _job_timer.timeout.connect(_drain_jobs)
        _job_timer.start()
    except Exception:
        _job_timer = None
    return _job_timer


def submit_job(action, params=None):
    """Enqueue an action to run asynchronously and return {job_id, status, position}.

    In GUI mode a QTimer drains the queue on FreeCAD's main thread. In headless
    `freecadcmd` (no Qt event loop) the job runs immediately so it never gets
    stuck in `queued` forever.
    """
    job_id = str(uuid.uuid4())
    with _jobs_lock:
        position = _job_queue.qsize()
        _jobs[job_id] = {"status": "queued", "action": action, "result": None, "error": None}

    timer = start_job_timer()
    if timer is None:
        # Headless fallback: execute inline and report completed/failed.
        with _jobs_lock:
            _jobs[job_id]["status"] = "running"
        try:
            result = execute(action, params or {})
        except Exception as exc:
            result = _err(f"{type(exc).__name__}: {exc}")
        is_err = isinstance(result, dict) and (result.get("success") is False or result.get("error"))
        status = "failed" if is_err else "completed"
        err_msg = result.get("error") if is_err and isinstance(result, dict) else None
        with _jobs_lock:
            _jobs[job_id]["status"] = status
            _jobs[job_id]["result"] = result
            _jobs[job_id]["error"] = err_msg
        _notify_completion(job_id, status, result)
        return {"job_id": job_id, "status": status, "position": 0}

    _job_queue.put((job_id, action, params or {}))
    return {"job_id": job_id, "status": "queued", "position": position}


def get_job_status(job_id):
    """Return {job_id, status, action, result, error} for an async job."""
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
        }


def list_jobs():
    """List all async jobs (queued/running/finished) with their status."""
    with _jobs_lock:
        return [
            {"job_id": jid, "status": j["status"], "action": j.get("action")}
            for jid, j in _jobs.items()
        ]


def cancel_job(job_id):
    """Cancel a queued (not yet running) async job."""
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'. Call list_jobs to see active jobs.")
        if job["status"] == "queued":
            job["status"] = "cancelled"
            return {"job_id": job_id, "status": "cancelled"}
        return _err(f"Job '{job_id}' is '{job['status']}' and cannot be cancelled.")


def _drain_jobs():
    """Qt main-thread timer callback: run one queued job per tick."""
    try:
        job_id, action, params = _job_queue.get_nowait()
    except queue.Empty:
        return

    with _jobs_lock:
        if _jobs.get(job_id, {}).get("status") == "cancelled":
            return
        _jobs[job_id]["status"] = "running"

    try:
        result = execute(action, params)
    except Exception as exc:
        result = _err(f"{type(exc).__name__}: {exc}")
    is_err = isinstance(result, dict) and (result.get("success") is False or result.get("error"))
    status = "failed" if is_err else "completed"
    err_msg = result.get("error") if is_err and isinstance(result, dict) else None
    with _jobs_lock:
        _jobs[job_id]["status"] = status
        _jobs[job_id]["result"] = result
        _jobs[job_id]["error"] = err_msg
    _notify_completion(job_id, status, result)


# ═══════════════════════════════════════════════════════════════════════════════
#  RESULT & VALIDATION HELPERS
# ═══════════════════════════════════════════════════════════════════════════════

def _ok(result: Any = None) -> dict:
    return {"success": True, "result": result, "error": None}


def _err(msg: str, **extra: Any) -> dict:
    out = {"success": False, "result": None, "error": msg}
    out.update(extra)
    return out


def _get_doc(doc_name: Optional[str] = None) -> Tuple[Any, Optional[dict]]:
    doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
    if doc is None:
        return None, _err("No active document — use create_document() or open_document() first")
    return doc, None


def _require_obj(doc, name: str) -> Tuple[Any, Optional[dict]]:
    obj = doc.getObject(name)
    if obj is None:
        return None, _err(f"Object '{name}' not found in document '{doc.Name}'. Call get_objects to see names.")
    return obj, None


def _is_bad_state(obj) -> bool:
    try:
        state = list(getattr(obj, "State", []) or [])
        if "Invalid" in state or "Error" in state:
            return True
    except Exception:
        pass
    shape = getattr(obj, "Shape", None)
    if shape is not None:
        try:
            if shape.isNull():
                return True
        except Exception:
            pass
    return False


def _recompute_verified(doc, obj=None, remove_on_fail: bool = True) -> Optional[dict]:
    """Recompute and verify `obj` produced a valid result.

    FreeCAD's `doc.recompute()` does not raise on failed features — it marks
    them `Invalid` and leaves a null Shape. Without this check, broken pads,
    pockets, fillets, and booleans return `success: True`.
    """
    doc.recompute()
    if obj is None:
        return None
    bad = _is_bad_state(obj)
    shape = getattr(obj, "Shape", None)
    is_sketch = obj.TypeId == "Sketcher::SketchObject"
    if is_sketch:
        # A brand-new sketch has no geometry yet (null Shape) — only fail on
        # explicit Invalid/Error State flags, not a null Shape.
        try:
            state = list(getattr(obj, "State", []) or [])
            bad = ("Invalid" in state or "Error" in state)
        except Exception:
            bad = False
    elif not bad and shape is not None:
        try:
            if not shape.isValid():
                bad = True
        except Exception:
            pass
    if bad:
        state = list(getattr(obj, "State", []) or [])
        label = obj.Label
        name = obj.Name
        if remove_on_fail:
            try:
                # Remember which Body owns this feature and what its previous
                # solid feature was, so removing the failed feature also rolls
                # Body.Tip back (otherwise Body.Shape becomes null!).
                owner_body = None
                prev_tip = None
                for parent in getattr(obj, "InList", []) or []:
                    if parent.TypeId == "PartDesign::Body":
                        owner_body = parent
                        break
                if owner_body is not None:
                    prev_tip = getattr(owner_body, "Tip", None)
                    if prev_tip is obj:
                        prev_tip = getattr(obj, "BaseFeature", None)
                doc.removeObject(name)
                if owner_body is not None and prev_tip is not None:
                    try:
                        owner_body.Tip = prev_tip
                    except Exception:
                        pass
                doc.recompute()
            except Exception:
                pass
        return _err(
            f"Feature '{label}' ({name}) failed to compute (State={state}). "
            f"Removed the failed feature so the model tree stays clean.",
            hint="Check dimensions, edge numbers, sketch closure, and sketch plane position.",
        )
    return None


def _is_exportable_solid(obj) -> bool:
    """True if `obj` is a top-level solid worth exporting (not a sketch/origin/operand).

    For PartDesign, a `Body` is the exportable unit (its Shape is the current
    Tip's shape) — inner features of a Body are skipped.
    """
    if obj.TypeId == "PartDesign::Body":
        return bool(obj.Shape is not None and not obj.Shape.isNull() and len(obj.Shape.Solids) > 0)
    if obj.TypeId.startswith("Sketcher::") or obj.TypeId.startswith("App::Origin") or obj.TypeId in (
        "App::Line", "App::Plane", "App::Point"
    ):
        return False
    if not hasattr(obj, "Shape") or obj.Shape is None:
        return False
    try:
        if obj.Shape.isNull() or len(obj.Shape.Solids) == 0:
            return False
    except Exception:
        return False
    if getattr(obj, "Visibility", True) is False:
        return False
    for parent in getattr(obj, "InList", []) or []:
        if parent.TypeId in (
            "Part::Cut", "Part::MultiFuse", "Part::Common", "Part::Scale",
            "PartDesign::Pad", "PartDesign::Pocket", "PartDesign::Fillet",
            "PartDesign::Chamfer", "PartDesign::Body",
        ):
            return False
    return True


# ═══════════════════════════════════════════════════════════════════════════════
#  DOCUMENT MANAGEMENT
# ═══════════════════════════════════════════════════════════════════════════════

def create_document(name: Optional[str] = None) -> dict:
    """Create a new FreeCAD document and make it active."""
    global _doc_counter
    try:
        if name is None:
            _doc_counter += 1
            name = f"Untitled{_doc_counter}"
        doc = App.newDocument(name)
        App.setActiveDocument(doc.Name)
        return _ok({"name": doc.Name, "label": doc.Label})
    except Exception as e:
        return _err(str(e))


def open_document(path: str) -> dict:
    """Open a `.FCStd` document from disk and make it active."""
    try:
        p = Path(path).expanduser().resolve()
        if not p.is_file():
            return _err(f"Document file not found: {path}")
        doc = App.openDocument(str(p))
        App.setActiveDocument(doc.Name)
        return _ok({"name": doc.Name, "label": doc.Label, "path": doc.FileName,
                    "objects": [o.Name for o in doc.Objects]})
    except Exception as e:
        return _err(str(e))


def save_document(path: Optional[str] = None, doc_name: Optional[str] = None) -> dict:
    """Save a document to `path` (or its current `.FCStd` path)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    try:
        target = str(Path(path).expanduser().resolve()) if path else (doc.FileName or "")
        if not target:
            return _err("Document has never been saved — pass path to save_document.")
        Path(target).parent.mkdir(parents=True, exist_ok=True)
        doc.saveAs(target)
        return _ok({"path": doc.FileName, "name": doc.Name})
    except Exception as e:
        return _err(str(e))


def close_document(name: Optional[str] = None) -> dict:
    """Close a document (by name, or the active document) without saving."""
    try:
        doc = App.getDocument(name) if name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        dname = doc.Name
        App.closeDocument(dname)
        return _ok({"closed": dname})
    except Exception as e:
        return _err(str(e))


def list_documents() -> dict:
    """List all open documents."""
    try:
        docs = [{"name": d.Name, "label": d.Label, "path": d.FileName or None}
                for d in App.listDocuments().values()]
        active = App.ActiveDocument.Name if App.ActiveDocument else None
        return _ok({"active": active, "documents": docs})
    except Exception as e:
        return _err(str(e))


def get_document(name: Optional[str] = None) -> dict:
    """Get a document by name, or the active document if name is None."""
    doc, err = _get_doc(name)
    if err:
        return err
    try:
        return _ok({"name": doc.Name, "label": doc.Label, "path": doc.FileName or None,
                    "objects": [o.Name for o in doc.Objects]})
    except Exception as e:
        return _err(str(e))


def get_objects(doc_name: Optional[str] = None) -> dict:
    """List all objects in a document (with position, state, and volume)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    try:
        objs = []
        for o in doc.Objects:
            entry = {
                "name": o.Name,
                "label": o.Label,
                "type": o.TypeId,
                "visibility": bool(getattr(o, "Visibility", True)),
                "state": list(getattr(o, "State", []) or []),
            }
            if hasattr(o, "Placement"):
                try:
                    b = o.Placement.Base
                    entry["position"] = [round(b.x, 4), round(b.y, 4), round(b.z, 4)]
                except Exception:
                    pass
            shape = getattr(o, "Shape", None)
            if shape is not None and not shape.isNull():
                try:
                    entry["volume"] = round(shape.Volume, 4)
                    bb = shape.BoundBox
                    entry["bbox_dimensions"] = [round(bb.XLength, 4), round(bb.YLength, 4), round(bb.ZLength, 4)]
                except Exception:
                    pass
            objs.append(entry)
        return _ok(objs)
    except Exception as e:
        return _err(str(e))


def select_object(name: str, doc_name: Optional[str] = None) -> dict:
    """Select an object by name."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    if not App.GuiUp:
        return _err("select_object requires the FreeCAD GUI")
    try:
        Gui.Selection.clearSelection()
        Gui.Selection.addSelection(obj)
        return _ok({"name": obj.Name, "label": obj.Label})
    except Exception as e:
        return _err(str(e))


def delete_object(name: str, doc_name: Optional[str] = None) -> dict:
    """Delete an object by name."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    try:
        doc.removeObject(name)
        doc.recompute()
        return _ok({"deleted": name})
    except Exception as e:
        return _err(str(e))


def rename_object(old_name: str, new_name: str, doc_name: Optional[str] = None) -> dict:
    """Rename an object's Label (its display name)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, old_name)
    if err:
        return err
    try:
        obj.Label = new_name
        return _ok({"name": obj.Name, "label": obj.Label})
    except Exception as e:
        return _err(str(e))


def recompute(doc_name: Optional[str] = None) -> dict:
    """Recompute the document and report any objects in an error/invalid state."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    try:
        doc.recompute()
        invalid = [o.Name for o in doc.Objects if _is_bad_state(o)]
        if invalid:
            return _err(f"Recompute finished with invalid objects: {', '.join(invalid)}",
                        invalid_objects=invalid)
        return _ok({"recomputed": True, "invalid_objects": []})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  PART PRIMITIVES (Part workbench)
# ═══════════════════════════════════════════════════════════════════════════════

def add_box(name: str, length: float, width: float, height: float,
            x: float = 0, y: float = 0, z: float = 0,
            doc_name: Optional[str] = None) -> dict:
    """Create a box primitive (length=X, width=Y, height=Z, in mm)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if min(length, width, height) <= 0:
        return _err("Box length, width, and height must all be > 0")
    try:
        box = doc.addObject("Part::Box", name)
        box.Length = length
        box.Width = width
        box.Height = height
        box.Placement.Base = App.Vector(x, y, z)
        verr = _recompute_verified(doc, box)
        if verr:
            return verr
        return _ok({"name": box.Name, "label": box.Label, "type": "Part::Box",
                    "volume": round(box.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def add_cylinder(name: str, radius: float, height: float,
                 x: float = 0, y: float = 0, z: float = 0,
                 angle: float = 360, doc_name: Optional[str] = None) -> dict:
    """Create a cylinder primitive along +Z."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if radius <= 0 or height <= 0:
        return _err("Cylinder radius and height must be > 0")
    try:
        cyl = doc.addObject("Part::Cylinder", name)
        cyl.Radius = radius
        cyl.Height = height
        cyl.Angle = angle
        cyl.Placement.Base = App.Vector(x, y, z)
        verr = _recompute_verified(doc, cyl)
        if verr:
            return verr
        return _ok({"name": cyl.Name, "label": cyl.Label, "type": "Part::Cylinder",
                    "volume": round(cyl.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def add_sphere(name: str, radius: float,
               x: float = 0, y: float = 0, z: float = 0,
               doc_name: Optional[str] = None) -> dict:
    """Create a sphere primitive."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if radius <= 0:
        return _err("Sphere radius must be > 0")
    try:
        sph = doc.addObject("Part::Sphere", name)
        sph.Radius = radius
        sph.Placement.Base = App.Vector(x, y, z)
        verr = _recompute_verified(doc, sph)
        if verr:
            return verr
        return _ok({"name": sph.Name, "label": sph.Label, "type": "Part::Sphere",
                    "volume": round(sph.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def add_cone(name: str, radius1: float, radius2: float, height: float,
             x: float = 0, y: float = 0, z: float = 0,
             doc_name: Optional[str] = None) -> dict:
    """Create a cone primitive (radius1 at base, radius2 at top)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if radius1 < 0 or radius2 < 0 or height <= 0 or (radius1 == 0 and radius2 == 0):
        return _err("Cone requires height > 0 and at least one positive radius")
    try:
        cone = doc.addObject("Part::Cone", name)
        cone.Radius1 = radius1
        cone.Radius2 = radius2
        cone.Height = height
        cone.Placement.Base = App.Vector(x, y, z)
        verr = _recompute_verified(doc, cone)
        if verr:
            return verr
        return _ok({"name": cone.Name, "label": cone.Label, "type": "Part::Cone",
                    "volume": round(cone.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def add_torus(name: str, radius1: float, radius2: float,
              x: float = 0, y: float = 0, z: float = 0,
              doc_name: Optional[str] = None) -> dict:
    """Create a torus primitive (radius1 = major radius, radius2 = tube radius)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if radius1 <= 0 or radius2 <= 0:
        return _err("Torus radii must be > 0")
    try:
        torus = doc.addObject("Part::Torus", name)
        torus.Radius1 = radius1
        torus.Radius2 = radius2
        torus.Placement.Base = App.Vector(x, y, z)
        verr = _recompute_verified(doc, torus)
        if verr:
            return verr
        return _ok({"name": torus.Name, "label": torus.Label, "type": "Part::Torus",
                    "volume": round(torus.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def _gear_profile_path() -> str:
    for cand in (
        "/usr/share/freecad-daily/Mod/PartDesign",
        "/usr/share/freecad/Mod/PartDesign",
        "/usr/lib/freecad/Mod/PartDesign",
        "/usr/lib/freecad-daily/Mod/PartDesign",
    ):
        if os.path.isdir(cand) and cand not in __import__("sys").path:
            __import__("sys").path.append(cand)
    return ""


def add_gear(name: str, module: float, teeth: int, thickness: float,
             bore_radius: float = 0.0, pressure_angle: float = 20.0,
             x: float = 0, y: float = 0, z: float = 0, rotation: float = 0,
             doc_name: Optional[str] = None) -> dict:
    """Create an involute spur gear using FreeCAD's native PartDesign::InvoluteGear.

    - `module` (mm): gear module (pitch diameter = module * teeth).
    - `teeth`: number of teeth (>= 6).
    - `thickness`: face width along Z (mm).
    - `bore_radius`: center bore radius in mm (0 = solid).
    - `pressure_angle`: pressure angle in degrees (default 20).
    - `rotation`: initial rotation around Z in degrees.

    Meshing two gears of module m and teeth z1, z2:
      center_distance = m * (z1 + z2) / 2
      phase_offset_deg = 180 / z2  (half a tooth pitch on the driven gear when
      pinion tooth 0 is on +X pointing straight at the driven gear)
      rotation relation: driven_angle = phase_offset - driver_angle * (z1 / z2)
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if module <= 0 or int(teeth) < 6 or thickness <= 0:
        return _err("module > 0, teeth >= 6, and thickness > 0 are required")
    try:
        _gear_profile_path()
        import InvoluteGearFeature
        import Part

        prof = InvoluteGearFeature.makeInvoluteGear(f"{name}_Profile")
        prof.Modules = float(module)
        prof.NumberOfTeeth = int(teeth)
        prof.PressureAngle = float(pressure_angle)
        prof.HighPrecision = True
        prof.Visibility = False

        ext = doc.addObject("Part::Extrusion", name)
        ext.Base = prof
        ext.Dir = App.Vector(0, 0, float(thickness))
        ext.Solid = True
        doc.recompute()

        shape = ext.Shape.copy()
        if bore_radius and float(bore_radius) > 0:
            hole = Part.makeCylinder(float(bore_radius), float(thickness) + 2.0,
                                     App.Vector(0, 0, -1))
            shape = shape.cut(hole)
        ext.Shape = shape
        # Bake shape into a clean Part::Feature so Placement rotates around gear center
        final_obj = doc.addObject("Part::Feature", f"{name}_Gear")
        final_obj.Shape = shape
        final_obj.Placement.Base = App.Vector(float(x), float(y), float(z))
        if rotation:
            final_obj.Placement.Rotation = App.Rotation(App.Vector(0, 0, 1), float(rotation))
        doc.removeObject(ext.Name)
        doc.removeObject(prof.Name)
        doc.recompute()

        verr = _recompute_verified(doc, final_obj)
        if verr:
            return verr
        pitch_d = float(module) * int(teeth)
        return _ok({
            "name": final_obj.Name, "label": final_obj.Label, "type": "Part::Feature",
            "module": module, "teeth": int(teeth), "pitch_diameter": pitch_d,
            "outer_diameter": pitch_d + 2 * float(module),
            "thickness": thickness, "volume": round(final_obj.Shape.Volume, 4),
        })
    except Exception as e:
        return _err(str(e))


def set_rotation(name: str, axis: str = "z", angle: float = 0,
                 doc_name: Optional[str] = None) -> dict:
    """Set an object's absolute rotation around X, Y, or Z (in degrees)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    try:
        axis_map = {"x": App.Vector(1, 0, 0), "y": App.Vector(0, 1, 0), "z": App.Vector(0, 0, 1)}
        ax = axis_map.get(axis.lower(), App.Vector(0, 0, 1))
        placement = App.Placement(obj.Placement)
        placement.Rotation = App.Rotation(ax, float(angle))
        obj.Placement = placement
        doc.recompute()
        return _ok({"name": obj.Name, "axis": axis, "angle": angle})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  BOOLEAN OPERATIONS (Part workbench)
# ═══════════════════════════════════════════════════════════════════════════════

def boolean_union(name: str, objects: List[str], doc_name: Optional[str] = None) -> dict:
    """Boolean union (fuse) of multiple objects."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if not objects or len(objects) < 2:
        return _err("Need at least 2 objects for union")
    objs = []
    for n in objects:
        o, oerr = _require_obj(doc, n)
        if oerr:
            return oerr
        objs.append(o)
    try:
        fuse = doc.addObject("Part::MultiFuse", name)
        fuse.Shapes = objs
        verr = _recompute_verified(doc, fuse)
        if verr:
            return verr
        return _ok({"name": fuse.Name, "label": fuse.Label, "type": "Part::MultiFuse",
                    "volume": round(fuse.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def boolean_difference(name: str, base: str, tool: str, doc_name: Optional[str] = None) -> dict:
    """Boolean difference (cut) — subtract `tool` from `base`."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    bobj, berr = _require_obj(doc, base)
    if berr:
        return berr
    tobj, terr = _require_obj(doc, tool)
    if terr:
        return terr
    try:
        cut = doc.addObject("Part::Cut", name)
        cut.Base = bobj
        cut.Tool = tobj
        verr = _recompute_verified(doc, cut)
        if verr:
            return verr
        return _ok({"name": cut.Name, "label": cut.Label, "type": "Part::Cut",
                    "volume": round(cut.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def boolean_intersection(name: str, base: str, tool: str, doc_name: Optional[str] = None) -> dict:
    """Boolean intersection of two objects."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    bobj, berr = _require_obj(doc, base)
    if berr:
        return berr
    tobj, terr = _require_obj(doc, tool)
    if terr:
        return terr
    try:
        common = doc.addObject("Part::Common", name)
        common.Base = bobj
        common.Tool = tobj
        verr = _recompute_verified(doc, common)
        if verr:
            return verr
        return _ok({"name": common.Name, "label": common.Label, "type": "Part::Common",
                    "volume": round(common.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  TRANSFORMATIONS
# ═══════════════════════════════════════════════════════════════════════════════

def translate_object(name: str, x: float = 0, y: float = 0, z: float = 0,
                     doc_name: Optional[str] = None) -> dict:
    """Translate (move) an object to an absolute position (x, y, z)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    try:
        placement = App.Placement(obj.Placement)
        placement.Base = App.Vector(x, y, z)
        obj.Placement = placement
        doc.recompute()
        return _ok({"name": obj.Name, "new_position": [x, y, z]})
    except Exception as e:
        return _err(str(e))


def rotate_object(name: str, axis: str = "z", angle: float = 0,
                  doc_name: Optional[str] = None) -> dict:
    """Rotate an object around axis ('x', 'y', or 'z') by `angle` degrees (additive)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    try:
        axis_map = {"x": App.Vector(1, 0, 0), "y": App.Vector(0, 1, 0), "z": App.Vector(0, 0, 1)}
        ax = axis_map.get(axis.lower(), App.Vector(0, 0, 1))
        rotation = App.Rotation(ax, angle)
        placement = App.Placement(obj.Placement)
        placement.Rotation = rotation.multiply(placement.Rotation)
        obj.Placement = placement
        doc.recompute()
        return _ok({"name": obj.Name, "axis": axis, "angle": angle})
    except Exception as e:
        return _err(str(e))


def scale_object(name: str, factor: float,
                 doc_name: Optional[str] = None) -> dict:
    """Scale an object uniformly by `factor` (creates a `Part::Scale` feature)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    if factor <= 0:
        return _err("Scale factor must be > 0")
    try:
        scale = doc.addObject("Part::Scale", f"{name}_scale")
        scale.Base = obj
        scale.Uniform = True
        scale.UniformScale = float(factor)
        verr = _recompute_verified(doc, scale)
        if verr:
            return verr
        return _ok({"name": scale.Name, "factor": factor,
                    "volume": round(scale.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  SKETCHER (2D sketches)
# ═══════════════════════════════════════════════════════════════════════════════

def _origin_plane(body, plane: str):
    role = {"XY": "XY_Plane", "XZ": "XZ_Plane", "YZ": "YZ_Plane"}[plane.upper()]
    for o in body.Origin.OriginFeatures:
        if getattr(o, "Role", None) == role:
            return o
    return None


def new_sketch(name: str, plane: str = "XY", body_name: Optional[str] = None,
               offset: float = 0.0, doc_name: Optional[str] = None) -> dict:
    """Create a 2D sketch on XY, XZ, or YZ.

    Pass `body_name` to attach the sketch to that PartDesign Body's origin
    plane (recommended for PartDesign Pad/Pocket). `offset` (mm) moves the
    sketch along the plane normal — e.g. `plane="XY", offset=10` puts the
    sketch on top of a 10mm-tall pad so a Pocket cuts downward into it.
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    plane_u = str(plane or "XY").upper()
    if plane_u not in ("XY", "XZ", "YZ"):
        return _err(f"Unknown plane {plane!r} — use 'XY', 'XZ', or 'YZ'")
    try:
        body = None
        if body_name:
            body, berr = _require_obj(doc, body_name)
            if berr:
                return berr
            if body.TypeId != "PartDesign::Body":
                return _err(f"Object '{body_name}' is not a PartDesign::Body")

        if body is not None:
            sketch = body.newObject("Sketcher::SketchObject", name)
            plane_obj = _origin_plane(body, plane_u)
            if plane_obj is not None:
                if hasattr(sketch, "AttachmentSupport"):
                    sketch.AttachmentSupport = [(plane_obj, "")]
                else:
                    sketch.Support = [(plane_obj, "")]
                sketch.MapMode = "FlatFace"
                if offset:
                    sketch.AttachmentOffset = App.Placement(
                        App.Vector(0, 0, float(offset)), App.Rotation())
        else:
            sketch = doc.addObject("Sketcher::SketchObject", name)
            if plane_u == "XZ":
                sketch.Placement.Rotation = App.Rotation(App.Vector(1, 0, 0), 90)
            elif plane_u == "YZ":
                sketch.Placement.Rotation = App.Rotation(App.Vector(0, 1, 0), 90)
            if offset:
                normal = sketch.Placement.Rotation.multVec(App.Vector(0, 0, 1))
                sketch.Placement.Base = normal * float(offset)

        verr = _recompute_verified(doc, sketch)
        if verr:
            return verr
        normal = sketch.Placement.Rotation.multVec(App.Vector(0, 0, 1))
        return _ok({
            "name": sketch.Name, "label": sketch.Label, "plane": plane_u,
            "body": body.Name if body else None,
            "normal": [round(normal.x, 4), round(normal.y, 4), round(normal.z, 4)],
            "position": [round(sketch.Placement.Base.x, 4), round(sketch.Placement.Base.y, 4),
                         round(sketch.Placement.Base.z, 4)],
        })
    except Exception as e:
        return _err(str(e))


def _require_sketch(doc, sketch_name: str) -> Tuple[Any, Optional[dict]]:
    sk, err = _require_obj(doc, sketch_name)
    if err:
        return None, err
    if sk.TypeId != "Sketcher::SketchObject":
        return None, _err(f"Object '{sketch_name}' is not a Sketcher::SketchObject (type {sk.TypeId})")
    return sk, None


def add_line(sketch_name: str, x1: float, y1: float, x2: float, y2: float,
             doc_name: Optional[str] = None) -> dict:
    """Add a line segment to a sketch (0-based geometry index returned)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    sketch, serr = _require_sketch(doc, sketch_name)
    if serr:
        return serr
    try:
        import Part
        idx = sketch.addGeometry(
            Part.LineSegment(App.Vector(x1, y1, 0), App.Vector(x2, y2, 0)), False)
        doc.recompute()
        return _ok({"sketch": sketch.Name, "geometry_index": idx})
    except Exception as e:
        return _err(str(e))


def add_circle(sketch_name: str, cx: float, cy: float, radius: float,
               doc_name: Optional[str] = None) -> dict:
    """Add a circle to a sketch (0-based geometry index returned)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    sketch, serr = _require_sketch(doc, sketch_name)
    if serr:
        return serr
    if radius <= 0:
        return _err("Circle radius must be > 0")
    try:
        import Part
        idx = sketch.addGeometry(
            Part.Circle(App.Vector(cx, cy, 0), App.Vector(0, 0, 1), radius), False)
        doc.recompute()
        return _ok({"sketch": sketch.Name, "geometry_index": idx})
    except Exception as e:
        return _err(str(e))


def add_rectangle(sketch_name: str, x: float, y: float, width: float, height: float,
                  constrain: bool = True, doc_name: Optional[str] = None) -> dict:
    """Add a closed rectangle to a sketch.

    With `constrain=True` (default), adds Coincident constraints joining the
    4 corners plus Horizontal/Vertical constraints so the sketch forms a
    closed wire ready for Pad/Pocket.
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    sketch, serr = _require_sketch(doc, sketch_name)
    if serr:
        return serr
    if width <= 0 or height <= 0:
        return _err("Rectangle width and height must be > 0")
    try:
        import Part
        import Sketcher
        corners = [
            App.Vector(x, y, 0),
            App.Vector(x + width, y, 0),
            App.Vector(x + width, y + height, 0),
            App.Vector(x, y + height, 0),
        ]
        indices = []
        for i in range(4):
            seg = Part.LineSegment(corners[i], corners[(i + 1) % 4])
            indices.append(sketch.addGeometry(seg, False))
        if constrain:
            i0, i1, i2, i3 = indices
            sketch.addConstraint([
                Sketcher.Constraint("Coincident", i0, 2, i1, 1),
                Sketcher.Constraint("Coincident", i1, 2, i2, 1),
                Sketcher.Constraint("Coincident", i2, 2, i3, 1),
                Sketcher.Constraint("Coincident", i3, 2, i0, 1),
                Sketcher.Constraint("Horizontal", i0),
                Sketcher.Constraint("Horizontal", i2),
                Sketcher.Constraint("Vertical", i1),
                Sketcher.Constraint("Vertical", i3),
            ])
        doc.recompute()
        closed = bool(sketch.Shape.Wires and sketch.Shape.Wires[0].isClosed())
        return _ok({"sketch": sketch.Name, "start_index": indices[0],
                    "geometry_indices": indices, "closed": closed})
    except Exception as e:
        return _err(str(e))


_VALUE_CONSTRAINTS = ("Distance", "Radius", "Diameter", "Angle")


# Minimum/maximum geometry-index counts per constraint type (before value).
# Pre-validated so a bad arg count returns a clean Python error instead of
# throwing a C++ Py::TypeError that aborts FreeCAD.
_CONSTRAINT_ARITY = {
    "Coincident": (2, 4),
    "Horizontal": (1, 1),
    "Vertical": (1, 1),
    "Parallel": (2, 2),
    "Perpendicular": (2, 4),
    "Tangent": (2, 4),
    "Equal": (2, 2),
    "Symmetric": (4, 5),
    "Block": (1, 1),
    "Distance": (1, 4),
    "Radius": (1, 1),
    "Diameter": (1, 1),
    "Angle": (1, 5),
}


def add_constraint(sketch_name: str, constraint_type: str, *args: Any,
                   indices: Any = None, value: Optional[float] = None,
                   doc_name: Optional[str] = None) -> dict:
    """Add a geometric or dimensional constraint to a sketch.

    Call forms supported:
      add_constraint("Sk", "Coincident", indices=[0, 2, 1, 1])
      add_constraint("Sk", "Distance", indices=[0], value=30)
      add_constraint("Sk", "Angle", indices=[0, 1], value=90)   # degrees!
      add_constraint("Sk", "Coincident", 0, 2, 1, 1)            # positional

    Geometry indices are 0-based; point positions are 1=start, 2=end, 3=center.
    Angle values are given in DEGREES (converted to radians internally).
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    sketch, serr = _require_sketch(doc, sketch_name)
    if serr:
        return serr

    combined: List[Any] = list(args)
    if indices is not None:
        if isinstance(indices, (list, tuple)):
            combined = list(indices) + combined
        else:
            combined = [indices] + combined

    # Trailing positional value for dimensional constraints (e.g. Angle, 0, 1, 90)
    if constraint_type in _VALUE_CONSTRAINTS and value is None and len(combined) >= 2:
        lo, hi = _CONSTRAINT_ARITY.get(constraint_type, (1, 4))
        if len(combined) > lo:
            value = combined.pop()

    if constraint_type in _CONSTRAINT_ARITY:
        lo, hi = _CONSTRAINT_ARITY[constraint_type]
        if not (lo <= len(combined) <= hi):
            return _err(
                f"Constraint '{constraint_type}' expects {lo}" +
                (f"..{hi}" if hi != lo else "") +
                f" geometry index/point arguments, got {len(combined)} ({combined})."
            )

    try:
        import Sketcher
        idxs = [int(i) for i in combined]
        if constraint_type in _VALUE_CONSTRAINTS:
            if value is None:
                return _err(f"Constraint '{constraint_type}' requires a value "
                            f"(pass value=... or a trailing positional value)")
            if constraint_type == "Angle":
                c = Sketcher.Constraint(constraint_type, *idxs, App.Units.Quantity(f"{float(value)} deg"))
            else:
                c = Sketcher.Constraint(constraint_type, *idxs, float(value))
        else:
            c = Sketcher.Constraint(constraint_type, *idxs)

        idx = sketch.addConstraint(c)
        doc.recompute()
        return _ok({"sketch": sketch.Name, "constraint_index": idx, "type": constraint_type})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  PART DESIGN FEATURES
# ═══════════════════════════════════════════════════════════════════════════════

def add_body(name: str, doc_name: Optional[str] = None) -> dict:
    """Create a PartDesign Body."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    try:
        body = doc.addObject("PartDesign::Body", name)
        doc.recompute()
        return _ok({"name": body.Name, "label": body.Label, "type": "PartDesign::Body"})
    except Exception as e:
        return _err(str(e))


def _resolve_body(doc, obj, body_name: Optional[str] = None) -> Tuple[Any, Optional[dict]]:
    if body_name:
        body, err = _require_obj(doc, body_name)
        if err:
            return None, err
        if body.TypeId != "PartDesign::Body":
            return None, _err(f"Object '{body_name}' is not a PartDesign::Body")
        return body, None
    for parent in getattr(obj, "InList", []) or []:
        if parent.TypeId == "PartDesign::Body":
            return parent, None
    bodies = [o for o in doc.Objects if o.TypeId == "PartDesign::Body"]
    if len(bodies) == 1:
        return bodies[0], None
    if not bodies:
        return None, _err("No PartDesign Body found — create one with add_body() or pass body_name")
    return None, _err("Multiple PartDesign Bodies exist — pass body_name to specify which one")


def pad_feature(name: str, sketch_name: str, length: float,
                body_name: Optional[str] = None, reversed: bool = False,
                midplane: bool = False, doc_name: Optional[str] = None) -> dict:
    """Create a PartDesign Pad (extrude a sketch by `length` mm)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    sketch, serr = _require_sketch(doc, sketch_name)
    if serr:
        return serr
    body, berr = _resolve_body(doc, sketch, body_name)
    if berr:
        return berr
    try:
        if sketch not in body.Group:
            body.addObject(sketch)
        pad = body.newObject("PartDesign::Pad", name)
        pad.Profile = sketch
        pad.Length = float(length)
        pad.Reversed = bool(reversed)
        pad.Midplane = bool(midplane)
        verr = _recompute_verified(doc, pad)
        if verr:
            return verr
        return _ok({"name": pad.Name, "label": pad.Label, "length": length,
                    "volume": round(pad.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def pocket_feature(name: str, sketch_name: str, length: float = 5.0,
                   body_name: Optional[str] = None, reversed: bool = False,
                   pocket_type: str = "Length", doc_name: Optional[str] = None) -> dict:
    """Create a PartDesign Pocket (cut extrude).

    By default a Pocket cuts in the OPPOSITE direction of the sketch normal
    (so a sketch on XY at offset=10 cuts downward into a pad below it).
    Pass `reversed=True` to cut along the sketch normal, or
    `pocket_type="ThroughAll"` to cut through everything.
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    sketch, serr = _require_sketch(doc, sketch_name)
    if serr:
        return serr
    body, berr = _resolve_body(doc, sketch, body_name)
    if berr:
        return berr
    try:
        prev_vol = body.Shape.Volume if (body.Shape is not None and not body.Shape.isNull()) else None
        if sketch not in body.Group:
            body.addObject(sketch)
        pocket = body.newObject("PartDesign::Pocket", name)
        pocket.Profile = sketch
        pocket.Type = pocket_type
        pocket.Length = float(length)
        pocket.Reversed = bool(reversed)
        verr = _recompute_verified(doc, pocket)
        if verr:
            return verr
        new_vol = pocket.Shape.Volume
        if prev_vol is not None and abs(prev_vol - new_vol) < 1e-6:
            doc.removeObject(pocket.Name)
            doc.recompute()
            return _err(
                "Pocket removed no material — check that the sketch plane intersects the solid "
                "(use offset=... in new_sketch) and check the 'reversed' direction flag."
            )
        return _ok({"name": pocket.Name, "label": pocket.Label, "length": length,
                    "volume": round(new_vol, 4)})
    except Exception as e:
        return _err(str(e))


def _normalize_edge_names(base, edges) -> List[str]:
    n_edges = len(base.Shape.Edges) if (base.Shape is not None and not base.Shape.isNull()) else 0
    names = []
    for e in edges:
        idx = int(e)
        if idx < 1 or idx > n_edges:
            raise ValueError(
                f"Edge{idx} is out of range — base object '{base.Name}' has {n_edges} edges "
                f"(1-based Edge1..Edge{n_edges})"
            )
        names.append(f"Edge{idx}")
    return names


def fillet_feature(name: str, edges: List[int], radius: float,
                   base_name: str, doc_name: Optional[str] = None) -> dict:
    """Create a PartDesign Fillet on 1-based edges (Edge1, Edge2, ...) of `base_name`."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    base, berr = _require_obj(doc, base_name)
    if berr:
        return berr
    body, berr = _resolve_body(doc, base)
    if berr:
        return berr
    try:
        edge_names = _normalize_edge_names(base, edges)
    except Exception as e:
        return _err(str(e))
    try:
        fillet = body.newObject("PartDesign::Fillet", name)
        fillet.Base = (base, edge_names)
        fillet.Radius = float(radius)
        verr = _recompute_verified(doc, fillet)
        if verr:
            return verr
        return _ok({"name": fillet.Name, "label": fillet.Label, "radius": radius,
                    "edges": edge_names, "volume": round(fillet.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def chamfer_feature(name: str, edges: List[int], size: float,
                    base_name: str, doc_name: Optional[str] = None) -> dict:
    """Create a PartDesign Chamfer on 1-based edges of `base_name`."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    base, berr = _require_obj(doc, base_name)
    if berr:
        return berr
    body, berr = _resolve_body(doc, base)
    if berr:
        return berr
    try:
        edge_names = _normalize_edge_names(base, edges)
    except Exception as e:
        return _err(str(e))
    try:
        chamfer = body.newObject("PartDesign::Chamfer", name)
        chamfer.Base = (base, edge_names)
        chamfer.Size = float(size)
        verr = _recompute_verified(doc, chamfer)
        if verr:
            return verr
        return _ok({"name": chamfer.Name, "label": chamfer.Label, "size": size,
                    "edges": edge_names, "volume": round(chamfer.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  VIEW CONTROL
# ═══════════════════════════════════════════════════════════════════════════════

def fit_view() -> dict:
    """Fit all objects in the current 3D view."""
    if not App.GuiUp:
        return _err("fit_view requires the FreeCAD GUI")
    try:
        av = Gui.activeDocument().activeView()
        av.fitAll()
        return _ok({"action": "fit_view"})
    except Exception as e:
        return _err(str(e))


def set_view(view_name: str) -> dict:
    """Set camera view: isometric, front, top, right, left, rear, bottom."""
    if not App.GuiUp:
        return _err("set_view requires the FreeCAD GUI")
    try:
        av = Gui.activeDocument().activeView()
        method_map = {
            "isometric": "viewIsometric",
            "front": "viewFront",
            "top": "viewTop",
            "right": "viewRight",
            "left": "viewLeft",
            "rear": "viewRear",
            "bottom": "viewBottom",
        }
        method = method_map.get(view_name.lower())
        if method is None:
            return _err(f"Unknown view {view_name!r} — use one of {sorted(method_map)}")
        getattr(av, method)()
        return _ok({"view": view_name})
    except Exception as e:
        return _err(str(e))


def screenshot(path: str, width: Optional[int] = None, height: Optional[int] = None,
               fit: bool = True) -> dict:
    """Capture the 3D view to an image file (fits all objects first by default)."""
    if not App.GuiUp:
        return _err("screenshot requires the FreeCAD GUI")
    try:
        view = Gui.activeDocument().activeView()
        if fit:
            view.fitAll()
        target = Path(path).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        if width and height:
            view.saveImage(str(target), int(width), int(height))
        else:
            view.saveImage(str(target))
        return _ok({"path": str(target), "bytes": target.stat().st_size if target.exists() else 0})
    except Exception as e:
        return _err(str(e))


def set_visibility(name: str, visible: bool, doc_name: Optional[str] = None) -> dict:
    """Show or hide an object."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    try:
        if "Visibility" in obj.PropertiesList:
            obj.Visibility = bool(visible)
        if hasattr(obj, "ViewObject") and obj.ViewObject is not None:
            obj.ViewObject.Visibility = bool(visible)
        return _ok({"name": name, "visible": bool(visible)})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  IMPORT / EXPORT
# ═══════════════════════════════════════════════════════════════════════════════

def _resolve_export_objects(doc, objects: Optional[List[str]]) -> Tuple[List[Any], Optional[dict]]:
    if objects is not None:
        objs = []
        for n in objects:
            o, err = _require_obj(doc, n)
            if err:
                return [], err
            if not hasattr(o, "Shape") or o.Shape is None or o.Shape.isNull():
                return [], _err(f"Object '{n}' has no shape to export")
            objs.append(o)
        return objs, None
    objs = [o for o in doc.Objects if _is_exportable_solid(o)]
    if not objs:
        objs = [o for o in doc.Objects
                if not o.TypeId.startswith("Sketcher::") and not o.TypeId.startswith("App::")
                and getattr(o, "Visibility", True) is not False
                and hasattr(o, "Shape") and o.Shape is not None and not o.Shape.isNull()]
    return objs, None


def export_step(path: str, objects: Optional[List[str]] = None,
                doc_name: Optional[str] = None) -> dict:
    """Export objects as STEP. Defaults to visible top-level solids."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    objs, oerr = _resolve_export_objects(doc, objects)
    if oerr:
        return oerr
    if not objs:
        return _err("No exportable solid objects found in document")
    try:
        import Import
        target = Path(path).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        Import.export(objs, str(target))
        if not target.exists() or target.stat().st_size == 0:
            return _err(f"STEP export produced no file at {target}")
        return _ok({"path": str(target), "format": "STEP", "count": len(objs),
                    "objects": [o.Name for o in objs], "bytes": target.stat().st_size})
    except Exception as e:
        return _err(str(e))


def export_stl(path: str, objects: Optional[List[str]] = None,
               doc_name: Optional[str] = None) -> dict:
    """Export objects as STL (for 3D printing). Defaults to visible top-level solids."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    objs, oerr = _resolve_export_objects(doc, objects)
    if oerr:
        return oerr
    try:
        import Mesh
        mesh_objs = []
        for obj in objs:
            if hasattr(obj, "Shape") and obj.Shape is not None and not obj.Shape.isNull():
                try:
                    mesh_objs.append(Mesh.Mesh(obj.Shape.tessellate(0.1)))
                except Exception:
                    pass
        if not mesh_objs:
            return _err("No meshable solid objects found — sketches and empty shapes cannot be exported to STL")
        combined = mesh_objs[0]
        for extra in mesh_objs[1:]:
            combined.addMesh(extra)
        target = Path(path).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        combined.write(str(target))
        if not target.exists() or target.stat().st_size == 0:
            return _err(f"STL export produced no file at {target}")
        return _ok({"path": str(target), "format": "STL", "count": len(mesh_objs),
                    "objects": [o.Name for o in objs], "bytes": target.stat().st_size})
    except Exception as e:
        return _err(str(e))


def import_step(path: str, doc_name: Optional[str] = None) -> dict:
    """Import a STEP file into a document."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    p = Path(path).expanduser().resolve()
    if not p.is_file():
        return _err(f"STEP file not found: {path}")
    try:
        import Import
        before = set(o.Name for o in doc.Objects)
        Import.insert(str(p), doc.Name)
        doc.recompute()
        added = [o.Name for o in doc.Objects if o.Name not in before]
        return _ok({"path": str(p), "format": "STEP", "objects": added})
    except Exception as e:
        return _err(str(e))


def import_stl(path: str, doc_name: Optional[str] = None) -> dict:
    """Import an STL file into a document."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    p = Path(path).expanduser().resolve()
    if not p.is_file():
        return _err(f"STL file not found: {path}")
    try:
        import Mesh
        before = set(o.Name for o in doc.Objects)
        Mesh.insert(str(p), doc.Name)
        doc.recompute()
        added = [o.Name for o in doc.Objects if o.Name not in before]
        return _ok({"path": str(p), "format": "STL", "objects": added})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  MEASUREMENT
# ═══════════════════════════════════��═══════════════════════════════════════════

def measure_distance(name1: str, name2: str, doc_name: Optional[str] = None) -> dict:
    """Measure the minimum distance between two objects' shapes (mm)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj1, e1 = _require_obj(doc, name1)
    if e1:
        return e1
    obj2, e2 = _require_obj(doc, name2)
    if e2:
        return e2
    try:
        dist = obj1.Shape.distToShape(obj2.Shape)[0]
        return _ok({"distance": dist, "units": "mm"})
    except Exception as e:
        return _err(str(e))


def get_bounding_box(name: str, doc_name: Optional[str] = None) -> dict:
    """Get the axis-aligned bounding box (and volume) of an object."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    try:
        bb = obj.Shape.BoundBox
        return _ok({
            "min": [bb.XMin, bb.YMin, bb.ZMin],
            "max": [bb.XMax, bb.YMax, bb.ZMax],
            "center": [bb.Center.x, bb.Center.y, bb.Center.z],
            "dimensions": [bb.XLength, bb.YLength, bb.ZLength],
            "volume": round(obj.Shape.Volume, 4),
        })
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  WORKBENCH SWITCHING
# ═══════════════════════════════════════════════════════════════════════════════

_WB_ALIASES = {
    "part": "PartWorkbench",
    "partdesign": "PartDesignWorkbench",
    "sketcher": "SketcherWorkbench",
    "draft": "DraftWorkbench",
    "mesh": "MeshWorkbench",
    "arch": "ArchWorkbench",
    "bim": "BIMWorkbench",
    "spreadsheet": "SpreadsheetWorkbench",
    "techdraw": "TechDrawWorkbench",
    "assembly": "AssemblyWorkbench",
}


def activate_workbench(name: str) -> dict:
    """Activate a FreeCAD workbench (accepts 'Part', 'PartDesign', 'PartWorkbench', etc.)."""
    try:
        if not hasattr(Gui, "activateWorkbench"):
            return _err("Workbench switching is only available in the FreeCAD GUI (not headless freecadcmd)")
        target = _WB_ALIASES.get(str(name).lower(), name)
        Gui.activateWorkbench(target)
        return _ok({"workbench": target})
    except Exception as e:
        return _err(str(e))


def list_workbenches() -> dict:
    """List all available workbenches."""
    try:
        if not hasattr(Gui, "listWorkbenches"):
            return _err("list_workbenches is only available in the FreeCAD GUI (not headless freecadcmd)")
        wbs = Gui.listWorkbenches()
        return _ok({"workbenches": list(wbs.keys())})
    except Exception as e:
        return _err(str(e))
# ═══════════════════════════════════════════════════════════════════════════════
#  WINDOW CONTROL (for SONG panel embedding)
# ═══════════════════════════════════════════════════════════════════════════════

def window_get_geometry() -> dict:
    """Get the FreeCAD main window's outer rect."""
    try:
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        ox, oy, ow, oh = _outer_rect(mw) or (0, 0, 0, 0)
        return _ok({"x": ox, "y": oy, "width": ow, "height": oh})
    except Exception as e:
        return _err(str(e))


def _qt_core():
    """Import QtCore using the shared cross-version fallback order."""
    try:
        from freecad_http_server import import_qt_core
        return import_qt_core()
    except Exception:
        for mod_name in ("qtpy.QtCore", "PySide6.QtCore", "PySide2.QtCore", "PySide.QtCore"):
            try:
                return __import__(mod_name, fromlist=["QtCore"])
            except Exception:
                continue
        return None


def _qt_widgets():
    """Import QtWidgets using the shared cross-version fallback order."""
    try:
        from freecad_http_server import import_qt_widgets
        return import_qt_widgets()
    except Exception:
        for mod_name in ("qtpy.QtWidgets", "PySide6.QtWidgets", "PySide2.QtWidgets", "PySide.QtWidgets"):
            try:
                return __import__(mod_name, fromlist=["QtWidgets"])
            except Exception:
                continue
        return None


def _is_frameless(mw) -> bool:
    """True if the window currently has no frame (titlebar / borders)."""
    try:
        QtCore = _qt_core()
        if QtCore is None:
            return False
        Qt = QtCore.Qt
        handle = mw.windowHandle()
        if handle is not None and bool(handle.flags() & Qt.FramelessWindowHint):
            return True
        return bool(mw.windowFlags() & Qt.FramelessWindowHint)
    except Exception:
        return False


def _frame_margins(mw):
    """(left, top, right, bottom) frame margins of *mw*.

    A frameless window has none — and Qt's frameGeometry() does not know that:
    it keeps subtracting the frame it had before the frame was stripped, so
    trusting it puts the window a titlebar too low. Short-circuit to zeros when
    the window is frameless, and only ask Qt when there is really a frame.
    """
    if _is_frameless(mw):
        return (0, 0, 0, 0)
    try:
        g = mw.geometry()
        f = mw.frameGeometry()
        return (g.left() - f.left(), g.top() - f.top(),
                f.right() - g.right(), f.bottom() - g.bottom())
    except Exception:
        return (0, 0, 0, 0)


def _outer_rect(mw):
    """Current outer rect (x, y, width, height), or None.

    Frameless: the client rect IS the outer rect and geometry() is exact.
    Framed: frameGeometry() adds the margins.
    """
    try:
        if _is_frameless(mw):
            g = mw.geometry()
            return g.x(), g.y(), g.width(), g.height()
        f = mw.frameGeometry()
        return f.x(), f.y(), f.width(), f.height()
    except Exception:
        return None


def window_set_position(x: int = 0, y: int = 0, width: int = 1024, height: int = 768) -> dict:
    """Move and resize the FreeCAD window (outer rect = the given bounds)."""
    try:
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        # Window managers may ignore setGeometry() while maximized, fullscreen,
        # or minimized; normalize first so the requested bounds take effect.
        if mw.isMaximized() or mw.isFullScreen() or mw.isMinimized():
            mw.showNormal()
        tx, ty = int(x), int(y)
        tw, th = max(1, int(width)), max(1, int(height))
        # setGeometry() sets the CLIENT rect, so while the titlebar is on the
        # outer rect lands a titlebar below the request. Compensate with the
        # current frame margins so the OUTER rect is what was asked for.
        left, top, right, bottom = _frame_margins(mw)
        mw.setGeometry(tx + left, ty + top,
                       max(1, tw - left - right), max(1, th - top - bottom))
        ox, oy, ow, oh = _outer_rect(mw) or (tx, ty, tw, th)
        return _ok({"x": ox, "y": oy, "width": ow, "height": oh})
    except Exception as e:
        return _err(str(e))


def window_set_decorations(hidden: bool = False) -> dict:
    """Show or hide window decorations (title bar, borders), in place."""
    try:
        QtCore = _qt_core()
        if QtCore is None:
            return _err("Qt bindings unavailable")
        Qt = QtCore.Qt
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        _set_flags(mw, [(Qt.FramelessWindowHint, bool(hidden))])
        return _ok({"decorations_hidden": bool(hidden)})
    except Exception as e:
        return _err(str(e))


# ── Window flags, set IN PLACE ──────────────────────────────────────────────
# QWindow.setFlags() changes the flag on the EXISTING native window, so the
# window is not recreated and focus is not stolen. QWidget.setWindowFlags()
# destroys and recreates it (new X window id, focus steal) — that is what made
# a focus-driven always-on-top toggle flicker, and why this goes through the
# QWindow handle instead. Fully portable: X11, Windows, macOS.
#
# NB: the widget and its QWindow keep SEPARATE flag sets — after a
# QWindow.setFlags() the widget's own windowFlags() is stale, so every flag
# change must go through _set_flags. Mixing in a widget-level setWindowFlags()
# would rebuild from the stale copy and silently drop these flags.

def _set_flags(mw, pairs) -> None:
    """Apply several (flag, enabled) pairs to the FreeCAD window, in place."""
    QtWidgets = _qt_widgets()
    QApplication = QtWidgets.QApplication if QtWidgets is not None else None

    handle = None
    try:
        handle = mw.windowHandle()
    except Exception:
        handle = None
    if handle is None:
        try:
            mw.createWinId()
            handle = mw.windowHandle()
        except Exception:
            handle = None

    if handle is not None:
        try:
            current_flags = handle.flags()
            flags = current_flags
            for flag, enabled in pairs:
                flags = (flags | flag) if enabled else (flags & ~flag)
            if flags == current_flags:
                return
            handle.setFlags(flags)
            if QApplication is not None:
                QApplication.processEvents()
            return
        except Exception:
            pass  # fall through to the widget-level path

    current_flags = mw.windowFlags()
    flags = current_flags
    for flag, enabled in pairs:
        flags = (flags | flag) if enabled else (flags & ~flag)
    if flags == current_flags:
        return
    mw.setWindowFlags(flags)   # recreates the native window
    mw.show()
    if QApplication is not None:
        QApplication.processEvents()


def window_set_always_on_top(enabled: bool = True) -> dict:
    """Keep the FreeCAD window on top of other windows.

    Uses Qt's own QWindow.setFlags(WindowStaysOnTopHint) — portable across
    X11, Windows and macOS — which changes the flag on the existing native
    window: no window recreation, no focus steal. Cheap enough for SONG to
    call on every focus change.

    Clearing the hint removes the _NET_WM_STATE_ABOVE property, but many
    window managers (mutter, kwin) do NOT re-stack the window downward until
    something forces it — so a docked tool keeps floating above other apps
    even though always-on-top is off. Explicitly lower()/raise_() the window
    so the WM actually re-stacks it. This is the cross-platform equivalent of
    the WM's own re-stack-on-focus.
    """
    try:
        QtCore = _qt_core()
        if QtCore is None:
            return _err("Qt bindings unavailable")
        Qt = QtCore.Qt
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        enabled = bool(enabled)
        _set_flags(mw, [(Qt.WindowStaysOnTopHint, enabled)])
        try:
            if enabled:
                mw.raise_()
            else:
                mw.lower()
        except Exception:
            pass
        return _ok({"always_on_top": enabled, "via": "qt"})
    except Exception as e:
        return _err(str(e))


def window_set_visible(visible: bool = True) -> dict:
    """Show or hide the FreeCAD main window using portable Qt calls."""
    try:
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        visible = bool(visible)
        if visible:
            if mw.isMinimized():
                mw.showNormal()
            else:
                mw.show()
        else:
            mw.hide()
        return _ok({"visible": visible})
    except Exception as e:
        return _err(str(e))


def window_set_minimized(minimized: bool = True) -> dict:
    """Minimize or restore the FreeCAD main window using portable Qt calls."""
    try:
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        minimized = bool(minimized)
        if minimized:
            mw.showMinimized()
        else:
            # showNormal() alone can leave a frameless window stuck iconified on
            # some window managers (Qt reports restored but the WM never re-maps
            # it). Follow it with show() + raise_() to force the re-map.
            mw.showNormal()
            mw.show()
            try:
                mw.raise_()
            except Exception:
                pass
            try:
                mw.activateWindow()
            except Exception:
                pass
        return _ok({"minimized": minimized})
    except Exception as e:
        return _err(str(e))


def window_get_state() -> dict:
    """Return the FreeCAD main window's portable Qt state."""
    try:
        QtCore = _qt_core()
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        ox, oy, ow, oh = _outer_rect(mw) or (0, 0, 0, 0)
        always_on_top = False
        if QtCore is not None:
            Qt = QtCore.Qt
            handle = mw.windowHandle()
            flags = handle.flags() if handle is not None else mw.windowFlags()
            always_on_top = bool(flags & Qt.WindowStaysOnTopHint)
        return _ok({
            "visible": bool(mw.isVisible()),
            "minimized": bool(mw.isMinimized()),
            "maximized": bool(mw.isMaximized()),
            "fullscreen": bool(mw.isFullScreen()),
            "active": bool(mw.isActiveWindow()),
            "frameless": _is_frameless(mw),
            "always_on_top": always_on_top,
            "geometry": {"x": ox, "y": oy, "width": ow, "height": oh},
        })
    except Exception as e:
        return _err(str(e))


def window_embed(x: int = 0, y: int = 0, width: int = 1024, height: int = 768,
                 frameless: bool = True, alwaysOnTop: bool = True) -> dict:
    """Configure the window for panel embedding.

    Frame and stacking are set in ONE in-place QWindow flag change, then the
    geometry is applied: with no frame the client rect IS the outer rect, so
    the bounds land exactly. Order still matters — the frame has to be off
    before the geometry is set, or the titlebar shifts the position.
    """
    result = {"success": True, "embed_config": {
        "x": x, "y": y, "width": width, "height": height,
        "frameless": frameless, "alwaysOnTop": alwaysOnTop,
    }}
    try:
        QtCore = _qt_core()
        if QtCore is None:
            return _err("Qt bindings unavailable")
        Qt = QtCore.Qt
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        if mw.isMaximized() or mw.isFullScreen() or mw.isMinimized():
            mw.showNormal()
        _set_flags(mw, [(Qt.FramelessWindowHint, bool(frameless)),
                        (Qt.WindowStaysOnTopHint, bool(alwaysOnTop))])
        if not mw.isVisible():
            mw.show()
    except Exception as e:
        result["flags_error"] = str(e)
    pos = window_set_position(x, y, width, height)
    if not pos.get("success"):
        result["position_error"] = pos.get("error")
    return result


def window_release() -> dict:
    """Restore the window to normal state (undo embed), in one flag change."""
    try:
        QtCore = _qt_core()
        if QtCore is None:
            return _err("Qt bindings unavailable")
        Qt = QtCore.Qt
        mw = Gui.getMainWindow()
        if mw is None:
            return _err("No main window")
        _set_flags(mw, [(Qt.FramelessWindowHint, False),
                        (Qt.WindowStaysOnTopHint, False)])
        if not mw.isVisible():
            mw.show()
        return _ok({"released": True})
    except Exception as e:
        return _err(str(e))




# ═══════════════════════════════════════════════════════════════════════════════
#  EXTENDED MECHANICAL DESIGN TOOLS (verified on FreeCAD 1.1)
# ═══════════════════════════════════════════════════════════════════════════════

def add_tube(name: str, outer_radius: float, inner_radius: float, height: float,
             x: float = 0, y: float = 0, z: float = 0,
             doc_name: Optional[str] = None) -> dict:
    """Create a hollow cylinder (pipe, sleeve, spacer, washer) along +Z."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if outer_radius <= 0 or inner_radius < 0 or inner_radius >= outer_radius or height <= 0:
        return _err("Require outer_radius > inner_radius >= 0 and height > 0")
    try:
        import Part
        outer = Part.makeCylinder(float(outer_radius), float(height))
        shape = outer
        if inner_radius > 0:
            inner = Part.makeCylinder(float(inner_radius), float(height) + 2.0, App.Vector(0, 0, -1))
            shape = outer.cut(inner)
        obj = doc.addObject("Part::Feature", name)
        obj.Shape = shape
        obj.Placement.Base = App.Vector(float(x), float(y), float(z))
        verr = _recompute_verified(doc, obj)
        if verr:
            return verr
        return _ok({"name": obj.Name, "label": obj.Label, "type": "Part::Feature",
                    "volume": round(obj.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def add_wedge(name: str, length: float, width: float, height: float,
              x: float = 0, y: float = 0, z: float = 0,
              doc_name: Optional[str] = None) -> dict:
    """Create a right-triangle wedge/ramp/gusset.

    Base is `length` (X) by `width` (Y); height rises along Z from 0 at X=0 to
    `height` at X=length (a clean triangular prism ramp).
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if min(length, width, height) <= 0:
        return _err("Wedge length, width, and height must all be > 0")
    try:
        import Part
        pts = [
            App.Vector(0, 0, 0),
            App.Vector(float(length), 0, 0),
            App.Vector(float(length), 0, float(height)),
            App.Vector(0, 0, 0),
        ]
        face = Part.Face(Part.makePolygon(pts))
        shape = face.extrude(App.Vector(0, float(width), 0))
        obj = doc.addObject("Part::Feature", name)
        obj.Shape = shape
        obj.Placement.Base = App.Vector(float(x), float(y), float(z))
        verr = _recompute_verified(doc, obj)
        if verr:
            return verr
        return _ok({"name": obj.Name, "label": obj.Label, "type": "Part::Feature",
                    "volume": round(obj.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def add_spring(name: str, coil_radius: float, wire_radius: float, pitch: float,
               turns: float = 5.0, x: float = 0, y: float = 0, z: float = 0,
               doc_name: Optional[str] = None) -> dict:
    """Create a helical coil spring along +Z (swept circular wire along a helix)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if min(coil_radius, wire_radius, pitch, turns) <= 0:
        return _err("coil_radius, wire_radius, pitch, and turns must all be > 0")
    try:
        import Part
        height = float(pitch) * float(turns)
        helix = Part.makeHelix(float(pitch), height, float(coil_radius))
        edge = helix.Edges[0]
        p0 = edge.Vertexes[0].Point
        t0 = edge.tangentAt(edge.FirstParameter)
        prof = Part.Wire(Part.makeCircle(float(wire_radius), p0, t0))
        shape = Part.Wire(helix.Edges).makePipeShell([prof], True, True)
        obj = doc.addObject("Part::Feature", name)
        obj.Shape = shape
        obj.Placement.Base = App.Vector(float(x), float(y), float(z))
        verr = _recompute_verified(doc, obj)
        if verr:
            return verr
        return _ok({"name": obj.Name, "label": obj.Label, "type": "Part::Feature",
                    "free_length": round(height, 4), "volume": round(obj.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def add_loft(name: str, radii: List[float], heights: List[float],
             x: float = 0, y: float = 0, z: float = 0,
             ruled: bool = False, doc_name: Optional[str] = None) -> dict:
    """Create a smooth loft through circular cross-sections.

    `radii` and `heights` are parallel lists (at least 2 entries): cross-section
    i is a circle of radius `radii[i]` at local Z = `heights[i]`. Great for
    funnels, ducts, fairings, and nozzles.
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if not radii or len(radii) != len(heights) or len(radii) < 2:
        return _err("radii and heights must be equal-length lists with at least 2 entries")
    if any(r <= 0 for r in radii):
        return _err("All radii must be > 0")
    try:
        import Part
        wires = [Part.Wire(Part.makeCircle(float(r), App.Vector(0, 0, float(h))))
                 for r, h in zip(radii, heights)]
        shape = Part.makeLoft(wires, True, bool(ruled))
        obj = doc.addObject("Part::Feature", name)
        obj.Shape = shape
        obj.Placement.Base = App.Vector(float(x), float(y), float(z))
        verr = _recompute_verified(doc, obj)
        if verr:
            return verr
        return _ok({"name": obj.Name, "label": obj.Label, "type": "Part::Feature",
                    "volume": round(obj.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def part_fillet(name: str, base_name: str, edges: List[int], radius: float,
                doc_name: Optional[str] = None) -> dict:
    """Fillet 1-based edges on ANY solid (Part primitives, booleans, features).

    Unlike `fillet_feature` (PartDesign Body only), this works on any Part
    object. `edges` are 1-based (`[1, 2]` = Edge1, Edge2).
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    base, berr = _require_obj(doc, base_name)
    if berr:
        return berr
    try:
        edge_names = _normalize_edge_names(base, edges)
    except Exception as e:
        return _err(str(e))
    try:
        fil = doc.addObject("Part::Fillet", name)
        fil.Base = base
        fil.Edges = [(int(e), float(radius), float(radius)) for e in edges]
        verr = _recompute_verified(doc, fil)
        if verr:
            return verr
        return _ok({"name": fil.Name, "label": fil.Label, "radius": radius,
                    "edges": edge_names, "volume": round(fil.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def part_chamfer(name: str, base_name: str, edges: List[int], size: float,
                 doc_name: Optional[str] = None) -> dict:
    """Chamfer 1-based edges on ANY solid (Part workbench)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    base, berr = _require_obj(doc, base_name)
    if berr:
        return berr
    try:
        edge_names = _normalize_edge_names(base, edges)
    except Exception as e:
        return _err(str(e))
    try:
        ch = doc.addObject("Part::Chamfer", name)
        ch.Base = base
        ch.Edges = [(int(e), float(size), float(size)) for e in edges]
        verr = _recompute_verified(doc, ch)
        if verr:
            return verr
        return _ok({"name": ch.Name, "label": ch.Label, "size": size,
                    "edges": edge_names, "volume": round(ch.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def mirror_object(name: str, source_name: str, plane: str = "YZ",
                  offset: float = 0.0, doc_name: Optional[str] = None) -> dict:
    """Mirror an object across a coordinate plane (XY, XZ, YZ).

    `offset` shifts the mirror plane along its normal (e.g. plane="YZ",
    offset=25 mirrors X -> 50 - X).
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    src, serr = _require_obj(doc, source_name)
    if serr:
        return serr
    normals = {"XY": App.Vector(0, 0, 1), "XZ": App.Vector(0, 1, 0), "YZ": App.Vector(1, 0, 0)}
    n = normals.get(str(plane).upper())
    if n is None:
        return _err("plane must be 'XY', 'XZ', or 'YZ'")
    try:
        m = doc.addObject("Part::Mirroring", name)
        m.Source = src
        m.Normal = n
        m.Base = n * float(offset)
        verr = _recompute_verified(doc, m)
        if verr:
            return verr
        return _ok({"name": m.Name, "label": m.Label, "plane": plane,
                    "volume": round(m.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def array_object(name: str, source_name: str, count: int = 4,
                 kind: str = "linear", spacing: float = 20.0,
                 axis: str = "x", center_x: float = 0.0, center_y: float = 0.0,
                 angle: float = 360.0, doc_name: Optional[str] = None) -> dict:
    """Create a linear or polar array of copies of `source_name`.

    - `kind="linear"`: `count` copies spaced `spacing` mm apart along `axis` ('x', 'y', 'z').
    - `kind="polar"`: `count` copies rotated around Z centered at (`center_x`, `center_y`)
      spanning `angle` degrees (360 = full circle; bolt circles, spokes, fins).
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    src, serr = _require_obj(doc, source_name)
    if serr:
        return serr
    if count < 1:
        return _err("count must be >= 1")
    try:
        import Part
        shapes = []
        if kind == "polar":
            step = float(angle) / (count if abs(angle - 360.0) < 1e-6 else max(1, count - 1))
            for i in range(count):
                sh = src.Shape.copy()
                sh.rotate(App.Vector(float(center_x), float(center_y), 0), App.Vector(0, 0, 1), i * step)
                shapes.append(sh)
        else:
            dirs = {"x": App.Vector(1, 0, 0), "y": App.Vector(0, 1, 0), "z": App.Vector(0, 0, 1)}
            d = dirs.get(axis.lower(), App.Vector(1, 0, 0))
            for i in range(count):
                sh = src.Shape.copy()
                sh.translate(d * (i * float(spacing)))
                shapes.append(sh)
        compound = Part.makeCompound(shapes)
        obj = doc.addObject("Part::Feature", name)
        obj.Shape = compound
        verr = _recompute_verified(doc, obj)
        if verr:
            return verr
        return _ok({"name": obj.Name, "label": obj.Label, "count": count,
                    "kind": kind, "volume": round(obj.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))


def set_color(name: str, color: Any, doc_name: Optional[str] = None) -> dict:
    """Set an object's display color (hex string '#rrggbb' or [r, g, b] in 0..1)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    if not App.GuiUp or not hasattr(obj, "ViewObject") or obj.ViewObject is None:
        return _err("set_color requires the FreeCAD GUI")
    try:
        if isinstance(color, str):
            h = color.lstrip("#")
            if len(h) != 6:
                return _err("Hex color must be like '#ff8800'")
            r, g, b = int(h[0:2], 16) / 255.0, int(h[2:4], 16) / 255.0, int(h[4:6], 16) / 255.0
        elif isinstance(color, (list, tuple)) and len(color) == 3:
            r, g, b = float(color[0]), float(color[1]), float(color[2])
        else:
            return _err("color must be a hex string or [r, g, b] list")
        obj.ViewObject.ShapeColor = (r, g, b)
        return _ok({"name": obj.Name, "color": [round(r, 3), round(g, 3), round(b, 3)]})
    except Exception as e:
        return _err(str(e))


def check_interference(name1: str, name2: str, doc_name: Optional[str] = None) -> dict:
    """Check collision between two objects: returns overlap volume and min distance.

    `overlap_volume` == 0 means no solid collision (touching surfaces are fine).
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    o1, e1 = _require_obj(doc, name1)
    if e1:
        return e1
    o2, e2 = _require_obj(doc, name2)
    if e2:
        return e2
    try:
        common = o1.Shape.common(o2.Shape)
        dist = o1.Shape.distToShape(o2.Shape)[0]
        return _ok({
            "overlap_volume": round(common.Volume, 6),
            "interfering": bool(common.Volume > 1e-2),
            "min_distance": round(dist, 6),
            "units": "mm",
        })
    except Exception as e:
        return _err(str(e))


def get_mass_properties(name: str, doc_name: Optional[str] = None) -> dict:
    """Return volume (mm^3), surface area (mm^2), and center of mass (mm)."""
    doc, err = _get_doc(doc_name)
    if err:
        return err
    obj, err = _require_obj(doc, name)
    if err:
        return err
    try:
        sh = obj.Shape
        com = sh.CenterOfMass
        return _ok({
            "volume": round(sh.Volume, 4),
            "area": round(sh.Area, 4),
            "center_of_mass": [round(com.x, 4), round(com.y, 4), round(com.z, 4)],
            "solids": len(sh.Solids),
            "units": "mm",
        })
    except Exception as e:
        return _err(str(e))


def add_gear_rack(name: str, module: float, teeth: int = 20, thickness: float = 12.0,
                  height: float = 10.0, pressure_angle: float = 20.0,
                  x: float = 0, y: float = 0, z: float = 0,
                  doc_name: Optional[str] = None) -> dict:
    """Create a straight involute-compatible gear rack along X (teeth point +Y).

    Pitch line is at local Y=0, tooth 0 is centered at X=0, back face is at
    Y = -(1.25*module + height). Extruded along +Z by `thickness`.

    To mesh with a pinion of module m and z teeth placed ABOVE the rack at
    (0, m*z/2, z_offset): rotate pinion by
        phase = (-90 - 0.5 * (360 / z)) % (360 / z)
    Rolling motion: rack_x = s, pinion_angle = phase - degrees(s / (m*z/2)).
    """
    doc, err = _get_doc(doc_name)
    if err:
        return err
    if module <= 0 or teeth < 2 or thickness <= 0 or height <= 0:
        return _err("module > 0, teeth >= 2, thickness > 0, height > 0 required")
    try:
        import Part
        m = float(module)
        alpha = math.radians(float(pressure_angle))
        p = math.pi * m
        hw_tip = p / 4.0 - m * math.tan(alpha)
        hw_root = p / 4.0 + 1.25 * m * math.tan(alpha)
        z_tip, z_root = m, -1.25 * m
        K = int(teeth) // 2
        left_x = -(K + 0.5) * p
        right_x = (K + 0.5) * p
        pts = [App.Vector(left_x, z_root, 0)]
        for k in range(-K, K + 1):
            cx = k * p
            pts.extend([
                App.Vector(cx - hw_root, z_root, 0),
                App.Vector(cx - hw_tip, z_tip, 0),
                App.Vector(cx + hw_tip, z_tip, 0),
                App.Vector(cx + hw_root, z_root, 0),
            ])
        pts.extend([
            App.Vector(right_x, z_root, 0),
            App.Vector(right_x, z_root - float(height), 0),
            App.Vector(left_x, z_root - float(height), 0),
            pts[0],
        ])
        shape = Part.Face(Part.makePolygon(pts)).extrude(App.Vector(0, 0, float(thickness)))
        obj = doc.addObject("Part::Feature", name)
        obj.Shape = shape
        obj.Placement.Base = App.Vector(float(x), float(y), float(z))
        verr = _recompute_verified(doc, obj)
        if verr:
            return verr
        return _ok({"name": obj.Name, "label": obj.Label, "type": "Part::Feature",
                    "module": module, "pitch": round(p, 4), "length": round(right_x - left_x, 4),
                    "volume": round(obj.Shape.Volume, 4)})
    except Exception as e:
        return _err(str(e))



def run_python(code: str, doc_name: Optional[str] = None) -> dict:
    """Execute Python code inside FreeCAD's main thread and return captured stdout.

    Provides `App` (FreeCAD), `Gui` (FreeCADGui), `Part`, `Sketcher`, `doc`
    (active or named document), and `math` in the namespace. Use for advanced
    operations not covered by bridge actions (animations, Draft/Assembly/
    TechDraw features, custom Part sweeps). Always returns captured stdout and
    any exception traceback as an error string.
    """
    import io
    import contextlib
    import traceback
    doc, err = _get_doc(doc_name)
    if err and doc_name is not None:
        return err
    if doc is None:
        doc = App.ActiveDocument
    ns = {
        "App": App, "FreeCAD": App, "Gui": Gui,
        "doc": doc, "math": math, "__name__": "song_macro",
    }
    try:
        import Part
        import Sketcher
        ns["Part"] = Part
        ns["Sketcher"] = Sketcher
    except Exception:
        pass
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            exec(compile(code, "<song_macro>", "exec"), ns)
        if doc is not None:
            live_doc = App.getDocument(doc.Name)
            if live_doc is not None:
                live_doc.recompute()
        return _ok({"stdout": buf.getvalue(), "executed": True})
    except Exception as exc:
        return _err(f"{type(exc).__name__}: {exc}", stdout=buf.getvalue(), traceback=traceback.format_exc())


# ═══════════════════════════════════════════════════════════════════════════════
#  UNIFIED EXECUTION DISPATCHER
# ═══════════════════════════════════════════════════════════════════════════════

# Model-facing CAD actions (window.* RPC methods are intentionally NOT here —
# SONG calls those directly for docking/embedding).
ACTIONS: Dict[str, Any] = {
    # Document management
    "create_document": create_document,
    "open_document": open_document,
    "save_document": save_document,
    "close_document": close_document,
    "list_documents": list_documents,
    "get_document": get_document,
    "get_objects": get_objects,
    "select_object": select_object,
    "delete_object": delete_object,
    "rename_object": rename_object,
    "recompute": recompute,
    # Part primitives
    "add_box": add_box,
    "add_cylinder": add_cylinder,
    "add_sphere": add_sphere,
    "add_cone": add_cone,
    "add_torus": add_torus,
    "add_gear": add_gear,
    "set_rotation": set_rotation,
    "add_tube": add_tube,
    "add_wedge": add_wedge,
    "add_spring": add_spring,
    "add_loft": add_loft,
    "add_gear_rack": add_gear_rack,
    "part_fillet": part_fillet,
    "part_chamfer": part_chamfer,
    "mirror_object": mirror_object,
    "array_object": array_object,
    "set_color": set_color,
    "check_interference": check_interference,
    "get_mass_properties": get_mass_properties,
    "run_python": run_python,
    # Boolean operations
    "boolean_union": boolean_union,
    "boolean_difference": boolean_difference,
    "boolean_intersection": boolean_intersection,
    # Transformations
    "translate_object": translate_object,
    "rotate_object": rotate_object,
    "scale_object": scale_object,
    # Sketcher
    "new_sketch": new_sketch,
    "add_line": add_line,
    "add_circle": add_circle,
    "add_rectangle": add_rectangle,
    "add_constraint": add_constraint,
    # PartDesign
    "add_body": add_body,
    "pad_feature": pad_feature,
    "pocket_feature": pocket_feature,
    "fillet_feature": fillet_feature,
    "chamfer_feature": chamfer_feature,
    # View control
    "fit_view": fit_view,
    "set_view": set_view,
    "screenshot": screenshot,
    "set_visibility": set_visibility,
    # Import / Export
    "export_step": export_step,
    "export_stl": export_stl,
    "import_step": import_step,
    "import_stl": import_stl,
    # Measurement
    "measure_distance": measure_distance,
    "get_bounding_box": get_bounding_box,
    # Workbench switching
    "activate_workbench": activate_workbench,
    "list_workbenches": list_workbenches,
    # Async job helpers (also exposed as direct RPC methods)
    "submit_job": submit_job,
    "get_job_status": get_job_status,
    "list_jobs": list_jobs,
    "cancel_job": cancel_job,
}


def execute(action, params=None):
    """Unified entry point for all FreeCAD operations.

    `action` may be given with or without the "freecad." prefix. `params` is a
    dict of keyword arguments (or a list for positional arguments).
    """
    if params is None:
        params = {}

    if not isinstance(action, str) or not action.strip():
        return {
            "success": False, "result": None,
            "error": "Invalid action: must be a non-empty string",
            "hint": "Call freecad.list_actions to see available operations",
        }

    name = action.strip()
    if name.startswith("freecad."):
        name = name[len("freecad."):]

    fn = ACTIONS.get(name)
    if fn is None:
        close = [a for a in ACTIONS if name in a or a in name][:5]
        hint = f"Unknown action '{name}'."
        hint += f" Did you mean: {', '.join(close)}?" if close else " Call freecad.list_actions."
        return {"success": False, "result": None, "error": f"Unknown action: {name}", "hint": hint}

    try:
        if isinstance(params, dict):
            return fn(**params)
        elif isinstance(params, (list, tuple)):
            return fn(*params)
        else:
            return fn(params)
    except TypeError as e:
        return {
            "success": False, "result": None,
            "error": f"Invalid parameters for '{name}': {e}",
            "hint": "Check the parameter names and types in tool-freecad-freecad_reference.md",
        }
    except Exception as e:
        return {
            "success": False, "result": None,
            "error": f"{type(e).__name__}: {e}",
            "action": name,
            "hint": "See tool-freecad-freecad_reference.md for correct usage",
        }


def list_actions():
    """Return a list of all available CAD action names (without 'freecad.')."""
    return sorted(ACTIONS.keys())


def get_all_methods():
    """Return the direct JSON-RPC method table (for introspection)."""
    methods = {f"freecad.{name}": fn for name, fn in ACTIONS.items()}
    methods.update({
        "freecad.execute": execute,
        "freecad.list_actions": list_actions,
    })
    return methods


def get_public_methods():
    """Return the public JSON-RPC method table exposed to SONG.

    Exposes `freecad.execute` + `freecad.list_actions` + async job methods,
    plus `window.*` methods used by SONG's native-embedding bridge.
    """
    return {
        "freecad.execute": execute,
        "freecad.list_actions": list_actions,
        # Async job management
        "freecad.submit_job": submit_job,
        "freecad.get_job_status": get_job_status,
        "freecad.list_jobs": list_jobs,
        "freecad.cancel_job": cancel_job,
        # Window control (used by SONG's native embedding bridge)
        "window.get_geometry": window_get_geometry,
        "window.get_state": window_get_state,
        "window.set_position": window_set_position,
        "window.set_decorations": window_set_decorations,
        "window.set_always_on_top": window_set_always_on_top,
        "window.set_visible": window_set_visible,
        "window.set_minimized": window_set_minimized,
        "window.embed": window_embed,
        "window.release": window_release,
    }
