#!/usr/bin/env python3
"""
app.py — SONG Unreal Engine Bridge launcher.

Unreal Engine is a separate, self-hosted application (built from source in this
case). This bridge does NOT bundle or build it — it connects to a running editor
via the Python Editor Script Plugin's Remote Execution (TCP 6776), and can also
shell out to UnrealEditor-Cmd for headless -ExecutePythonScript runs.

The JSON-RPC bridge always runs on the port SONG assigns (--port /
Cohira_BRIDGE_PORT).

Environment variables:
  UE_EDITOR_CMD          — path to UnrealEditor-Cmd (for headless runs)
  UE_MULTICAST_GROUP     — Remote Execution multicast group (default 239.0.0.1)
  UE_MULTICAST_BIND      — multicast bind address (default 0.0.0.0)
  UE_COMMAND_ENDPOINT    — command endpoint (default 127.0.0.1:6776)
  UE_NODE_ID             — optional: connect to a specific node id
  Cohira_BRIDGE_PORT     — port this JSON-RPC bridge listens on (SONG-assigned)
"""

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))


def main():
    port = int(os.environ.get("Cohira_BRIDGE_PORT", "7339"))
    if "--port" in sys.argv:
        try:
            port = int(sys.argv[sys.argv.index("--port") + 1])
        except (ValueError, IndexError):
            print("[Unreal Bridge] Invalid --port value; using default")

    import unreal_http_server

    def _shutdown(*_args):
        sys.exit(0)

    import signal
    # SIGTERM/SIGINT handlers: register only the signals this platform defines
    # (Windows has no SIGTERM; SONG terminates the process instead).
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    unreal_http_server.serve(port)


if __name__ == "__main__":
    main()
