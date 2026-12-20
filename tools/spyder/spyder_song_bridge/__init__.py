# -*- coding: utf-8 -*-
"""
spyder_song_bridge — SONG JSON-RPC bridge plugin for Spyder.

A SpyderPluginV2 that starts a threaded HTTP JSON-RPC 2.0 server inside Spyder
so SONG (and its AI model) can drive the editor, IPython console, variable
explorer, debugger, and profiler.

The plugin is discovered by Spyder via the ``spyder.plugins`` entry-point group
(declared in pyproject.toml). It is installed into the same environment as
Spyder (the ``spyder-runtime`` conda env), NOT SONG's shared venv.

Threading model
---------------
Spyder's widgets are Qt objects and must only be touched on the Qt main thread.
The HTTP server runs on a background thread, so every method call is marshalled
to the main thread via a QObject signal (queued connection) and the HTTP thread
blocks on a threading.Event until the result is ready. This mirrors the
Blender bridge's bpy.app.timers marshalling.
"""

from __future__ import annotations

import os
import threading

from qtpy.QtCore import QObject, Signal, Slot

from spyder.api.plugins import SpyderPluginV2

from .http_server import SpyderHTTPJSONRPCServer
from . import methods


class _Bridge(QObject):
    """Marshals method calls from the HTTP thread to the Qt main thread."""

    # Emitted from the HTTP thread; the slot runs on the main thread.
    _call = Signal(object, object, object)  # (fn, args, kwargs)

    def __init__(self):
        super().__init__()
        self._call.connect(self._on_call)

    @Slot(object, object, object)
    def _on_call(self, fn, args, kwargs):
        """Run fn(*args, **kwargs) on the main thread and store the result."""
        try:
            self._result = fn(*args, **kwargs)
            self._exc = None
        except Exception as exc:  # noqa: BLE001
            self._result = None
            self._exc = exc
        finally:
            self._done.set()

    def run(self, fn, args, kwargs):
        """Run fn on the main thread and return its result (blocking)."""
        self._result = None
        self._exc = None
        self._done = threading.Event()
        self._call.emit(fn, args, kwargs)
        if not self._done.wait(timeout=120.0):
            raise RuntimeError("Timed out waiting for Spyder main thread")
        if self._exc is not None:
            raise self._exc
        return self._result


class SongBridge(SpyderPluginV2):
    """SONG JSON-RPC bridge plugin."""

    NAME = "song_bridge"
    REQUIRES = []
    OPTIONAL = [
        "editor",
        "ipython_console",
        "variable_explorer",
        "debugger",
        "profiler",
        "explorer",
    ]
    CONF_SECTION = "song_bridge"
    CONF_FILE = False
    VERSION = "1.0.0"

    def __init__(self, parent, configuration=None):
        super().__init__(parent, configuration)
        self._server = None
        self._bridge = _Bridge()

    # -- SpyderPluginV2 API -------------------------------------------------

    def get_name(self):
        return "SONG Bridge"

    def get_description(self):
        return "JSON-RPC bridge that lets SONG's AI drive Spyder."

    def get_icon(self):
        return self.create_icon("connect")

    def on_initialize(self):
        port = int(os.environ.get("Cohira_BRIDGE_PORT", "7333"))
        self._server = SpyderHTTPJSONRPCServer(
            host="127.0.0.1",
            port=port,
            bridge=self._bridge,
            plugin=self,
        )
        table = methods.build_method_table(self)
        # Pure-metadata methods never touch Qt, so they run directly on the
        # HTTP worker thread and stay responsive even when the main thread is
        # busy executing code.
        for name in ("rpc.ping", "rpc.discover", "rpc.list_methods"):
            self._server.register_thread_safe(name, table.pop(name))
        self._server.register_many(table)
        self._server.start()

    def on_close(self, cancelable=False):
        if self._server is not None:
            self._server.stop()
            self._server = None
