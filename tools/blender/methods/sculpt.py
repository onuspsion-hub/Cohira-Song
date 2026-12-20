"""sculpt — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def sculpt_brush_list():
    """List all sculpt brushes. Returns list of {name, type}."""
    return [{"name": b.name, "type": b.sculpt_brush_type} for b in bpy.data.brushes if b.use_paint_sculpt]



def sculpt_brush_get(name=None):
    """Get properties of a sculpt brush. If name is None, gets the active brush."""
    brush = bpy.data.brushes.get(name) if name else bpy.context.tool_settings.sculpt.brush
    if not brush:
        return None
    return {
        "name": brush.name,
        "type": brush.sculpt_brush_type,
        "size": brush.size,
        "strength": brush.strength,
        "direction": brush.direction,
        "auto_smooth": brush.auto_smooth_factor,
        "hardness": brush.hardness,
        "spacing": brush.spacing,
        "falloff_shape": brush.falloff_shape,
        "use_pressure_size": brush.use_pressure_size,
        "use_pressure_strength": brush.use_pressure_strength,
        "use_frontface": brush.use_frontface,
        "use_accumulate": brush.use_accumulate,
        "use_persistent": brush.use_persistent,
        "use_smooth_stroke": brush.use_smooth_stroke,
    }



def sculpt_brush_set(name=None, **kwargs):
    """Set properties on a sculpt brush."""
    brush = bpy.data.brushes.get(name) if name else bpy.context.tool_settings.sculpt.brush
    if not brush:
        return False
    for key, value in kwargs.items():
        if hasattr(brush, key):
            setattr(brush, key, value)
    return True



def sculpt_brush_select(name):
    """Set the active sculpt brush by name."""
    brush = bpy.data.brushes.get(name)
    if brush:
        bpy.context.tool_settings.sculpt.brush = brush
        return True
    return False


# ═══════════════════════════════════════════════════════════════════════════
# SCULPTING — STROKE & MODE
# ═══════════════════════════════════════════════════════════════════════════


def sculpt_brush_stroke(mode='NORMAL'):
    """Apply current sculpt brush stroke. mode: 'NORMAL' or 'INVERT'."""
    bpy.ops.sculpt.brush_stroke(mode=mode)
    return True



def sculpt_mode_toggle():
    """Toggle sculpt mode on/off."""
    bpy.ops.sculpt.sculptmode_toggle()
    return True



def sculpt_optimize():
    """Recalculate the sculpt BVH to improve performance."""
    bpy.ops.sculpt.optimize()
    return True


# ═══════════════════════════════════════════════════════════════════════════
# SCULPTING — SYMMETRY
# ═══════════════════════════════════════════════════════════════════════════


def sculpt_symmetry_get():
    """Get current sculpt symmetry settings. Returns dict with axis booleans."""
    ts = bpy.context.tool_settings.sculpt
    return {
        "use_symmetry_x": ts.use_symmetry_x,
        "use_symmetry_y": ts.use_symmetry_y,
        "use_symmetry_z": ts.use_symmetry_z,
    }



def sculpt_symmetry_set(x=False, y=False, z=False):
    """Set sculpt symmetry axes. x/y/z enable mirroring on that axis."""
    ts = bpy.context.tool_settings.sculpt
    ts.use_symmetry_x = x
    ts.use_symmetry_y = y
    ts.use_symmetry_z = z
    return True



def sculpt_symmetrize(merge_tolerance=0.0005):
    """Symmetrize topology modifications across the enabled symmetry axis."""
    bpy.ops.sculpt.symmetrize(merge_tolerance=merge_tolerance)
    return True


# ═══════════════════════════════════════════════════════════════════════════
# SCULPTING — DYNAMIC TOPOLOGY (Dyntopo)
# ═══════════════════════════════════════════════════════════════════════════


def sculpt_dyntopo_toggle():
    """Toggle dynamic topology on/off."""
    bpy.ops.sculpt.dynamic_topology_toggle()
    return True



def sculpt_dyntopo_set_detail_size(detail_size=12.0):
    """Set dyntopo detail size (in pixels). Lower = more detail."""
    bpy.context.tool_settings.sculpt.detail_size = detail_size
    return True


# ═══════════════════════════════════════════════════════════════════════════
# SCULPTING — MASK OPERATIONS
# ═══════════════════════════════════════════════════════════════════════════


def sculpt_mask_init(mode='RANDOM_PER_VERTEX'):
    """Create a new mask for the entire mesh."""
    bpy.ops.sculpt.mask_init(mode=mode)
    return True



def sculpt_mask_filter(filter_type='SMOOTH', iterations=1, auto_iteration_count=True):
    """Apply a filter to modify the current mask."""
    bpy.ops.sculpt.mask_filter(filter_type=filter_type, iterations=iterations, auto_iteration_count=auto_iteration_count)
    return True



def sculpt_mask_extract(mask_threshold=0.5, add_boundary_loop=True, smooth_iterations=4, add_solidify=True):
    """Create a new mesh object from the current paint mask."""
    bpy.ops.sculpt.paint_mask_extract(mask_threshold=mask_threshold, add_boundary_loop=add_boundary_loop, smooth_iterations=smooth_iterations, add_solidify=add_solidify)
    return True


# ═══════════════════════════════════════════════════════════════════════════
# SCULPTING — FACE SETS
# ═══════════════════════════════════════════════════════════════════════════


def sculpt_face_sets_create(mode='MASKED'):
    """Create a new face set. mode: 'MASKED', 'VISIBLE', 'ALL', 'SELECTION'."""
    bpy.ops.sculpt.face_sets_create(mode=mode)
    return True



def sculpt_face_set_edit(mode='GROW', strength=1.0, modify_hidden=False):
    """Edit the active face set. mode: 'GROW', 'SHRINK', 'DELETE_GEOMETRY', 'FAIR_POSITIONS', 'FAIR_TANGENCY'."""
    bpy.ops.sculpt.face_set_edit(mode=mode, strength=strength, modify_hidden=modify_hidden)
    return True



def sculpt_face_set_extract(add_boundary_loop=True, smooth_iterations=4, add_solidify=True):
    """Create a new mesh object from the selected face set."""
    bpy.ops.sculpt.face_set_extract(add_boundary_loop=add_boundary_loop, smooth_iterations=smooth_iterations, add_solidify=add_solidify)
    return True


# ═══════════════════════════════════════════════════════════════════════════
# SCULPTING — MESH FILTERS
# ═══════════════════════════════════════════════════════════════════════════


def sculpt_mesh_filter(filter_type='SMOOTH', strength=1.0, iteration_count=1, deform_axis={'X', 'Y', 'Z'}, orientation='LOCAL'):
    """Apply a filter to modify the entire mesh."""
    bpy.ops.sculpt.mesh_filter(type=filter_type, strength=strength, iteration_count=iteration_count, deform_axis=deform_axis, orientation=orientation)
    return True



def sculpt_color_filter(filter_type='FILL', strength=1.0, fill_color=(1.0, 1.0, 1.0)):
    """Apply a filter to modify the active color attribute."""
    bpy.ops.sculpt.color_filter(type=filter_type, strength=strength, fill_color=fill_color)
    return True


# ═══════════════════════════════════════════════════════════════════════════
# PHYSICS — RIGID BODY
# ═══════════════════════════════════════════════════════════════════════════

