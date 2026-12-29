# -*- coding: utf-8 -*-
"""
meshlab_viewer.py — live viewer endpoints for the MeshLab tool.

SONG renders a `windowType: "webview"` tool in a WebContentsView pointed at the
tool's own port, so the MeshLab bridge serves a small three.js page there:

    GET /               the viewer HTML
    GET /three.min.js   vendored renderer (no runtime network dependency)
    GET /api/state      JSON: mesh stats + revision + selected count
    GET /api/geometry   JSON: positions / normals / uv / indices / selection
    GET /api/texture    the extracted texture PNG
    POST /api/invert    invert the vertex selection
    POST /api/clear     clear the vertex selection

The viewer polls /api/state every ~1.2 s. `revision` bumps whenever the mesh
changes (load, filter, selection), so the page only re-fetches geometry when it
actually needs to — a 532k-vertex mesh is ~19 MB of JSON.
"""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any, Dict, Optional

import numpy as np

HERE = Path(__file__).resolve().parent
UI_DIR = HERE / "ui"
VIEWER_HTML = UI_DIR / "viewer.html"
THREE_JS = HERE / "three.min.js"


class ViewerState:
    """Shared between the action surface and the HTTP viewer endpoints."""

    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.revision = 0
        # cached geometry payload for the current revision
        self._cache_rev = -1
        self._cache: Optional[Dict[str, Any]] = None
        # request counters — lets a caller confirm the page is actually loaded
        # and polling (a webview that never connected shows 0 hits here)
        self.hits: Dict[str, int] = {}
        self.last_hit: Optional[float] = None

    def record(self, path: str) -> None:
        with self.lock:
            self.hits[path] = self.hits.get(path, 0) + 1
            self.last_hit = time.time()

    def stats(self) -> Dict[str, Any]:
        with self.lock:
            return {
                "hits": dict(self.hits),
                "last_hit_age_s": (
                    round(time.time() - self.last_hit, 1) if self.last_hit else None
                ),
                "viewer_connected": bool(self.hits.get("/", 0)),
            }

    def bump(self) -> None:
        """Mark the mesh as changed (called after every mutation)."""
        with self.lock:
            self.revision += 1
            self._cache = None
            self._cache_rev = -1


VIEW = ViewerState()


def _mesh():
    """The active MeshLab state (imported lazily to avoid a cycle)."""
    import meshlab_methods
    return meshlab_methods.STATE


def viewer_version() -> str:
    """Fingerprint of the served viewer page.

    The webview keeps its old DOM when the tool is updated/restarted, and since
    the page keeps polling it never reloads on its own. Including a fingerprint
    of viewer.html in /api/state lets the page notice it is stale and reload.
    """
    try:
        data = VIEWER_HTML.read_bytes()
    except Exception:
        return ""
    import hashlib
    return hashlib.sha1(data).hexdigest()[:12]


def state_payload() -> Dict[str, Any]:
    """Lightweight status for the viewer's poll loop."""
    st = _mesh()
    if st.ms is None:
        return {"loaded": False, "revision": VIEW.revision, "selected": 0,
                "viewer_version": viewer_version()}
    try:
        # The viewer shows the PREVIEW when one exists (that is the whole
        # point — the user sees the trial result before committing it).
        mesh = st.active_mesh()
        verts = int(mesh.vertex_number())
        faces = int(mesh.face_number())
        sel = st.selection_count()
        tex = bool(st.texture_files)
    except Exception as exc:
        return {"loaded": False, "error": str(exc), "revision": VIEW.revision, "selected": 0}
    return {
        "loaded": True,
        "revision": VIEW.revision,
        "source": st.source_path,
        "vertices": verts,
        "faces": faces,
        "selected": sel,
        "texture_url": "/api/texture" if tex else None,
        "preview": st.has_preview(),
        "preview_label": st.preview_label or None,
        "viewer_version": viewer_version(),
    }


def geometry_payload() -> Dict[str, Any]:
    """Full geometry for the viewer (cached per revision).

    Arrays are sent as flat JSON lists. For a 532k-vertex mesh that is ~19 MB
    of JSON, which the Electron webview handles fine; it is only fetched when
    the revision changes.
    """
    st = _mesh()
    if st.ms is None:
        return {"error": "No mesh loaded."}

    with VIEW.lock:
        if VIEW._cache_rev == VIEW.revision and VIEW._cache is not None:
            return VIEW._cache

        mesh = st.active_mesh()
        # Round to 4-5 decimals: at model scale (a 1 m character) that is well
        # under a tenth of a millimetre, and it roughly halves the JSON size.
        positions = np.round(np.asarray(mesh.vertex_matrix(), dtype=float), 5).ravel().tolist()

        normals: list = []
        try:
            n = np.asarray(mesh.vertex_normal_matrix(), dtype=float)
            if n.size:
                normals = np.round(n, 3).ravel().tolist()
        except Exception:
            pass

        uv: list = []
        try:
            # MeshLab stores texture coords per WEDGE (per face-corner), which
            # is 4.17M values for a 532k-vertex mesh — far too much to ship to
            # the viewer as JSON, and three.js wants per-vertex UVs anyway.
            # Transfer them to per-vertex once (532k x 2) and send that.
            if not mesh.has_vertex_tex_coord() and mesh.has_wedge_tex_coord():
                st.ms.compute_texcoord_transfer_wedge_to_vertex()
                mesh = st.active_mesh()
            if mesh.has_vertex_tex_coord():
                vt = np.asarray(mesh.vertex_tex_coord_matrix(), dtype=float)
                if vt.size:
                    uv = np.round(vt, 5).ravel().tolist()
        except Exception:
            uv = []

        indices = np.asarray(mesh.face_matrix(), dtype=np.int64).ravel().tolist()

        sel = np.flatnonzero(np.asarray(mesh.vertex_selection_array())).tolist()

        v = np.asarray(mesh.vertex_matrix(), dtype=float)
        if v.size:
            bounds = {"min": v.min(axis=0).tolist(), "max": v.max(axis=0).tolist()}
        else:
            bounds = {"min": [0, 0, 0], "max": [0, 0, 0]}

        payload = {
            "revision": VIEW.revision,
            "positions": positions,
            "normals": normals,
            "uv": uv,
            "indices": indices,
            "selection": sel,
            "bounds": bounds,
            "texture_url": "/api/texture" if st.texture_files else None,
            "preview": st.has_preview(),
            "preview_label": st.preview_label or None,
        }
        VIEW._cache = payload
        VIEW._cache_rev = VIEW.revision
        return payload


def texture_path() -> Optional[Path]:
    """Path to the extracted texture PNG, if any."""
    st = _mesh()
    if not st.texture_files or st.texture_dir is None:
        return None
    candidate = st.texture_dir / st.texture_files[0]
    return candidate if candidate.exists() else None
