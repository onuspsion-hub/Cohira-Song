"""properties — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def set_custom_property(name, key, value):
    """Set a custom property on an object. Returns the property value."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    obj[key] = value
    return {"name": name, "key": key, "value": obj[key]}



def get_custom_property(name, key):
    """Get a custom property from an object. Returns the value or error."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if key not in obj:
        return _err(f"Custom property '{key}' not found on '{name}'. Existing: {[k for k in obj.keys() if k not in ('_RNA_UI', 'cycles')]}")
    return {"name": name, "key": key, "value": obj[key]}



def get_custom_properties(name):
    """List all custom properties on an object (excluding internal RNA/cycles keys)."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    return {k: obj[k] for k in obj.keys() if k not in ('_RNA_UI', 'cycles')}


# ═══════════════════════════════════════════════════════════════════════════
# ACTIONS & NLA (animation polish)
# ═══════════════════════════════════════════════════════════════════════════

