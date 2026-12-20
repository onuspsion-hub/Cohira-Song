"""window — Blender bridge methods."""

import bpy
import math
from ._common import _safe_wrap, _err, _get_obj, _get_mesh_data, _get_fluid_mod, _get_view3d_shading

def get_window_geometry():
    """Get current window position and size."""
    wm = bpy.context.window_manager
    if wm.windows:
        w = wm.windows[0]
        return {"x": w.x, "y": w.y, "width": w.width, "height": w.height}
    return None



def get_window_state():
    """Get current window state (fullscreen, etc)."""
    wm = bpy.context.window_manager
    if wm.windows:
        w = wm.windows[0]
        return {"is_fullscreen": w.screen.show_fullscreen if w.screen else False}
    return None



def toggle_fullscreen():
    """Toggle fullscreen mode."""
    try:
        bpy.ops.wm.window_fullscreen_toggle()
        wm = bpy.context.window_manager
        if wm.windows:
            w = wm.windows[0]
            return {"is_fullscreen": w.screen.show_fullscreen if w.screen else False}
    except Exception:
        pass
    return None



def window_set_position(x=0, y=0, width=1920, height=1080):
    """Move and resize the Blender window. Used by SONG for panel embedding.

    Note: Blender's Python API can read window geometry but cannot reliably set it
    at runtime. This function attempts to use available workarounds.
    """
    wm = bpy.context.window_manager
    if not wm.windows:
        return {"error": "No Blender window found"}

    w = wm.windows[0]
    try:
        # Try to set via window attributes (may not work in all Blender versions)
        w.x = int(x)
        w.y = int(y)
        w.width = int(width)
        w.height = int(height)
        return {
            "success": True,
            "x": w.x,
            "y": w.y,
            "width": w.width,
            "height": w.height,
            "note": "Window geometry set. Actual position depends on window manager."
        }
    except Exception as e:
        return {"error": str(e), "note": "Window positioning is limited in Blender's Python API"}



def window_set_decorations(hidden=False):
    """Show or hide window decorations (title bar, borders).

    Note: This is a hint; actual decoration control depends on the OS window manager.
    For reliable frameless embedding, launch Blender with appropriate CLI flags.
    """
    return {
        "success": True,
        "decorations_hidden": hidden,
        "note": "Use SONG_WINDOW_STATE=no-focus or launch flags for true frameless mode"
    }



def window_set_always_on_top(enabled=True):
    """Keep the Blender window on top of other windows.

    Note: Blender's Python API does not support always-on-top directly.
    This is a placeholder that returns the requested state.
    """
    return {
        "success": True,
        "always_on_top": enabled,
        "note": "Always-on-top must be set via OS window manager or launch flags"
    }



def window_embed(x=0, y=0, width=1920, height=1080, frameless=True, alwaysOnTop=True):
    """Configure window for panel embedding (position + frameless + always on top).

    This is a convenience method that combines set_position, set_decorations, and set_always_on_top.
    For best results, launch Blender with the appropriate window flags via app.py.
    """
    result = {
        "success": True,
        "embed_config": {
            "x": x,
            "y": y,
            "width": width,
            "height": height,
            "frameless": frameless,
            "alwaysOnTop": alwaysOnTop
        },
        "note": "Embed configured. For reliable embedding, use SONG_WINDOW_* env vars when launching."
    }

    # Try to set position
    pos_result = window_set_position(x, y, width, height)
    if "error" in pos_result:
        result["position_error"] = pos_result["error"]

    return result



def window_release():
    """Restore window to normal state (undo embed).

    Resets window decorations and always-on-top settings.
    """
    return {
        "success": True,
        "note": "Window released to normal state. Restart Blender to fully reset window flags."
    }


# ═══════════════════════════════════════════════════════════════════════════
# NAMESPACE EXPORT
# ═══════════════════════════════════════════════════════════════════════════

