"""world — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def set_world(color=(0.05, 0.05, 0.05, 1.0), strength=1.0):
    """Set the world background color and strength. Returns the world name."""
    world = bpy.context.scene.world
    if not world:
        world = bpy.data.worlds.new("World")
        bpy.context.scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes.get('Background')
    if bg:
        bg.inputs['Color'].default_value = color
        bg.inputs['Strength'].default_value = strength
    return world.name


def set_world_hdri(path, strength=1.0):
    """Set an HDRI environment map as the world background. Returns the world name.

    path: absolute path to a .hdr or .exr environment image
    strength: environment intensity

    HDRI environment maps produce the most realistic lighting. Free HDRIs are
    available at Poly Haven (https://polyhaven.com/hdris).
    """
    import os
    if not path or not os.path.exists(path):
        return _err(f"HDRI file not found: {path}")
    world = bpy.context.scene.world
    if not world:
        world = bpy.data.worlds.new("World")
        bpy.context.scene.world = world
    world.use_nodes = True
    nodes = world.node_tree.nodes
    links = world.node_tree.links
    nodes.clear()
    bg = nodes.new('ShaderNodeBackground')
    env = nodes.new('ShaderNodeTexEnvironment')
    out = nodes.new('ShaderNodeOutputWorld')
    env.image = bpy.data.images.load(path)
    bg.inputs['Strength'].default_value = strength
    links.new(env.outputs['Color'], bg.inputs['Color'])
    links.new(bg.outputs['Background'], out.inputs['Surface'])
    return world.name


# ═══════════════════════════════════════════════════════════════════════════
# COLLECTIONS
# ═══════════════════════════════════════════════════════════════════════════

