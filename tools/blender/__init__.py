"""
SONG JSON-RPC Bridge for Blender
==================================
Blender extension (4.2+) that starts an HTTP JSON-RPC 2.0 server so SONG can
control Blender. The server listens on Cohira_BRIDGE_PORT (default 7332).

This is an EXTENSION (not a legacy add-on): it has no bl_info block, uses
relative imports, and does not manipulate sys.path — all of which are required
by Blender's extension policy.
"""

import bpy
from bpy.props import IntProperty, BoolProperty
from bpy.app.handlers import persistent
import os

from .blender_methods import get_public_methods, _drain_jobs
from .blender_http_server import start_in_blender

# ---------------------------------------------------------------------------
# Global server state
# ---------------------------------------------------------------------------
_server = None

# Extension namespace: Blender requires the preferences bl_idname to be
# __package__ (e.g. bl_ext.user_default.song_jsonrpc_bridge). This is the
# correct identifier for extension mode.
ADDON_ID = __package__


def _get_port():
    """Get the bridge port: preference > environment > default."""
    prefs = bpy.context.preferences.addons.get(ADDON_ID)
    if prefs and prefs.preferences:
        return int(prefs.preferences.port)
    return int(os.environ.get("Cohira_BRIDGE_PORT", "7332"))


def _start_server():
    """Start the JSON-RPC server."""
    global _server
    if _server is not None and _server.is_running():
        return _server

    methods = get_public_methods()
    port = _get_port()
    _server = start_in_blender(methods, port=port)
    print(f"[SONG Bridge] JSON-RPC server started on http://127.0.0.1:{port}")

    # Start the async job drain timer (runs queued jobs on the main thread).
    if not bpy.app.timers.is_registered(_drain_jobs):
        bpy.app.timers.register(_drain_jobs, first_interval=0.1)
    return _server


def _stop_server():
    """Stop the JSON-RPC server."""
    global _server
    if _server:
        _server.stop()
        _server = None
        print("[SONG Bridge] Server stopped")


# ---------------------------------------------------------------------------
# Blender handlers
# ---------------------------------------------------------------------------
@persistent
def _on_load_post(scene):
    """Auto-start server after Blender loads a file (if auto-start is enabled)."""
    prefs = bpy.context.preferences.addons.get(ADDON_ID)
    if prefs and prefs.preferences.auto_start:
        _start_server()


# ---------------------------------------------------------------------------
# Addon preferences
# ---------------------------------------------------------------------------
class SONGBridgePreferences(bpy.types.AddonPreferences):
    bl_idname = ADDON_ID

    port: IntProperty(
        name="Port",
        description="HTTP port for the JSON-RPC server",
        default=7332,
        min=1024,
        max=65535,
    )
    auto_start: BoolProperty(
        name="Auto-start Server",
        description="Automatically start the JSON-RPC server when Blender loads",
        default=True,
    )
    show_advanced: BoolProperty(
        name="Show Advanced Options",
        default=False,
    )

    def draw(self, context):
        layout = self.layout
        layout.label(text="SONG JSON-RPC Bridge Settings")
        layout.prop(self, "port")
        layout.prop(self, "auto_start")

        layout.separator()
        layout.prop(self, "show_advanced")
        if self.show_advanced:
            box = layout.box()
            box.label(text="Environment Variables:")
            box.label(text="Cohira_BRIDGE_PORT — override the listen port")
            box.label(text="SONG_BLENDER_PATH — path to Blender executable")


# ---------------------------------------------------------------------------
# UI Panel (3D Viewport sidebar)
# ---------------------------------------------------------------------------
class VIEW3D_PT_song_bridge(bpy.types.Panel):
    """SONG Bridge panel in the 3D Viewport sidebar."""
    bl_label = "SONG Bridge"
    bl_idname = "VIEW3D_PT_song_bridge"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = 'SONG'

    def draw(self, context):
        layout = self.layout
        global _server

        # Status
        box = layout.box()
        if _server and _server.is_running():
            box.label(text="Status: Running", icon='CHECKMARK')
            box.label(text=f"Port: {_get_port()}")
            box.label(text=f"URL: http://127.0.0.1:{_get_port()}")
        else:
            box.label(text="Status: Stopped", icon='X')

        layout.separator()

        # Actions
        col = layout.column(align=True)
        col.operator("song.bridge_start", icon='PLAY')
        col.operator("song.bridge_stop", icon='PAUSE')
        col.operator("song.bridge_restart", icon='FILE_REFRESH')

        layout.separator()

        # Quick info
        info = layout.box()
        info.label(text="Quick Start:")
        info.label(text="1. Click Start Server")
        info.label(text="2. In SONG, add endpoint:")
        info.label(text=f"   http://127.0.0.1:{_get_port()}")


# ---------------------------------------------------------------------------
# Operators
# ---------------------------------------------------------------------------
class SONG_OT_bridge_start(bpy.types.Operator):
    """Start the SONG JSON-RPC server."""
    bl_idname = "song.bridge_start"
    bl_label = "Start Server"
    bl_description = "Start the JSON-RPC server so SONG can connect"
    bl_options = {'REGISTER'}

    def execute(self, context):
        try:
            _start_server()
            self.report({'INFO'}, f"SONG server started on port {_get_port()}")
        except Exception as e:
            self.report({'ERROR'}, f"Failed to start server: {e}")
        return {'FINISHED'}


class SONG_OT_bridge_stop(bpy.types.Operator):
    """Stop the SONG JSON-RPC server."""
    bl_idname = "song.bridge_stop"
    bl_label = "Stop Server"
    bl_description = "Stop the JSON-RPC server"
    bl_options = {'REGISTER'}

    def execute(self, context):
        _stop_server()
        self.report({'INFO'}, "SONG server stopped")
        return {'FINISHED'}


class SONG_OT_bridge_restart(bpy.types.Operator):
    """Restart the SONG JSON-RPC server."""
    bl_idname = "song.bridge_restart"
    bl_label = "Restart Server"
    bl_description = "Restart the JSON-RPC server"
    bl_options = {'REGISTER'}

    def execute(self, context):
        _stop_server()
        try:
            _start_server()
            self.report({'INFO'}, f"SONG server restarted on port {_get_port()}")
        except Exception as e:
            self.report({'ERROR'}, f"Failed to restart server: {e}")
        return {'FINISHED'}


# ---------------------------------------------------------------------------
# Registration
# ---------------------------------------------------------------------------
_classes = [
    SONGBridgePreferences,
    VIEW3D_PT_song_bridge,
    SONG_OT_bridge_start,
    SONG_OT_bridge_stop,
    SONG_OT_bridge_restart,
]


def register():
    """Register the addon. Called by Blender on startup or when enabling the addon."""
    for cls in _classes:
        bpy.utils.register_class(cls)

    # Auto-start if enabled
    prefs = bpy.context.preferences.addons.get(ADDON_ID)
    if prefs and prefs.preferences.auto_start:
        _start_server()
    elif not prefs:
        # No prefs yet (first install), start anyway
        _start_server()

    bpy.app.handlers.load_post.append(_on_load_post)
    print("[SONG Bridge] Addon registered — find it in the 3D Viewport sidebar (N) → SONG")


def unregister():
    """Unregister the addon. Called when disabling the addon."""
    _stop_server()

    if _on_load_post in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.remove(_on_load_post)

    for cls in reversed(_classes):
        try:
            bpy.utils.unregister_class(cls)
        except RuntimeError:
            # Class was never registered (or already unregistered) — safe to skip.
            pass

    print("[SONG Bridge] Addon unregistered")


if __name__ == "__main__":
    register()
