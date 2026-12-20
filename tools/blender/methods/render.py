"""render — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def set_active_camera(name):
    """Set the scene's active camera. Returns the camera name.

    scene.camera can be None (e.g. after importing a .blend), which makes
    camera view and rendering show nothing. Call this to set it explicitly.
    """
    cam = bpy.data.objects.get(name)
    if not cam or cam.type != 'CAMERA':
        return _err(f"Camera '{name}' not found or not a camera. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    bpy.context.scene.camera = cam
    return cam.name


# ═══════════════════════════════════════════════════════════════════════════
# RENDER SETTINGS
# ═══════════════════════════════════════════════════════════════════════════


def set_render_engine(engine='CYCLES'):
    """Set the render engine. Returns the engine name.

    engine: 'CYCLES', 'BLENDER_EEVEE' (EEVEE Next), 'BLENDER_WORKBENCH'
    """
    valid = {'CYCLES', 'BLENDER_EEVEE', 'BLENDER_WORKBENCH'}
    engine = (engine or 'CYCLES').upper()
    if engine not in valid:
        return _err(f"Unknown render engine '{engine}'. Valid: {', '.join(sorted(valid))}")
    bpy.context.scene.render.engine = engine
    return engine



def set_render_samples(samples=128):
    """Set render samples (Cycles only). Returns the sample count."""
    scene = bpy.context.scene
    if scene.render.engine != 'CYCLES':
        return _err("Samples only apply to CYCLES engine. Call set_render_engine('CYCLES') first.")
    scene.cycles.samples = int(samples)
    return scene.cycles.samples



def set_render_output(path=None, format='PNG', color_mode=None, color_depth=None, quality=None, compression=None):
    """Configure render output settings. Returns a summary dict.

    path: output filepath (e.g. '/tmp/render.png')
    format: 'PNG', 'JPEG', 'OPEN_EXR', 'TIFF', 'BMP', 'TARGA', 'WEBP', 'FFMPEG' (video)
    color_mode: 'BW', 'RGB', 'RGBA'
    color_depth: '8', '16', '32'
    quality: 0-100 (lossy formats)
    compression: 0-100 (PNG)
    """
    scene = bpy.context.scene
    if path is not None:
        scene.render.filepath = path
    if format is not None:
        scene.render.image_settings.file_format = format.upper()
    if color_mode is not None:
        scene.render.image_settings.color_mode = color_mode.upper()
    if color_depth is not None:
        scene.render.image_settings.color_depth = str(color_depth)
    if quality is not None:
        scene.render.image_settings.quality = int(quality)
    if compression is not None:
        scene.render.image_settings.compression = int(compression)
    return {
        "filepath": scene.render.filepath,
        "format": scene.render.image_settings.file_format,
        "color_mode": scene.render.image_settings.color_mode,
        "color_depth": scene.render.image_settings.color_depth,
    }



def set_render_resolution(x=1920, y=1080, percentage=100):
    """Set render resolution and scale percentage. Returns the resolution."""
    scene = bpy.context.scene
    scene.render.resolution_x = int(x)
    scene.render.resolution_y = int(y)
    scene.render.resolution_percentage = int(percentage)
    return {"x": scene.render.resolution_x, "y": scene.render.resolution_y, "percentage": scene.render.resolution_percentage}



def set_render_fps(fps=24):
    """Set the render framerate. Returns the fps."""
    bpy.context.scene.render.fps = int(fps)
    return bpy.context.scene.render.fps



def set_render_transparent(enabled=True):
    """Toggle transparent film (for compositing over another background)."""
    bpy.context.scene.render.film_transparent = bool(enabled)
    return bpy.context.scene.render.film_transparent



def set_motion_blur(enabled=True, shutter=0.5):
    """Toggle motion blur and set shutter time (in frames)."""
    scene = bpy.context.scene
    scene.render.use_motion_blur = bool(enabled)
    scene.render.motion_blur_shutter = float(shutter)
    return {"enabled": scene.render.use_motion_blur, "shutter": scene.render.motion_blur_shutter}



def get_render_settings():
    """Return a summary of the current render settings."""
    scene = bpy.context.scene
    return {
        "engine": scene.render.engine,
        "resolution": [scene.render.resolution_x, scene.render.resolution_y],
        "percentage": scene.render.resolution_percentage,
        "fps": scene.render.fps,
        "filepath": scene.render.filepath,
        "format": scene.render.image_settings.file_format,
        "color_mode": scene.render.image_settings.color_mode,
        "color_depth": scene.render.image_settings.color_depth,
        "film_transparent": scene.render.film_transparent,
        "use_motion_blur": scene.render.use_motion_blur,
        "frame_start": scene.frame_start,
        "frame_end": scene.frame_end,
    }


# ═══════════════════════════════════════════════════════════════════════════
# LIGHTING / SHADING QUALITY (EEVEE Next)
# ═══════════════════════════════════════════════════════════════════════════


def set_shadows(enabled=True, resolution_scale=1.0, ray_count=1):
    """Configure EEVEE shadow settings. Returns a summary dict.

    enabled: toggle shadow casting
    resolution_scale: 0.0-1.0 shadow map resolution
    ray_count: 1-4 shadow rays per light
    """
    eevee = bpy.context.scene.eevee
    eevee.use_shadows = bool(enabled)
    if resolution_scale is not None:
        eevee.shadow_resolution_scale = float(resolution_scale)
    if ray_count is not None:
        eevee.shadow_ray_count = int(ray_count)
    return {
        "use_shadows": eevee.use_shadows,
        "shadow_resolution_scale": eevee.shadow_resolution_scale,
        "shadow_ray_count": eevee.shadow_ray_count,
    }



def set_ambient_occlusion(enabled=True, method='AMBIENT_OCCLUSION_ONLY', distance=0.0, quality=0.25):
    """Configure EEVEE ambient occlusion / global illumination.

    enabled: toggle fast GI
    method: 'AMBIENT_OCCLUSION_ONLY' or 'GLOBAL_ILLUMINATION'
    distance: max distance for GI contribution (0 = infinite)
    quality: 0.0-1.0 GI precision
    """
    eevee = bpy.context.scene.eevee
    eevee.use_fast_gi = bool(enabled)
    if method is not None:
        eevee.fast_gi_method = method
    if distance is not None:
        eevee.fast_gi_distance = float(distance)
    if quality is not None:
        eevee.fast_gi_quality = float(quality)
    return {
        "use_fast_gi": eevee.use_fast_gi,
        "fast_gi_method": eevee.fast_gi_method,
        "fast_gi_distance": eevee.fast_gi_distance,
        "fast_gi_quality": eevee.fast_gi_quality,
    }



def set_raytracing(enabled=True, method='SCREEN'):
    """Toggle EEVEE ray-tracing. Returns the state.

    method: 'SCREEN' (screen-space) or 'PROBE' (light probes)
    """
    eevee = bpy.context.scene.eevee
    eevee.use_raytracing = bool(enabled)
    if method is not None:
        eevee.ray_tracing_method = method
    return {"use_raytracing": eevee.use_raytracing, "ray_tracing_method": eevee.ray_tracing_method}



def set_eevee_samples(render_samples=64, viewport_samples=16):
    """Set EEVEE TAA sample counts. Returns the values."""
    eevee = bpy.context.scene.eevee
    if render_samples is not None:
        eevee.taa_render_samples = int(render_samples)
    if viewport_samples is not None:
        eevee.taa_samples = int(viewport_samples)
    return {"taa_render_samples": eevee.taa_render_samples, "taa_samples": eevee.taa_samples}


def set_render_denoise(enabled=True, denoiser='OPENIMAGEDENOISE', device='GPU'):
    """Configure Cycles denoising and compute device. Returns a summary dict.

    enabled: toggle denoising (128-256 samples + denoising often matches 1000+ without)
    denoiser: 'OPENIMAGEDENOISE', 'OPTIX', 'OIDN' (name varies by Blender version)
    device: 'CPU', 'GPU', 'CUDA', 'OPTIX', 'HIP', 'METAL'
    """
    scene = bpy.context.scene
    if scene.render.engine != 'CYCLES':
        return _err("Denoising only applies to CYCLES engine. Call set_render_engine('CYCLES') first.")
    cycles = scene.cycles
    cycles.use_denoising = bool(enabled)
    if denoiser is not None:
        try:
            cycles.denoiser = denoiser
        except TypeError:
            pass  # denoiser enum name varies by Blender version
    # GPU device selection
    prefs = bpy.context.preferences.addons.get('cycles')
    if prefs and prefs.preferences:
        cprefs = prefs.preferences
        try:
            cprefs.compute_device_type = device
            cprefs.get_devices()
            for d in cprefs.devices:
                d.use = (d.type == 'CPU') if device == 'CPU' else (d.type != 'CPU')
        except Exception:
            pass
    return {
        "use_denoising": cycles.use_denoising,
        "denoiser": getattr(cycles, 'denoiser', None),
        "device": device,
    }


def aim_camera(name, target, track_axis='TRACK_NEGATIVE_Z', up_axis='UP_Y'):
    """Aim a camera at a target object via a Track-To constraint. Returns the camera name.

    name: camera object name
    target: object name to aim at
    track_axis: 'TRACK_NEGATIVE_Z' (default, camera looks down -Z) or 'TRACK_Z'
    up_axis: 'UP_Y' (default) or 'UP_Z'
    """
    cam = bpy.data.objects.get(name)
    if not cam or cam.type != 'CAMERA':
        return _err(f"Camera '{name}' not found or not a camera. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    tgt = bpy.data.objects.get(target)
    if not tgt:
        return _err(f"Target '{target}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    for c in list(cam.constraints):
        if c.type == 'TRACK_TO':
            cam.constraints.remove(c)
    track = cam.constraints.new(type='TRACK_TO')
    track.target = tgt
    track.track_axis = track_axis
    track.up_axis = up_axis
    return cam.name


def render_animation(path=None, start=None, end=None, format='PNG'):
    """Render an animation as an image sequence (or video). Returns a summary dict.

    path: output filepath prefix (e.g. '/tmp/anim/frame_') or video path
    start/end: frame range (defaults to scene frame_start/frame_end)
    format: 'PNG' (image sequence) or 'FFMPEG' (video)

    Prefer image sequences over direct video — if a render crashes mid-way,
    completed frames are kept.
    """
    scene = bpy.context.scene
    if path is not None:
        scene.render.filepath = path
    if start is not None:
        scene.frame_start = int(start)
    if end is not None:
        scene.frame_end = int(end)
    if format is not None:
        scene.render.image_settings.file_format = format.upper()
    bpy.ops.render.render(animation=True)
    return {
        "filepath": scene.render.filepath,
        "format": scene.render.image_settings.file_format,
        "frame_start": scene.frame_start,
        "frame_end": scene.frame_end,
    }


# ═══════════════════════════════════════════════════════════════════════════
# VIEWPORT SHADING
# ═══════════════════════════════════════════════════════════════════════════

