"""core — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def create(type='cube', name=None, **params):
    """Create an object. Returns {"name": ..., "type": ...}.

    type: cube, sphere, cylinder, cone, plane, ico_sphere, torus, monkey,
          circle, grid, text, camera, light, armature, bezier, nurbs, path, empty
    Optional params: location, rotation, scale, size, radius, depth, subdivisions,
                     major_radius, minor_radius, vertices, fill_type, x_subdivisions,
                     y_subdivisions, text, light_type, energy
    """
    type = (type or 'cube').lower()
    location = params.get('location', (0, 0, 0))

    ops = {
        'cube': lambda: bpy.ops.mesh.primitive_cube_add(size=params.get('size', 2)),
        'sphere': lambda: bpy.ops.mesh.primitive_uv_sphere_add(radius=params.get('radius', 1)),
        'cylinder': lambda: bpy.ops.mesh.primitive_cylinder_add(radius=params.get('radius', 1), depth=params.get('depth', 2)),
        'cone': lambda: bpy.ops.mesh.primitive_cone_add(radius1=params.get('radius', 1), depth=params.get('depth', 2)),
        'plane': lambda: bpy.ops.mesh.primitive_plane_add(size=params.get('size', 2)),
        'ico_sphere': lambda: bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=params.get('subdivisions', 2), radius=params.get('radius', 1)),
        'torus': lambda: bpy.ops.mesh.primitive_torus_add(major_radius=params.get('major_radius', 1), minor_radius=params.get('minor_radius', 0.25)),
        'monkey': lambda: bpy.ops.mesh.primitive_monkey_add(size=params.get('size', 2)),
        'circle': lambda: bpy.ops.mesh.primitive_circle_add(vertices=params.get('vertices', 32), radius=params.get('radius', 1), fill_type=params.get('fill_type', 'NOTHING')),
        'grid': lambda: bpy.ops.mesh.primitive_grid_add(x_subdivisions=params.get('x_subdivisions', 10), y_subdivisions=params.get('y_subdivisions', 10), size=params.get('size', 2)),
        'text': lambda: bpy.ops.object.text_add(),
        'camera': lambda: bpy.ops.object.camera_add(),
        'light': lambda: bpy.ops.object.light_add(type=params.get('light_type', 'POINT')),
        'armature': lambda: bpy.ops.object.armature_add(),
        'bezier': lambda: bpy.ops.curve.primitive_bezier_curve_add(radius=params.get('radius', 1.0)),
        'nurbs': lambda: bpy.ops.curve.primitive_nurbs_curve_add(radius=params.get('radius', 1.0)),
        'path': lambda: bpy.ops.curve.primitive_nurbs_path_add(radius=params.get('radius', 1.0)),
        'empty': lambda: bpy.ops.object.empty_add(),
    }

    if type not in ops:
        return _err(f"Unknown object type '{type}'. Valid types: {', '.join(sorted(ops.keys()))}")

    ops[type]()
    obj = bpy.context.view_layer.objects.active
    if not obj:
        return _err("Object creation failed — no active object after operator")

    # Deterministic placement + optional name (no more Cube.001 guessing)
    obj.location = location
    if 'rotation' in params:
        obj.rotation_euler = params['rotation']
    if 'scale' in params:
        obj.scale = params['scale']
    if name:
        obj.name = name

    # Type-specific post-create params
    if type == 'text' and 'text' in params:
        obj.data.body = params['text']
    if type == 'light' and 'energy' in params and hasattr(obj.data, 'energy'):
        obj.data.energy = params['energy']

    return {"name": obj.name, "type": obj.type}



def get_object(name):
    """Get a structured summary of an object. Returns dict or error."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    loc = obj.location
    rot = obj.rotation_euler
    scl = obj.scale
    materials = []
    if obj.data and hasattr(obj.data, 'materials'):
        materials = [m.name for m in obj.data.materials if m]
    return {
        "name": obj.name,
        "type": obj.type,
        "location": [loc.x, loc.y, loc.z],
        "rotation": [rot.x, rot.y, rot.z],
        "scale": [scl.x, scl.y, scl.z],
        "parent": obj.parent.name if obj.parent else None,
        "children": [c.name for c in obj.children],
        "materials": materials,
        "visible": not obj.hide_viewport,
    }



def get_scene():
    """Return a compact scene snapshot for one-call orientation.

    Includes object count, names/types, active object, mode, and frame.
    """
    scene = bpy.context.scene
    active = bpy.context.view_layer.objects.active
    return {
        "name": scene.name,
        "object_count": len(scene.objects),
        "objects": [{"name": o.name, "type": o.type} for o in scene.objects],
        "active_object": active.name if active else None,
        "active_mode": active.mode if active else None,
        "frame": scene.frame_current,
        "frame_start": scene.frame_start,
        "frame_end": scene.frame_end,
    }



def get_scene_graph():
    """Return the full scene hierarchy as a nested tree of {name, type, children}."""
    def build(obj):
        return {
            "name": obj.name,
            "type": obj.type,
            "children": [build(c) for c in obj.children],
        }
    roots = [o for o in bpy.context.scene.objects if o.parent is None]
    return [build(o) for o in roots]



def delete(name):
    """Delete an object by name. Returns the list of remaining object names."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    bpy.data.objects.remove(obj, do_unlink=True)
    return [o.name for o in bpy.context.scene.objects]



def set_name(name, new_name):
    """Rename an object. Returns the new name (the new handle)."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    obj.name = new_name
    return obj.name



def duplicate(name, new_name=None):
    """Duplicate an object. Returns the new object's name (handle)."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.duplicate()
    new_obj = bpy.context.view_layer.objects.active
    if new_obj and new_name:
        new_obj.name = new_name
    return new_obj.name if new_obj else _err("Duplicate failed — no new active object")



def get_transform(name):
    """Get location/rotation/scale in one call. Returns dict or error."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    loc = obj.location
    rot = obj.rotation_euler
    scl = obj.scale
    return {
        "location": [loc.x, loc.y, loc.z],
        "rotation": [rot.x, rot.y, rot.z],
        "scale": [scl.x, scl.y, scl.z],
    }



def set_transform(name, location=None, rotation=None, scale=None):
    """Set transform with partial updates. Returns the new transform dict."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if location is not None:
        obj.location = location
    if rotation is not None:
        obj.rotation_euler = rotation
    if scale is not None:
        obj.scale = scale
    return get_transform(name)



def set_visibility(name, visible=True):
    """Show or hide an object. Returns the object's visibility state."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    obj.hide_viewport = not visible
    obj.hide_render = not visible
    return {"name": obj.name, "visible": not obj.hide_viewport}



def set_parent(child, parent):
    """Parent one object to another. Returns the child's new parent."""
    child_obj = bpy.data.objects.get(child)
    parent_obj = bpy.data.objects.get(parent)
    if not child_obj:
        return _err(f"Object '{child}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if not parent_obj:
        return _err(f"Object '{parent}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    child_obj.parent = parent_obj
    return {"child": child_obj.name, "parent": parent_obj.name}



def set_material(name, material):
    """Assign a material to an object's first material slot. Returns the object's materials."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mat = bpy.data.materials.get(material)
    if not mat:
        return _err(f"Material '{material}' not found. Existing materials: {[m.name for m in bpy.data.materials]}")
    if not obj.data or not hasattr(obj.data, 'materials'):
        return _err(f"Object '{name}' (type {obj.type}) cannot hold materials")
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)
    return {"name": obj.name, "materials": [m.name for m in obj.data.materials if m]}



def select(pattern='all', **params):
    """Unified selection block.

    pattern (object mode):
      all, none, invert, object (select a specific object by name)
    pattern (edit mode):
      all, none, invert, linked, more, less, loop, ring, random,
      non_manifold, loose, by_sides, interior, by_pole, sharp, flat

    Extra params (edit mode):
      random: ratio, seed
      by_sides: number, type ('EQUAL','GREATER','LESS','NOTEQUAL')
      by_pole: pole_count, type
      sharp: angle (radians, default ~30 deg)
      flat: angle (radians, default ~1 deg)
      object: name (object mode)
    """
    pattern = (pattern or 'all').lower()

    # Object-mode patterns
    if pattern == 'object':
        name = params.get('name')
        obj = bpy.data.objects.get(name)
        if not obj:
            return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        return {"selected": [o.name for o in bpy.context.view_layer.objects.selected.values()]}

    # Determine mode: if any object is in EDIT mode, use mesh operators
    obj = bpy.context.view_layer.objects.active
    in_edit = obj is not None and obj.mode == 'EDIT'

    if not in_edit:
        # Object-mode selection
        if pattern == 'all':
            bpy.ops.object.select_all(action='SELECT')
        elif pattern == 'none':
            bpy.ops.object.select_all(action='DESELECT')
        elif pattern == 'invert':
            bpy.ops.object.select_all(action='INVERT')
        else:
            return _err(f"Pattern '{pattern}' requires EDIT mode. Call set_mode('EDIT') first.")
        return {"selected": [o.name for o in bpy.context.view_layer.objects.selected.values()]}

    # Edit-mode selection
    if pattern == 'all':
        bpy.ops.mesh.select_all(action='SELECT')
    elif pattern == 'none':
        bpy.ops.mesh.select_all(action='DESELECT')
    elif pattern == 'invert':
        bpy.ops.mesh.select_all(action='INVERT')
    elif pattern == 'linked':
        bpy.ops.mesh.select_linked(delimit=params.get('delimit', {'SEAM'}))
    elif pattern == 'more':
        bpy.ops.mesh.select_more(use_face_step=params.get('use_face_step', True))
    elif pattern == 'less':
        bpy.ops.mesh.select_less(use_face_step=params.get('use_face_step', True))
    elif pattern == 'loop':
        bpy.ops.mesh.loop_select()
    elif pattern == 'ring':
        bpy.ops.mesh.edgering_select()
    elif pattern == 'random':
        bpy.ops.mesh.select_random(ratio=params.get('ratio', 0.5), seed=params.get('seed', 0), action=params.get('action', 'SELECT'))
    elif pattern == 'non_manifold':
        bpy.ops.mesh.select_non_manifold()
    elif pattern == 'loose':
        bpy.ops.mesh.select_loose(extend=params.get('extend', False))
    elif pattern == 'by_sides':
        bpy.ops.mesh.select_face_by_sides(number=params.get('number', 4), type=params.get('type', 'EQUAL'), extend=params.get('extend', True))
    elif pattern == 'interior':
        bpy.ops.mesh.select_interior_faces()
    elif pattern == 'by_pole':
        bpy.ops.mesh.select_by_pole_count(pole_count=params.get('pole_count', 4), type=params.get('type', 'NOTEQUAL'), extend=params.get('extend', False))
    elif pattern == 'sharp':
        bpy.ops.mesh.edges_select_sharp(sharpness=params.get('angle', 0.523599))
    elif pattern == 'flat':
        bpy.ops.mesh.faces_select_linked_flat(sharpness=params.get('angle', 0.0174533))
    else:
        return _err(f"Unknown selection pattern '{pattern}'. Valid: all, none, invert, linked, more, less, loop, ring, random, non_manifold, loose, by_sides, interior, by_pole, sharp, flat, object")
    return {"selected": [o.name for o in bpy.context.view_layer.objects.selected.values()]}



def edit(name, op, **params):
    """Unified edit-mode geometry block.

    Requires the object to be in EDIT mode (call set_mode('EDIT') first).
    op is one of:
      extrude, extrude_individual, subdivide, loopcut, bevel, inset,
      merge, remove_doubles, fill, bridge, dissolve, delete, flip_normals,
      normals_consistent, shade_flat, shade_smooth, symmetrize, separate,
      spin, screw, decimate, solidify, wireframe, poke, tris_to_quads,
      quads_to_tris, smooth

    Common params:
      extrude: mirror (bool)
      subdivide: number_cuts, smoothness
      loopcut: number_cuts
      bevel: offset, segments, profile, affect ('EDGES'|'VERTICES')
      inset: thickness, depth, use_outset
      merge: type ('CENTER','CURSOR','COLLAPSE','FIRST','LAST')
      remove_doubles: threshold
      fill: use_beauty
      bridge: number_cuts
      dissolve: use_verts
      delete: type ('VERT','EDGE','FACE','EDGE_FACE','ONLY_FACE')
      symmetrize: direction ('NEGATIVE_X', etc.)
      separate: type ('SELECTED','MATERIAL','LOOSE')
      spin: steps, angle, axis, center
      screw: steps, turns, axis, center
      decimate: ratio
      solidify: thickness
      wireframe: thickness
      poke: offset
      smooth: factor, repeat
    """
    op = (op or '').lower()

    # Ensure the target object is active and in EDIT mode
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    bpy.context.view_layer.objects.active = obj
    if obj.mode != 'EDIT':
        bpy.ops.object.mode_set(mode='EDIT')

    if op == 'extrude':
        bpy.ops.mesh.extrude_region(mirror=params.get('mirror', False))
    elif op == 'extrude_individual':
        bpy.ops.mesh.extrude_faces_indiv(mirror=params.get('mirror', False))
    elif op == 'subdivide':
        bpy.ops.mesh.subdivide(number_cuts=params.get('number_cuts', 1), smoothness=params.get('smoothness', 0.0))
    elif op == 'loopcut':
        bpy.ops.mesh.loopcut(number_cuts=params.get('number_cuts', 1), smoothness=params.get('smoothness', 0.0))
    elif op == 'bevel':
        bpy.ops.mesh.bevel(offset=params.get('offset', 0.0), segments=params.get('segments', 1), profile=params.get('profile', 0.5), affect=params.get('affect', 'EDGES'))
    elif op == 'inset':
        bpy.ops.mesh.inset(thickness=params.get('thickness', 0.0), depth=params.get('depth', 0.0), use_outset=params.get('use_outset', False))
    elif op == 'merge':
        bpy.ops.mesh.merge(type=params.get('type', 'CENTER'), uvs=params.get('uvs', False))
    elif op == 'remove_doubles':
        bpy.ops.mesh.remove_doubles(threshold=params.get('threshold', 0.0001))
    elif op == 'fill':
        bpy.ops.mesh.fill(use_beauty=params.get('use_beauty', True))
    elif op == 'bridge':
        bpy.ops.mesh.bridge_edge_loops(number_cuts=params.get('number_cuts', 0))
    elif op == 'dissolve':
        bpy.ops.mesh.dissolve_edges(use_verts=params.get('use_verts', True))
    elif op == 'delete':
        bpy.ops.mesh.delete(type=params.get('type', 'VERT'))
    elif op == 'flip_normals':
        bpy.ops.mesh.flip_normals()
    elif op == 'normals_consistent':
        bpy.ops.mesh.normals_make_consistent(inside=params.get('inside', False))
    elif op == 'shade_flat':
        bpy.ops.mesh.faces_shade_flat()
    elif op == 'shade_smooth':
        bpy.ops.mesh.faces_shade_smooth()
    elif op == 'symmetrize':
        bpy.ops.mesh.symmetrize(direction=params.get('direction', 'NEGATIVE_X'), threshold=params.get('threshold', 0.0001))
    elif op == 'separate':
        bpy.ops.mesh.separate(type=params.get('type', 'SELECTED'))
    elif op == 'spin':
        bpy.ops.mesh.spin(steps=params.get('steps', 12), angle=params.get('angle', 1.5708), axis=params.get('axis', (0, 0, 1)), center=params.get('center', (0, 0, 0)))
    elif op == 'screw':
        bpy.ops.mesh.screw(steps=params.get('steps', 9), turns=params.get('turns', 1), axis=params.get('axis', (0, 0, 1)), center=params.get('center', (0, 0, 0)))
    elif op == 'decimate':
        bpy.ops.mesh.decimate(ratio=params.get('ratio', 1.0))
    elif op == 'solidify':
        bpy.ops.mesh.solidify(thickness=params.get('thickness', 0.01))
    elif op == 'wireframe':
        bpy.ops.mesh.wireframe(thickness=params.get('thickness', 0.01), use_replace=params.get('use_replace', True))
    elif op == 'poke':
        bpy.ops.mesh.poke(offset=params.get('offset', 0.0))
    elif op == 'tris_to_quads':
        bpy.ops.mesh.tris_convert_to_quads()
    elif op == 'quads_to_tris':
        bpy.ops.mesh.quads_convert_to_tris()
    elif op == 'smooth':
        bpy.ops.mesh.vertices_smooth(factor=params.get('factor', 0.0), repeat=params.get('repeat', 1))
    else:
        return _err(f"Unknown edit op '{op}'. Valid: extrude, extrude_individual, subdivide, loopcut, bevel, inset, merge, remove_doubles, fill, bridge, dissolve, delete, flip_normals, normals_consistent, shade_flat, shade_smooth, symmetrize, separate, spin, screw, decimate, solidify, wireframe, poke, tris_to_quads, quads_to_tris, smooth")
    return get_mesh_info(name)



def keyframe(name, data_path='location', frame=None, index=-1):
    """Insert a keyframe for an object property. Returns a summary dict.

    data_path: 'location', 'rotation_euler', 'scale', or a custom property
               path like '["intensity"]'.
    frame: optional frame number (uses current frame if omitted).
    index: array index to keyframe (-1 = all components). Use 0/1/2 to keyframe
           only X/Y/Z of a vector property (e.g. index=2 for Z location).
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if frame is not None:
        obj.keyframe_insert(data_path=data_path, frame=frame, index=index)
    else:
        obj.keyframe_insert(data_path=data_path, index=index)
    return {"name": obj.name, "data_path": data_path, "index": index, "frame": frame if frame is not None else bpy.context.scene.frame_current}



def render(path=None, resolution=None):
    """Render the current frame to file. Returns True.

    path: optional output filepath (e.g. '/tmp/scene.png')
    resolution: optional (x, y) tuple
    """
    scene = bpy.context.scene
    if path is not None:
        scene.render.filepath = path
    if resolution is not None:
        scene.render.resolution_x = resolution[0]
        scene.render.resolution_y = resolution[1]
    bpy.ops.render.render(write_still=True)
    return True



def viewport_screenshot(path=None, resolution=None):
    """Capture the current viewport to a PNG so the user/model can see the scene.

    Returns {"path": <filepath>} on success.

    path: optional output filepath (default: ~/.blender_screenshots/song_viewport.png)
    resolution: optional (x, y) tuple (default: 1280x720)

    In GUI mode this captures the active 3D viewport. In headless/background
    mode (no screen) it falls back to a full render of the current frame.
    """
    import os
    from pathlib import Path

    if path is None:
        out_dir = Path.home() / ".blender_screenshots"
        out_dir.mkdir(exist_ok=True)
        path = str(out_dir / "song_viewport.png")

    # Ensure a .png extension so Blender picks the right format.
    if not path.lower().endswith(".png"):
        path += ".png"

    scene = bpy.context.scene
    if resolution is not None:
        scene.render.resolution_x = resolution[0]
        scene.render.resolution_y = resolution[1]

    # Try a true viewport capture first (works when a screen/context exists).
    try:
        bpy.ops.screen.screenshot(filepath=path)
        return {"path": path}
    except Exception:
        pass

    # Fallback: render the current frame to the same path.
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)
    return {"path": path}


def create_mesh(name, vertices, faces, edges=None):
    """Build a mesh from raw vertex/face data. Returns {"name": ..., "type": ...}.

    name: object name
    vertices: list of [x, y, z] coordinates
    faces: list of vertex-index lists (e.g. [[0,1,2,3], ...])
    edges: optional list of [a, b] vertex-index pairs (for wireframe/edge-only)

    Use this for procedural geometry the primitives can't express. For advanced
    editing (extrude, subdivide, bevel) prefer the `edit` action with bmesh ops.
    """
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, edges or [], faces)
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.collection.objects.link(obj)
    return {"name": obj.name, "type": obj.type}


