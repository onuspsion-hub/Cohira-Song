"""uv — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def uv_unwrap(name, method='ANGLE_BASED'):
    """Unwrap a mesh's UVs. Returns True.

    method: 'ANGLE_BASED', 'CONFORMAL', 'SMART_PROJECT', 'CUBE_PROJECT',
            'CYLINDER_PROJECT', 'SPHERE_PROJECT'
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    if method == 'SMART_PROJECT':
        bpy.ops.uv.smart_project()
    elif method == 'CUBE_PROJECT':
        bpy.ops.uv.cube_project()
    elif method == 'CYLINDER_PROJECT':
        bpy.ops.uv.cylinder_project()
    elif method == 'SPHERE_PROJECT':
        bpy.ops.uv.sphere_project()
    else:
        bpy.ops.uv.unwrap(method=method)
    bpy.ops.object.mode_set(mode='OBJECT')
    return True


# ═══════════════════════════════════════════════════════════════════════════
# WORLD / ENVIRONMENT
# ═══════════════════════════════════════════════════════════════════════════

