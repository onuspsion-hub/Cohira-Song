# -*- coding: utf-8 -*-
"""
freecad_methods.py — FreeCAD API wrappers for the SONG JSON-RPC bridge.

Every wrapper returns a structured dict:
    {"success": bool, "result": any, "error": str or None}

A single unified entry point `freecad.execute(action, params)` dispatches to
these wrappers, so SONG sees ONE tool instead of 40+ individual methods.

Verified against FreeCAD 1.1.1 (Linux) and FreeCAD 1.0 (Windows).
"""

from __future__ import annotations

import queue
import threading
import uuid
from typing import Any, Dict, List, Optional

import FreeCAD as App
import FreeCADGui as Gui

# ── Globals ──
_doc_counter = 0


# ═══════════════════════════════════════════════════════════════════════════════
#  ASYNC JOB QUEUE
# ═══════════════════════════════════════════════════════════════════════════════
# Long-running operations (export_step, export_stl, recompute on large models,
# screenshot) can take a while. submit_job() enqueues them and returns a job_id
# immediately; a Qt main-thread timer drains the queue one job at a time.
# FreeCAD's App/Gui API is main-thread-only, so the worker MUST run on the Qt
# main thread (registered via QTimer in InitGui.py), not a background thread.
# Completion is reported via a callback (wired to the WebSocket server) and via
# get_job_status().

_job_queue = queue.Queue()
_jobs = {}                       # job_id -> {"status", "action", "result"}
_jobs_lock = threading.Lock()
_completion_callbacks = []       # list of callables(job_id, status, result)


def _register_completion_callback(cb):
    """Register a callback invoked on every job completion/failure. Used by the
    WebSocket server to push freecad.job_completed events."""
    _completion_callbacks.append(cb)


def _notify_completion(job_id, status, result):
    for cb in list(_completion_callbacks):
        try:
            cb(job_id, status, result)
        except Exception:
            pass


def submit_job(action, params=None):
    """Enqueue an action to run asynchronously and return {job_id, status, position}.

    Use this for long-running operations (export_step, export_stl, recompute,
    screenshot) so the HTTP request returns immediately instead of blocking.
    The result is available via get_job_status(job_id) or the
    freecad.job_completed push event.
    """
    job_id = str(uuid.uuid4())
    with _jobs_lock:
        position = _job_queue.qsize()
        _jobs[job_id] = {"status": "queued", "action": action, "result": None}
    _job_queue.put((job_id, action, params or {}))
    return {"job_id": job_id, "status": "queued", "position": position}


def get_job_status(job_id):
    """Return the status of an async job: {job_id, status, action, result}.
    status is one of "queued", "running", "completed", "failed", "cancelled"."""
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'. Call list_jobs to see active jobs.")
        return {
            "job_id": job_id,
            "status": job["status"],
            "action": job.get("action"),
            "result": job.get("result"),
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
    """Qt main-thread timer callback: run one queued job, then reschedule.

    Runs on FreeCAD's Qt main thread (registered via QTimer in InitGui.py), so
    it can safely call App/Gui functions. Returns nothing (QTimer re-fires).
    """
    try:
        job_id, action, params = _job_queue.get_nowait()
    except queue.Empty:
        return

    with _jobs_lock:
        if _jobs.get(job_id, {}).get("status") == "cancelled":
            return
        _jobs[job_id]["status"] = "running"

    result = execute(action, params)
    is_err = isinstance(result, dict) and result.get("success") is False
    status = "failed" if is_err else "completed"
    with _jobs_lock:
        _jobs[job_id]["status"] = status
        _jobs[job_id]["result"] = result
    _notify_completion(job_id, status, result)


# ═══════════════════════════════════════════════════════════════════════════════
#  DOC PROXY — always resolves to the current active document
# ═══════════════════════════════════════════════════════════════════════════════

class _DocProxy:
    """Proxy that forwards attribute access to App.ActiveDocument.

    This ensures `doc.recompute()` always works on the current document,
    even after creating or switching documents.
    """
    def __getattr__(self, name):
        doc = App.ActiveDocument
        if doc is None:
            raise AttributeError("No active document — use create_document() first")
        return getattr(doc, name)

    def __repr__(self):
        doc = App.ActiveDocument
        if doc is None:
            return "None (no active document)"
        return repr(doc)


_doc_proxy = _DocProxy()


# ═══════════════════════════════════════════════════════════════════════════════
#  RESULT HELPERS
# ═══════════════════════════════════════════════════════════════════════════════

def _ok(result: Any = None) -> dict:
    return {"success": True, "result": result, "error": None}


def _err(msg: str) -> dict:
    return {"success": False, "result": None, "error": msg}


# ═══════════════════════════════════════════════════════════════════════════════
#  DOCUMENT MANAGEMENT
# ═══════════════════════════════════════════════════════════════════════════════

def create_document(name: Optional[str] = None) -> dict:
    """Create a new FreeCAD document."""
    global _doc_counter
    try:
        if name is None:
            _doc_counter += 1
            name = f"Untitled{_doc_counter}"
        doc = App.newDocument(name)
        return _ok({"name": doc.Name, "label": doc.Label})
    except Exception as e:
        return _err(str(e))


def get_document(name: Optional[str] = None) -> dict:
    """Get a document by name, or the active document if name is None."""
    try:
        if name:
            doc = App.getDocument(name)
        else:
            doc = App.ActiveDocument
        if doc is None:
            return _err("No active document")
        return _ok({"name": doc.Name, "label": doc.Label, "objects": [o.Name for o in doc.Objects]})
    except Exception as e:
        return _err(str(e))


def get_objects(doc_name: Optional[str] = None) -> dict:
    """List all objects in a document."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        objs = []
        for o in doc.Objects:
            objs.append({
                "name": o.Name,
                "label": o.Label,
                "type": o.TypeId,
                "visibility": o.ViewObject.Visibility if hasattr(o, "ViewObject") else None,
            })
        return _ok(objs)
    except Exception as e:
        return _err(str(e))


def select_object(name: str, doc_name: Optional[str] = None) -> dict:
    """Select an object by name."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj = doc.getObject(name)
        if obj is None:
            return _err(f"Object '{name}' not found")
        Gui.Selection.addSelection(obj)
        return _ok({"name": obj.Name, "label": obj.Label})
    except Exception as e:
        return _err(str(e))


def delete_object(name: str, doc_name: Optional[str] = None) -> dict:
    """Delete an object by name."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj = doc.getObject(name)
        if obj is None:
            return _err(f"Object '{name}' not found")
        doc.removeObject(name)
        doc.recompute()
        return _ok({"deleted": name})
    except Exception as e:
        return _err(str(e))


def rename_object(old_name: str, new_name: str, doc_name: Optional[str] = None) -> dict:
    """Rename an object (sets its Label)."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj = doc.getObject(old_name)
        if obj is None:
            return _err(f"Object '{old_name}' not found")
        obj.Label = new_name
        return _ok({"name": obj.Name, "label": obj.Label})
    except Exception as e:
        return _err(str(e))


def recompute(doc_name: Optional[str] = None) -> dict:
    """Recompute the document (update the model after changes)."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        doc.recompute()
        return _ok({"recomputed": True})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  PART PRIMITIVES (Part workbench)
# ═══════════════════════════════════════════════════════════════════════════════

def add_box(name: str, length: float, width: float, height: float,
            x: float = 0, y: float = 0, z: float = 0,
            doc_name: Optional[str] = None) -> dict:
    """Create a box primitive in the Part workbench."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        import Part
        box = doc.addObject("Part::Box", name)
        box.Length = length
        box.Width = width
        box.Height = height
        box.Placement.Base = App.Vector(x, y, z)
        doc.recompute()
        return _ok({"name": box.Name, "label": box.Label, "type": "Part::Box"})
    except Exception as e:
        return _err(str(e))


def add_cylinder(name: str, radius: float, height: float,
                 x: float = 0, y: float = 0, z: float = 0,
                 angle: float = 360, doc_name: Optional[str] = None) -> dict:
    """Create a cylinder primitive."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        cyl = doc.addObject("Part::Cylinder", name)
        cyl.Radius = radius
        cyl.Height = height
        cyl.Angle = angle
        cyl.Placement.Base = App.Vector(x, y, z)
        doc.recompute()
        return _ok({"name": cyl.Name, "label": cyl.Label, "type": "Part::Cylinder"})
    except Exception as e:
        return _err(str(e))


def add_sphere(name: str, radius: float,
               x: float = 0, y: float = 0, z: float = 0,
               doc_name: Optional[str] = None) -> dict:
    """Create a sphere primitive."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        sph = doc.addObject("Part::Sphere", name)
        sph.Radius = radius
        sph.Placement.Base = App.Vector(x, y, z)
        doc.recompute()
        return _ok({"name": sph.Name, "label": sph.Label, "type": "Part::Sphere"})
    except Exception as e:
        return _err(str(e))


def add_cone(name: str, radius1: float, radius2: float, height: float,
             x: float = 0, y: float = 0, z: float = 0,
             doc_name: Optional[str] = None) -> dict:
    """Create a cone primitive."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        cone = doc.addObject("Part::Cone", name)
        cone.Radius1 = radius1
        cone.Radius2 = radius2
        cone.Height = height
        cone.Placement.Base = App.Vector(x, y, z)
        doc.recompute()
        return _ok({"name": cone.Name, "label": cone.Label, "type": "Part::Cone"})
    except Exception as e:
        return _err(str(e))


def add_torus(name: str, radius1: float, radius2: float,
              x: float = 0, y: float = 0, z: float = 0,
              doc_name: Optional[str] = None) -> dict:
    """Create a torus primitive."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        torus = doc.addObject("Part::Torus", name)
        torus.Radius1 = radius1
        torus.Radius2 = radius2
        torus.Placement.Base = App.Vector(x, y, z)
        doc.recompute()
        return _ok({"name": torus.Name, "label": torus.Label, "type": "Part::Torus"})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  BOOLEAN OPERATIONS (Part workbench)
# ═══════════════════════════════════════════════════════════════════════════════

def boolean_union(name: str, objects: List[str], doc_name: Optional[str] = None) -> dict:
    """Boolean union (fuse) of multiple objects."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        if len(objects) < 2:
            return _err("Need at least 2 objects for union")
        fuse = doc.addObject("Part::MultiFuse", name)
        fuse.Shapes = [doc.getObject(o) for o in objects]
        doc.recompute()
        return _ok({"name": fuse.Name, "label": fuse.Label, "type": "Part::MultiFuse"})
    except Exception as e:
        return _err(str(e))


def boolean_difference(name: str, base: str, tool: str, doc_name: Optional[str] = None) -> dict:
    """Boolean difference (cut) — subtract tool from base."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        cut = doc.addObject("Part::Cut", name)
        cut.Base = doc.getObject(base)
        cut.Tool = doc.getObject(tool)
        doc.recompute()
        return _ok({"name": cut.Name, "label": cut.Label, "type": "Part::Cut"})
    except Exception as e:
        return _err(str(e))


def boolean_intersection(name: str, base: str, tool: str, doc_name: Optional[str] = None) -> dict:
    """Boolean intersection of two objects."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        common = doc.addObject("Part::Common", name)
        common.Base = doc.getObject(base)
        common.Tool = doc.getObject(tool)
        doc.recompute()
        return _ok({"name": common.Name, "label": common.Label, "type": "Part::Common"})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  TRANSFORMATIONS
# ═══════════════════════════════════════════════════════════════════════════════

def translate_object(name: str, x: float = 0, y: float = 0, z: float = 0,
                     doc_name: Optional[str] = None) -> dict:
    """Translate (move) an object to an absolute position."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj = doc.getObject(name)
        if obj is None:
            return _err(f"Object '{name}' not found")
        placement = obj.Placement
        placement.Base = App.Vector(x, y, z)
        obj.Placement = placement
        doc.recompute()
        return _ok({"name": obj.Name, "new_position": [x, y, z]})
    except Exception as e:
        return _err(str(e))


def rotate_object(name: str, axis: str = "z", angle: float = 0,
                  doc_name: Optional[str] = None) -> dict:
    """Rotate an object around an axis (x, y, or z) by angle in degrees."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj = doc.getObject(name)
        if obj is None:
            return _err(f"Object '{name}' not found")
        import math
        axis_map = {"x": App.Vector(1, 0, 0), "y": App.Vector(0, 1, 0), "z": App.Vector(0, 0, 1)}
        ax = axis_map.get(axis.lower(), App.Vector(0, 0, 1))
        rotation = App.Rotation(ax, angle)
        obj.Placement.Rotation = rotation * obj.Placement.Rotation
        doc.recompute()
        return _ok({"name": obj.Name, "axis": axis, "angle": angle})
    except Exception as e:
        return _err(str(e))


def scale_object(name: str, factor: float,
                 doc_name: Optional[str] = None) -> dict:
    """Scale an object uniformly."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj = doc.getObject(name)
        if obj is None:
            return _err(f"Object '{name}' not found")
        scale = doc.addObject("Part::Scale", f"{name}_scale")
        scale.XScale = factor
        scale.YScale = factor
        scale.ZScale = factor
        scale.Base = obj
        doc.recompute()
        return _ok({"name": scale.Name, "factor": factor})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  SKETCHER (2D sketches)
# ═══════════════════════════════════════════════════════════════════════════════

def new_sketch(name: str, plane: str = "XY", doc_name: Optional[str] = None) -> dict:
    """Create a new sketch on a plane (XY, XZ, or YZ)."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        sketch = doc.addObject("Sketcher::SketchObject", name)
        if plane.upper() == "XZ":
            sketch.Placement.Rotation = App.Rotation(App.Vector(1, 0, 0), 90)
        elif plane.upper() == "YZ":
            sketch.Placement.Rotation = App.Rotation(App.Vector(0, 1, 0), 90)
        doc.recompute()
        return _ok({"name": sketch.Name, "label": sketch.Label, "plane": plane})
    except Exception as e:
        return _err(str(e))


def add_line(sketch_name: str, x1: float, y1: float, x2: float, y2: float,
             doc_name: Optional[str] = None) -> dict:
    """Add a line to a sketch."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        sketch = doc.getObject(sketch_name)
        if sketch is None:
            return _err(f"Sketch '{sketch_name}' not found")
        import Part
        idx = sketch.addGeometry(
            Part.LineSegment(App.Vector(x1, y1, 0), App.Vector(x2, y2, 0)),
            False
        )
        doc.recompute()
        return _ok({"sketch": sketch.Name, "geometry_index": idx})
    except Exception as e:
        return _err(str(e))


def add_circle(sketch_name: str, cx: float, cy: float, radius: float,
               doc_name: Optional[str] = None) -> dict:
    """Add a circle to a sketch."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        sketch = doc.getObject(sketch_name)
        if sketch is None:
            return _err(f"Sketch '{sketch_name}' not found")
        import Part
        circle = Part.Circle(App.Vector(cx, cy, 0), App.Vector(0, 0, 1), radius)
        idx = sketch.addGeometry(circle, False)
        doc.recompute()
        return _ok({"sketch": sketch.Name, "geometry_index": idx})
    except Exception as e:
        return _err(str(e))


def add_rectangle(sketch_name: str, x: float, y: float, width: float, height: float,
                  doc_name: Optional[str] = None) -> dict:
    """Add a rectangle to a sketch."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        sketch = doc.getObject(sketch_name)
        if sketch is None:
            return _err(f"Sketch '{sketch_name}' not found")
        import Part
        corners = [
            App.Vector(x, y, 0),
            App.Vector(x + width, y, 0),
            App.Vector(x + width, y + height, 0),
            App.Vector(x, y + height, 0),
        ]
        idx = None
        for i in range(4):
            p1 = corners[i]
            p2 = corners[(i + 1) % 4]
            seg = Part.LineSegment(p1, p2)
            gi = sketch.addGeometry(seg, False)
            if idx is None:
                idx = gi
        doc.recompute()
        return _ok({"sketch": sketch.Name, "start_index": idx})
    except Exception as e:
        return _err(str(e))


def add_constraint(sketch_name: str, constraint_type: str,
                   *indices: int, value: Optional[float] = None,
                   doc_name: Optional[str] = None) -> dict:
    """Add a constraint to a sketch.

    Common constraint types:
      Coincident, Horizontal, Vertical, Parallel, Perpendicular,
      Tangent, Equal, Symmetric, Block,
      Distance, Radius, Diameter, Angle
    """
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        sketch = doc.getObject(sketch_name)
        if sketch is None:
            return _err(f"Sketch '{sketch_name}' not found")

        import Sketcher
        if constraint_type in ("Distance", "Radius", "Diameter", "Angle"):
            if value is None:
                return _err(f"Constraint '{constraint_type}' requires a value")
            c = Sketcher.Constraint(constraint_type, *indices, value)
        else:
            c = Sketcher.Constraint(constraint_type, *indices)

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
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        body = doc.addObject("PartDesign::Body", name)
        doc.recompute()
        return _ok({"name": body.Name, "label": body.Label, "type": "PartDesign::Body"})
    except Exception as e:
        return _err(str(e))


def _find_body_for(obj, doc) -> Optional[Any]:
    """Find the PartDesign Body that contains or should contain this object."""
    if hasattr(obj, 'InList') and obj.InList:
        for parent in obj.InList:
            if parent.TypeId == 'PartDesign::Body':
                return parent
    for o in doc.Objects:
        if o.TypeId == 'PartDesign::Body':
            return o
    return None


def _is_in_body(obj, body) -> bool:
    """Check if an object is already inside a specific Body."""
    if hasattr(obj, 'InList') and obj.InList:
        return body in obj.InList
    return False


def pad_feature(name: str, sketch_name: str, length: float,
                doc_name: Optional[str] = None) -> dict:
    """Create a Pad feature from a sketch (extrude)."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        sketch = doc.getObject(sketch_name)
        if sketch is None:
            return _err(f"Sketch '{sketch_name}' not found")
        body = _find_body_for(sketch, doc)
        if body is None:
            return _err("No PartDesign Body found — create one with add_body() first")
        if not _is_in_body(sketch, body):
            body.addObject(sketch)
        pad = body.newObject("PartDesign::Pad", name)
        pad.Profile = sketch
        pad.Length = length
        doc.recompute()
        return _ok({"name": pad.Name, "label": pad.Label, "length": length})
    except Exception as e:
        return _err(str(e))


def pocket_feature(name: str, sketch_name: str, length: float,
                   doc_name: Optional[str] = None) -> dict:
    """Create a Pocket feature (cut extrude)."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        sketch = doc.getObject(sketch_name)
        if sketch is None:
            return _err(f"Sketch '{sketch_name}' not found")
        body = _find_body_for(sketch, doc)
        if body is None:
            return _err("No PartDesign Body found — create one with add_body() first")
        if not _is_in_body(sketch, body):
            body.addObject(sketch)
        pocket = body.newObject("PartDesign::Pocket", name)
        pocket.Profile = sketch
        pocket.Length = length
        doc.recompute()
        return _ok({"name": pocket.Name, "label": pocket.Label, "length": length})
    except Exception as e:
        return _err(str(e))


def fillet_feature(name: str, edges: List[int], radius: float,
                   base_name: str, doc_name: Optional[str] = None) -> dict:
    """Create a Fillet feature on selected edges of a base object."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        base = doc.getObject(base_name)
        if base is None:
            return _err(f"Base object '{base_name}' not found")
        body = _find_body_for(base, doc)
        if body is None:
            return _err("No PartDesign Body found — create one with add_body() first")
        fillet = body.newObject("PartDesign::Fillet", name)
        fillet.Base = (base, [f"Edge{i}" for i in edges])
        fillet.Radius = radius
        doc.recompute()
        return _ok({"name": fillet.Name, "label": fillet.Label, "radius": radius})
    except Exception as e:
        return _err(str(e))


def chamfer_feature(name: str, edges: List[int], size: float,
                    base_name: str, doc_name: Optional[str] = None) -> dict:
    """Create a Chamfer feature on selected edges."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        base = doc.getObject(base_name)
        if base is None:
            return _err(f"Base object '{base_name}' not found")
        body = _find_body_for(base, doc)
        if body is None:
            return _err("No PartDesign Body found — create one with add_body() first")
        chamfer = body.newObject("PartDesign::Chamfer", name)
        chamfer.Base = (base, [f"Edge{i}" for i in edges])
        chamfer.Size = size
        doc.recompute()
        return _ok({"name": chamfer.Name, "label": chamfer.Label, "size": size})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  VIEW CONTROL
# ═══════════════════════════════════════════════════════════════════════════════

def fit_view() -> dict:
    """Fit all objects in the current view."""
    try:
        av = Gui.activeDocument().activeView()
        av.fitAll()
        return _ok({"action": "fit_view"})
    except Exception as e:
        return _err(str(e))


def set_view(view_name: str) -> dict:
    """Set the camera view. Options: isometric, front, top, right, left, rear, bottom."""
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
        method = method_map.get(view_name.lower(), "viewIsometric")
        getattr(av, method)()
        return _ok({"view": view_name})
    except Exception as e:
        return _err(str(e))


def screenshot(path: str) -> dict:
    """Capture a screenshot of the current 3D view."""
    try:
        view = Gui.activeDocument().activeView()
        view.saveImage(path)
        return _ok({"path": path})
    except Exception as e:
        return _err(str(e))


def set_visibility(name: str, visible: bool, doc_name: Optional[str] = None) -> dict:
    """Show or hide an object."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj = doc.getObject(name)
        if obj is None:
            return _err(f"Object '{name}' not found")
        if hasattr(obj, "ViewObject"):
            obj.ViewObject.Visibility = visible
        return _ok({"name": name, "visible": visible})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  IMPORT / EXPORT
# ═══════════════════════════════════════════════════════════════════════════════

def export_step(path: str, objects: Optional[List[str]] = None,
                doc_name: Optional[str] = None) -> dict:
    """Export objects as STEP file. If objects is None, exports all."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        if objects is None:
            objs = doc.Objects
        else:
            objs = [doc.getObject(o) for o in objects]
            if None in objs:
                return _err("One or more objects not found")
        import Import
        Import.export(objs, path)
        return _ok({"path": path, "format": "STEP", "count": len(objs)})
    except Exception as e:
        return _err(str(e))


def export_stl(path: str, objects: Optional[List[str]] = None,
               doc_name: Optional[str] = None) -> dict:
    """Export objects as STL file. Only objects with a Shape are exported."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        if objects is None:
            objs = doc.Objects
        else:
            objs = [doc.getObject(o) for o in objects]
            if None in objs:
                return _err("One or more objects not found")
        import Mesh
        mesh_objs = []
        for obj in objs:
            if hasattr(obj, "Shape") and obj.Shape is not None:
                try:
                    mesh = Mesh.Mesh(obj.Shape.tessellate(0.1))
                    mesh_objs.append(mesh)
                except Exception:
                    pass
        if not mesh_objs:
            return _err("No meshable objects found — try exporting Part workbench objects (boxes, cylinders, etc.)")
        # Combine into a single mesh and write it directly. Mesh.export([mesh])
        # rejects bare Mesh objects on FreeCAD 1.0, while Mesh.write() works on
        # every version.
        combined = mesh_objs[0]
        for extra in mesh_objs[1:]:
            combined.addMesh(extra)
        combined.write(path)
        return _ok({"path": path, "format": "STL", "count": len(mesh_objs)})
    except Exception as e:
        return _err(str(e))


def import_step(path: str, doc_name: Optional[str] = None) -> dict:
    """Import a STEP file."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        import Import
        Import.insert(path, doc.Name)
        doc.recompute()
        return _ok({"path": path, "format": "STEP"})
    except Exception as e:
        return _err(str(e))


def import_stl(path: str, doc_name: Optional[str] = None) -> dict:
    """Import an STL file."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        import Mesh
        Mesh.insert(path, doc.Name)
        doc.recompute()
        return _ok({"path": path, "format": "STL"})
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  MEASUREMENT
# ═══════════════════════════════════════════════════════════════════════════════

def measure_distance(name1: str, name2: str, doc_name: Optional[str] = None) -> dict:
    """Measure the distance between two objects."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj1 = doc.getObject(name1)
        obj2 = doc.getObject(name2)
        if obj1 is None or obj2 is None:
            return _err("One or both objects not found")
        dist = obj1.Shape.distToShape(obj2.Shape)[0]
        return _ok({"distance": dist, "units": "mm"})
    except Exception as e:
        return _err(str(e))


def get_bounding_box(name: str, doc_name: Optional[str] = None) -> dict:
    """Get the bounding box of an object."""
    try:
        doc = App.getDocument(doc_name) if doc_name else App.ActiveDocument
        if doc is None:
            return _err("No active document")
        obj = doc.getObject(name)
        if obj is None:
            return _err(f"Object '{name}' not found")
        bb = obj.Shape.BoundBox
        return _ok({
            "min": [bb.XMin, bb.YMin, bb.ZMin],
            "max": [bb.XMax, bb.YMax, bb.ZMax],
            "center": [bb.Center.x, bb.Center.y, bb.Center.z],
            "dimensions": [bb.XLength, bb.YLength, bb.ZLength],
        })
    except Exception as e:
        return _err(str(e))


# ═══════════════════════════════════════════════════════════════════════════════
#  WORKBENCH SWITCHING
# ═══════════════════════════════════════════════════════════════════════════════

def activate_workbench(name: str) -> dict:
    """Activate a FreeCAD workbench by name.

    Common names: PartWorkbench, PartDesignWorkbench, SketcherWorkbench,
    DraftWorkbench, MeshWorkbench, ArchWorkbench, SpreadsheetWorkbench,
    TechDrawWorkbench, AssemblyWorkbench, FemWorkbench, CAMWorkbench.
    """
    try:
        Gui.activateWorkbench(name)
        return _ok({"workbench": name})
    except Exception as e:
        return _err(str(e))


def list_workbenches() -> dict:
    """List all available workbenches."""
    try:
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
#  UNIFIED EXECUTION DISPATCHER
# ═══════════════════════════════════════════════════════════════════════════════

# Cache of the full method table so we don't rebuild it on every call.
_ALL_METHODS = None


def _get_all_methods_cached():
    """Return the full method table, building it once and caching."""
    global _ALL_METHODS
    if _ALL_METHODS is None:
        _ALL_METHODS = get_all_methods()
    return _ALL_METHODS


def execute(action, params=None):
    """Unified entry point for all FreeCAD operations.

    This is the single method exposed to SONG. The LLM (or a human) calls it
    with an `action` name and a `params` dict, and it dispatches to the
    correct wrapper function.

    Args:
        action: The operation name, e.g. "add_box", "pad_feature", "get_objects".
                May be given with or without the "freecad." prefix.
        params: Optional dict of keyword arguments for the action.

    Returns:
        The result of the action, or a structured error dict.
    """
    if params is None:
        params = {}

    if not isinstance(action, str) or not action:
        return {
            "error": "Invalid action: must be a non-empty string",
            "hint": "Call freecad.list_actions to see available operations",
        }

    action = action.strip()
    if action.startswith("freecad."):
        action = action[len("freecad."):]

    methods = _get_all_methods_cached()

    fn = methods.get("freecad." + action)
    if fn is None:
        fn = methods.get(action)

    if fn is None:
        suggestions = [m[len("freecad."):] for m in methods if m.startswith("freecad.")]
        close = [s for s in suggestions if action in s or s in action][:5]
        hint = f"Unknown action '{action}'."
        if close:
            hint += f" Did you mean: {', '.join(close)}?"
        else:
            hint += " Call freecad.list_actions to see all available operations."
        return {"error": f"Unknown action: {action}", "hint": hint}

    try:
        if isinstance(params, dict):
            return fn(**params)
        elif isinstance(params, (list, tuple)):
            return fn(*params)
        else:
            return fn(params)
    except TypeError as e:
        return {
            "error": f"Invalid parameters for '{action}': {e}",
            "hint": "Check the parameter names and types in the reference docs",
        }
    except Exception as e:
        return {
            "error": f"{type(e).__name__}: {e}",
            "action": action,
            "hint": "See freecad_reference.md for correct usage",
        }


def list_actions():
    """Return a list of all available action names (without the 'freecad.' prefix)."""
    methods = _get_all_methods_cached()
    return sorted(m[len("freecad."):] for m in methods if m.startswith("freecad."))


def get_all_methods():
    """Return a dict of {method_name: callable} for JSON-RPC registration."""
    return {
        # Document management
        "freecad.create_document": create_document,
        "freecad.get_document": get_document,
        "freecad.get_objects": get_objects,
        "freecad.select_object": select_object,
        "freecad.delete_object": delete_object,
        "freecad.rename_object": rename_object,
        "freecad.recompute": recompute,
        # Part primitives
        "freecad.add_box": add_box,
        "freecad.add_cylinder": add_cylinder,
        "freecad.add_sphere": add_sphere,
        "freecad.add_cone": add_cone,
        "freecad.add_torus": add_torus,
        # Boolean operations
        "freecad.boolean_union": boolean_union,
        "freecad.boolean_difference": boolean_difference,
        "freecad.boolean_intersection": boolean_intersection,
        # Transformations
        "freecad.translate_object": translate_object,
        "freecad.rotate_object": rotate_object,
        "freecad.scale_object": scale_object,
        # Sketcher
        "freecad.new_sketch": new_sketch,
        "freecad.add_line": add_line,
        "freecad.add_circle": add_circle,
        "freecad.add_rectangle": add_rectangle,
        "freecad.add_constraint": add_constraint,
        # PartDesign
        "freecad.add_body": add_body,
        "freecad.pad_feature": pad_feature,
        "freecad.pocket_feature": pocket_feature,
        "freecad.fillet_feature": fillet_feature,
        "freecad.chamfer_feature": chamfer_feature,
        # View control
        "freecad.fit_view": fit_view,
        "freecad.set_view": set_view,
        "freecad.screenshot": screenshot,
        "freecad.set_visset_minimized": window_set_minimized,
        "freecad.window.embed": window_embed,
        "freecad.window.release": window_release,
    }


def get_public_methods():
    """Return the public JSON-RPC method table exposed to SONG.

    This is intentionally a SINGLE method (`freecad.execute`) plus a few
    meta/helper methods, so SONG shows ONE tool entry instead of 40+.

    Window-control methods are also exposed (without the "freecad." prefix)
    so SONG's native-embedding bridge can dock/undock the FreeCAD window.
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
