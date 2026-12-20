#!/usr/bin/env python3
"""
app.py — AIMail launcher (SONG entry point).

AIMail is a shared email client: the AI drives it over JSON-RPC, the user drives
it through the web UI served on the same port. This entry point:

  1. Initializes the SQLite store.
  2. Starts the JSON-RPC + WebSocket + static-UI server on the SONG-assigned
     port (``--port`` or ``Cohira_BRIDGE_PORT``).
  3. Shuts down cleanly on SIGTERM/SIGINT so SONG can stop the tool without a
     force-kill.

Environment variables:
  Cohira_BRIDGE_PORT — Port this server listens on (SONG-assigned).
  AIMAIL_DATA_DIR    — Override the data directory (default ~/.song_aimail).
"""

import logging
import os
import signal
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import store  # noqa: E402

DEFAULT_PORT = 7336


def _configure_logging():
    level = os.environ.get("AIMAIL_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="[AIMail] %(levelname)s %(name)s: %(message)s",
    )


def main():
    _configure_logging()
    log = logging.getLogger("aimail.app")

    port = DEFAULT_PORT
    if "--port" in sys.argv:
        try:
            port = int(sys.argv[sys.argv.index("--port") + 1])
        except (ValueError, IndexError):
            log.warning("Invalid --port value; using default %s", DEFAULT_PORT)
    else:
        port = int(os.environ.get("Cohira_BRIDGE_PORT", DEFAULT_PORT))

    store.init_db()
    log.info("data dir: %s", store.data_dir())

    import rpc_server

    def _shutdown(signum, _frame):
        log.info("received signal %s, shutting down", signum)
        store.close()
        sys.exit(0)

    # SIGTERM/SIGINT handlers: register only the signals this platform defines
    # (Windows has no SIGTERM; SONG terminates the process instead).
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    rpc_server.serve(port)


if __name__ == "__main__":
    main()
