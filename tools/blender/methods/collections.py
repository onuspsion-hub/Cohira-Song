"""collections — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def create_collection(name):
    """Create a new collection. Returns the collection name."""
    if name in bpy.data.collections:
        return _err(f"Collection '{name}' already exists")
    coll = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(coll)
    return coll.name



def add_to_collection(obj_name, collection_name):
    """Add an object to a collection. Returns True."""
    obj = bpy.data.objects.get(obj_name)
    coll = bpy.data.collections.get(collection_name)
    if not obj:
        return _err(f"Object '{obj_name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if not coll:
        return _err(f"Collection '{collection_name}' not found. Existing: {[c.name for c in bpy.data.collections]}")
    if obj.name not in coll.objects:
        coll.objects.link(obj)
    return True



def get_collections():
    """List all collections in the scene."""
    return [c.name for c in bpy.data.collections]


# ═══════════════════════════════════════════════════════════════════════════
# WINDOW CONTROL (for SONG panel embedding)
# ═══════════════════════════════════════════════════════════════════════════

