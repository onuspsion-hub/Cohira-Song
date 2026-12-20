"""shape_keys — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def add_shape_key(name, key_name='Key 1'):
    """Add a shape key (morph target) to a mesh. Returns the key name."""
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if not obj.data.shape_keys:
        obj.shape_key_add(name='Basis')
    key = obj.shape_key_add(name=key_name)
    return key.name



def set_shape_key_value(name, key_name, value=1.0):
    """Set a shape key's influence value (0.0-1.0). Returns the new value."""
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH' or not obj.data.shape_keys:
        return _err(f"Object '{name}' has no shape keys. Use add_shape_key first.")
    kb = obj.data.shape_keys.key_blocks.get(key_name)
    if not kb:
        return _err(f"Shape key '{key_name}' not found. Existing: {[k.name for k in obj.data.shape_keys.key_blocks]}")
    kb.value = value
    return {"key": key_name, "value": kb.value}



def keyframe_shape_key(name, key_name, value, frame=None):
    """Set a shape key's value and keyframe it (for facial animation).

    value: 0.0-1.0 influence at this frame.
    frame: optional frame number (uses current frame if omitted).
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH' or not obj.data.shape_keys:
        return _err(f"Object '{name}' has no shape keys. Use add_shape_key first.")
    kb = obj.data.shape_keys.key_blocks.get(key_name)
    if not kb:
        return _err(f"Shape key '{key_name}' not found. Existing: {[k.name for k in obj.data.shape_keys.key_blocks]}")
    kb.value = value
    if frame is not None:
        kb.keyframe_insert(data_path="value", frame=frame)
    else:
        kb.keyframe_insert(data_path="value")
    return {"key": key_name, "value": kb.value, "frame": frame if frame is not None else bpy.context.scene.frame_current}



def get_shape_keys(name):
    """List all shape keys on a mesh with their current values."""
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH' or not obj.data.shape_keys:
        return []
    return [{"name": k.name, "value": k.value} for k in obj.data.shape_keys.key_blocks]


# ═══════════════════════════════════════════════════════════════════════════
# UV MAPPING
# ═══════════════════════════════════════════════════════════════════════════

