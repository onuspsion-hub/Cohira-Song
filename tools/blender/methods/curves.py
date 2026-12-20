"""curves — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def add_bezier_curve(radius=1.0, location=(0, 0, 0)):
    """Add a Bezier curve object."""
    bpy.ops.curve.primitive_bezier_curve_add(radius=radius, location=location)
    obj = bpy.context.view_layer.objects.active
    return obj.name if obj else None



def add_bezier_circle(radius=1.0, location=(0, 0, 0)):
    """Add a Bezier circle."""
    bpy.ops.curve.primitive_bezier_circle_add(radius=radius, location=location)
    obj = bpy.context.view_layer.objects.active
    return obj.name if obj else None



def add_nurbs_curve(radius=1.0, location=(0, 0, 0)):
    """Add a NURBS curve."""
    bpy.ops.curve.primitive_nurbs_curve_add(radius=radius, location=location)
    obj = bpy.context.view_layer.objects.active
    return obj.name if obj else None



def add_nurbs_circle(radius=1.0, location=(0, 0, 0)):
    """Add a NURBS circle."""
    bpy.ops.curve.primitive_nurbs_circle_add(radius=radius, location=location)
    obj = bpy.context.view_layer.objects.active
    return obj.name if obj else None



def add_path(radius=1.0, location=(0, 0, 0)):
    """Add a NURBS path (useful for animation paths and curve modifiers)."""
    bpy.ops.curve.primitive_nurbs_path_add(radius=radius, location=location)
    obj = bpy.context.view_layer.objects.active
    return obj.name if obj else None


# ═══════════════════════════════════════════════════════════════════════════
# CURVES — EDIT OPERATIONS
# ═══════════════════════════════════════════════════════════════════════════


def curve_select_all(action='TOGGLE'):
    """(De)select all control points. action: 'TOGGLE', 'SELECT', 'DESELECT', 'INVERT'."""
    bpy.ops.curve.select_all(action=action)
    return True



def curve_delete(type='VERT'):
    """Delete selected control points or segments. type: 'VERT', 'SEGMENT'."""
    bpy.ops.curve.delete(type=type)
    return True



def curve_subdivide(number_cuts=1):
    """Subdivide selected curve segments. number_cuts: 1-1000."""
    bpy.ops.curve.subdivide(number_cuts=number_cuts)
    return True



def curve_extrude(mode='TRANSLATION'):
    """Extrude selected control point(s)."""
    bpy.ops.curve.extrude(mode=mode)
    return True



def curve_handle_type_set(type='AUTOMATIC'):
    """Set handle type for selected control points."""
    bpy.ops.curve.handle_type_set(type=type)
    return True



def curve_spline_type_set(type='BEZIER', use_handles=False):
    """Set spline type. type: 'POLY', 'BEZIER', 'NURBS'."""
    bpy.ops.curve.spline_type_set(type=type, use_handles=use_handles)
    return True



def curve_cyclic_toggle(direction='CYCLIC_U'):
    """Make active spline closed/open loop."""
    bpy.ops.curve.cyclic_toggle(direction=direction)
    return True



def curve_switch_direction():
    """Switch direction of selected splines."""
    bpy.ops.curve.switch_direction()
    return True



def curve_smooth():
    """Flatten angles of selected points."""
    bpy.ops.curve.smooth()
    return True



def curve_decimate(ratio=1.0):
    """Simplify selected curves. ratio: 0.0-1.0."""
    bpy.ops.curve.decimate(ratio=ratio)
    return True



def curve_separate():
    """Separate selected points into a new object."""
    bpy.ops.curve.separate()
    return True



def curve_hide(unselected=False):
    """Hide (un)selected control points."""
    bpy.ops.curve.hide(unselected=unselected)
    return True



def curve_reveal(select=True):
    """Reveal hidden control points."""
    bpy.ops.curve.reveal(select=select)
    return True


# ═══════════════════════════════════════════════════════════════════════════
# MODIFIERS
# ═══════════════════════════════════════════════════════════════════════════

