"""io — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading


def _export_obj(path):
    """Export the scene to Wavefront OBJ, handling the Blender 4.x+ operator
    rename (bpy.ops.wm.obj_export) with a fallback to the legacy operator."""
    try:
        bpy.ops.wm.obj_export(filepath=path)
    except Exception:
        bpy.ops.export_scene.obj(filepath=path)

def export_scene(path, format='FBX', bake_anim=False):
    """Export the scene to a file. Returns the path.

    format: 'FBX', 'OBJ', 'GLTF', 'STL', 'PLY', 'DAE', 'USD', 'ABC'
    bake_anim: whether to bake animations into the export. Default False —
               baking IK-controller animations can hang the FBX/GLB exporters.
               Export rig + skinning only, and keep the animation in the .blend.
    """
    fmt = (format or 'FBX').upper()
    ops = {
        'FBX': lambda: bpy.ops.export_scene.fbx(filepath=path, bake_anim=bake_anim),
        # Blender 4.x+ moved OBJ export to bpy.ops.wm.obj_export; the legacy
        # bpy.ops.export_scene.obj was removed. Try the new operator first,
        # fall back to the legacy one for older Blender.
        'OBJ': lambda: _export_obj(path),
        'GLTF': lambda: bpy.ops.export_scene.gltf(filepath=path, export_animations=bake_anim),
        'STL': lambda: bpy.ops.export_mesh.stl(filepath=path),
        'PLY': lambda: bpy.ops.export_mesh.ply(filepath=path),
        'DAE': lambda: bpy.ops.wm.collada_export(filepath=path),
        'USD': lambda: bpy.ops.wm.usd_export(filepath=path),
        'ABC': lambda: bpy.ops.wm.alembic_export(filepath=path),
    }
    if fmt not in ops:
        return _err(f"Unknown export format '{format}'. Valid: {', '.join(sorted(ops.keys()))}")
    ops[fmt]()
    return {"path": path, "format": fmt, "bake_anim": bake_anim}



def save_file(path, compress=True, relative_remap=True):
    """Save the current scene to a .blend file (File → Save As).

    This is the counterpart to open_file(): it persists the ENTIRE current
    session (scene, objects, materials, armatures, animation, collections) to a
    .blend file. Unlike export_scene() (which writes a single mesh/rig in an
    interchange format like FBX/GLTF), save_file() writes the native Blender
    project so nothing is lost.

    Args:
        path: destination .blend file path.
        compress: whether to compress the .blend (default True).
        relative_remap: remap relative paths on save (default True).

    Returns {"path", "saved": bool} or an error dict.
    """
    import os
    if not path.lower().endswith('.blend'):
        return _err(f"save_file() writes .blend files only — got '{path}'. Use export_scene() for FBX/GLTF/OBJ/etc.")
    outdir = os.path.dirname(os.path.abspath(path))
    if outdir and not os.path.isdir(outdir):
        return _err(f"Directory does not exist: {outdir}")

    # check_existing=False is CRITICAL: with the default True, saving over an
    # existing file opens a "file already exists, overwrite?" modal dialog,
    # which blocks Blender's main thread forever in a headless/background
    # session (the dialog can't be answered), hanging the whole RPC server.
    bpy.ops.wm.save_as_mainfile(
        filepath=path,
        compress=bool(compress),
        relative_remap=bool(relative_remap),
        check_existing=False,
    )
    return {"path": path, "saved": True, "objects": [o.name for o in bpy.context.scene.objects]}



def import_file(path):
    """Import a file into the scene. Returns the list of imported object names.

    Format is auto-detected from the file extension (.fbx, .obj, .gltf, .stl,
    .ply, .dae, .usd, .abc, .bvh, .blend). For .blend files, all objects are
    appended (copied) into the current scene. For .bvh files, an armature with
    the BVH skeleton + an Action with the motion is created.
    """
    ext = path.rsplit('.', 1)[-1].lower() if '.' in path else ''
    before = set(bpy.context.scene.objects)
    if ext == 'fbx':
        bpy.ops.import_scene.fbx(filepath=path)
    elif ext == 'obj':
        # Blender 4.x+ moved OBJ import to bpy.ops.wm.obj_import; the legacy
        # bpy.ops.import_scene.obj was removed. Try the new operator first,
        # fall back to the legacy one for older Blender.
        try:
            bpy.ops.wm.obj_import(filepath=path)
        except Exception:
            bpy.ops.import_scene.obj(filepath=path)
    elif ext in ('gltf', 'glb'):
        bpy.ops.import_scene.gltf(filepath=path)
    elif ext == 'stl':
        bpy.ops.import_mesh.stl(filepath=path)
    elif ext == 'ply':
        bpy.ops.import_mesh.ply(filepath=path)
    elif ext == 'dae':
        bpy.ops.wm.collada_import(filepath=path)
    elif ext == 'usd':
        bpy.ops.wm.usd_import(filepath=path)
    elif ext == 'abc':
        bpy.ops.wm.alembic_import(filepath=path)
    elif ext == 'bvh':
        # BVH motion-capture import (e.g. MoCapAnything output). Creates an
        # armature with the BVH skeleton and an Action with the motion.
        bpy.ops.import_anim.bvh(filepath=path)
    elif ext == 'blend':
        # Append (copy) all objects from the .blend into the current scene.
        # Uses bpy.data.libraries.load rather than bpy.ops.wm.append so it
        # works regardless of Blender 5.x operator namespace changes.
        with bpy.data.libraries.load(path, link=False) as (data_from, data_to):
            data_to.objects = data_from.objects
        for obj in list(data_to.objects):
            if obj.name not in bpy.context.scene.collection.objects:
                bpy.context.scene.collection.objects.link(obj)
    else:
        return _err(f"Unsupported file extension '.{ext}'. Supported: fbx, obj, gltf, glb, stl, ply, dae, usd, abc, bvh, blend")
    after = set(bpy.context.scene.objects)
    new_objects = [o.name for o in (after - before)]
    return {"path": path, "imported": new_objects}



def open_file(path):
    """Open a .blend file as the current scene (File → Open).

    This REPLACES the entire current session with the file's contents — unlike
    import_file(), which appends/copies objects into the existing scene. Use
    open_file() when the user wants to work on an existing .blend project
    (preserving its scene, collections, materials, and animation), and
    import_file() when they want to bring objects from another file into the
    current scene.

    Returns the object names in the newly opened scene.
    """
    import os
    if not os.path.exists(path):
        return _err(f"File not found: {path}")
    if not path.lower().endswith('.blend'):
        return _err(f"Not a .blend file: {path}")

    # display_file_selector=False is CRITICAL: with the default True, opening a
    # file can show a "Save changes?" confirmation dialog (if there are unsaved
    # changes) or a file-selector modal. In a headless/background session those
    # dialogs can't be answered, so the operator blocks the main thread forever
    # and hangs the whole RPC server (every subsequent bpy call times out).
    bpy.ops.wm.open_mainfile(filepath=path, display_file_selector=False)
    return {
        "path": path,
        "objects": [o.name for o in bpy.context.scene.objects],
    }


def inspect_blend(path, detail=False):
    """Inspect a .blend file WITHOUT loading it into the current scene.

    Returns a compact inventory by default: object names + types + counts, and
    armature names + bone counts. This is the fast way to answer "what's in
    this .blend?" (e.g. does it contain a rig?) without flooding the model's
    context with per-vertex geometry.

    detail=True adds full geometry: per-object world bounds, per-bone head/tail
    positions, and per-mesh vertex/face counts. Use it only when you need exact
    coordinates (e.g. to align a skeleton to a mesh).

    The current scene is left untouched — loaded data blocks are removed after
    inspection.
    """
    import os
    if not os.path.exists(path):
        return _err(f"File not found: {path}")
    if not path.lower().endswith('.blend'):
        return _err(f"Not a .blend file: {path}")

    result = {"path": path, "objects": [], "armatures": [], "meshes": []}
    data_to = None
    try:
        with bpy.data.libraries.load(path, link=False) as (data_from, data_to):
            data_to.objects = data_from.objects
            data_to.armatures = data_from.armatures
            data_to.meshes = data_from.meshes

        # Objects (compact: name + type + vertex count; detail adds bounds)
        for obj in data_to.objects:
            entry = {"name": obj.name, "type": obj.type}
            if obj.type == 'MESH' and obj.data is not None:
                mesh = obj.data
                entry["vertices"] = len(mesh.vertices)
                if detail:
                    verts = [obj.matrix_world @ v.co for v in mesh.vertices]
                    if verts:
                        entry["bounds"] = {
                            "min": [min(v[i] for v in verts) for i in range(3)],
                            "max": [max(v[i] for v in verts) for i in range(3)],
                        }
            result["objects"].append(entry)

        # Armatures (compact: name + bone count; detail adds full hierarchy)
        for arm in data_to.armatures:
            entry = {"name": arm.name, "bone_count": len(arm.bones)}
            if detail:
                entry["bones"] = [
                    {
                        "name": b.name,
                        "parent": b.parent.name if b.parent else None,
                        "head": [b.head_local.x, b.head_local.y, b.head_local.z],
                        "tail": [b.tail_local.x, b.tail_local.y, b.tail_local.z],
                    }
                    for b in arm.bones
                ]
            result["armatures"].append(entry)

        # Meshes (compact: name + counts)
        for mesh in data_to.meshes:
            result["meshes"].append({
                "name": mesh.name,
                "vertices": len(mesh.vertices),
                "faces": len(mesh.polygons),
            })

        return result
    finally:
        # Remove loaded data blocks so the working scene/bpy.data stays clean.
        if data_to is not None:
            for obj in list(data_to.objects):
                try:
                    bpy.data.objects.remove(obj, do_unlink=True)
                except Exception:
                    pass
            for arm in list(data_to.armatures):
                try:
                    bpy.data.armatures.remove(arm, do_unlink=True)
                except Exception:
                    pass
            for mesh in list(data_to.meshes):
                try:
                    bpy.data.meshes.remove(mesh, do_unlink=True)
                except Exception:
                    pass



def align_armature_to_mesh(armature, mesh):
    """Translate an armature so its bounding-box center matches a mesh's center.

    Useful when a skeleton is offset from the body mesh it should deform (a
    common issue with imported rigs). Returns the applied offset vector.
    """
    arm = bpy.data.objects.get(armature)
    msh = bpy.data.objects.get(mesh)
    if not arm or arm.type != 'ARMATURE':
        return _err(f"Armature '{armature}' not found or not an armature. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if not msh or msh.type != 'MESH':
        return _err(f"Mesh '{mesh}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")

    mverts = [msh.matrix_world @ v.co for v in msh.data.vertices]
    if not mverts:
        return _err(f"Mesh '{mesh}' has no vertices.")
    mcenter = [(min(v[i] for v in mverts) + max(v[i] for v in mverts)) / 2 for i in range(3)]

    pts = []
    for b in arm.data.bones:
        pts.append(arm.matrix_world @ b.head_local)
        pts.append(arm.matrix_world @ b.tail_local)
    if not pts:
        return _err(f"Armature '{armature}' has no bones.")
    acenter = [(min(p[i] for p in pts) + max(p[i] for p in pts)) / 2 for i in range(3)]

    offset = [mcenter[i] - acenter[i] for i in range(3)]
    arm.location = [arm.location[i] + offset[i] for i in range(3)]

    return {"armature": armature, "mesh": mesh, "offset": offset}


# ═══════════════════════════════════════════════════════════════════════════
# SHAPE KEYS (morph targets)
# ═══════════════════════════════════════════════════════════════════════════

