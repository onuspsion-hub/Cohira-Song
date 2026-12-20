"""physics — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def add_cloth(name, quality=5, mass=0.3):
    """Add a cloth simulation to a mesh object. Returns the modifier name.

    quality: simulation steps per frame (higher = better, slower)
    mass: mass of each cloth vertex
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = obj.modifiers.new("Cloth", 'CLOTH')
    mod.settings.quality = int(quality)
    mod.settings.mass = float(mass)
    return mod.name



def set_cloth_settings(name, **kwargs):
    """Set properties on an object's cloth simulation.

    Common kwargs: quality, mass, air_damping, bending_stiffness,
                   tension_stiffness, compression_stiffness, shear_stiffness,
                   gravity (vector), vertex_group_mass (pinning group name)
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = None
    for m in obj.modifiers:
        if m.type == 'CLOTH':
            mod = m
            break
    if not mod:
        return _err(f"Object '{name}' has no cloth modifier. Use add_cloth first.")
    for key, value in kwargs.items():
        if hasattr(mod.settings, key):
            setattr(mod.settings, key, value)
    return {"name": name, "updated": list(kwargs.keys())}



def get_cloth_settings(name):
    """Return a summary of an object's cloth simulation settings."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    for m in obj.modifiers:
        if m.type == 'CLOTH':
            s = m.settings
            return {
                "quality": s.quality,
                "mass": s.mass,
                "air_damping": s.air_damping,
                "bending_stiffness": s.bending_stiffness,
                "tension_stiffness": s.tension_stiffness,
                "compression_stiffness": s.compression_stiffness,
                "shear_stiffness": s.shear_stiffness,
                "gravity": list(s.gravity),
                "vertex_group_mass": s.vertex_group_mass,
            }
    return _err(f"Object '{name}' has no cloth modifier.")



def remove_cloth(name):
    """Remove the cloth modifier from an object. Returns True."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    for m in obj.modifiers:
        if m.type == 'CLOTH':
            obj.modifiers.remove(m)
            return True
    return _err(f"Object '{name}' has no cloth modifier.")



def add_soft_body(name, mass=1.0):
    """Add a soft body simulation to a mesh object. Returns the modifier name.

    mass: mass of each soft body vertex
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = obj.modifiers.new("SoftBody", 'SOFT_BODY')
    mod.settings.mass = float(mass)
    return mod.name



def set_soft_body_settings(name, **kwargs):
    """Set properties on an object's soft body simulation.

    Common kwargs: mass, goal_spring, goal_friction, goal_max, goal_min,
                   stiffness, damping, aerodynamics, bending, shear, friction,
                   edge, pull, push, vertex_group_goal, vertex_group_spring
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = None
    for m in obj.modifiers:
        if m.type == 'SOFT_BODY':
            mod = m
            break
    if not mod:
        return _err(f"Object '{name}' has no soft body modifier. Use add_soft_body first.")
    for key, value in kwargs.items():
        if hasattr(mod.settings, key):
            setattr(mod.settings, key, value)
    return {"name": name, "updated": list(kwargs.keys())}



def get_soft_body_settings(name):
    """Return a summary of an object's soft body simulation settings."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    for m in obj.modifiers:
        if m.type == 'SOFT_BODY':
            s = m.settings
            return {
                "mass": s.mass,
                "goal_spring": s.goal_spring,
                "goal_friction": s.goal_friction,
                "goal_max": s.goal_max,
                "goal_min": s.goal_min,
                "stiffness": s.stiffness,
                "damping": s.damping,
                "aerodynamics": s.aerodynamics,
                "bending": s.bending,
                "shear": s.shear,
                "friction": s.friction,
                "edge": s.edge,
                "pull": s.pull,
                "push": s.push,
                "vertex_group_goal": s.vertex_group_goal,
                "vertex_group_spring": s.vertex_group_spring,
            }
    return _err(f"Object '{name}' has no soft body modifier.")



def remove_soft_body(name):
    """Remove the soft body modifier from an object. Returns True."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    for m in obj.modifiers:
        if m.type == 'SOFT_BODY':
            obj.modifiers.remove(m)
            return True
    return _err(f"Object '{name}' has no soft body modifier.")



def add_fluid_domain(name, domain_type='GAS', resolution=32):
    """Add a fluid domain to a mesh object. Returns the modifier name.

    domain_type: 'GAS' (smoke/fire) or 'LIQUID'
    resolution: grid resolution along the longest domain side (6..10000)
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = obj.modifiers.new("Fluid", 'FLUID')
    mod.fluid_type = 'DOMAIN'
    mod.domain_settings.domain_type = domain_type
    mod.domain_settings.resolution_max = int(resolution)
    return mod.name



def add_fluid_flow(name, flow_type='SMOKE', flow_behavior='INFLOW'):
    """Add a fluid flow (emitter) to a mesh object. Returns the modifier name.

    flow_type: 'SMOKE', 'FIRE', 'BOTH', or 'LIQUID'
    flow_behavior: 'INFLOW', 'OUTFLOW', or 'GEOMETRY'
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = obj.modifiers.new("Fluid", 'FLUID')
    mod.fluid_type = 'FLOW'
    mod.flow_settings.flow_type = flow_type
    mod.flow_settings.flow_behavior = flow_behavior
    return mod.name



def add_fluid_effector(name, effector_type='COLLISION'):
    """Add a fluid effector (collision/guide) to a mesh object. Returns the modifier name.

    effector_type: 'COLLISION' or 'GUIDE'
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = obj.modifiers.new("Fluid", 'FLUID')
    mod.fluid_type = 'EFFECTOR'
    mod.effector_settings.effector_type = effector_type
    return mod.name



def set_fluid_domain_settings(name, **kwargs):
    """Set properties on an object's fluid domain.

    Common kwargs: domain_type ('GAS'/'LIQUID'), resolution_max, gravity (vector),
                   cache_frame_start, cache_frame_end, use_adaptive_domain,
                   use_mesh, use_noise, vorticity, surface_tension, viscosity_value
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = _get_fluid_mod(obj)
    if not mod or mod.fluid_type != 'DOMAIN':
        return _err(f"Object '{name}' has no fluid domain. Use add_fluid_domain first.")
    for key, value in kwargs.items():
        if hasattr(mod.domain_settings, key):
            setattr(mod.domain_settings, key, value)
    return {"name": name, "updated": list(kwargs.keys())}



def set_fluid_flow_settings(name, **kwargs):
    """Set properties on an object's fluid flow (emitter).

    Common kwargs: flow_type ('SMOKE'/'FIRE'/'BOTH'/'LIQUID'), flow_behavior
                   ('INFLOW'/'OUTFLOW'/'GEOMETRY'), density, temperature,
                   fuel_amount, velocity_normal, velocity_coord (vector),
                   use_initial_velocity, surface_distance, subframes
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = _get_fluid_mod(obj)
    if not mod or mod.fluid_type != 'FLOW':
        return _err(f"Object '{name}' has no fluid flow. Use add_fluid_flow first.")
    for key, value in kwargs.items():
        if hasattr(mod.flow_settings, key):
            setattr(mod.flow_settings, key, value)
    return {"name": name, "updated": list(kwargs.keys())}



def set_fluid_effector_settings(name, **kwargs):
    """Set properties on an object's fluid effector.

    Common kwargs: effector_type ('COLLISION'/'GUIDE'), surface_distance,
                   use_effector, use_plane_init, velocity_factor, subframes
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = _get_fluid_mod(obj)
    if not mod or mod.fluid_type != 'EFFECTOR':
        return _err(f"Object '{name}' has no fluid effector. Use add_fluid_effector first.")
    for key, value in kwargs.items():
        if hasattr(mod.effector_settings, key):
            setattr(mod.effector_settings, key, value)
    return {"name": name, "updated": list(kwargs.keys())}



def get_fluid_settings(name):
    """Return a summary of an object's fluid modifier settings."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = _get_fluid_mod(obj)
    if not mod:
        return _err(f"Object '{name}' has no fluid modifier.")
    if mod.fluid_type == 'DOMAIN':
        s = mod.domain_settings
        return {
            "fluid_type": "DOMAIN",
            "domain_type": s.domain_type,
            "resolution_max": s.resolution_max,
            "gravity": list(s.gravity),
            "cache_frame_start": s.cache_frame_start,
            "cache_frame_end": s.cache_frame_end,
            "use_adaptive_domain": s.use_adaptive_domain,
            "use_mesh": s.use_mesh,
            "use_noise": s.use_noise,
            "vorticity": s.vorticity,
            "surface_tension": s.surface_tension,
            "viscosity_value": s.viscosity_value,
        }
    if mod.fluid_type == 'FLOW':
        s = mod.flow_settings
        return {
            "fluid_type": "FLOW",
            "flow_type": s.flow_type,
            "flow_behavior": s.flow_behavior,
            "density": s.density,
            "temperature": s.temperature,
            "fuel_amount": s.fuel_amount,
            "velocity_normal": s.velocity_normal,
            "use_initial_velocity": s.use_initial_velocity,
            "surface_distance": s.surface_distance,
        }
    if mod.fluid_type == 'EFFECTOR':
        s = mod.effector_settings
        return {
            "fluid_type": "EFFECTOR",
            "effector_type": s.effector_type,
            "surface_distance": s.surface_distance,
            "use_effector": s.use_effector,
            "use_plane_init": s.use_plane_init,
            "velocity_factor": s.velocity_factor,
        }
    return {"fluid_type": mod.fluid_type}



def remove_fluid(name):
    """Remove the fluid modifier from an object. Returns True."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = _get_fluid_mod(obj)
    if not mod:
        return _err(f"Object '{name}' has no fluid modifier.")
    obj.modifiers.remove(mod)
    return True



def bake_fluid(name):
    """Bake the fluid simulation for a domain object. Returns True on success.

    Requires the object to have a FLUID modifier of type DOMAIN. Baking can take
    a long time for high resolutions.
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    mod = _get_fluid_mod(obj)
    if not mod or mod.fluid_type != 'DOMAIN':
        return _err(f"Object '{name}' has no fluid domain. Use add_fluid_domain first.")
    try:
        bpy.ops.fluid.bake_all()
        return True
    except Exception as e:
        return _err(f"Fluid bake failed: {e}")



def rigidbody_world_add():
    """Add a Rigid Body simulation world to the current scene."""
    bpy.ops.rigidbody.world_add()
    return True



def rigidbody_world_remove():
    """Remove the Rigid Body simulation world."""
    bpy.ops.rigidbody.world_remove()
    return True



def rigidbody_add(obj_name, rb_type='ACTIVE'):
    """Add rigid body physics to an object. rb_type: 'ACTIVE' or 'PASSIVE'."""
    obj = bpy.data.objects.get(obj_name)
    if obj:
        bpy.context.view_layer.objects.active = obj
        bpy.ops.rigidbody.object_add(type=rb_type)
        return True
    return False



def rigidbody_remove(obj_name):
    """Remove rigid body physics from an object."""
    obj = bpy.data.objects.get(obj_name)
    if obj:
        bpy.context.view_layer.objects.active = obj
        bpy.ops.rigidbody.object_remove()
        return True
    return False



def rigidbody_get(obj_name):
    """Get rigid body settings for an object."""
    obj = bpy.data.objects.get(obj_name)
    if obj and obj.rigid_body:
        rb = obj.rigid_body
        return {
            "type": rb.type,
            "mass": rb.mass,
            "friction": rb.friction,
            "restitution": rb.restitution,
            "collision_shape": rb.collision_shape,
            "use_margin": rb.use_margin,
            "collision_margin": rb.collision_margin,
            "linear_damping": rb.linear_damping,
            "angular_damping": rb.angular_damping,
            "enabled": rb.enabled,
            "kinematic": rb.kinematic,
        }
    return None



def rigidbody_set(obj_name, **kwargs):
    """Set rigid body properties."""
    obj = bpy.data.objects.get(obj_name)
    if obj and obj.rigid_body:
        rb = obj.rigid_body
        for key, value in kwargs.items():
            if hasattr(rb, key):
                setattr(rb, key, value)
        return True
    return False



def rigidbody_bake_to_keyframes(frame_start=1, frame_end=250, step=1):
    """Bake rigid body simulation to keyframes (makes animation permanent)."""
    bpy.ops.rigidbody.bake_to_keyframes(frame_start=frame_start, frame_end=frame_end, step=step)
    return True


# ═══════════════════════════════════════════════════════════════════════════
# PHYSICS — CACHE (Baking)
# ═══════════════════════════════════════════════════════════════════════════


def physics_bake():
    """Bake physics simulation for the active object."""
    bpy.ops.ptcache.bake(bake=True)
    return True



def physics_free_bake():
    """Delete baked physics cache for the active object."""
    bpy.ops.ptcache.free_bake()
    return True


# ═══════════════════════════════════════════════════════════════════════════
# CURVES — PRIMITIVES
# ═══════════════════════════════════════════════════════════════════════════

