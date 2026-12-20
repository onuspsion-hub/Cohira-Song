"""particles — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def add_particle_system(name, type='EMITTER', count=1000, frame_start=1, frame_end=200, lifetime=50.0):
    """Add a particle system to a mesh object. Returns the system name.

    type: 'EMITTER' (sparks/rain) or 'HAIR' (fur/grass)
    count: number of particles
    frame_start/frame_end: emission range
    lifetime: particle lifespan in frames
    """
    obj = bpy.data.objects.get(name)
    if not obj or obj.type != 'MESH':
        return _err(f"Object '{name}' not found or not a mesh. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    settings = bpy.data.particles.new(name + "_particles")
    settings.type = type
    settings.count = int(count)
    settings.frame_start = float(frame_start)
    settings.frame_end = float(frame_end)
    settings.lifetime = float(lifetime)
    mod = obj.modifiers.new(name + "_particles", 'PARTICLE_SYSTEM')
    mod.particle_system.settings = settings
    return mod.particle_system.name



def set_particle_settings(name, **kwargs):
    """Set properties on an object's particle system settings.

    Common kwargs: count, frame_start, frame_end, lifetime, hair_length,
                   particle_size, normal_factor, emit_from ('VERT'/'FACE'/'VOLUME'),
                   render_type ('HALO'/'OBJECT'/'COLLECTION'/'PATH'), physics_type
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if not obj.particle_systems:
        return _err(f"Object '{name}' has no particle system. Use add_particle_system first.")
    settings = obj.particle_systems.active.settings
    for key, value in kwargs.items():
        if hasattr(settings, key):
            setattr(settings, key, value)
    return {"name": name, "updated": list(kwargs.keys())}



def get_particle_systems(name):
    """List particle systems on an object with their settings summary."""
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    result = []
    for ps in obj.particle_systems:
        s = ps.settings
        result.append({
            "name": ps.name,
            "type": s.type,
            "count": s.count,
            "frame_start": s.frame_start,
            "frame_end": s.frame_end,
            "lifetime": s.lifetime,
        })
    return result



def remove_particle_system(name, system_name=None):
    """Remove a particle system from an object. Returns True.

    system_name: optional; if omitted, removes the active particle system.
    """
    obj = bpy.data.objects.get(name)
    if not obj:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    if not obj.particle_systems:
        return _err(f"Object '{name}' has no particle system.")
    if system_name is not None:
        for i, ps in enumerate(obj.particle_systems):
            if ps.name == system_name:
                obj.modifiers.remove(obj.modifiers[ps.name])
                return True
        return _err(f"Particle system '{system_name}' not found on '{name}'.")
    # Remove active
    active = obj.particle_systems.active
    if active:
        obj.modifiers.remove(obj.modifiers[active.name])
        return True
    return False


# ═══════════════════════════════════════════════════════════════════════════
# CLOTH SIMULATION
# ═══════════════════════════════════════════════════════════════════════════

