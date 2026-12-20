"""animation — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def create_action(name):
    """Create a new Action data-block. Returns the action name."""
    action = bpy.data.actions.new(name)
    return action.name



def assign_action(name, action):
    """Assign an Action to an object. Returns the action name.

    Note: Blender 5.x uses Action Slots; assigning via animation_data.action
    auto-creates the slot. This is the simplest correct path.
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    act = bpy.data.actions.get(action)
    if not act:
        return _err(f"Action '{action}' not found. Existing actions: {[a.name for a in bpy.data.actions]}")
    if not obj.animation_data:
        obj.animation_data_create()
    obj.animation_data.action = act
    return act.name



def get_action(name):
    """Get the Action currently assigned to an object, or None."""
    obj = bpy.data.objects.get(name)
    if not obj or not obj.animation_data or not obj.animation_data.action:
        return None
    return obj.animation_data.action.name



def push_to_nla(name):
    """Push the object's active Action down onto the NLA stack as a strip.

    Requires the object to be the active object. Returns True.
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if not obj.animation_data or not obj.animation_data.action:
        return _err(f"Object '{name}' has no active Action to push down. Use assign_action first.")
    bpy.context.view_layer.objects.active = obj
    bpy.ops.nla.action_pushdown()
    return True



def get_nla_tracks(name):
    """List NLA tracks on an object with their strip counts."""
    obj = bpy.data.objects.get(name)
    if not obj or not obj.animation_data:
        return []
    return [
        {"name": t.name, "mute": t.mute, "strips": len(t.strips)}
        for t in obj.animation_data.nla_tracks
    ]



def set_nla_strip(name, track_name, action, start=1, repeat=1, blend_type='REPLACE', influence=1.0):
    """Add an Action as an NLA strip on a (new or existing) track.

    track_name: NLA track name (created if it doesn't exist).
    action: Action data-block name to place on the strip.
    start: frame where the strip begins.
    repeat: number of times to loop the action.
    blend_type: 'REPLACE', 'COMBINE', 'ADD', 'SUBTRACT', 'MULTIPLY'.
    influence: 0.0-1.0 blend weight.
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    act = bpy.data.actions.get(action)
    if not act:
        return _err(f"Action '{action}' not found. Existing actions: {[a.name for a in bpy.data.actions]}")
    if not obj.animation_data:
        obj.animation_data_create()
    track = obj.animation_data.nla_tracks.get(track_name)
    if not track:
        track = obj.animation_data.nla_tracks.new()
        track.name = track_name
    strip = track.strips.new(action, start=start, action=act)
    strip.repeat = repeat
    strip.blend_type = blend_type
    strip.influence = influence
    return {"track": track_name, "strip": strip.name, "action": action, "start": start}



def calculate_motion_path(name, start=None, end=None):
    """Calculate a motion path for an object. Returns True.

    start/end: optional frame range (defaults to scene frame range).
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    if start is not None:
        bpy.context.scene.frame_start = int(start)
    if end is not None:
        bpy.context.scene.frame_end = int(end)
    bpy.ops.object.paths_calculate(display_type='RANGE', range='SCENE')
    return True



def clear_motion_path(name):
    """Clear an object's motion path. Returns True."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    bpy.context.view_layer.objects.active = obj
    obj.select_set(True)
    bpy.ops.object.paths_clear(only_selected=True)
    return True


# ═══════════════════════════════════════════════════════════════════════════
# PARTICLES
# ═══════════════════════════════════════════════════════════════════════════


def set_frame(frame):
    bpy.context.scene.frame_set(frame)
    return frame



def play_animation():
    bpy.ops.screen.animation_play()
    return True



def stop_animation():
    bpy.ops.screen.animation_cancel()
    return True



def get_frame():
    return bpy.context.scene.frame_current



def get_frame_count():
    return bpy.context.scene.frame_end - bpy.context.scene.frame_start



def set_timeline(start=1, end=250):
    """Set the animation timeline range. Returns True."""
    bpy.context.scene.frame_start = start
    bpy.context.scene.frame_end = end
    return True



def set_interpolation(name, mode='BEZIER', easing=None):
    """Set keyframe interpolation (and optional easing) for an object's curves.

    mode: 'CONSTANT', 'LINEAR', 'BEZIER'
    easing: optional easing mode for BEZIER keys — 'AUTO', 'EASE_IN',
            'EASE_OUT', 'EASE_IN_OUT'
    """
    obj = bpy.data.objects.get(name)
    if not obj or not obj.animation_data or not obj.animation_data.action:
        return False
    for fcurve in obj.animation_data.action.fcurves:
        for keyframe in fcurve.keyframe_points:
            keyframe.interpolation = mode
            if easing is not None:
                keyframe.easing = easing
    return True



def set_fcurve_modifier(name, modifier_type='CYCLES', data_path=None, index=-1, **kwargs):
    """Add an F-Curve modifier (e.g. CYCLES to loop, NOISE to jitter).

    modifier_type: 'CYCLES', 'NOISE', 'LIMITS', 'STEPPED', 'ENVELOPE', etc.
    data_path: optional RNA path to target (e.g. 'location'); if omitted,
               applies to all curves on the object's action.
    index: array index to target (-1 = all components).
    kwargs: modifier properties, e.g. mode_before='REPEAT', mode_after='REPEAT'
            for CYCLES, or strength=0.3, scale=5.0 for NOISE.
    """
    obj = bpy.data.objects.get(name)
    if not obj or not obj.animation_data or not obj.animation_data.action:
        return False
    action = obj.animation_data.action
    curves = action.fcurves
    if data_path is not None:
        curves = [fc for fc in action.fcurves if fc.data_path == data_path and (index < 0 or fc.array_index == index)]
    for fc in curves:
        mod = fc.modifiers.new(type=modifier_type)
        for key, value in kwargs.items():
            if hasattr(mod, key):
                setattr(mod, key, value)
    return True



def keyframe_bone(armature, bone, data_path='rotation_euler', frame=None):
    """Insert a keyframe for a pose bone. Returns the bone name.

    data_path: 'location', 'rotation_euler', 'scale'
    frame: optional frame number (uses current frame if omitted)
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
    if frame is not None:
        pb.keyframe_insert(data_path=data_path, frame=frame)
    else:
        pb.keyframe_insert(data_path=data_path)
    bpy.ops.object.mode_set(mode='OBJECT')
    return bone


# ═══════════════════════════════════════════════════════════════════════════
# RIGGING
# ═══════════════════════════════════════════════════════════════════════════

