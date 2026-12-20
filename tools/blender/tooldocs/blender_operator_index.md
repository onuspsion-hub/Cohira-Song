# Blender Operator Index — Natural Language → Action Mapping

This document maps what a user might ask for to the correct `blender.execute` action.
Use it to translate natural-language requests into precise operations.

**Calling convention:** every operation goes through `blender.execute`:

```json
{"action": "create", "params": {"type": "cube", "name": "box", "size": 2, "location": [0, 0, 1]}}
```

The `action` name may be given with or without the `blender.` prefix.
Call `blender.list_actions` to enumerate every available action at runtime.

---

## The Assembly Loop

Everything you build follows **one pattern**:

```
create → inspect → mutate → verify
```

- **`create`** returns a **handle** (the object's name). Feed it into the next block.
- **`inspect`** (`get_object`, `get_objects`, `get_mesh_info`) is read-only, always safe.
- **`mutate`** (`set_transform`, `set_material`, `set_parent`, `set_visibility`) is deterministic — no mode/selection needed.
- **`compose`** (`edit`, `select`, modifiers, physics, sculpting) is the small set that needs operators.

---

## Concept Lookup (intent → action)

| User says | Action(s) | Tip |
|-----------|-----------|-----|
| "make a cube / box" | `create(type='cube')` | `size` = edge length |
| "make a ball / sphere" | `create(type='sphere')` | `radius` |
| "make a tube / pipe" | `create(type='cylinder')` | `radius`, `depth` |
| "make a cone / pyramid" | `create(type='cone')` | `radius`, `depth` |
| "make a floor / ground" | `create(type='plane')` | `size` |
| "make a donut / torus" | `create(type='torus')` | `major_radius`, `minor_radius` |
| "add Suzanne / monkey" | `create(type='monkey')` | test mesh |
| "make text / 3D words" | `create(type='text', text='...')` | |
| "add a light" | `create(type='light', light_type='SUN')` | SUN/POINT/SPOT/AREA |
| "add a camera" | `create(type='camera')` | |
| "make a curve / path" | `create(type='bezier')` / `create(type='path')` | |
| "rig + bind a humanoid character" | `rig_and_bind(mesh, armature)` | one call — measure, rig, align, bind, verify |
| "rig a humanoid (no bind)" | `add_humanoid_rig(name, scale)` | 20 bones, correct directions |
| "add a bone / custom rig" | `create(type='armature')` + `add_bone` | non-humanoid only |
| "move / place it" | `set_transform(name, location=[...])` | partial updates |
| "rotate it" | `set_transform(name, rotation=[...])` | radians |
| "scale it" | `set_transform(name, scale=[...])` | |
| "rename it" | `set_name(name, new_name)` | returns new handle |
| "copy it" | `duplicate(name)` | returns new handle |
| "hide / show it" | `set_visibility(name, visible)` | |
| "parent A to B" | `set_parent(child, parent)` | |
| "color it" | `new_material` + `set_material` | |
| "make glass / transparent" | `new_glass_material(name, ior=1.45)` | ior: 1.45 glass, 1.33 water |
| "build a custom mesh from points" | `create_mesh(name, vertices, faces)` | raw vertex/face data |
| "aim the camera at X" | `aim_camera(name, target)` | adds a Track-To constraint |
| "light the scene with an HDRI" | `set_world_hdri(path)` | realistic environment lighting |
| "render an animation / video" | `render_animation(path, start, end)` | image sequence preferred |
| "denoise / use the GPU" | `set_render_denoise(enabled, device='GPU')` | Cycles only |
| "round the edges / chamfer" | `edit(name, 'bevel', segments=3)` | higher segments = smoother |
| "cut a hole" | `edit(name, 'delete')` or boolean modifier | |
| "make it smooth" | `edit(name, 'shade_smooth')` or `modifier_add` (SUBSURF) | subsurf is non-destructive |
| "make it flat / faceted" | `edit(name, 'shade_flat')` | |
| "mirror something" | `modifier_add` (MIRROR) or `edit(name, 'symmetrize')` | mirror modifier is live |
| "clean up messy geometry" | `edit(name, 'remove_doubles')`, `select('non_manifold')` | inspect first |
| "reduce polygon count" | `edit(name, 'decimate')` or `modifier_add` (DECIMATE) | |
| "extrude / pull out" | `edit(name, 'extrude')` | auto-enters EDIT mode |
| "add more detail / subdivide" | `edit(name, 'subdivide')` or `modifier_add` (SUBSURF) | |
| "merge points / weld" | `edit(name, 'merge')` or `edit(name, 'remove_doubles')` | |
| "fill a hole" | `edit(name, 'fill')` | |
| "bridge two loops" | `edit(name, 'bridge')` | |
| "make it thicker / shell" | `edit(name, 'solidify')` or `modifier_add` (SOLIDIFY) | |
| "flip inside out" | `edit(name, 'flip_normals')` | |
| "make a spiral / screw" | `edit(name, 'screw')` or `edit(name, 'spin')` | |
| "bend / deform" | `modifier_add` (SIMPLE_DEFORM) | |
| "array / repeat copies" | `modifier_add` (ARRAY) | |
| "sculpt / push surface" | `set_mode('SCULPT')` + `sculpt_brush_*` | |
| "add physics / gravity" | `rigidbody_world_add` + `rigidbody_add` | |
| "animate / keyframe" | `set_frame` + `keyframe` | |
| "render a picture" | `render(path='<export_dir>/out.png')` | |

---

## Action Categories (quick reference)

### Core Building Blocks
`create`, `create_mesh`, `get_object`, `get_scene_graph`, `delete`, `set_name`, `duplicate`,
`get_transform`, `set_transform`, `set_visibility`, `set_parent`, `set_material`,
`select`, `edit`, `keyframe`, `render`, `render_animation`, `viewport_screenshot`

### Scene Inspection (read-only — always safe)
`get_objects`, `get_selected`, `get_active_object`, `get_materials`, `get_scene`,
`get_vertex_count`, `get_edge_count`, `get_face_count`, `get_vertices`,
`get_edges`, `get_faces`, `get_face_normals`, `get_selection_counts`, `get_mesh_info`,
`get_bounds`

### Materials
`new_material`, `new_glass_material`, `set_material_property`, `delete_material`

### Text
`text_set`, `text_get`

### Mode & Object Management
`set_mode`, `join_objects`, `parent_clear`, `delete_all`, `delete_objects`

### Sculpting
`sculpt_brush_list`, `sculpt_brush_get`, `sculpt_brush_set`, `sculpt_brush_select`,
`sculpt_brush_stroke`, `sculpt_mode_toggle`, `sculpt_optimize`,
`sculpt_symmetry_get`, `sculpt_symmetry_set`, `sculpt_symmetrize`,
`sculpt_dyntopo_toggle`, `sculpt_dyntopo_set_detail_size`, `sculpt_mask_init`,
`sculpt_mask_filter`, `sculpt_mask_extract`, `sculpt_face_sets_create`,
`sculpt_face_set_edit`, `sculpt_face_set_extract`, `sculpt_mesh_filter`,
`sculpt_color_filter`

### Physics
`rigidbody_world_add`, `rigidbody_world_remove`, `rigidbody_add`, `rigidbody_remove`,
`rigidbody_get`, `rigidbody_set`, `rigidbody_bake_to_keyframes`, `physics_bake`,
`physics_free_bake`

### Curves
`add_bezier_curve`, `add_bezier_circle`, `add_nurbs_curve`, `add_nurbs_circle`,
`add_path`, `curve_select_all`, `curve_delete`, `curve_subdivide`, `curve_extrude`,
`curve_handle_type_set`, `curve_spline_type_set`, `curve_cyclic_toggle`,
`curve_switch_direction`, `curve_smooth`, `curve_decimate`, `curve_separate`,
`curve_hide`, `curve_reveal`

### Modifiers
`modifier_add` (accepts ANY modifier type — Array, Boolean, Mirror, Subdivision,
Solidify, Shrinkwrap, Simple Deform, etc.), `modifier_remove`, `modifier_apply`,
`modifier_apply_all`, `modifier_list`, `modifier_set`, `modifier_enable`,
`modifier_move_to_top`, `modifier_move_to_bottom`

### Animation
`keyframe`, `keyframe_bone`, `set_frame`, `set_timeline`, `set_interpolation`,
`set_fcurve_modifier`, `play_animation`, `stop_animation`, `get_frame`,
`get_frame_count`

### Shape Keys (morph targets)
`add_shape_key`, `set_shape_key_value`, `keyframe_shape_key`, `get_shape_keys`

### Rigging
`rig_and_bind` (⭐ one-call rig+bind for any biped — use this first),
`add_humanoid_rig` (rig only, no bind), `add_armature`, `add_bone`, `bind`,
`bone_parent`, `set_bone_roll`, `delete_bone`, `pose_bone`, `bone_constraint`
(includes IK), `get_bones`, `set_weight` (weight painting), `get_vertex_groups`,
`add_constraint`, `set_constraint_influence`, `add_driver`

### UV Mapping
`uv_unwrap`

### Import / Export
`export_scene`, `import_file`, `inspect_blend`, `align_armature_to_mesh`

### World / Environment
`set_world`, `set_world_hdri`

### Collections
`create_collection`, `add_to_collection`, `get_collections`

### Rendering
`render`, `render_animation`, `set_active_camera`, `aim_camera`, `set_render_engine`, `set_render_samples`,
`set_render_denoise`, `set_render_output`, `set_render_resolution`, `set_render_fps`,
`set_render_transparent`, `set_motion_blur`, `get_render_settings`

### Lighting & Shading Quality
`set_shadows`, `set_ambient_occlusion`, `set_raytracing`, `set_eevee_samples`

### Viewport Shading
`set_viewport_shading`, `set_viewport_lighting`, `set_viewport_shadows`

### Editing Aids
`set_proportional_editing`, `set_snap`, `set_custom_property`,
`get_custom_property`, `get_custom_properties`

### Actions & NLA
`create_action`, `assign_action`, `get_action`, `push_to_nla`,
`get_nla_tracks`, `set_nla_strip`, `calculate_motion_path`, `clear_motion_path`

### Particles
`add_particle_system`, `set_particle_settings`, `get_particle_systems`,
`remove_particle_system`

### Cloth Simulation
`add_cloth`, `set_cloth_settings`, `get_cloth_settings`, `remove_cloth`

### Soft Body Simulation
`add_soft_body`, `set_soft_body_settings`, `get_soft_body_settings`,
`remove_soft_body`

### Fluid / Fire / Smoke
`add_fluid_domain`, `add_fluid_flow`, `add_fluid_effector`,
`set_fluid_domain_settings`, `set_fluid_flow_settings`,
`set_fluid_effector_settings`, `get_fluid_settings`, `remove_fluid`,
`bake_fluid`

### Vertex Colors
`add_vertex_color`, `set_vertex_color`, `get_vertex_color`,
`remove_vertex_color`

### Window Control (reserved — do NOT call from blender.execute)
`window.get_geometry`, `window.get_state`, `window.toggle_fullscreen`,
`window.set_position`, `window.set_decorations`, `window.set_always_on_top`,
`window.embed`, `window.release`

---

## Core Workflows (copy-paste recipes)

### Create a basic scene
```
create(type='cube', name='box', size=2, location=[0,0,1])
create(type='plane', name='floor', size=10, location=[0,0,0])
new_material(name='Red', color=[1,0,0,1])
set_material(name='box', material='Red')
create(type='camera', name='cam', location=[8,-10,6], rotation=[1.1,0,0.7])
create(type='light', name='sun', light_type='SUN', location=[5,5,10], energy=3)
render(path='<export_dir>/scene.png')
```

### Build a table
```
create(type='cube', name='top', size=1.2, location=[0,0,0.75])
set_transform(name='top', scale=[1, 0.8, 0.05])
create(type='cylinder', name='leg1', radius=0.05, depth=0.75, location=[-0.5,-0.35,0.375])
create(type='cylinder', name='leg2', radius=0.05, depth=0.75, location=[0.5,-0.35,0.375])
create(type='cylinder', name='leg3', radius=0.05, depth=0.75, location=[-0.5,0.35,0.375])
create(type='cylinder', name='leg4', radius=0.05, depth=0.75, location=[0.5,0.35,0.375])
```

### Animate a bouncing ball
```
create(type='sphere', name='ball', radius=0.3, location=[0,0,5])
set_frame(frame=1)
keyframe(name='ball', data_path='location', frame=1)
set_frame(frame=12)
set_transform(name='ball', location=[0,0,0])
keyframe(name='ball', data_path='location', frame=12)
set_frame(frame=24)
set_transform(name='ball', location=[0,0,5])
keyframe(name='ball', data_path='location', frame=24)
play_animation()
```

### Add subdivision surface (non-destructive smoothing)
```
modifier_add(obj_name='box', modifier_type='SUBSURF')
modifier_set(obj_name='box', modifier_name='Subdivision', property_name='levels', value=2)
```

### Sculpt an organic shape
```
create(type='sphere', name='blob', radius=1, location=[0,0,1])
set_mode(mode='SCULPT')
sculpt_brush_select(name='Grab')
sculpt_brush_set(size=100, strength=0.5)
sculpt_symmetry_set(x=True)
```

---

## Error Recovery Guide

Errors are **self-contained**: the `error` message includes the recovery step inline.

| Error | What the message tells you |
|-------|---------------------------|
| `poll() failed` | Wrong mode — switch with `set_mode` |
| `Object 'X' not found` | Lists the existing object names |
| `Unknown action 'X'` | Suggests close matches |
| `Unknown object type 'X'` | Lists valid types |
| `Invalid parameters` | Names the bad parameter |

**Golden rule:** inspect before you mutate. Call `get_scene()` for a one-call
orientation, then `get_object` / `get_mesh_info` to verify before changing.

---

## Guidelines (gotchas that save round-trips)

- **`data_path` must match the RNA path exactly** — `"location"`, `"rotation_euler"`, `"scale"`, `'["custom_prop"]'`. A wrong path silently keyframes nothing.
- **Armature workflow:** Edit mode for bones (`edit_bones`), Pose mode for constraints and keyframes (`pose.bones`). Don't mix them.
- **Shape keys need a "Basis" key first.** Animate via `key_blocks["Name"].value` (0.0 to 1.0).
- **Interpolation:** `CONSTANT` for hold/step, `LINEAR` for mechanical, `BEZIER` with easing for organic motion.
- **Set `animation_data.action = None` to let NLA strips drive** — an active action overrides NLA.
- **Bake constraints/drivers with `nla.bake()` before export** — other software can't read them.
- **Render animations as image sequences (PNG), not video.** If a render crashes mid-way, completed frames are kept.
- **Cycles is accurate but slow; EEVEE is fast but approximate.** Use EEVEE for previews, Cycles for final output.
- **Enable denoising to get clean results with fewer samples** — 128–256 samples + denoising often matches 1000+ without.
- **HDRI environment maps produce the most realistic lighting.** Free HDRIs at Poly Haven.
- **Blender uses Z-up coordinates** — account for this when importing from Y-up systems (FBX, glTF).
- **Link objects to a collection** — unlinked objects won't appear in the scene.
- **For large meshes (10k+ faces), prefer `create_mesh`/bmesh over repeated `bpy.ops` calls.**
