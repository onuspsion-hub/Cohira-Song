#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
app.py — MeshLab SONG tool launcher (JSON-RPC bridge over HTTP).

Headless: PyMeshLab is a library, not a GUI, so there is no window to embed.
One action surface: `meshlab.execute(action, params)`.

Environment variables:
  Cohira_BRIDGE_PORT   — bridge port (SONG-assigned; also --port <n>)
"""

from __future__ import annotations

import os
import signal
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

DEFAULT_PORT = 7343


def _parse_port(argv) -> int:
    try:
        index = argv.index("--port")
        return int(argv[index + 1])
    except (ValueError, IndexError):
        try:
            return int(os.environ.get("Cohira_BRIDGE_PORT", DEFAULT_PORT))
        except Exception:
            return DEFAULT_PORT


def main(argv=None) -> int:
    argv = list(sys.argv[1:] if argv is None else argv)
    port = _parse_port(argv)

    import meshlab_http_server

    server = meshlab_http_server.serve(port)

    def _shutdown(signum, frame):
        try:
            server.stop()
        except Exception:
            pass
        sys.exit(0)

    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    try:
        while True:
            import time
            time.sleep(3600)
    except KeyboardInterrupt:
        _shutdown(None, None)
    return 0


if __name__ == "__main__":
    sys.exit(main())
