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
import signal
import threading

from qtpy.QtCore import QObject, QTimer, Signal, Slot

from spyder.api.plugins import SpyderPluginV2

from .http_server import SpyderHTTPJSONRPCServer
from . import methods


class _Call:
    """One in-flight call, with its own result slot.

    Per-call state (not per-bridge) is what makes the bridge re-entrant: a
    method that spins a nested QEventLoop (see methods._IOPubCollector) lets
    other HTTP requests be dispatched on the Qt thread while it waits. If the
    result lived on the bridge, the nested call would overwrite the outer
    call's threading.Event and the outer HTTP thread would wait on an orphaned
    event forever.
    """

    __slots__ = ("fn", "args", "kwargs", "result", "exc", "done")

    def __init__(self, fn, args, kwargs):
        self.fn = fn
        self.args = args
        self.kwargs = kwargs
        self.result = None
        self.exc = None
        self.done = threading.Event()


class _Bridge(QObject):
    """Marshals method calls from the HTTP thread to the Qt main thread."""

    # Emitted from the HTTP thread; the slot runs on the main thread.
    _call = Signal(object)  # a _Call

    def __init__(self):
        super().__init__()
        self._call.connect(self._on_call)

    @Slot(object)
    def _on_call(self, call):
        """Run call.fn(*args, **kwargs) on the main thread."""
        try:
            call.result = call.fn(*call.args, **call.kwargs)
            call.exc = None
        except Exception as exc:  # noqa: BLE001
            call.result = None
            call.exc = exc
        finally:
            call.done.set()

    def run(self, fn, args, kwargs, timeout=120.0):
        """Run fn on the main thread and return its result (blocking)."""
        call = _Call(fn, args, kwargs)
        self._call.emit(call)
        if not call.done.wait(timeout=timeout):
            raise RuntimeError(
                f"Timed out after {timeout}s waiting for the Spyder main "
                "thread (a nested call may still be running)."
            )
        if call.exc is not None:
            raise call.exc
        return call.result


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
        self._install_sigterm_handler()

    # -- clean shutdown on SIGTERM -----------------------------------------

    def _install_sigterm_handler(self):
        """Exit immediately on SIGTERM instead of hanging on a dialog.

        SONG stops a tool by sending SIGTERM. Spyder turns that into a Qt
        closeEvent -> MainWindow.closing(cancelable=True) -> Editor.can_close()
        -> EditorStack.save_if_changed(cancelable=True), which pops a modal
        "Save the following files before closing?" dialog. Nothing is there to
        click it, so the process never exits and the port stays bound (the next
        launch then fails with EADDRINUSE).

        So: catch SIGTERM, stop the HTTP server and hard-exit. Unsaved buffers
        are the model's own responsibility -- the bridge never leaves one
        behind without the caller having been told (see methods._editor_save).
        """
        def _on_sigterm(signum, frame):  # noqa: ARG001
            # Touch Qt only from the main thread: marshal the actual shutdown.
            try:
                QTimer.singleShot(0, self._hard_shutdown)
            except Exception:
                os._exit(0)

        try:
            signal.signal(signal.SIGTERM, _on_sigterm)
        except (ValueError, OSError):
            # Not the main thread, or the platform refuses it: not fatal.
            pass

    def _hard_shutdown(self):
        """Stop the bridge and leave without any dialog."""
        try:
            if self._server is not None:
                self._server.stop()
                self._server = None
        except Exception:  # noqa: BLE001
            pass
        os._exit(0)

    def on_close(self, cancelable=False):
        if self._server is not None:
            self._server.stop()
            self._server = None
