"""scene — Blender bridge methods."""

import bpy
import math
from mathutils import Vector
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def get_objects():
    return [obj.name for obj in bpy.context.scene.objects]



def get_selected():
    """Return list of currently selected object names."""
    return [o.name for o in bpy.context.view_layer.objects.selected.values()]



def get_active_object():
    obj = bpy.context.view_layer.objects.active
    return obj.name if obj else None



def get_materials():
    return [mat.name for mat in bpy.data.materials]



def delete_all():
    bpy.ops.object.select_all(action='SELECT')
    bpy.ops.object.delete()
    return True



def delete_objects(pattern=None, keep=None):
    """Bulk-delete objects in one call. Returns a summary dict.

    Use this instead of calling delete() once per object — it removes many
    objects in a single round-trip, which keeps the conversation context small.

    pattern: optional substring or glob to match object names to delete
             (e.g. 'GEO-' deletes every object whose name contains 'GEO-').
             If omitted, deletes ALL objects except those in `keep`.
    keep: optional list of object names to preserve (e.g. ['body', 'Light',
          'Camera']). Only used when pattern is omitted.

    Examples:
      delete_objects(pattern='GEO-')                    # delete all GEO-* parts
      delete_objects(keep=['body', 'Light', 'Camera'])  # delete everything else
    """
    import fnmatch
    scene_objs = list(bpy.context.scene.objects)
    keep_set = set(keep or [])

    to_delete = []
    for obj in scene_objs:
        if pattern is not None:
            if pattern in obj.name:
                to_delete.append(obj)
        else:
            if obj.name not in keep_set:
                to_delete.append(obj)

    deleted = []
    for obj in to_delete:
        deleted.append(obj.name)
        try:
            bpy.data.objects.remove(obj, do_unlink=True)
        except Exception:
            pass

    remaining = [o.name for o in bpy.context.scene.objects]
    return {"deleted": deleted, "deleted_count": len(deleted), "remaining": remaining}


# ═══════════════════════════════════════════════════════════════════════════
# MATERIALS
# ═══════════════════════════════════════════════════════════════════════════


def new_material(name, color=(1, 1, 1, 1), roughness=None, metallic=None, transmission=None, emission=None, emission_strength=None):
    """Create a PBR material. Returns the material name.

    color: RGBA base color (0.0-1.0)
    roughness: 0.0 (glossy) - 1.0 (rough)
    metallic: 0.0 (dielectric) - 1.0 (metal)
    transmission: 0.0 (opaque) - 1.0 (glass)
    emission: RGB emission color
    emission_strength: emission intensity
    """
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = color
        if roughness is not None:
            bsdf.inputs['Roughness'].default_value = roughness
        if metallic is not None:
            bsdf.inputs['Metallic'].default_value = metallic
        if transmission is not None:
            bsdf.inputs['Transmission Weight'].default_value = transmission
        if emission is not None:
            bsdf.inputs['Emission Color'].default_value = (*emission, 1.0)
        if emission_strength is not None:
            bsdf.inputs['Emission Strength'].default_value = emission_strength
    return mat.name



def set_material_property(name, property_name, value):
    """Set a PBR property on an existing material's Principled BSDF node.

    property_name: 'Base Color', 'Roughness', 'Metallic', 'Transmission Weight',
                   'Emission Color', 'Emission Strength', 'Alpha', 'IOR', etc.
    """
    mat = bpy.data.materials.get(name)
    if not mat:
        return _err(f"Material '{name}' not found. Existing materials: {[m.name for m in bpy.data.materials]}")
    if not mat.use_nodes or not mat.node_tree:
        return _err(f"Material '{name}' has no node tree")
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if not bsdf:
        return _err(f"Material '{name}' has no Principled BSDF node")
    if property_name not in bsdf.inputs:
        return _err(f"Unknown property '{property_name}'. Valid: {', '.join(i.name for i in bsdf.inputs)}")
    bsdf.inputs[property_name].default_value = value
    return {"name": name, "property": property_name, "value": value}


def new_glass_material(name, color=(1, 1, 1), ior=1.45, roughness=0.0):
    """Create a glass material (full transmission). Returns the material name.

    name: material name
    color: RGB tint (0.0-1.0)
    ior: index of refraction (1.45 = glass, 1.33 = water, 2.42 = diamond)
    roughness: 0.0 (clear) - 1.0 (frosted)
    """
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes.get('Principled BSDF')
    if bsdf:
        bsdf.inputs['Base Color'].default_value = (*color, 1.0)
        bsdf.inputs['Transmission Weight'].default_value = 1.0
        bsdf.inputs['Roughness'].default_value = roughness
        bsdf.inputs['IOR'].default_value = ior
    return mat.name



def delete_material(name):
    mat = bpy.data.materials.get(name)
    if mat:
        bpy.data.materials.remove(mat)
        return True
    return False


# ═══════════════════════════════════════════════════════════════════════════
# TEXT OBJECTS
# ═══════════════════════════════════════════════════════════════════════════


def text_set(obj_name, text):
    obj = bpy.data.objects.get(obj_name)
    if obj and obj.type == 'FONT':
        obj.data.body = text
        return True
    return False



def text_get(obj_name):
    obj = bpy.data.objects.get(obj_name)
    if obj and obj.type == 'FONT':
        return obj.data.body
    return None


# ═══════════════════════════════════════════════════════════════════════════
# MODE & OBJECT MANAGEMENT
# ═══════════════════════════════════════════════════════════════════════════


def set_mode(mode):
    """Set object mode: 'OBJECT', 'EDIT', 'SCULPT', 'VERTEX_PAINT', 'POSE'"""
    obj = bpy.context.view_layer.objects.active
    if obj:
        bpy.ops.object.mode_set(mode=mode)
        return True
    return False



def join_objects():
    selected = list(bpy.context.view_layer.objects.selected.values())
    if len(selected) > 1:
        bpy.context.view_layer.objects.active = selected[0]
        bpy.ops.object.join()
        return True
    return False



def parent_clear(name):
    obj = bpy.data.objects.get(name)
    if obj:
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')
        return True
    return False


# ═══════════════════════════════════════════════════════════════════════════
# MESH DATA — READ (inspect geometry)
# ═══════════════════════════════════════════════════════════════════════════


def get_vertex_count(name):
    mesh = _get_mesh_data(name)
    return len(mesh.vertices) if mesh else None



def get_edge_count(name):
    mesh = _get_mesh_data(name)
    return len(mesh.edges) if mesh else None



def get_face_count(name):
    mesh = _get_mesh_data(name)
    return len(mesh.polygons) if mesh else None



def get_vertices(name):
    mesh = _get_mesh_data(name)
    if mesh:
        return [(v.co.x, v.co.y, v.co.z) for v in mesh.vertices]
    return None



def get_edges(name):
    mesh = _get_mesh_data(name)
    if mesh:
        return [(e.vertices[0], e.vertices[1]) for e in mesh.edges]
    return None



def get_faces(name):
    mesh = _get_mesh_data(name)
    if mesh:
        return [list(p.vertices) for p in mesh.polygons]
    return None



def get_face_normals(name):
    mesh = _get_mesh_data(name)
    if mesh:
        return [(p.normal.x, p.normal.y, p.normal.z) for p in mesh.polygons]
    return None



def get_selection_counts(name):
    mesh = _get_mesh_data(name)
    if mesh:
        return {
            "verts": mesh.total_vert_sel,
            "edges": mesh.total_edge_sel,
            "faces": mesh.total_face_sel,
        }
    return None



def get_mesh_info(name):
    """Get comprehensive mesh summary: vertex/edge/face counts, materials, UV maps, etc."""
    mesh = _get_mesh_data(name)
    if not mesh:
        return None
    return {
        "name": mesh.name,
        "vertices": len(mesh.vertices),
        "edges": len(mesh.edges),
        "faces": len(mesh.polygons),
        "uv_layers": [uv.name for uv in mesh.uv_layers],
        "materials": [mat.name for mat in mesh.materials if mat],
        "has_custom_normals": mesh.has_custom_normals,
        "selected_verts": mesh.total_vert_sel,
        "selected_edges": mesh.total_edge_sel,
        "selected_faces": mesh.total_face_sel,
    }



def get_bounds(name):
    """Return an object's world-space bounding box in one call.

    Returns {min: [x,y,z], max: [x,y,z], center: [x,y,z], dimensions: [x,y,z]}.
    This is the fast way to answer "where is this object and how big is it?"
    without dumping every vertex (get_vertices) or parsing the source file.
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    # Use the RAW mesh (not the evaluated depsgraph). The evaluated mesh forces
    # a full depsgraph evaluation, which on a high-poly mesh with an armature
    # modifier can be extremely slow and block the main thread (hanging the RPC
    # server). The raw mesh's bounding box is what the model needs for
    # "where is this and how big is it" — it does not need the deformed result.
    if obj.type == 'MESH' and obj.data is not None:
        verts = [obj.matrix_world @ v.co for v in obj.data.vertices]
    else:
        # Non-mesh (empty, light, camera, armature): use bounding box if available.
        if hasattr(obj, 'bound_box') and obj.bound_box:
            verts = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
        else:
            loc = obj.location
            return {"min": [loc.x, loc.y, loc.z], "max": [loc.x, loc.y, loc.z],
                    "center": [loc.x, loc.y, loc.z], "dimensions": [0, 0, 0]}
    if not verts:
        return _err(f"Object '{name}' has no geometry to bound.")
    mn = [min(v[i] for v in verts) for i in range(3)]
    mx = [max(v[i] for v in verts) for i in range(3)]
    return {
        "min": mn,
        "max": mx,
        "center": [(mn[i] + mx[i]) / 2 for i in range(3)],
        "dimensions": [mx[i] - mn[i] for i in range(3)],
    }


# ═══════════════════════════════════════════════════════════════════════════
# SCULPTING — BRUSH MANAGEMENT
# ═══════════════════════════════════════════════════════════════════════════

