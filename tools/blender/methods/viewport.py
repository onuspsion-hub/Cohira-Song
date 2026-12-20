"""viewport — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def set_viewport_shading(mode='SOLID'):
    """Set the 3D viewport shading mode. Returns the mode.

    mode: 'SOLID', 'MATERIAL', 'RENDERED', 'WIREFRAME'
    """
    valid = {'SOLID', 'MATERIAL', 'RENDERED', 'WIREFRAME'}
    mode = (mode or 'SOLID').upper()
    if mode not in valid:
        return _err(f"Unknown shading mode '{mode}'. Valid: {', '.join(sorted(valid))}")
    shading = _get_view3d_shading()
    if shading is None:
        return _err("No 3D viewport found")
    shading.type = mode
    return mode



def set_viewport_lighting(light='STUDIO', use_scene_lights=False, use_scene_world=False):
    """Configure viewport lighting. Returns a summary dict.

    light: 'STUDIO', 'MATCAP', 'FLAT'
    use_scene_lights: use scene lights in the viewport
    use_scene_world: use scene world for lighting
    """
    shading = _get_view3d_shading()
    if shading is None:
        return _err("No 3D viewport found")
    if light is not None:
        shading.light = light
    if use_scene_lights is not None:
        shading.use_scene_lights = bool(use_scene_lights)
    if use_scene_world is not None:
        shading.use_scene_world = bool(use_scene_world)
    return {
        "light": shading.light,
        "use_scene_lights": shading.use_scene_lights,
        "use_scene_world": shading.use_scene_world,
    }



def set_viewport_shadows(enabled=True, intensity=0.5):
    """Toggle viewport shadows and set intensity. Returns a summary dict."""
    shading = _get_view3d_shading()
    if shading is None:
        return _err("No 3D viewport found")
    shading.show_shadows = bool(enabled)
    if intensity is not None:
        shading.shadow_intensity = float(intensity)
    return {"show_shadows": shading.show_shadows, "shadow_intensity": shading.shadow_intensity}


# ═══════════════════════════════════════════════════════════════════════════
# EDITING AIDS (proportional editing, snap, custom properties)
# ═══════════════════════════════════════════════════════════════════════════


def set_proportional_editing(enabled=True, falloff='SMOOTH', size=1.0):
    """Configure proportional editing. Returns a summary dict.

    falloff: 'SMOOTH', 'SPHERE', 'ROOT', 'INVERSE_SQUARE', 'SHARP', 'LINEAR', 'CONSTANT', 'RANDOM'
    size: radius of influence
    """
    ts = bpy.context.scene.tool_settings
    ts.use_proportional_edit_objects = bool(enabled)
    ts.use_proportional_edit = bool(enabled)
    if falloff is not None:
        ts.proportional_edit_falloff = falloff
    if size is not None:
        ts.proportional_size = float(size)
    return {
        "enabled": ts.use_proportional_edit_objects,
        "falloff": ts.proportional_edit_falloff,
        "size": ts.proportional_size,
    }



def set_snap(enabled=True, element='VERTEX', target='CLOSEST'):
    """Configure snapping. Returns a summary dict.

    element: 'VERTEX', 'EDGE', 'FACE', 'VOLUME', 'EDGE_MIDPOINT', 'EDGE_PERPENDICULAR', 'INCREMENT', 'GRID'
    target: 'CLOSEST', 'CENTER', 'MEDIAN', 'ACTIVE'
    """
    ts = bpy.context.scene.tool_settings
    ts.use_snap = bool(enabled)
    if element is not None:
        ts.snap_elements = {element}
    if target is not None:
        ts.snap_target = target
    return {
        "use_snap": ts.use_snap,
        "snap_elements": list(ts.snap_elements),
        "snap_target": ts.snap_target,
    }


