#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
openshot_gui_child.py — launch OpenShot with the SONG bridge injected.

Run by `app.py` in live GUI mode (the default):

    python openshot_gui_child.py --port <n>

It patches `classes.app.OpenShotApp.gui()` so that, right after the main window
is created, the in-process JSON-RPC bridge (`openshot_gui_bridge.install_bridge`)
starts on the SONG-assigned port. Then it calls OpenShot's normal
`openshot_qt.launch.main()` entry point.

This is the FreeCAD `InitGui` pattern: OpenShot has no IPC surface of its own,
so the bridge runs inside its Python process and edits are routed through
`app.updates` (the GUI's own mutation API), which the user sees live.
"""

from __future__ import annotations

import os
import signal
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

DEFAULT_PORT = 7341


def _parse_port(argv):
    try:
        index = argv.index("--port")
        return int(argv[index + 1])
    except (ValueError, IndexError):
        try:
            return int(os.environ.get("Cohira_BRIDGE_PORT", DEFAULT_PORT))
        except Exception:
            return DEFAULT_PORT


def _prepare_paths() -> None:
    """Make sure `openshot` (bindings) and `openshot_qt` (app) are importable."""
    from openshot_env import bindings_candidates, openshot_qt_path

    for candidate in bindings_candidates():
        if candidate and candidate not in sys.path and (Path(candidate) / "openshot.py").is_file():
            sys.path.append(candidate)
    qt_path = openshot_qt_path()
    if qt_path and qt_path not in sys.path:
        sys.path.insert(0, qt_path)
    # Make libopenshot find transitions/ and titles/.
    try:
        import openshot
        if qt_path:
            openshot.Settings.Instance().PATH_OPENSHOT_INSTALL = qt_path
    except Exception:
        pass


def _install_injection(port: int) -> bool:
    """Patch OpenShotApp.gui() to start the bridge after the window exists."""
    try:
        import openshot_gui_bridge
    except Exception as exc:
        print(f"[OpenShot Bridge] Could not import openshot_gui_bridge: {exc}", file=sys.stderr)
        return False

    try:
        from classes.app import OpenShotApp  # type: ignore
    except Exception as exc:
        print(f"[OpenShot Bridge] Could not import OpenShotApp: {exc}", file=sys.stderr)
        return False

    original_gui = getattr(OpenShotApp, "gui", None)
    if original_gui is None or getattr(original_gui, "_song_patched", False):
        return original_gui is not None

    def patched_gui(self):
        result = original_gui(self)
        try:
            if getattr(self, "window", None) is not None:
                openshot_gui_bridge.install_bridge(self, port)
        except Exception as exc:
            print(f"[OpenShot Bridge] Failed to install bridge: {exc}", file=sys.stderr)
        return result

    patched_gui._song_patched = True
    OpenShotApp.gui = patched_gui
    return True


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    port = _parse_port(argv)

    _prepare_paths()

    if not _install_injection(port):
        print("[OpenShot Bridge] Cannot inject into OpenShot; exiting.", file=sys.stderr)
        return 1

    # Hand over to OpenShot's normal launcher (parses its own args, builds the
    # QApplication, calls app.gui() — which starts our bridge — then runs the
    # Qt event loop).
    launch_args = [arg for arg in argv if arg not in ("--port", str(port))]
    sys.argv = ["openshot-qt"] + launch_args
    import openshot_qt.launch as launch
    try:
        launch.main()
    finally:
        try:
            import openshot_gui_bridge
            openshot_gui_bridge.stop_bridge()
        except Exception:
            pass
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(0)
