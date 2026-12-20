"""vertex_color — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def add_vertex_color(name, color_name='Col', domain='CORNER'):
    """Add a vertex color attribute to a mesh. Returns the attribute name.

    domain: 'CORNER' (per-face-corner, default) or 'POINT' (per-vertex)
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mesh = obj.data
    if color_name in mesh.color_attributes:
        return color_name
    attr = mesh.color_attributes.new(name=color_name, type='FLOAT_COLOR', domain=domain)
    return attr.name



def set_vertex_color(name, color_name, color, indices=None):
    """Set vertex colors on a mesh. Returns a summary.

    color: (r, g, b) or (r, g, b, a) floats in 0..1
    indices: optional list of vertex/corner indices to color; if omitted, all are colored.
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mesh = obj.data
    if color_name not in mesh.color_attributes:
        return _err(f"Color attribute '{color_name}' not found. Use add_vertex_color first.")
    attr = mesh.color_attributes[color_name]
    r, g, b = color[0], color[1], color[2]
    a = color[3] if len(color) > 3 else 1.0
    data = attr.data
    if indices is None:
        for item in data:
            item.color = (r, g, b, a)
        count = len(data)
    else:
        count = 0
        for i in indices:
            if 0 <= i < len(data):
                data[i].color = (r, g, b, a)
                count += 1
    return {"name": name, "color_name": color_name, "colored": count}



def get_vertex_color(name, color_name):
    """Return a summary of a vertex color attribute."""
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mesh = obj.data
    if color_name not in mesh.color_attributes:
        return _err(f"Color attribute '{color_name}' not found.")
    attr = mesh.color_attributes[color_name]
    return {
        "name": color_name,
        "domain": attr.domain,
        "data_type": attr.data_type,
        "count": len(attr.data),
    }



def remove_vertex_color(name, color_name):
    """Remove a vertex color attribute from a mesh. Returns True."""
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mesh = obj.data
    if color_name not in mesh.color_attributes:
        return _err(f"Color attribute '{color_name}' not found.")
    mesh.color_attributes.remove(mesh.color_attributes[color_name])
    return True


# ═══════════════════════════════════════════════════════════════════════════
# SCENE QUERIES
# ═══════════════════════════════════════════════════════════════════════════

