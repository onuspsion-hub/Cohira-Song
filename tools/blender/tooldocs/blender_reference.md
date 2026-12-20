# Blender 3D — SONG Tool Reference

## Contents

- [Overview](#overview)
- [The Assembly Loop](#the-assembly-loop)
- [Coordinate System](#coordinate-system)
- [Object Modes](#object-modes)
- [Core Building Blocks](#core-building-blocks)
- [Materials](#materials)
- [Mesh Data Inspection](#mesh-data-inspection)
- [Animation](#animation)
- [Rigging](#rigging)
- [Shape Keys (morph targets)](#shape-keys-morph-targets)
- [Rendering](#rendering)
- [Lighting & Shading Quality (EEVEE)](#lighting--shading-quality-eevee)
- [Viewport Shading](#viewport-shading)
- [Editing Aids](#editing-aids)
- [Actions & NLA](#actions--nla)
- [Particles](#particles)
- [Cloth Simulation](#cloth-simulation)
- [Soft Body Simulation](#soft-body-simulation)
- [Fluid / Fire / Smoke Simulation](#fluid--fire--smoke-simulation)
- [Vertex Colors](#vertex-colors)
- [Sculpting](#sculpting)
- [Physics — Rigid Body](#physics--rigid-body)
- [Curves](#curves)
- [Modifiers](#modifiers)
- [Text Objects](#text-objects)
- [Object Management](#object-management)
- [UV Mapping](#uv-mapping)
- [Import / Export](#import--export)
- [World / Environment](#world--environment)
- [Collections](#collections)
- [Window Control (reserved — do NOT call from blender.execute)](#window-control-reserved--do-not-call-from-blenderexecute)

## Overview

You are controlling Blender, a professional 3D creation suite, via JSON-RPC on port 7332.

**Calling convention:** every operation goes through the unified `blender.execute` entry point:

```json
{"action": "create", "params": {"type": "cube", "name": "box", "size": 2, "location": [0, 0, 1]}}
```

The examples below show the action name and its parameters. When calling, wrap them as:
`blender.execute(action="<name>", params={...})`. Locations are `[x, y, z]` arrays
(not tuples), and rotations are in radians.

### ⭐ Never guess parameter names — use `list_action_signatures`

Every action has **exact** parameter names. If you are unsure of an action's
parameters, call `blender.execute(action="list_action_signatures")` FIRST — it
returns `{action_name: "signature"}` for all 200+ actions, e.g.:

```
"add_bone(armature, bone, head=(0, 0, 0), tail=(0, 0, 2), parent=None, connected=False)"
"modifier_list(obj_name)"
"get_vertex_groups(mesh)"
"set_material(name, material)"
```

Guessing keyword names (`name`/`obj`/`object`/`target`) produces a wall of
`"unexpected keyword argument"` errors. Look up the signature, then call with the
exact names. This is cheap and authoritative — use it whenever you're unsure.

## Async Jobs (long-running operations)

`render`, `render_animation`, `physics_bake`, `bake_fluid`, and `export_scene`
can take minutes. For these, use `blender.submit_job(action, params)` instead of
`blender.execute` — it returns `{job_id, status:"queued", position}` immediately
and runs the job in the background (one at a time).

When a job finishes, SONG pushes a `blender.job_completed` event with
`{job_id, status, result}`. Check progress with `blender.get_job_status(job_id)`
or `blender.list_jobs()`; cancel a queued job with `blender.cancel_job(job_id)`.

Do **not** sleep-poll `get_job_status` in a tight loop — submit, then wait for
the push event.

## The Assembly Loop

```
create → inspect → mutate → verify
```

Every `create` returns a **handle** (object name). Feed it into the next block.

## Coordinate System
- **X** = left/right (+X = right)
- **Y** = forward/backward (+Y = forward)
- **Z** = up/down (+Z = up)
- 1 unit = 1 meter
- Rotation in **radians**: π = 180°, π/2 = 90° (1.5708), π/4 = 45° (0.7854)

## Object Modes

| Mode | Purpose | How to enter |
|------|---------|-------------|
| OBJECT | Select/move/rotate/scale whole objects | Default |
| EDIT | Modify mesh geometry | `set_mode('EDIT')` (or `edit()` auto-enters) |
| SCULPT | Push/pull mesh surfaces | `set_mode('SCULPT')` |
| POSE | Pose armature bones | `set_mode('POSE')` |

---

## Core Building Blocks

### Create

```python
create(type='cube', name='box', size=2, location=[0,0,0])
create(type='sphere', name='ball', radius=1, location=[0,0,0])
create(type='cylinder', name='pipe', radius=1, depth=2, location=[0,0,0])
create(type='cone', name='cone', radius=1, depth=2, location=[0,0,0])
create(type='plane', name='floor', size=2, location=[0,0,0])
create(type='ico_sphere', name='ico', subdivisions=2, radius=1, location=[0,0,0])
create(type='torus', name='donut', major_radius=1, minor_radius=0.25, location=[0,0,0])
create(type='monkey', name='suzanne', size=2, location=[0,0,0])
create(type='circle', name='ring', vertices=32, radius=1, fill_type='NOTHING', location=[0,0,0])
create(type='grid', name='grid', x_subdivisions=10, y_subdivisions=10, size=2, location=[0,0,0])
create(type='text', name='label', text='Hello', location=[0,0,0])
create(type='camera', name='cam', location=[8,-10,6], rotation=[1.1,0,0.7])
create(type='light', name='sun', light_type='SUN', location=[5,5,10], energy=3)
create(type='armature', name='rig')
create(type='bezier', name='curve', radius=1.0, location=[0,0,0])
create(type='nurbs', name='ncurve', radius=1.0, location=[0,0,0])
create(type='path', name='path', radius=1.0, location=[0,0,0])
create(type='empty', name='null', location=[0,0,0])

# Procedural mesh from raw vertex/face data (when a primitive can't express the shape)
create_mesh('Tri', vertices=[[0,0,0],[1,0,0],[0,1,0]], faces=[[0,1,2]])
```

Returns `{"name": ..., "type": ...}`. `create_mesh` also accepts an optional
`edges` list of `[a, b]` vertex-index pairs for wireframe/edge-only geometry.
For advanced editing (extrude, subdivide, bevel) prefer `edit` with bmesh ops.

### Inspect

```python
get_scene()                # one-call snapshot: object count, names/types, active object, mode, frame
get_object('box')          # {name, type, location, rotation, scale, parent, children, materials, visible}
get_scene_graph()          # nested {name, type, children} tree
get_objects()              # list of all object names
get_selected()             # selected object names
get_active_object()        # active object name
get_materials()            # material names
get_transform('box')       # {location, rotation, scale}
```

### Mutate (deterministic — no mode/selection needed)

Each returns the resulting state (so you can verify without a second call):

```python
set_transform('box', location=[2,0,1])            # partial update → returns new transform
set_transform('box', rotation=[0,0,1.5708])       # radians
set_transform('box', scale=[2,1,1])
set_name('box', 'new_box')                        # returns new handle
duplicate('box', new_name='box_copy')             # returns new handle
set_visibility('box', visible=False)              # returns {name, visible}
set_parent('child', 'parent')                     # returns {child, parent}
set_material('box', 'Red')                        # returns {name, materials}
delete('box')                                     # returns remaining object list
```

### Select (unified selection)

```python
select('all')              # object mode: select all
select('none')             # deselect all
select('invert')
select('object', name='box')   # select a specific object

# edit mode patterns (after set_mode('EDIT'))
select('linked')           # connected geometry
select('more')             # grow selection
select('less')             # shrink selection
select('loop')             # edge loop
select('ring')             # edge ring
select('random', ratio=0.5)
select('non_manifold')     # find problem geometry
select('loose')            # loose verts/edges
select('by_sides', number=4)   # quads (4), tris (3), ngons (>4)
select('interior')
select('by_pole', pole_count=4)
select('sharp', angle=0.523599)   # ~30°
select('flat', angle=0.0174533)   # ~1°
```

### Edit (unified geometry — auto-enters EDIT mode)

```python
edit('box', 'extrude')
edit('box', 'extrude_individual')
edit('box', 'subdivide', number_cuts=1)
edit('box', 'loopcut', number_cuts=1)
edit('box', 'bevel', offset=0.1, segments=3, profile=0.5, affect='EDGES')
edit('box', 'inset', thickness=0.1, depth=0.0)
edit('box', 'merge', type='CENTER')          # CENTER, CURSOR, COLLAPSE, FIRST, LAST
edit('box', 'remove_doubles', threshold=0.0001)
edit('box', 'fill', use_beauty=True)
edit('box', 'bridge', number_cuts=0)
edit('box', 'dissolve', use_verts=True)
edit('box', 'delete', type='VERT')           # VERT, EDGE, FACE, EDGE_FACE, ONLY_FACE
edit('box', 'flip_normals')
edit('box', 'normals_consistent', inside=False)
edit('box', 'shade_flat')
edit('box', 'shade_smooth')
edit('box', 'symmetrize', direction='NEGATIVE_X')
edit('box', 'separate', type='SELECTED')     # SELECTED, MATERIAL, LOOSE
edit('box', 'spin', steps=12, angle=1.5708, axis=[0,0,1], center=[0,0,0])
edit('box', 'screw', steps=9, turns=1, axis=[0,0,1], center=[0,0,0])
edit('box', 'decimate', ratio=0.5)
edit('box', 'solidify', thickness=0.01)
edit('box', 'wireframe', thickness=0.01)
edit('box', 'poke', offset=0.0)
edit('box', 'tris_to_quads')
edit('box', 'quads_to_tris')
edit('box', 'smooth', factor=0.5, repeat=1)
```

---

## Materials

```python
new_material('Red', (1, 0, 0, 1))      # RGBA, 0.0-1.0
new_material('Metal', (0.8, 0.8, 0.8, 1), metallic=1.0, roughness=0.2)
new_material('Glass', (1, 1, 1, 1), transmission=1.0, roughness=0.0)
new_material('Glow', (0, 0, 0, 1), emission=(1, 0.5, 0), emission_strength=5.0)
new_glass_material('Glass', color=(1, 1, 1), ior=1.45, roughness=0.0)   # dedicated glass/transmission helper
set_material('box', 'Red')
set_material_property('Red', 'Roughness', 0.5)   # tune any PBR property
delete_material('Red')
```

Common colors:
- Red: `(1, 0, 0, 1)`
- Green: `(0, 1, 0, 1)`
- Blue: `(0, 0, 1, 1)`
- White: `(1, 1, 1, 1)`
- Black: `(0, 0, 0, 1)`
- Gold: `(0.8, 0.6, 0.1, 1)`

---

## Mesh Data Inspection

```python
get_vertex_count('box')
get_edge_count('box')
get_face_count('box')
get_vertices('box')                     # List of (x,y,z)
get_edges('box')                        # List of (v1, v2)
get_faces('box')                        # List of [v1, v2, v3, ...]
get_face_normals('box')                 # List of (x,y,z)
get_selection_counts('box')             # {verts, edges, faces}
get_mesh_info('box')                    # Full summary dict
get_bounds('box')                       # {min, max, center, dimensions} in world space
#   Use get_bounds to answer "where is it / how big is it" in ONE call —
#   don't dump get_vertices (huge) or parse the source file.
```

---

## Animation

The animation loop is: **set the timeline → pose the object → keyframe → tune the curves → preview.**

```python
# 1. Set the frame range
set_timeline(start=1, end=250)
set_frame(1)

# 2. Pose + keyframe (repeat at each key pose)
keyframe('box', 'location', frame=1)          # records current location
keyframe('box', 'rotation_euler', frame=1)
keyframe('box', 'scale', frame=1)

# Keyframe a single axis (index=2 is Z) or a custom property
keyframe('box', 'location', frame=30, index=2)
keyframe('box', '["intensity"]', frame=30)    # custom property

# 3. Tune the curves
set_interpolation('box', mode='BEZIER', easing='EASE_IN_OUT')
#   mode: CONSTANT (hold/step), LINEAR (mechanical), BEZIER (organic)
#   easing: AUTO, EASE_IN, EASE_OUT, EASE_IN_OUT

# 4. Loop or jitter with F-Curve modifiers
set_fcurve_modifier('box', 'CYCLES', data_path='location', mode_before='REPEAT', mode_after='REPEAT')
set_fcurve_modifier('box', 'NOISE', data_path='location', index=2, strength=0.3, scale=5.0)

# 5. Preview
play_animation()
stop_animation()
get_frame()                            # current frame number
get_frame_count()                      # total frames in timeline
```

**Keyframe workflow (bouncing ball with squash & stretch):**
```python
set_timeline(1, 62)
for frame, z, sx, sy, sz in [(1,3.0,1,1,1), (12,0.5,1,1,1), (15,0.3,1.3,1.3,0.6), (30,2.2,1,1,1)]:
    set_frame(frame)
    set_transform('ball', location=[0,0,z], scale=[sx,sy,sz])
    keyframe('ball', 'location', frame=frame)
    keyframe('ball', 'scale', frame=frame)
set_interpolation('ball', mode='BEZIER')
```

---

## Rigging

The rigging loop is: **build the skeleton → skin the mesh → pose → constrain → keyframe.**

### ⭐ Humanoid characters — use `rig_and_bind` (one call, does everything)

For ANY humanoid/biped character, do **not** hand-build bones or manually align.
Call:

```python
rig_and_bind(mesh='Mesh_0', armature='Rig')
```

This does the **entire** rigging pipeline in ONE call and verifies the result:

1. Measures the mesh's height.
2. Builds a correctly-scaled 20-bone humanoid rig (`Hips → Spine → Spine1 →
   Spine2 → Neck → Head`, plus `LeftShoulder/LeftArm/LeftForeArm/LeftHand` and
   `RightShoulder/...` arm chains, and `LeftUpLeg/LeftLeg/LeftFoot` +
   `RightUpLeg/...` leg chains).
3. Aligns the rig's center to the mesh's center.
4. Binds the mesh with automatic weights.
5. **Verifies** and returns `{ok, bound, modifier, vertex_groups, bones}`.

The rig already has **consistent bone directions** (spine/legs point up with
local Z forward; arms point sideways with local Z up) — so you will NOT get the
classic failures of hand-built rigs (arms out of the head, feet pointing backward,
splayed knees).

**Do NOT** do this manually with `add_humanoid_rig` + `set_transform` + `bind` —
you will misalign the rig and the mesh won't deform. If you need a rig WITHOUT
binding (e.g. to inspect or export), use `add_humanoid_rig(name, scale)` alone.

### Manual rigging (non-humanoid / custom skeletons only)

```python
# 1. Build the skeleton (EDIT mode bones)
add_armature(name='Rig')               # no stray default bone — cleaned up for you
add_bone('Rig', 'spine', head=[0,0,0], tail=[0,0,1])
add_bone('Rig', 'shoulder', head=[0,0,1], tail=[0,1,1], parent='spine')
add_bone('Rig', 'forearm', head=[0,1,1], tail=[0,2,1], parent='shoulder', connected=True)
#   connected=True links the child's head to the parent's tail (limbs)
#   head/tail are armature-local (world) space — applied AFTER parenting, so
#   they are NOT reinterpreted as parent-local.

# 2. Set bone roll so limbs don't twist (knees/feet splay inward with roll=0)
set_bone_roll('Rig', 'thigh.L', roll=0.0)   # radians; recalc per limb, then re-bind

# 2b. Remove a stray/unwanted bone (e.g. the default "Bone")
delete_bone('Rig', 'Bone')                  # object-level delete() does NOT work on bones

# 3. Skin a mesh to the armature (automatic weights)
bind('body', 'Rig')

# 4. Tune weights manually (optional — for complex meshes)
get_vertex_groups('body')              # list groups (one per bone)
set_weight('body', 'shoulder', weight=0.5, vertices=[0, 1, 2])

# 5. Pose a bone (POSE mode)
pose_bone('Rig', 'shoulder', rotation=[0,0,1.5708])
#   If the bone is in QUATERNION mode, rotation (Euler) is auto-converted so it
#   actually applies (setting rotation_euler on a quaternion bone is a no-op).
pose_bone('Rig', 'shoulder', rotation=[0,0,1.5708], rotation_mode='XYZ')  # force Euler

# 6. Add constraints (IK, COPY_ROTATION, etc.)
bone_constraint('Rig', 'shoulder', 'COPY_ROTATION', target='target')
bone_constraint('Rig', 'hand', 'IK', target='IK_Hand', chain_count=2, pole_target='IK_Pole')

# 7. Keyframe a pose bone
keyframe_bone('Rig', 'shoulder', data_path='rotation_euler', frame=1)

# Inspect the skeleton (head/tail in BOTH local and world space, plus roll)
get_bones('Rig')                        # list of {name, parent, head, tail, head_world, tail_world, roll}

# Object-level constraints & drivers
add_constraint('box', 'COPY_LOCATION', 'target')
set_constraint_influence('box', 'Copy Location', 0.5)
add_driver('box', 'location', expression='ctrl * 3',
           variables=[{"name":"ctrl","target":"Controller","type":"TRANSFORMS","transform_type":"LOC_X"}])
```

**IK arm workflow (reach for an object):**
```python
add_armature(name='ArmRig')
add_bone('ArmRig', 'UpperArm', head=[0,0,1.5], tail=[0.6,0,1.5])
add_bone('ArmRig', 'Forearm', head=[0.6,0,1.5], tail=[1.2,0,1.5], parent='UpperArm', connected=True)
add_bone('ArmRig', 'Hand', head=[1.2,0,1.5], tail=[1.4,0,1.5], parent='Forearm', connected=True)
create(type='empty', name='IK_Hand')    # IK target (an Empty)
bone_constraint('ArmRig', 'Hand', 'IK', target='IK_Hand', chain_count=3)
# Animate the target, not the bones
set_frame(1);  set_transform('IK_Hand', location=[1.2,0,1.5]); keyframe('IK_Hand','location',frame=1)
set_frame(30); set_transform('IK_Hand', location=[1.5,0.5,1.0]); keyframe('IK_Hand','location',frame=30)
```

---

## Shape Keys (morph targets)

```python
add_shape_key('head', 'smile')         # add a morph target (Basis is auto-created)
set_shape_key_value('head', 'smile', value=0.8)   # 0.0-1.0 influence
keyframe_shape_key('head', 'smile', value=1.0, frame=15)  # animate facial motion
get_shape_keys('head')                 # list of {name, value}
```

---

## Rendering

```python
# Configure the render
set_render_engine('CYCLES')            # CYCLES, BLENDER_EEVEE, BLENDER_WORKBENCH
set_render_samples(256)                # Cycles samples
set_render_denoise(enabled=True, denoiser='OPENIMAGEDENOISE', device='GPU')
set_render_resolution(1920, 1080, percentage=100)
set_render_fps(24)
set_render_output(path='<export_dir>/out.png', format='PNG', color_mode='RGBA', color_depth='8')
set_render_transparent(False)          # transparent film for compositing
set_motion_blur(True, shutter=0.5)

# Inspect current settings
get_render_settings()

# Set the active camera (scene.camera can be None after a .blend import,
# which makes rendering show nothing) and aim it at a target
set_active_camera('Camera')
aim_camera('Camera', target='Subject')   # adds/updates a Track-To constraint

# Render a still, or an animation as an image sequence
render(path='<export_dir>/output.png', resolution=[1920, 1080])
render_animation(path='<export_dir>/anim/frame_', start=1, end=100, format='PNG')
```

Output formats: `PNG`, `JPEG`, `OPEN_EXR`, `TIFF`, `BMP`, `TARGA`, `WEBP`, `FFMPEG` (video).

Denoising lets fewer samples match a much higher sample count — 128-256 samples
with denoising often looks as clean as 1000+ without. `device` accepts `CPU`,
`GPU`, `CUDA`, `OPTIX`, `HIP`, or `METAL` depending on the available hardware.

---

## Lighting & Shading Quality (EEVEE)

```python
set_shadows(enabled=True, resolution_scale=1.0, ray_count=1)
set_ambient_occlusion(enabled=True, method='AMBIENT_OCCLUSION_ONLY', distance=0.0, quality=0.25)
set_raytracing(enabled=True, method='SCREEN')   # SCREEN or PROBE
set_eevee_samples(render_samples=64, viewport_samples=16)
```

---

## Viewport Shading

```python
set_viewport_shading('SOLID')      # SOLID, MATERIAL, RENDERED, WIREFRAME
set_viewport_lighting(light='STUDIO', use_scene_lights=False, use_scene_world=False)
set_viewport_shadows(enabled=True, intensity=0.5)
```

---

## Editing Aids

```python
# Proportional editing
set_proportional_editing(enabled=True, falloff='SMOOTH', size=1.0)
# falloff: SMOOTH, SPHERE, ROOT, INVERSE_SQUARE, SHARP, LINEAR, CONSTANT, RANDOM

# Snapping
set_snap(enabled=True, element='VERTEX', target='CLOSEST')
# element: VERTEX, EDGE, FACE, VOLUME, EDGE_MIDPOINT, EDGE_PERPENDICULAR, INCREMENT, GRID
# target: CLOSEST, CENTER, MEDIAN, ACTIVE

# Custom properties
set_custom_property('box', 'health', 100)
get_custom_property('box', 'health')
get_custom_properties('box')
```

---

## Actions & NLA

```python
# Create and assign an Action (named animation clip)
create_action('WalkCycle')
assign_action('box', 'WalkCycle')
get_action('box')                      # current action name

# Push the action down onto the NLA stack (non-linear animation)
push_to_nla('box')
get_nla_tracks('box')                  # list of {name, mute, strips}

# Layer actions as NLA strips (blend multiple clips)
set_nla_strip('box', 'Walk', 'WalkCycle', start=1, repeat=4, blend_type='REPLACE')
set_nla_strip('box', 'Wave', 'WaveHand', start=25, blend_type='COMBINE', influence=0.8)

# Motion paths (visualize an object's trajectory)
calculate_motion_path('box', start=1, end=100)
clear_motion_path('box')
```

---

## Particles

```python
# Emitter (sparks, rain, confetti)
add_particle_system('box', type='EMITTER', count=1000, frame_start=1, frame_end=200, lifetime=50.0)

# Hair (fur, grass)
add_particle_system('box', type='HAIR', count=500, hair_length=0.5)

# Tune settings
set_particle_settings('box', count=2000, particle_size=0.1, normal_factor=2.0)

# Inspect / remove
get_particle_systems('box')
remove_particle_system('box')
```

---

## Cloth Simulation

```python
# Add cloth to a mesh (e.g. a subdivided plane = a flag/tablecloth)
add_cloth('plane', quality=5, mass=0.3)

# Tune the simulation
set_cloth_settings('plane', bending_stiffness=0.5, tension_stiffness=15.0, air_damping=1.0)

# Pin vertices (optional — via a vertex group)
set_cloth_settings('plane', vertex_group_mass='PinGroup')

# Inspect / remove
get_cloth_settings('plane')
remove_cloth('plane')
```

---

## Soft Body Simulation

```python
# Add soft body to a mesh (e.g. a subdivided cube = a jelly block)
add_soft_body('cube', mass=1.0)

# Tune the simulation
set_soft_body_settings('cube', stiffness=0.5, damping=1.0, goal_spring=0.7)

# Pin vertices (optional — via a goal vertex group)
set_soft_body_settings('cube', vertex_group_goal='PinGroup')

# Inspect / remove
get_soft_body_settings('cube')
remove_soft_body('cube')
```

---

## Fluid / Fire / Smoke Simulation

```python
# 1. Create a domain (a cube that bounds the simulation volume)
add_fluid_domain('domain', domain_type='GAS', resolution=64)

# 2. Add an emitter (a small mesh inside the domain)
add_fluid_flow('emitter', flow_type='FIRE', flow_behavior='INFLOW')
set_fluid_flow_settings('emitter', temperature=2.0, density=1.0)

# 3. (optional) Add a collision object
add_fluid_effector('obstacle', effector_type='COLLISION')

# 4. Tune the domain
set_fluid_domain_settings('domain', vorticity=0.5, use_adaptive_domain=True)

# 5. Bake the simulation (slow for high resolutions)
bake_fluid('domain')

# Inspect / remove
get_fluid_settings('domain')
remove_fluid('emitter')
```

---

## Vertex Colors

```python
# Add a vertex color attribute
add_vertex_color('mesh', color_name='Col', domain='CORNER')

# Paint all vertices/corners a single color
set_vertex_color('mesh', 'Col', (1.0, 0.0, 0.0))

# Paint specific indices
set_vertex_color('mesh', 'Col', (0.0, 0.0, 1.0), indices=[0, 1, 2])

# Inspect / remove
get_vertex_color('mesh', 'Col')
remove_vertex_color('mesh', 'Col')
```
```

---

## Sculpting

```python
set_mode('SCULPT')
sculpt_brush_list()                    # List available brushes
sculpt_brush_get(name=None)            # Get brush properties
sculpt_brush_set(name=None, size=50, strength=0.5)
sculpt_brush_select('Grab')
sculpt_brush_stroke(mode='NORMAL')     # 'NORMAL' or 'INVERT'
sculpt_mode_toggle()
sculpt_optimize()                      # Recalc BVH

# Symmetry
sculpt_symmetry_get()                  # Returns {use_symmetry_x, y, z}
sculpt_symmetry_set(x=True, y=False, z=False)
sculpt_symmetrize(merge_tolerance=0.0005)

# Dyntopo
sculpt_dyntopo_toggle()
sculpt_dyntopo_set_detail_size(detail_size=12.0)

# Mask
sculpt_mask_init(mode='RANDOM_PER_VERTEX')
sculpt_mask_filter(filter_type='SMOOTH', iterations=1)
sculpt_mask_extract(mask_threshold=0.5)

# Face Sets
sculpt_face_sets_create(mode='MASKED')
sculpt_face_set_edit(mode='GROW', strength=1.0)
sculpt_face_set_extract()

# Filters
sculpt_mesh_filter(filter_type='SMOOTH', strength=1.0)
sculpt_color_filter(filter_type='FILL', strength=1.0, fill_color=(1,1,1))
```

---

## Physics — Rigid Body

```python
rigidbody_world_add()
rigidbody_world_remove()
rigidbody_add('box', rb_type='ACTIVE')     # 'ACTIVE' or 'PASSIVE'
rigidbody_remove('box')
rigidbody_get('box')                        # Returns full settings dict
rigidbody_set('box', mass=2.0, friction=0.5, restitution=0.3)
rigidbody_bake_to_keyframes(frame_start=1, frame_end=250)
physics_bake()
physics_free_bake()
```

---

## Curves

```python
add_bezier_curve(radius=1.0, location=(0,0,0))
add_bezier_circle(radius=1.0, location=(0,0,0))
add_nurbs_curve(radius=1.0, location=(0,0,0))
add_nurbs_circle(radius=1.0, location=(0,0,0))
add_path(radius=1.0, location=(0,0,0))

set_mode('EDIT')
curve_select_all(action='TOGGLE')
curve_delete(type='VERT')
curve_subdivide(number_cuts=1)
curve_extrude(mode='TRANSLATION')
curve_handle_type_set(type='AUTOMATIC')   # AUTOMATIC, VECTOR, ALIGNED, FREE_ALIGN
curve_spline_type_set(type='BEZIER')        # POLY, BEZIER, NURBS
curve_cyclic_toggle()
curve_switch_direction()
curve_smooth()
curve_decimate(ratio=1.0)
curve_separate()
curve_hide(unselected=False)
curve_reveal(select=True)
```

---

## Modifiers

**`modifier_add` is a generic passthrough** — it accepts ANY Blender modifier type
string, so all of these work directly (Array, Boolean, Mirror, Subdivision, etc.):

```python
modifier_add('box', 'SUBSURF')        # Returns modifier name
modifier_add('box', 'MIRROR')         # Mirror modifier
modifier_add('box', 'ARRAY')          # Array modifier
modifier_add('box', 'BOOLEAN')        # Boolean modifier
modifier_add('box', 'SOLIDIFY')       # Solidify modifier
modifier_add('box', 'SHRINKWRAP')     # Shrinkwrap modifier
modifier_add('box', 'SIMPLE_DEFORM')  # Simple Deform modifier
modifier_remove('box', 'Subdivision')
modifier_apply('box', 'Subdivision')  # Destructive — bakes into mesh
modifier_apply_all('box')
modifier_list('box')                  # Returns list of {name, type, show_viewport, show_render}
modifier_set('box', 'Subdivision', 'levels', 2)
modifier_enable('box', 'Subdivision', enable=True)
modifier_move_to_top('box', 'Subdivision')
modifier_move_to_bottom('box', 'Subdivision')
```

Common modifier types: `SUBSURF`, `MIRROR`, `ARRAY`, `BEVEL`, `BOOLEAN`, `SOLIDIFY`, `DECIMATE`, `DISPLACE`, `SHRINKWRAP`, `WIREFRAME`, `SKIN`, `TRIANGULATE`, `OCEAN`, `FLUID`, `CLOTH`, `SOFT_BODY`, `ARMATURE`, `CURVE`, `LATTICE`, `CAST`, `WAVE`, `WARP`, `SIMPLE_DEFORM`, `CORRECTIVE_SMOOTH`, `LAPLACIANSMOOTH`, `SMOOTH`, `WEIGHTED_NORMAL`, `WELD`, `NODES`, `SCREW`, `BUILD`, `MULTIRES`, `PARTICLE_SYSTEM`, `SMOKE`, `EXPLODE`, `HOOK`, `UV_PROJECT`, `UV_WARP`, `VERTEX_WEIGHT_EDIT`, `VERTEX_WEIGHT_MIX`, `VERTEX_WEIGHT_PROXIMITY`, `DATA_TRANSFER`, `MESH_CACHE`, `MESH_SEQUENCE_CACHE`, `NORMAL_EDIT`, `VOLUME_TO_MESH`, `VOLUME_DISPLACE`

---

## Text Objects

```python
create(type='text', name='label', text='Hello World', location=[0,0,0])
text_set('label', 'New text')
text_get('label')
```

---

## Object Management

```python
join_objects()                         # Join selected objects
duplicate('box')                       # Returns new object name
set_parent('child', 'parent')
parent_clear('child')
delete('box')
delete_all()

# Bulk delete — use this instead of many delete() calls to keep context small
delete_objects(pattern='GEO-')                    # delete every object whose name contains 'GEO-'
delete_objects(keep=['body', 'Light', 'Camera'])  # delete everything EXCEPT these
# → {deleted: [...], deleted_count: N, remaining: [...]}
```

**Important:** when you need to remove many objects (e.g. cleaning up a `.blend`
import that brought in hundreds of parts), use `delete_objects()` in ONE call —
never loop `delete()` per object. Looping `delete()` floods the conversation
with the full object list each time and can blow past the model's context limit.
```

---

## UV Mapping

```python
uv_unwrap('box', method='ANGLE_BASED')     # ANGLE_BASED, CONFORMAL
uv_unwrap('box', method='SMART_PROJECT')   # or SMART_PROJECT, CUBE_PROJECT, etc.
```

---

## Import / Export

```python
export_scene('<export_dir>/model.fbx', format='FBX')   # FBX, OBJ, GLTF, STL, PLY, DAE, USD, ABC
export_scene('<export_dir>/model.fbx', format='FBX', bake_anim=False)  # default: no anim bake
#   bake_anim=True can HANG the FBX/GLB exporters when animations are keyframed
#   on IK controllers. Export rig + skinning only; keep animation in the .blend.
import_file('<export_dir>/model.obj')                  # auto-detects format (OBJ uses wm.obj_import)
import_file('<export_dir>/character.blend')            # .blend: appends all objects into the scene

# Open a .blend as the CURRENT scene (File → Open) — REPLACES the session.
# Use this to work on an existing .blend project (preserves scene, collections,
# materials, animation). import_file() APPENDS objects instead.
open_file('<export_dir>/project.blend')                # → {path, objects: [...]}

# Save the CURRENT scene to a .blend (File → Save As) — persists EVERYTHING
# (scene, objects, materials, armatures, animation, collections). This is the
# native Blender project save; use it to checkpoint your work. Unlike
# export_scene() (single mesh/rig in FBX/GLTF/etc.), save_file() loses nothing.
save_file('<export_dir>/project.blend')                # → {path, saved: true, objects: [...]}
save_file('<export_dir>/project.blend', compress=True, relative_remap=True)  # defaults

# Inspect a .blend WITHOUT loading it into the scene (fast "what's in here?")
inspect_blend('<export_dir>/character.blend')
# → compact: {objects: [{name, type, vertices}], armatures: [{name, bone_count}], meshes: [...]}
inspect_blend('<export_dir>/character.blend', detail=True)   # adds bounds + bone head/tail coords

# Align a skeleton to a mesh (fixes offset rigs from imported files)
align_armature_to_mesh('Rig', 'body')          # → {offset: [x, y, z]}
```

---

## World / Environment

```python
set_world(color=[0.05, 0.05, 0.05, 1.0], strength=1.0)
set_world_hdri('/path/to/env.hdr', strength=1.0)   # image-based lighting/reflections
```

Prefer an HDRI for realistic reflections and lighting on reflective/refractive
materials (e.g. `new_glass_material`); a flat world color rarely looks convincing.

---

## Collections

```python
create_collection('Props')
add_to_collection('box', 'Props')
get_collections()
```

---

## Window Control (reserved — do NOT call from blender.execute)

```python
get_window_geometry()                  # {x, y, width, height}
get_window_state()                     # {is_fullscreen}
toggle_fullscreen()
```
