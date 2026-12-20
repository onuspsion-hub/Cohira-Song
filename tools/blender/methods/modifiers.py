"""modifiers — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def modifier_add(obj_name, modifier_type):
    """Add a modifier to an object. Returns modifier name."""
    obj = bpy.data.objects.get(obj_name)
    if obj:
        mod = obj.modifiers.new(name=modifier_type, type=modifier_type)
        return mod.name if mod else None
    return None



def modifier_remove(obj_name, modifier_name):
    """Remove a modifier from an object."""
    obj = bpy.data.objects.get(obj_name)
    if obj and modifier_name in obj.modifiers:
        obj.modifiers.remove(obj.modifiers[modifier_name])
        return True
    return False



def modifier_apply(obj_name, modifier_name):
    """Apply a modifier permanently (destructive — bakes the effect into the mesh)."""
    obj = bpy.data.objects.get(obj_name)
    if obj and modifier_name in obj.modifiers:
        bpy.context.view_layer.objects.active = obj
        try:
            bpy.ops.object.modifier_apply(modifier=modifier_name)
            return True
        except RuntimeError as e:
            return {"error": str(e), "function": "modifier_apply"}
    return False



def modifier_apply_all(obj_name):
    """Apply all modifiers on an object (destructive)."""
    obj = bpy.data.objects.get(obj_name)
    if obj:
        bpy.context.view_layer.objects.active = obj
        for mod in list(obj.modifiers):
            try:
                bpy.ops.object.modifier_apply(modifier=mod.name)
            except RuntimeError:
                pass
        return True
    return False



def modifier_list(obj_name):
    """List all modifiers on an object with their types and enabled state."""
    obj = bpy.data.objects.get(obj_name)
    if obj:
        return [{
            "name": m.name,
            "type": m.type,
            "show_viewport": m.show_viewport,
            "show_render": m.show_render,
        } for m in obj.modifiers]
    return None



def modifier_set(obj_name, modifier_name, property_name, value):
    """Set a property on a modifier. Example: modifier_set('Cube', 'Subdivision', 'levels', 2)."""
    obj = bpy.data.objects.get(obj_name)
    if obj and modifier_name in obj.modifiers:
        mod = obj.modifiers[modifier_name]
        if hasattr(mod, property_name):
            setattr(mod, property_name, value)
            return True
    return False



def modifier_enable(obj_name, modifier_name, enable=True):
    """Enable or disable a modifier in the viewport."""
    obj = bpy.data.objects.get(obj_name)
    if obj and modifier_name in obj.modifiers:
        obj.modifiers[modifier_name].show_viewport = enable
        return True
    return False



def modifier_move_to_top(obj_name, modifier_name):
    """Move a modifier to the top of the stack (applied first)."""
    obj = bpy.data.objects.get(obj_name)
    if obj and modifier_name in obj.modifiers:
        bpy.context.view_layer.objects.active = obj
        try:
            bpy.ops.object.modifier_move_to_index(modifier=modifier_name, index=0)
            return True
        except RuntimeError:
            pass
    return False



def modifier_move_to_bottom(obj_name, modifier_name):
    """Move a modifier to the bottom of the stack (applied last)."""
    obj = bpy.data.objects.get(obj_name)
    if obj and modifier_name in obj.modifiers:
        bpy.context.view_layer.objects.active = obj
        try:
            idx = len(obj.modifiers) - 1
            bpy.ops.object.modifier_move_to_index(modifier=modifier_name, index=idx)
            return True
        except RuntimeError:
            pass
    return False


# ═══════════════════════════════════════════════════════════════════════════
# ANIMATION
# ═══════════════════════════════════════════════════════════════════════════

