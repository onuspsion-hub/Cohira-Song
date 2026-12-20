"""rigging — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def add_armature(name='Armature'):
    bpy.ops.object.armature_add()
    arm = bpy.context.view_layer.objects.active
    if arm:
        arm.name = name
        # bpy.ops.object.armature_add() creates a default bone named "Bone" at
        # the origin. It grabs auto-weights and deforms the lower body, so
        # remove it — the caller adds real bones via add_bone().
        # NOTE: edit_bones is only populated in EDIT mode. armature_add leaves
        # the object in OBJECT mode, so we must enter EDIT mode to remove the
        # default bone, then return to OBJECT mode.
        bpy.ops.object.mode_set(mode='EDIT')
        if arm.data and arm.data.edit_bones:
            for b in list(arm.data.edit_bones):
                arm.data.edit_bones.remove(b)
        bpy.ops.object.mode_set(mode='OBJECT')
        return arm.name
    return None



def add_bone(armature, bone, head=(0, 0, 0), tail=(0, 0, 2), parent=None, connected=False):
    """Add a bone to an armature. Returns the bone name.

    armature: armature object name (from add_armature).
    bone: name for the new bone.
    head/tail: (x, y, z) positions of the bone's two ends, in ARMATURE-LOCAL
               (world) space. These are applied AFTER parenting so they are
               not reinterpreted as parent-local (which would mangle them).
    parent: optional parent bone name (builds the hierarchy).
    connected: if True, the bone's head is connected to the parent's tail
               (use for limbs like forearm→upper arm).
    """
    arm = bpy.data.objects.get(armature)
    if arm and arm.type == 'ARMATURE':
        bpy.context.view_layer.objects.active = arm
        bpy.ops.object.mode_set(mode='EDIT')
        bone_obj = arm.data.edit_bones.new(bone)
        # Parent FIRST, then set head/tail. Setting head/tail before parenting
        # makes Blender reinterpret them as parent-local and rotate them.
        if parent:
            p = arm.data.edit_bones.get(parent)
            if p:
                bone_obj.parent = p
                bone_obj.use_connect = connected
        bone_obj.head = head
        bone_obj.tail = tail
        bpy.ops.object.mode_set(mode='OBJECT')
        return bone
    return None



def add_constraint(obj_name, constraint_type, target_name):
    obj = bpy.data.objects.get(obj_name)
    target = bpy.data.objects.get(target_name)
    if obj and target:
        constraint = obj.constraints.new(constraint_type)
        constraint.target = target
        return constraint.name
    return None



def set_constraint_influence(obj_name, constraint_name, influence):
    obj = bpy.data.objects.get(obj_name)
    if obj:
        for c in obj.constraints:
            if c.name == constraint_name:
                c.influence = influence
                return True
    return False



def add_driver(obj_name, data_path, expression='var', variables=None):
    """Add a driver to an object property. Returns True.

    data_path: RNA path to drive, e.g. 'location' (drives all axes) or
               'location' with index via a separate call. For a single axis,
               pass data_path like 'location' and use index in the driver_add
               call — see note below.
    expression: driver expression, e.g. 'sin(frame * 0.1) * 2' or 'ctrl * 3'.
    variables: optional list of dicts, each:
        {"name": "ctrl", "target": "Controller", "type": "TRANSFORMS",
         "transform_type": "LOC_X", "space": "WORLD_SPACE"}
    """
    obj = bpy.data.objects.get(obj_name)
    if obj:
        try:
            driver = obj.driver_add(data_path).driver
            driver.expression = expression
            if variables:
                for var_spec in variables:
                    var = driver.variables.new()
                    var.name = var_spec.get("name", "var")
                    var.type = var_spec.get("type", "TRANSFORMS")
                    tgt = var.targets[0]
                    tgt.id = bpy.data.objects.get(var_spec.get("target"))
                    tgt.transform_type = var_spec.get("transform_type", "LOC_X")
                    tgt.transform_space = var_spec.get("space", "WORLD_SPACE")
            return True
        except Exception:
            pass
    return False



def _mesh_has_zero_weights(mesh_obj):
    """Return True if the mesh has vertex groups but NO vertex has any weight.

    This is the signature of Blender's "bone heat" auto-weight failure: the
    groups exist but every weight is 0, so posing a bone does nothing.
    """
    if not mesh_obj or mesh_obj.type != 'MESH':
        return False
    if len(mesh_obj.vertex_groups) == 0:
        return False
    for v in mesh_obj.data.vertices:
        for g in v.groups:
            if g.weight > 0.0:
                return False
    return True


def bind(mesh, armature):
    """Skin a mesh to an armature with automatic weights.

    This is the fundamental rigging step: it parents the mesh to the armature
    and computes vertex weights so bones deform the mesh. Returns True/False.

    IMPORTANT: this is IDEMPOTENT. If the mesh is ALREADY parented to the
    armature (e.g. from a previous bind), re-running parent_set(type='ARMATURE_AUTO')
    re-parents (a no-op) but does NOT recompute the automatic weights — leaving
    all vertex groups at zero weight and the mesh undeformed. So we first clear
    any existing parent, Armature modifier, and vertex groups, then bind fresh.
    """
    mesh_obj = bpy.data.objects.get(mesh)
    arm = bpy.data.objects.get(armature)
    if not mesh_obj or not arm or arm.type != 'ARMATURE':
        return False

    # 1. Clear any existing parent (so parent_set recomputes, not re-parents).
    if mesh_obj.parent is not None:
        bpy.context.view_layer.objects.active = mesh_obj
        bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')

    # 2. Remove any existing Armature modifier (parent_set will add a fresh one).
    for mod in list(mesh_obj.modifiers):
        if mod.type == 'ARMATURE':
            mesh_obj.modifiers.remove(mod)

    # 3. Remove all existing vertex groups (parent_set will recreate them with
    #    fresh automatic weights).
    mesh_obj.vertex_groups.clear()

    # 4. Select mesh, then armature (armature becomes active parent), and bind
    #    with automatic weights.
    bpy.ops.object.select_all(action='DESELECT')
    mesh_obj.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.parent_set(type='ARMATURE_AUTO')

    # 5. Verify weights were actually assigned. Blender's "bone heat" auto-weight
    #    algorithm FAILS on high-poly / non-manifold meshes (e.g. a 428K-vert
    #    Trellis2 mesh) with "Bone Heat Weighting: failed to find solution for
    #    one or more bones" — leaving every vertex group at zero weight, so
    #    posing a bone does nothing. Detect that and fall back to ENVELOPE
    #    weights (distance-based, always works).
    if _mesh_has_zero_weights(mesh_obj):
        # Clear the failed auto-weight result and re-bind with envelopes.
        for mod in list(mesh_obj.modifiers):
            if mod.type == 'ARMATURE':
                mesh_obj.modifiers.remove(mod)
        mesh_obj.vertex_groups.clear()
        if mesh_obj.parent is not None:
            bpy.context.view_layer.objects.active = mesh_obj
            bpy.ops.object.parent_clear(type='CLEAR_KEEP_TRANSFORM')

        bpy.ops.object.select_all(action='DESELECT')
        mesh_obj.select_set(True)
        arm.select_set(True)
        bpy.context.view_layer.objects.active = arm
        bpy.ops.object.parent_set(type='ARMATURE_ENVELOPE')
        return {"bound": True, "method": "envelope", "note": "Auto (heat) weights failed on this mesh; used envelope weights instead."}

    return {"bound": True, "method": "auto"}



def bone_parent(armature, bone, parent, connected=False):
    """Parent one bone to another (build a bone hierarchy). Returns True/False.

    connected: if True, connect the child's head to the parent's tail.
    """
    arm = bpy.data.objects.get(armature)
    if not arm or arm.type != 'ARMATURE':
        return False
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.data.edit_bones.get(bone)
    ep = arm.data.edit_bones.get(parent)
    if eb and ep:
        eb.parent = ep
        eb.use_connect = connected
        bpy.ops.object.mode_set(mode='OBJECT')
        return True
    bpy.ops.object.mode_set(mode='OBJECT')
    return False



def set_bone_roll(armature, bone, roll):
    """Set a bone's roll (radians). Returns the new roll.

    roll controls the bone's local-axis orientation. With roll=0 on every bone,
    limbs get inconsistent local axes and knees/feet splay inward. Recalculate
    roll so each limb's local Z points consistently (e.g. legs → forward, arms
    → up), then re-bind the mesh (roll changes rest matrices).
    """
    arm = bpy.data.objects.get(armature)
    if not arm or arm.type != 'ARMATURE':
        return None
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.data.edit_bones.get(bone)
    if not eb:
        bpy.ops.object.mode_set(mode='OBJECT')
        return None
    eb.roll = roll
    bpy.ops.object.mode_set(mode='OBJECT')
    return roll



def delete_bone(armature, bone):
    """Delete a bone from an armature. Returns True.

    Use this to remove a stray/unwanted bone (e.g. the default "Bone" that
    add_armature may leave behind, or a bone you no longer need). Object-level
    delete() does NOT work on bones — they live inside the armature data.
    """
    arm = bpy.data.objects.get(armature)
    if not arm or arm.type != 'ARMATURE':
        return _err(f"Armature '{armature}' not found or not an armature. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.data.edit_bones.get(bone)
    if not eb:
        bpy.ops.object.mode_set(mode='OBJECT')
        return _err(f"Bone '{bone}' not found. Existing bones: {[b.name for b in arm.data.edit_bones]}")
    arm.data.edit_bones.remove(eb)
    bpy.ops.object.mode_set(mode='OBJECT')
    return True



def pose_bone(armature, bone, rotation=None, location=None, scale=None, rotation_mode=None):
    """Set a pose bone's transform in POSE mode. Returns the new transform dict.

    rotation/location/scale are optional partial updates (like set_transform).

    rotation_mode: optional — force the bone's rotation mode before applying
                   rotation. Use 'XYZ' (Euler) or 'QUATERNION'. If omitted and
                   the bone is in QUATERNION mode, rotation (Euler) is converted
                   to a quaternion so it actually takes effect (setting
                   rotation_euler on a quaternion bone is a silent no-op).
    """
    arm = bpy.data.objects.get(armature)
    if not arm or arm.type != 'ARMATURE':
        return None
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='POSE')
    pb = arm.pose.bones.get(bone)
    if not pb:
        bpy.ops.object.mode_set(mode='OBJECT')
        return None
    if rotation_mode is not None:
        pb.rotation_mode = rotation_mode
    if location is not None:
        pb.location = location
    if rotation is not None:
        if pb.rotation_mode == 'QUATERNION':
            # Convert Euler (radians) to quaternion so the rotation applies.
            import mathutils
            eul = mathutils.Euler(rotation, 'XYZ')
            pb.rotation_quaternion = eul.to_quaternion()
        else:
            pb.rotation_euler = rotation
    if scale is not None:
        pb.scale = scale
    result = {
        "location": [pb.location.x, pb.location.y, pb.location.z],
        "rotation_mode": pb.rotation_mode,
        "rotation": [pb.rotation_euler.x, pb.rotation_euler.y, pb.rotation_euler.z],
        "scale": [pb.scale.x, pb.scale.y, pb.scale.z],
    }
    bpy.ops.object.mode_set(mode='OBJECT')
    return result



def bone_constraint(armature, bone, constraint_type, target=None, **kwargs):
    """Add a constraint to a pose bone. Returns the constraint name.

    constraint_type: 'IK', 'COPY_ROTATION', 'COPY_LOCATION', 'TRACK_TO',
                     'LIMIT_ROTATION', 'LIMIT_LOCATION', 'CHILD_OF', etc.
    target: optional target object name (for constraints that need one).
    kwargs: extra constraint properties, e.g. chain_count=2 for IK,
            pole_target='IK_Pole' (object name) for IK pole control.
    """
    arm = bpy.data.objects.get(armature)
    if not arm or arm.type != 'ARMATURE':
        return None
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='POSE')
    pb = arm.pose.bones.get(bone)
    if not pb:
        bpy.ops.object.mode_set(mode='OBJECT')
        return None
    constraint = pb.constraints.new(constraint_type)
    if target:
        tgt = bpy.data.objects.get(target)
        if tgt:
            constraint.target = tgt
    for key, value in kwargs.items():
        if key == 'pole_target':
            # pole_target is an object reference, not a plain value
            pt = bpy.data.objects.get(value)
            if pt and hasattr(constraint, 'pole_target'):
                constraint.pole_target = pt
            continue
        if hasattr(constraint, key):
            setattr(constraint, key, value)
    bpy.ops.object.mode_set(mode='OBJECT')
    return constraint.name



def get_bones(armature):
    """List all bones in an armature with parent, head/tail, and roll.

    head/tail are reported in BOTH armature-local and world space. Local space
    is what add_bone()/set_bone_roll() use; world space is unambiguous for
    checking actual positions (a child at local [0,0,0] sits at its parent's
    tail in world space).

    roll is read from edit_bones (rest-pose Bone objects have no roll attr).
    """
    arm = bpy.data.objects.get(armature)
    if not arm or arm.type != 'ARMATURE':
        return None
    # roll only exists on EditBone, not on rest-pose Bone. Read it via edit_bones.
    roll_by_name = {}
    try:
        bpy.context.view_layer.objects.active = arm
        bpy.ops.object.mode_set(mode='EDIT')
        for eb in arm.data.edit_bones:
            roll_by_name[eb.name] = eb.roll
    except Exception:
        pass
    finally:
        bpy.ops.object.mode_set(mode='OBJECT')
    result = []
    for b in arm.data.bones:
        head_world = arm.matrix_world @ b.head_local
        tail_world = arm.matrix_world @ b.tail_local
        result.append({
            "name": b.name,
            "parent": b.parent.name if b.parent else None,
            "head": [b.head_local.x, b.head_local.y, b.head_local.z],
            "tail": [b.tail_local.x, b.tail_local.y, b.tail_local.z],
            "head_world": [head_world.x, head_world.y, head_world.z],
            "tail_world": [tail_world.x, tail_world.y, tail_world.z],
            "roll": roll_by_name.get(b.name),
        })
    return result



def set_weight(mesh, vertex_group, weight=1.0, vertices=None):
    """Set vertex weights for a vertex group on a mesh.

    This is manual weight painting — used to tune how strongly a bone (via its
    vertex group) deforms specific vertices. Requires the mesh to already have
    the vertex group (created automatically by bind()).

    Args:
        mesh: mesh object name
        vertex_group: vertex group name (usually matches a bone name)
        weight: weight value 0.0-1.0
        vertices: optional list of vertex indices; if omitted, applies to all
    """
    obj = bpy.data.objects.get(mesh)
    if not obj or obj.type != 'MESH':
        return False
    vg = obj.vertex_groups.get(vertex_group)
    if not vg:
        return _err(f"Vertex group '{vertex_group}' not found. Existing groups: {[vg.name for vg in obj.vertex_groups]}. Use bind() first to create bone groups.")
    if vertices is None:
        vertices = list(range(len(obj.data.vertices)))
    for idx in vertices:
        vg.add([idx], weight, 'REPLACE')
    return True



def get_vertex_groups(mesh):
    """List all vertex groups on a mesh (usually one per bone after bind())."""
    obj = bpy.data.objects.get(mesh)
    if not obj or obj.type != 'MESH':
        return None
    return [vg.name for vg in obj.vertex_groups]


def get_weights(mesh, vertex_group=None):
    """Inspect vertex weights on a mesh — the definitive "did bind actually
    assign weights?" check.

    Returns per-group stats: {group: {assigned_vertices, total_weight, max_weight}}.
    If `vertex_group` is given, returns only that group's stats. A group with
    assigned_vertices == 0 means auto-weights assigned NOTHING to that bone
    (the classic symptom of a misaligned rig — the bone is too far from the mesh
    to influence any vertex, so posing it does nothing).
    """
    obj = bpy.data.objects.get(mesh)
    if not obj or obj.type != 'MESH':
        return _err(f"Mesh '{mesh}' not found or not a mesh.")
    groups = [vertex_group] if vertex_group else [vg.name for vg in obj.vertex_groups]
    out = {}
    for gname in groups:
        vg = obj.vertex_groups.get(gname)
        if not vg:
            out[gname] = {"error": "group not found"}
            continue
        assigned = 0
        total = 0.0
        maxw = 0.0
        for v in obj.data.vertices:
            for g in v.groups:
                if g.group == vg.index and g.weight > 0.0:
                    assigned += 1
                    total += g.weight
                    if g.weight > maxw:
                        maxw = g.weight
                    break
        out[gname] = {
            "assigned_vertices": assigned,
            "total_weight": round(total, 4),
            "max_weight": round(maxw, 4),
        }
    return out


# ═══════════════════════════════════════════════════════════════════════════
# HUMAN RIG TEMPLATE
# ═══════════════════════════════════════════════════════════════════════════
# A deterministic, scriptable humanoid skeleton with descriptive Mixamo-style
# bone names. This is the rig MoCapAnything V2 conditions on (it embeds joint
# names with T5), so the names MUST be descriptive and stable.
#
# Bone-direction discipline (the part that historically goes wrong):
#   - Every bone's head/tail are explicit armature-local vectors (no guessing).
#   - After building, each bone's roll is set via align_roll() so its LOCAL Z
#     axis points consistently:
#       * spine / neck / head / legs  → local Z = forward (-Y)
#       * arms / shoulders            → local Z = up (+Z)
#     This makes "bend forward" a rotation about local X and "raise arm" a
#     rotation about local Z, uniformly across the rig — no splayed knees or
#     twisted forearms.
#   - No weightless leaf bones (MoCapAnything's leaf-bone cleanup assumes 3ds
#     Max Biped conventions and would mis-handle them).
#
# Coordinate convention (Blender front view, Numpad 1):
#   +X = character's right, -X = left, +Z = up, -Y = forward (faces viewer).
#   front.npy for MoCapAnything = [0, -1, 0].

# (name, head, tail, parent, roll_ref)
# roll_ref is the armature-space vector the bone's LOCAL Z should point at.
_HUMANOID_BONES = [
    # -- spine chain (vertical, +Z) --
    ("Hips",         (0.0, 0.0, 1.00), (0.0, 0.0, 1.10), None,      (0.0, -1.0, 0.0)),
    ("Spine",        (0.0, 0.0, 1.10), (0.0, 0.0, 1.20), "Hips",    (0.0, -1.0, 0.0)),
    ("Spine1",       (0.0, 0.0, 1.20), (0.0, 0.0, 1.30), "Spine",   (0.0, -1.0, 0.0)),
    ("Spine2",       (0.0, 0.0, 1.30), (0.0, 0.0, 1.40), "Spine1",  (0.0, -1.0, 0.0)),
    ("Neck",         (0.0, 0.0, 1.40), (0.0, 0.0, 1.50), "Spine2",  (0.0, -1.0, 0.0)),
    ("Head",         (0.0, 0.0, 1.50), (0.0, 0.0, 1.70), "Neck",    (0.0, -1.0, 0.0)),
    # -- left arm (character's left = -X) --
    ("LeftShoulder", (0.00, 0.0, 1.40), (-0.15, 0.0, 1.40), "Spine2", (0.0, 0.0, 1.0)),
    ("LeftArm",      (-0.15, 0.0, 1.40), (-0.50, 0.0, 1.40), "LeftShoulder", (0.0, 0.0, 1.0)),
    ("LeftForeArm",  (-0.50, 0.0, 1.40), (-0.80, 0.0, 1.40), "LeftArm",      (0.0, 0.0, 1.0)),
    ("LeftHand",     (-0.80, 0.0, 1.40), (-0.90, 0.0, 1.40), "LeftForeArm",  (0.0, 0.0, 1.0)),
    # -- right arm (character's right = +X) --
    ("RightShoulder", (0.00, 0.0, 1.40), (0.15, 0.0, 1.40), "Spine2", (0.0, 0.0, 1.0)),
    ("RightArm",      (0.15, 0.0, 1.40), (0.50, 0.0, 1.40), "RightShoulder", (0.0, 0.0, 1.0)),
    ("RightForeArm",  (0.50, 0.0, 1.40), (0.80, 0.0, 1.40), "RightArm",      (0.0, 0.0, 1.0)),
    ("RightHand",     (0.80, 0.0, 1.40), (0.90, 0.0, 1.40), "RightForeArm",  (0.0, 0.0, 1.0)),
    # -- left leg (character's left = -X) --
    ("LeftUpLeg",    (0.00, 0.0, 1.00), (-0.10, 0.0, 0.55), "Hips", (0.0, -1.0, 0.0)),
    ("LeftLeg",      (-0.10, 0.0, 0.55), (-0.10, 0.0, 0.10), "LeftUpLeg", (0.0, -1.0, 0.0)),
    ("LeftFoot",     (-0.10, 0.0, 0.10), (-0.10, -0.20, 0.10), "LeftLeg", (0.0, -1.0, 0.0)),
    # -- right leg (character's right = +X) --
    ("RightUpLeg",   (0.00, 0.0, 1.00), (0.10, 0.0, 0.55), "Hips", (0.0, -1.0, 0.0)),
    ("RightLeg",     (0.10, 0.0, 0.55), (0.10, 0.0, 0.10), "RightUpLeg", (0.0, -1.0, 0.0)),
    ("RightFoot",    (0.10, 0.0, 0.10), (0.10, -0.20, 0.10), "RightLeg", (0.0, -1.0, 0.0)),
]


def add_humanoid_rig(name='Humanoid', scale=1.0):
    """Build a full humanoid skeleton with consistent bone directions.

    Creates an armature with descriptive Mixamo-style bone names (Hips, Spine,
    LeftArm, RightUpLeg, ...) in a T-pose, then aligns every bone's roll so its
    local Z axis points consistently (forward for spine/legs, up for arms).

    Args:
        name: armature object name.
        scale: uniform scale applied to all bone positions (default 1.0 = ~1.8m
               character). Use this to match a mesh's height.

    Returns:
        {"armature": name, "bones": [ {name, head, tail, roll}, ... ]} or an
        error dict.
    """
    arm = bpy.data.objects.get(name)
    if arm is None:
        arm_name = add_armature(name)
        arm = bpy.data.objects.get(arm_name)
    if arm is None or arm.type != 'ARMATURE':
        return _err(f"Could not create armature '{name}'")

    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')

    s = float(scale)
    created = []
    for bone_name, head, tail, parent, roll_ref in _HUMANOID_BONES:
        eb = arm.data.edit_bones.new(bone_name)
        eb.head = (head[0] * s, head[1] * s, head[2] * s)
        eb.tail = (tail[0] * s, tail[1] * s, tail[2] * s)
        # Align roll BEFORE parenting. align_roll() interprets its vector in the
        # bone's own (unparented) space; once parented it would be reinterpreted
        # in parent-local space and mangle the roll. Aligning first, then
        # parenting, keeps local Z pointing at roll_ref consistently.
        try:
            eb.align_roll((roll_ref[0], roll_ref[1], roll_ref[2]))
        except Exception:
            pass
        if parent:
            p = arm.data.edit_bones.get(parent)
            if p:
                eb.parent = p
                eb.use_connect = False  # explicit positions, never auto-connect
        created.append(bone_name)

    # Read back final roll values for verification.
    result_bones = []
    for bone_name in created:
        eb = arm.data.edit_bones.get(bone_name)
        result_bones.append({
            "name": bone_name,
            "head": [round(eb.head.x, 4), round(eb.head.y, 4), round(eb.head.z, 4)],
            "tail": [round(eb.tail.x, 4), round(eb.tail.y, 4), round(eb.tail.z, 4)],
            "roll": round(eb.roll, 4),
        })

    bpy.ops.object.mode_set(mode='OBJECT')
    return {"armature": name, "bones": result_bones}


def fit_rig_to_mesh(armature, mesh):
    """Fit a humanoid rig's arm/leg bones to a mesh's actual limb extents.

    The default humanoid template has human proportions (arms reach ±0.9, legs
    at ±0.1 in template units). Uniform height-scaling does NOT fit bulky/wide
    characters (e.g. a hulk) — their arms are wider and legs further apart, so
    auto-weights assign ~zero influence and posing a bone does nothing.

    This measures the mesh's horizontal extent at the shoulder and hip heights
    and scales the arm/leg bones' X coordinates to match, then centers the
    spine in Y. It runs in EDIT mode and preserves the bone hierarchy + roll.

    Args:
        armature: the rig object name (from add_humanoid_rig).
        mesh: the mesh object name.

    Returns {"armature", "mesh", "arm_half_width", "leg_half_width",
             "arm_scale", "leg_scale"} or an error dict.
    """
    arm = bpy.data.objects.get(armature)
    msh = bpy.data.objects.get(mesh)
    if not arm or arm.type != 'ARMATURE':
        return _err(f"Armature '{armature}' not found or not an armature.")
    if not msh or msh.type != 'MESH':
        return _err(f"Mesh '{mesh}' not found or not a mesh.")

    mverts = [msh.matrix_world @ v.co for v in msh.data.vertices]
    if not mverts:
        return _err(f"Mesh '{mesh}' has no vertices.")

    cx = (min(v.x for v in mverts) + max(v.x for v in mverts)) / 2
    zmin = min(v.z for v in mverts)
    zmax = max(v.z for v in mverts)
    band = 0.15 * (zmax - zmin)

    # Shoulder and hip heights come from the rig's own (already height-scaled)
    # bones, so the measurement bands line up with where the limbs actually are.
    shoulder_z = (arm.matrix_world @ arm.data.bones['LeftShoulder'].head_local).z
    hip_z = (arm.matrix_world @ arm.data.bones['Hips'].head_local).z

    def half_width(z_center):
        xs = [abs(v.x - cx) for v in mverts if abs(v.z - z_center) <= band]
        return max(xs) if xs else None

    arm_half = half_width(shoulder_z)
    leg_half = half_width(hip_z)
    overall_half = max(abs(v.x - cx) for v in mverts)
    if arm_half is None:
        arm_half = overall_half
    if leg_half is None:
        leg_half = overall_half

    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')

    arm_bones = ['LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
                 'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand']
    leg_bones = ['LeftUpLeg', 'LeftLeg', 'LeftFoot',
                 'RightUpLeg', 'RightLeg', 'RightFoot']
    spine_bones = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head']

    hand_x = abs(arm.data.edit_bones['LeftHand'].tail.x)
    foot_x = abs(arm.data.edit_bones['LeftFoot'].tail.x)
    arm_scale = arm_half / hand_x if hand_x > 0 else 1.0
    leg_scale = leg_half / foot_x if foot_x > 0 else 1.0

    for bn in arm_bones:
        eb = arm.data.edit_bones.get(bn)
        if eb:
            eb.head.x *= arm_scale
            eb.tail.x *= arm_scale
            eb.head.y = 0.0
            eb.tail.y = 0.0
    for bn in leg_bones:
        eb = arm.data.edit_bones.get(bn)
        if eb:
            eb.head.x *= leg_scale
            eb.tail.x *= leg_scale
            eb.head.y = 0.0
            eb.tail.y = 0.0
    for bn in spine_bones:
        eb = arm.data.edit_bones.get(bn)
        if eb:
            eb.head.y = 0.0
            eb.tail.y = 0.0

    bpy.ops.object.mode_set(mode='OBJECT')
    return {
        "armature": armature,
        "mesh": mesh,
        "arm_half_width": round(arm_half, 4),
        "leg_half_width": round(leg_half, 4),
        "arm_scale": round(arm_scale, 4),
        "leg_scale": round(leg_scale, 4),
    }


def rig_and_bind(mesh, armature='Rig'):
    """Rig a humanoid mesh and bind it in ONE call.

    This is the dumb-model-proof entry point for the whole rigging pipeline. It
    does everything in the correct order and VERIFIES the result, so the caller
    cannot silently misalign or fail to bind:

      1. Measure the mesh's height (get_bounds).
      2. Build a humanoid rig scaled to that height (add_humanoid_rig).
      3. Align the rig's center to the mesh's center (align_armature_to_mesh).
      4. Bind the mesh to the rig with automatic weights (bind).
      5. VERIFY: confirm the Armature modifier exists and vertex groups were
         created, and report the result.

    Args:
        mesh: the mesh object name (e.g. an imported GLB).
        armature: name for the new rig (default 'Rig').

    Returns a report dict:
      {"mesh", "armature", "scale", "offset", "bound": bool,
       "modifier": bool, "vertex_groups": [...], "bones": N}
    or an error dict if the mesh is missing.
    """
    msh = bpy.data.objects.get(mesh)
    if not msh or msh.type != 'MESH':
        return _err(f"Mesh '{mesh}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")

    # 1. Measure the mesh height (world-space Z extent).
    mverts = [msh.matrix_world @ v.co for v in msh.data.vertices]
    if not mverts:
        return _err(f"Mesh '{mesh}' has no vertices.")
    zs = [v.z for v in mverts]
    mesh_height = max(zs) - min(zs)

    # 2. Build the rig scaled to the mesh height. The default rig is ~1.8m tall
    #    (Hips at z=1.0, Head at z=1.7), so scale = mesh_height / 1.8.
    scale = mesh_height / 1.8 if mesh_height > 0 else 1.0
    rig_result = add_humanoid_rig(name=armature, scale=scale)
    if isinstance(rig_result, dict) and "error" in rig_result:
        return rig_result

    # 3. Fit the arm/leg bones to the mesh's actual limb extents FIRST (so a
    #    bulky character's arms reach its hands and legs sit at its real
    #    stance). This runs before alignment so the alignment step centers the
    #    FITTED rig, not the pre-fit template.
    fit_result = fit_rig_to_mesh(armature, mesh)

    # 3b. Align the rig's center to the mesh's center (after fit).
    from .io import align_armature_to_mesh
    align_result = align_armature_to_mesh(armature, mesh)
    offset = align_result.get("offset") if isinstance(align_result, dict) else None

    # 4. Bind the mesh to the rig.
    bound = bind(mesh, armature)

    # 5. Verify: Armature modifier present + vertex groups created.
    arm = bpy.data.objects.get(armature)
    modifier_ok = False
    if msh and arm:
        for mod in msh.modifiers:
            if mod.type == 'ARMATURE' and mod.object == arm:
                modifier_ok = True
                break
    vgroups = [vg.name for vg in msh.vertex_groups] if msh else []
    bone_count = len(arm.data.bones) if arm else 0

    return {
        "mesh": mesh,
        "armature": armature,
        "scale": round(scale, 4),
        "offset": offset,
        "fit": fit_result if isinstance(fit_result, dict) else None,
        "bound": bool(bound),
        "modifier": modifier_ok,
        "vertex_groups": vgroups,
        "bones": bone_count,
        "ok": bool(bound and modifier_ok and len(vgroups) > 0),
    }


# ═══════════════════════════════════════════════════════════════════════════
# IMPORT / EXPORT
# ═══════════════════════════════════════════════════════════════════════════

