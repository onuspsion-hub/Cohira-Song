"""
InitGui.py — FreeCAD GUI workbench initialization for the SONG bridge.

FreeCAD calls InitGui.py (note the capital G) when the GUI is available.
This registers the workbench and starts the SONG JSON-RPC bridge.
"""
import os
import sys

import FreeCAD as App
import FreeCADGui as Gui

# ── Locate ourselves ──
try:
    _addon_dir = os.path.dirname(os.path.abspath(__file__))
except NameError:
    _addon_dir = os.path.dirname(os.path.abspath(sys.argv[0]))

if _addon_dir not in sys.path:
    sys.path.insert(0, _addon_dir)

from freecad_methods import get_public_methods, _drain_jobs
from freecad_http_server import start_in_freecad, import_qt_core

# ── Globals ──
_server = None
_job_timer = None


def _get_port():
    """Get the bridge port from environment or default."""
    return int(os.environ.get("Cohira_BRIDGE_PORT", "7333"))


def _start_server():
    """Start the JSON-RPC server."""
    global _server, _job_timer
    if _server is not None and _server.is_running():
        return _server

    methods = get_public_methods()
    port = _get_port()
    _server = start_in_freecad(methods, port=port)
    App.Console.PrintMessage(f"[SONG Bridge] JSON-RPC server started on http://127.0.0.1:{port}\n")

    # Start the async job drain timer (runs queued jobs on the Qt main thread).
    if _job_timer is None:
        QtCore = import_qt_core()
        if QtCore is not None:
            _job_timer = QtCore.QTimer()
            _job_timer.setInterval(100)
            _job_timer.timeout.connect(_drain_jobs)
            _job_timer.start()
    return _server


class SongWorkbench(Gui.Workbench):
    """The Song Bridge workbench for FreeCAD."""

    MenuText = "Song"
    ToolTip = "AI Bridge for Song — control FreeCAD via natural language"
    Icon = ""

    def Initialize(self):
        """Called when the workbench is activated."""
        global _server
        if _server is not None and _server.is_running():
            App.Console.PrintMessage(f"[Song] Bridge active on port {_get_port()}\n")
        self._apply_window_geometry()

    def _apply_window_geometry(self):
        """Apply SONG_WINDOW_* environment variables to the FreeCAD main window."""
        try:
            mw = Gui.getMainWindow()
            if mw is None:
                return

            x = os.environ.get("SONG_WINDOW_X")
            y = os.environ.get("SONG_WINDOW_Y")
            w = os.environ.get("SONG_WINDOW_WIDTH")
            h = os.environ.get("SONG_WINDOW_HEIGHT")
            state = os.environ.get("SONG_WINDOW_STATE", "").lower()

            if all(v is not None for v in (x, y, w, h)):
                try:
                    mw.setGeometry(int(x), int(y), int(w), int(h))
                except ValueError:
                    pass

            if state == "maximized":
                mw.showMaximized()
            elif state == "fullscreen":
                mw.showFullScreen()
            elif state == "minimized":
                mw.showMinimized()
            elif state == "no-focus":
                QtCore = import_qt_core()
                if QtCore is not None:
                    mw.setAttribute(QtCore.Qt.WA_ShowWithoutActivating, True)
                mw.show()
            elif state == "normal":
                mw.showNormal()
        except Exception as e:
            App.Console.PrintWarning(f"[Song] Could not apply window geometry: {e}\n")

    def Activated(self):
        App.Console.PrintMessage("[Song] Workbench activated\n")

    def Deactivated(self):
        App.Console.PrintMessage("[Song] Workbench deactivated\n")

    def GetClassName(self):
        return "Gui::PythonWorkbench"


# ── Register the workbench ──
Gui.addWorkbench(SongWorkbench())
App.Console.PrintMessage("[Song] Workbench registered\n")

# ── Start the bridge immediately ──
_start_server()
