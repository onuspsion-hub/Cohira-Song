# -*- coding: utf-8 -*-
"""
meshlab_core.py — PyMeshLab state + filter plumbing for the SONG MeshLab tool.

Holds a single working MeshSet (the "current mesh") plus the metadata needed to
round-trip a textured mesh:

  * the path the mesh was loaded from,
  * the directory its extracted texture was written to,
  * the texture key MeshLab gave it (usually "texture_0").

PyMeshLab quirks handled here (all verified against pymeshlab 2025.7.post1):

  * **Strict parameter types** — several filters reject a plain Python float and
    demand ``ml.PureValue(x)`` / ``ml.PercentageValue(x)``. ``call()`` retries a
    failed call by wrapping offending values.
  * **GLB textures are embedded with no filename**, so ``save_current_mesh``
    with ``save_textures=True`` raises "Image /tmp/texture_0 cannot be saved".
    We extract the texture ourselves via ``mesh.textures()`` and write it beside
    the OBJ, then fix the MTL's ``map_Kd`` to point at it.
  * **Axis frame** — MeshLab loads GLB Y-up while Blender is Z-up. Selection
    conditions are evaluated in MeshLab's frame; ``inspect()`` reports the bbox
    so the caller can translate.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

try:
    import pymeshlab as ml
except Exception as exc:  # pragma: no cover - surfaced to the model via check_deps
    ml = None
    _IMPORT_ERROR = str(exc)
else:
    _IMPORT_ERROR = None

# Formats MeshLab can actually SAVE (glb/gltf/fbx raise "Unknown format").
SAVE_FORMATS = ("obj", "ply", "stl", "dae", "3ds", "off")
# Formats it can load.
LOAD_FORMATS = ("obj", "ply", "stl", "off", "dae", "3ds", "glb", "gltf", "fbx")

_work_dir = Path(tempfile.gettempdir()) / "song_meshlab"


class MeshLabState:
    """One working MeshSet plus the bookkeeping for textured round-trips."""

    def __init__(self) -> None:
        self.ms = None
        self.source_path: Optional[str] = None
        self.texture_dir: Optional[Path] = None
        self.texture_files: List[str] = []
        # ── preview bookkeeping ─────────────────────────────────────────
        # A preview is a duplicate of the committed mesh inside the SAME
        # MeshSet (pymeshlab has no vertex setter, so the only way to show an
        # uncommitted result is a second mesh). `preview_id` is its mesh id;
        # the committed mesh keeps its own id.
        self.preview_id: Optional[int] = None
        self.committed_id: Optional[int] = None
        self.preview_label: str = ""
        # the last select_by_condition expression, so a selection can be
        # rebuilt after a filter clears it (pymeshlab has no selection setter)
        self.last_condition: Optional[str] = None

    # ── availability ────────────────────────────────────────────────────

    def available(self) -> bool:
        return ml is not None

    def require(self) -> None:
        if ml is None:
            raise RuntimeError(
                f"pymeshlab is not importable: {_IMPORT_ERROR}. "
                "Install it with `pip install pymeshlab`."
            )
        if self.ms is None:
            raise RuntimeError(
                "No mesh loaded. Call load_mesh(path) first."
            )

    # ── load / save ─────────────────────────────────────────────────────

    def load(self, path: str) -> Dict[str, Any]:
        if ml is None:
            raise RuntimeError(f"pymeshlab is not importable: {_IMPORT_ERROR}")
        source = Path(path).expanduser()
        if not source.is_file():
            raise FileNotFoundError(f"Mesh file not found: {source}")

        ext = source.suffix.lower().lstrip(".")
        if ext not in LOAD_FORMATS:
            raise ValueError(
                f"Unsupported mesh format '.{ext}'. "
                f"Loadable: {', '.join(LOAD_FORMATS)}"
            )

        ms = ml.MeshSet()
        ms.load_new_mesh(str(source))
        self.ms = ms
        self.source_path = str(source)
        # a freshly loaded mesh has no preview yet
        self.preview_id = None
        self.committed_id = ms.current_mesh_id()
        self.preview_label = ""

        # Extract any embedded textures to a directory we control so a later
        # save() can write them beside the OBJ.
        self.texture_dir = _work_dir / source.stem
        self.texture_dir.mkdir(parents=True, exist_ok=True)
        self.texture_files = []
        try:
            textures = ms.current_mesh().textures()
        except Exception:
            textures = {}
        for key, image in textures.items():
            try:
                # The key is usually "texture_0" (no extension) for an embedded
                # GLB texture, but "texture_0.png" once it has been written to
                # disk and reloaded — don't double the extension.
                name = key if Path(key).suffix.lower() in (".png", ".jpg", ".jpeg", ".bmp", ".tga") else f"{key}.png"
                out = self.texture_dir / name
                image.save(str(out))
                self.texture_files.append(out.name)
            except Exception:
                pass

        return self.summary()

    def summary(self) -> Dict[str, Any]:
        """Compact description of the current mesh."""
        self.require()
        mesh = self.ms.current_mesh()
        verts = np.asarray(mesh.vertex_matrix(), dtype=float)
        if verts.size:
            bmin = verts.min(axis=0).round(4).tolist()
            bmax = verts.max(axis=0).round(4).tolist()
            extent = (verts.max(axis=0) - verts.min(axis=0)).round(4).tolist()
        else:
            bmin = bmax = extent = [0.0, 0.0, 0.0]
        return {
            "source": self.source_path,
            "vertices": int(mesh.vertex_number()),
            "faces": int(mesh.face_number()),
            "bbox": {"min": bmin, "max": bmax, "extent": extent},
            "axis_note": (
                "MeshLab loads GLB Y-up; Blender is Z-up. "
                "Selection conditions use THIS bbox's frame."
            ),
            "has_wedge_tex_coord": bool(mesh.has_wedge_tex_coord()),
            "texture_count": int(mesh.texture_number()),
            "texture_files": list(self.texture_files),
            "texture_dir": str(self.texture_dir) if self.texture_dir else None,
        }

    def save(self, path: str, fmt: Optional[str] = None) -> Dict[str, Any]:
        self.require()
        out = Path(path).expanduser()
        fmt = (fmt or out.suffix.lstrip(".") or "obj").lower()
        if fmt not in SAVE_FORMATS:
            raise ValueError(
                f"MeshLab cannot save '.{fmt}'. Saveable formats: "
                f"{', '.join(SAVE_FORMATS)}. "
                "GLB/GLTF/FBX are NOT writable - save OBJ (keeps the texture) "
                "and import that into Blender."
            )
        out = out.with_suffix("." + fmt)
        out.parent.mkdir(parents=True, exist_ok=True)

        ms = self.ms
        try:
            if fmt == "obj":
                # Write geometry + material, but never let MeshLab try to write
                # the texture itself (embedded GLB textures have no filename and
                # it raises). We write the PNGs beside the OBJ and fix map_Kd.
                ms.save_current_mesh(str(out), save_textures=False)
                self._wire_textures(out)
            else:
                ms.save_current_mesh(str(out))
        except Exception as exc:
            raise RuntimeError(f"Could not save mesh to {out}: {exc}")

        result: Dict[str, Any] = {
            "path": str(out),
            "format": fmt,
            "bytes": out.stat().st_size if out.exists() else 0,
            "textures_written": [],
        }
        for name in self.texture_files:
            if (out.parent / name).exists():
                result["textures_written"].append(name)
        return result

    def _wire_textures(self, obj_path: Path) -> None:
        """Copy extracted textures next to the OBJ and fix the MTL map_Kd."""
        if not self.texture_files or self.texture_dir is None:
            return
        written = []
        for name in self.texture_files:
            src = self.texture_dir / name
            if src.exists():
                dst = obj_path.parent / name
                if dst != src:
                    dst.write_bytes(src.read_bytes())
                written.append(name)

        mtl = obj_path.with_suffix(".obj.mtl")
        if not mtl.exists():
            mtl = obj_path.with_suffix(".mtl")
        if mtl.exists() and written:
            text = mtl.read_text(errors="replace")
            fixed = []
            for line in text.splitlines():
                if line.strip().startswith("map_Kd"):
                    # MeshLab writes `map_Kd texture_0` (no extension) — point
                    # it at the PNG we actually wrote.
                    fixed.append(f"map_Kd {written[0]}")
                else:
                    fixed.append(line)
            mtl.write_text("\n".join(fixed) + "\n")

    # ── selection snapshot / restore ────────────────────────────────────

    def snapshot_selection(self):
        """Return the current vertex selection as a bool array (or None)."""
        try:
            return np.asarray(
                self.ms.current_mesh().vertex_selection_array(), dtype=bool).copy()
        except Exception:
            return None

    def restore_selection(self, snapshot) -> bool:
        """Re-apply a selection snapshot by re-running the condition is NOT
        possible (we only have the array), so instead we re-select using the
        stored condition. Returns True if a condition was available.

        NOTE: pymeshlab exposes no vertex-selection setter, so the only way to
        restore a selection is to re-run `compute_selection_by_condition_per_vertex`
        with the original expression. That is why we keep `last_condition`.
        """
        if not self.last_condition:
            return False
        try:
            self.ms.apply_filter(
                "compute_selection_by_condition_per_vertex",
                condselect=self.last_condition)
            return True
        except Exception:
            return False

    # ── preview (non-destructive trial of a filter) ─────────────────────

    def has_preview(self) -> bool:
        return self.preview_id is not None

    def _drop_preview(self) -> None:
        """Delete the preview mesh, if any, and return to the committed mesh."""
        if self.preview_id is None:
            return
        ms = self.ms
        try:
            if ms.current_mesh_id() != self.preview_id:
                ms.set_current_mesh(self.preview_id)
            ms.delete_current_mesh()
        except Exception:
            pass
        self.preview_id = None
        self.preview_label = ""
        try:
            ms.set_current_mesh(self.committed_id if self.committed_id is not None else 0)
        except Exception:
            pass

    def preview_begin(self) -> None:
        """Start a preview: duplicate the committed mesh and work on the copy."""
        self.require()
        if self.preview_id is not None:
            # already previewing — reuse it (callers reset first if they want)
            return
        ms = self.ms
        self.committed_id = ms.current_mesh_id()
        ms.generate_copy_of_current_mesh()
        self.preview_id = ms.current_mesh_id()

    def preview_commit(self) -> None:
        """Make the preview permanent: delete the original, keep the copy."""
        if self.preview_id is None:
            return
        ms = self.ms
        original = self.committed_id
        # the preview must be current so it survives
        if ms.current_mesh_id() != self.preview_id:
            ms.set_current_mesh(self.preview_id)
        if original is not None and original != self.preview_id:
            ms.set_current_mesh(original)
            ms.delete_current_mesh()
        self.committed_id = self.preview_id
        self.preview_id = None
        self.preview_label = ""
        try:
            ms.set_current_mesh(self.committed_id)
        except Exception:
            pass

    def preview_discard(self) -> None:
        """Throw the preview away and return to the committed mesh."""
        self._drop_preview()

    def active_mesh(self):
        """The mesh the viewer should show: the preview when one exists."""
        self.require()
        ms = self.ms
        if self.preview_id is not None:
            try:
                ms.set_current_mesh(self.preview_id)
            except Exception:
                pass
        return ms.current_mesh()

    # ── selection ───────────────────────────────────────────────────────

    def selection_count(self) -> int:
        try:
            sel = self.ms.current_mesh().vertex_selection_array()
            return int(np.asarray(sel).sum())
        except Exception:
            return 0

    # ── generic filter call with typed-value retry ──────────────────────

    def call(self, filter_name: str, **kwargs) -> Any:
        """Invoke a PyMeshLab filter, coercing strict parameter types on retry.

        PyMeshLab raises when a filter wants ``ml.PureValue`` / ``ml.PercentageValue``
        and gets a bare float. We retry once with numeric values wrapped.
        """
        self.require()
        try:
            return self.ms.apply_filter(filter_name, **kwargs)
        except Exception as exc:
            msg = str(exc)
            if "PureValue" not in msg and "PercentageValue" not in msg:
                raise
            wrapped = {}
            for key, value in kwargs.items():
                if isinstance(value, (int, float)) and not isinstance(value, bool):
                    wrapped[key] = (
                        ml.PercentageValue(float(value))
                        if "PercentageValue" in msg
                        else ml.PureValue(float(value))
                    )
                else:
                    wrapped[key] = value
            return self.ms.apply_filter(filter_name, **wrapped)

    # ── info ────────────────────────────────────────────────────────────

    def topological(self) -> Dict[str, Any]:
        """Topology measures.

        NOTE: get_topological_measures() CLEARS the vertex selection as a side
        effect (verified). Since inspect() is meant to be read-only, rebuild
        the selection from the stored condition afterwards.
        """
        self.require()
        had = self.selection_count()
        try:
            tm = self.ms.get_topological_measures()
            out = {}
            for key in dir(tm):
                if key.startswith("_"):
                    continue
                value = getattr(tm, key)
                if callable(value):
                    continue
                out[key] = value
            if had:
                self.restore_selection(None)
            return out
        except Exception as exc:
            if had:
                self.restore_selection(None)
            return {"error": str(exc)}

    def geometric(self) -> Dict[str, Any]:
        """Geometric measures (also selection-preserving — see topological())."""
        self.require()
        had = self.selection_count()
        try:
            gm = self.ms.get_geometric_measures()
            out = {}
            for key in dir(gm):
                if key.startswith("_"):
                    continue
                value = getattr(gm, key)
                if callable(value):
                    continue
                try:
                    out[key] = float(value) if not isinstance(value, (list, dict)) else value
                except Exception:
                    out[key] = str(value)
            if had:
                self.restore_selection(None)
            return out
        except Exception as exc:
            if had:
                self.restore_selection(None)
            return {"error": str(exc)}


def filter_names() -> List[str]:
    """All PyMeshLab filters available in this build."""
    if ml is None:
        return []
    ms = ml.MeshSet()
    return sorted(
        name for name in dir(ms)
        if not name.startswith("_") and callable(getattr(ms, name))
    )
