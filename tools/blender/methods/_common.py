"""Shared helpers for the Blender bridge methods."""

import bpy
import functools

def _safe_wrap(fn, name):
    """Wrap a bridge function so errors never crash Blender.

    Returns a callable that catches ALL exceptions and returns a structured
    error dict instead of letting the exception propagate.  This is critical
    because bpy.ops.* operators can raise RuntimeError for invalid parameters
    (e.g. wrong mode, missing object), and without this wrapper those errors
    would crash the bridge thread or even Blender itself.

    Success returns the function's normal return value.
    Failure returns {"error": "<message>", "function": "<name>"}.

    functools.wraps preserves the original function's signature (via
    __wrapped__), so inspect.signature() on the wrapper returns the real
    parameter names — this is what lets list_action_signatures() expose exact
    signatures to the model so it never has to guess keyword names.
    """
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            return fn(*args, **kwargs)
        except Exception as exc:
            import traceback
            msg = f"{type(exc).__name__}: {exc}"
            print(f"[SONG Bridge] Error in {name}: {msg}")
            traceback.print_exc()
            return {"error": msg}
    wrapper.__name__ = name
    return wrapper



def _err(message):
    """Return a self-contained error dict. The message includes recovery info."""
    return {"error": message}



def _get_obj(name):
    """Get an object by name, or return a self-contained error dict."""
    obj = bpy.data.objects.get(name)
    if obj is None:
        return _err(f"Object '{name}' not found. Existing objects: {[o.name for o in bpy.context.scene.objects]}")
    return obj


# ═══════════════════════════════════════════════════════════════════════════
# CORE BUILDING BLOCKS
# ═══════════════════════════════════════════════════════════════════════════
# These are the "clean" primitives the model assembles from. Every block
# returns a value that can be fed into the next block:
#   create -> inspect -> mutate -> verify
# Handles are object NAME strings (human-readable, JSON-RPC friendly).
#
# Return contract (uniform):
#   - Success returns the thing you'd feed forward (a handle, a dict, a list).
#   - Failure returns {"error": "..."} where the message contains the recovery.


def _get_view3d_shading():
    """Find the first 3D viewport's shading settings, or None."""
    for window in bpy.context.window_manager.windows:
        screen = window.screen
        for area in screen.areas:
            if area.type == 'VIEW_3D':
                return area.spaces.active.shading
    return None



def _get_fluid_mod(obj):
    """Return the first FLUID modifier on an object, or None."""
    for m in obj.modifiers:
        if m.type == 'FLUID':
            return m
    return None



def _get_mesh_data(obj_name):
    """Helper: get the Mesh data block for an object, or None."""
    obj = bpy.data.objects.get(obj_name)
    if obj and obj.type == 'MESH':
        return obj.data
    return None


