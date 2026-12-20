# Blender Examples — Progressive Walkthroughs

Each example shows the exact `blender.execute` calls to achieve a result.
Work from simple to complex. All calls use the unified entry point:

```json
{"action": "create", "params": {"type": "cube", "name": "box", "size": 2, "location": [0, 0, 1]}}
```

**Paths:** Examples use `<export_dir>/...` as a placeholder for a directory that exists on the
current machine (e.g. a workspace folder, or the user's Documents). Replace it with a real
absolute path appropriate for the OS — do not write to `/tmp`, which does not exist on Windows.

Every example follows the **assembly loop**: `create → inspect → mutate → verify`.
Every `create` returns a handle (name) that you feed into the next block.

---

## Example 1: Create + Inspect

The simplest possible scene — one named cube, then verify it.

```
create(type='cube', name='box', size=2, location=[0,0,1])
get_object('box')          # → {name: 'box', type: 'MESH', location: [0,0,1], ...}
get_mesh_info('box')       # → {vertices: 8, edges: 12, faces: 6, ...}
```

---

## Example 2: Transform (partial update)

Move, then rotate, then scale — each a partial update.

```
create(type='cube', name='box', size=2, location=[0,0,0])
set_transform(name='box', location=[2,0,1])
set_transform(name='box', rotation=[0,0,1.5708])   # 90° around Z
set_transform(name='box', scale=[2,1,1])
get_transform('box')       # verify → {location: [2,0,1], rotation: [0,0,1.5708], scale: [2,1,1]}
```

---

## Example 3: Material

Create a material and assign it.

```
create(type='cube', name='box', size=2, location=[0,0,1])
new_material(name='Red', color=[1,0,0,1])
set_material(name='box', material='Red')
get_object('box')          # verify → materials: ['Red']
```

---

## Example 4: Edit Geometry (bevel)

Round the edges of a cube. `edit` auto-enters EDIT mode.

```
create(type='cube', name='box', size=2, location=[0,0,1])
edit(name='box', op='bevel', offset=0.1, segments=3, profile=0.5)
set_mode(mode='OBJECT')
get_mesh_info('box')       # verify → face count increased
```

---

## Example 5: Modifier (non-destructive)

Smooth a sphere with a subdivision surface modifier.

```
create(type='ico_sphere', name='ball', subdivisions=2, radius=1, location=[0,0,1])
modifier_add(obj_name='ball', modifier_type='SUBSURF')
modifier_set(obj_name='ball', modifier_name='Subdivision', property_name='levels', value=3)
edit(name='ball', op='shade_smooth')
```

---

## Example 6: Animation (bouncing ball)

Animate a ball bouncing and squashing.

```
create(type='sphere', name='ball', radius=0.3, location=[0,0,5])

# Start high
set_frame(frame=1)
keyframe(name='ball', data_path='location', frame=1)

# Hit the ground (squash)
set_frame(frame=12)
set_transform(name='ball', location=[0,0,0], scale=[1.3,1.3,0.7])
keyframe(name='ball', data_path='location', frame=12)
keyframe(name='ball', data_path='scale', frame=12)

# Back up (stretch)
set_frame(frame=24)
set_transform(name='ball', location=[0,0,5], scale=[1,1,1])
keyframe(name='ball', data_path='location', frame=24)
keyframe(name='ball', data_path='scale', frame=24)

play_animation()
```

---

## Example 7: Sculpted Organic Shape

Use sculpting to deform a sphere.

```
create(type='sphere', name='blob', radius=1, location=[0,0,1])
set_mode(mode='SCULPT')
sculpt_brush_select(name='Grab')
sculpt_brush_set(size=100, strength=0.5)
sculpt_symmetry_set(x=True)
sculpt_brush_stroke(mode='NORMAL')
set_mode(mode='OBJECT')
```

---

## Example 8: Rigid Body Simulation

Drop a cube onto a plane with physics.

```
# Ground (passive)
create(type='plane', name='ground', size=10, location=[0,0,0])
rigidbody_add(obj_name='ground', rb_type='PASSIVE')

# Falling cube (active)
create(type='cube', name='faller', size=1, location=[0,0,5])
rigidbody_add(obj_name='faller', rb_type='ACTIVE')

# Bake the simulation to keyframes
rigidbody_bake_to_keyframes(frame_start=1, frame_end=100, step=1)
```

---

## Example 9: A Procedural Table

Build a table from primitives, using named handles throughout.

```
# Tabletop
create(type='cube', name='top', size=1.2, location=[0,0,0.75])
set_transform(name='top', scale=[1, 0.8, 0.05])

# Four legs
create(type='cylinder', name='leg1', radius=0.05, depth=0.75, location=[-0.5,-0.35,0.375])
create(type='cylinder', name='leg2', radius=0.05, depth=0.75, location=[0.5,-0.35,0.375])
create(type='cylinder', name='leg3', radius=0.05, depth=0.75, location=[-0.5,0.35,0.375])
create(type='cylinder', name='leg4', radius=0.05, depth=0.75, location=[0.5,0.35,0.375])

# Wood material
new_material(name='Wood', color=[0.6,0.4,0.2,1])
set_material(name='top', material='Wood')
```

---

## Example 10: A Full Rendered Scene

Combine everything into a final render.

```
# Ground
create(type='plane', name='ground', size=20, location=[0,0,0])
new_material(name='Ground', color=[0.3,0.3,0.3,1])
set_material(name='ground', material='Ground')

# Subject
create(type='monkey', name='suzanne', size=2, location=[0,0,1])
new_material(name='Gold', color=[0.8,0.6,0.1,1])
set_material(name='suzanne', material='Gold')

# Lighting
create(type='light', name='sun', light_type='SUN', location=[5,5,10], energy=3)

# Camera
create(type='camera', name='cam', location=[8,-10,6], rotation=[1.1,0,0.7])

# Render
render(path='<export_dir>/final_render.png', resolution=[1920, 1080])
```

---

## Example 11: A Low-Poly Car

Combine primitives into a recognizable shape using named handles.

```
# Body
create(type='cube', name='body', size=2, location=[0,0,0.5])
set_transform(name='body', scale=[2,1,0.5])

# Cabin
create(type='cube', name='cabin', size=1, location=[0,0,1.1])
set_transform(name='cabin', scale=[1.2,0.8,0.5])

# Wheels
create(type='cylinder', name='wheel_fl', radius=0.3, depth=0.2, location=[-0.8,-0.6,0.3])
create(type='cylinder', name='wheel_fr', radius=0.3, depth=0.2, location=[0.8,-0.6,0.3])
create(type='cylinder', name='wheel_rl', radius=0.3, depth=0.2, location=[-0.8,0.6,0.3])
create(type='cylinder', name='wheel_rr', radius=0.3, depth=0.2, location=[0.8,0.6,0.3])
```

---

## Example 12: Three-Point Lighting

A professional lighting setup for any scene.

```
# Key light (main, bright)
create(type='light', name='key', light_type='AREA', location=[5,5,5], energy=500)

# Fill light (softer, opposite side)
create(type='light', name='fill', light_type='AREA', location=[-5,2,3], energy=200)

# Rim/back light (separates subject from background)
create(type='light', name='rim', light_type='SPOT', location=[0,-5,4], energy=800)
```

---

## Example 13: A Rigged & Animated Arm

Build a skeleton, skin a mesh to it, pose it, and animate the pose.

> **For a full humanoid character, use `add_humanoid_rig(name, scale)` instead**
> of hand-building bones — it creates a complete 20-bone skeleton with correct
> directions in one call. The manual two-bone example below is for a single
> limb / non-humanoid rig.

```
# Build the armature (two-bone hierarchy)
add_armature(name='Arm')
add_bone('Arm', 'upper', head=[0,0,0], tail=[0,0,1])
add_bone('Arm', 'lower', head=[0,0,1], tail=[0,0,2])
bone_parent('Arm', 'lower', 'upper')

# Skin a mesh to the armature
create(type='cylinder', name='arm_mesh', radius=0.2, depth=2, location=[0,0,1])
bind('arm_mesh', 'Arm')

# Pose the lower arm (bend the elbow)
pose_bone('Arm', 'lower', rotation=[1.5708, 0, 0])

# Animate the pose over time
set_timeline(start=1, end=48)
set_frame(frame=1)
pose_bone('Arm', 'lower', rotation=[0, 0, 0])
keyframe_bone('Arm', 'lower', data_path='rotation_euler', frame=1)
set_frame(frame=24)
pose_bone('Arm', 'lower', rotation=[1.5708, 0, 0])
keyframe_bone('Arm', 'lower', data_path='rotation_euler', frame=24)
play_animation()
```

## Example 14: Rig a Humanoid Character (one call)

For any humanoid/biped mesh, use `rig_and_bind` — it does the entire pipeline
(measure → build rig → align → bind → verify) in a single call. No hand-placed
bones, no manual alignment, no "arms out of the head" or "feet pointing backward".

```
# 1. Import the mesh (e.g. a Trellis2 GLB from ComfyUI)
import_file(path='/path/to/character.glb')

# 2. Rig + bind in ONE call (measures, scales, aligns, binds, verifies)
rig_and_bind(mesh='Mesh_0', armature='Rig')
# -> {ok: true, bound: true, modifier: true, vertex_groups: [...20 groups...], bones: 20}

# 3. Pose a bone (e.g. raise the left arm)
pose_bone('Rig', 'LeftArm', rotation=[0, 0, 1.5708])

# 4. Animate over time
set_timeline(start=1, end=48)
set_frame(frame=1)
pose_bone('Rig', 'LeftArm', rotation=[0, 0, 0])
keyframe_bone('Rig', 'LeftArm', data_path='rotation_euler', frame=1)
set_frame(frame=24)
pose_bone('Rig', 'LeftArm', rotation=[0, 0, 1.5708])
keyframe_bone('Rig', 'LeftArm', data_path='rotation_euler', frame=24)
play_animation()
```

The rig's bone names are Mixamo-style (`Hips`, `Spine`, `Neck`, `Head`,
`LeftArm`, `RightArm`, `LeftUpLeg`, `RightUpLeg`, ...) — use `get_bones('Rig')`
to list them all with their head/tail positions and roll.
