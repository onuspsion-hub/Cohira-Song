#!/usr/bin/env python3
"""
app.py — SONG Go2TV Tool Launcher

Starts a JSON-RPC 2.0 HTTP server that SONG connects to, exposing a unified
`go2tv.execute` entry point for casting internet media (URLs) and local files
to Smart TVs and Chromecast devices via the go2tv CLI.

Environment variables:
  GO2TV_PATH — Path to the go2tv binary (default: auto-detect on PATH)
  Cohira_BRIDGE_PORT — Bridge port (default: 7336)
"""

import os
import sys
import time

# ── Configuration ──────────────────────────────────────────────────────────

DEFAULT_PORT = int(os.environ.get("Cohira_BRIDGE_PORT", "7336"))


def main():
    # Parse --port if provided (SONG injects this at launch)
    port = DEFAULT_PORT
    if "--port" in sys.argv:
        try:
            port = int(sys.argv[sys.argv.index("--port") + 1])
        except (ValueError, IndexError):
            print("[Go2TV Launcher] Invalid --port value; using default")
            port = DEFAULT_PORT

    # Verify go2tv is available (warn but don't fail — the model can still
    # query status and get a helpful error from the methods layer).
    from go2tv_methods import _find_go2tv
    binary = _find_go2tv()
    if binary:
        print(f"[Go2TV Launcher] Using go2tv binary: {binary}")
    else:
        print("[Go2TV Launcher] WARNING: go2tv binary not found.")
        print("[Go2TV Launcher] Install it from https://github.com/alexballas/go2tv")
        print("[Go2TV Launcher] or set GO2TV_PATH to its location.")

    # Start JSON-RPC server
    from go2tv_methods import get_public_methods
    from go2tv_http_server import start_in_go2tv

    methods = get_public_methods()
    server = start_in_go2tv(methods, port=port)
    print(f"[Go2TV Launcher] JSON-RPC server started on http://127.0.0.1:{port}")
    print("[Go2TV Launcher] Press Ctrl+C to stop")

    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("\n[Go2TV Launcher] Stopping...")
        server.stop()


if __name__ == "__main__":
    main()
