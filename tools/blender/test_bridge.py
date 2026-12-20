#!/usr/bin/env python3
"""
test_bridge.py — Headless smoke test for the SONG Blender JSON-RPC bridge.

Runs INSIDE Blender (background mode) as a single script. It starts the
JSON-RPC server, then verifies:

  1. rpc.ping / rpc.discover over HTTP (thread-safe metadata methods)
  2. blender.list_actions returns the full action surface
  3. blender.execute round-trip: create -> get_bounds -> delete
  4. unknown actions return structured errors (not crashes)

Usage:
    blender --background --python test_bridge.py -- <port>

Exit code 0 = all checks passed, non-zero = failure.
"""

import json
import os
import sys
import time
import urllib.request

import bpy

# Parse the port from argv (everything after the "--" separator).
PORT = 7332
if "--" in sys.argv:
    idx = sys.argv.index("--")
    if idx + 1 < len(sys.argv):
        PORT = int(sys.argv[idx + 1])

URL = f"http://127.0.0.1:{PORT}"

# Import the bridge modules (same directory as this script).
_here = os.path.dirname(os.path.abspath(__file__))
if _here not in sys.path:
    sys.path.insert(0, _here)

# Force-import the source in THIS directory, not a stale copy cached by an
# installed addon (Blender loads addons before running --python scripts, so
# sys.modules may already hold an older blender_http_server / blender_methods).
for _mod in ("blender_methods", "blender_http_server"):
    sys.modules.pop(_mod, None)

from blender_methods import get_public_methods, execute, list_actions  # noqa: E402
from blender_http_server import start_in_blender  # noqa: E402


def rpc_call(method, params=None, timeout=10):
    req = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
    body = json.dumps(req).encode("utf-8")
    http_req = urllib.request.Request(
        URL, data=body, headers={"Content-Type": "application/json"}, method="POST"
    )
    with urllib.request.urlopen(http_req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    failures = []

    def check(label, cond, detail=""):
        if cond:
            print(f"✓ {label}")
        else:
            print(f"✗ {label} {detail}")
            failures.append(label)

    # Start the server.
    server = start_in_blender(get_public_methods(), port=PORT)
    time.sleep(0.5)  # let the HTTP thread bind

    # 1. HTTP ping (thread-safe)
    try:
        r = rpc_call("rpc.ping")
        check("rpc.ping", r.get("result", {}).get("pong") is True, str(r))
    except Exception as e:
        check("rpc.ping", False, str(e))

    # 2. HTTP discover (thread-safe)
    try:
        r = rpc_call("rpc.discover")
        names = [m["name"] for m in r["result"]["methods"]]
        check("rpc.discover", "blender.execute" in names and "blender.list_actions" in names, str(names))
    except Exception as e:
        check("rpc.discover", False, str(e))

    # 3. list_actions surface
    actions = list_actions()
    check("list_actions", "create" in actions and "get_bounds" in actions, f"{len(actions)} actions")

    # 4. execute round-trip
    r = execute("create", {"type": "cube", "name": "smoke_cube", "size": 2})
    check("execute(create)", "error" not in r and r.get("name") == "smoke_cube", str(r))

    r = execute("get_bounds", {"name": "smoke_cube"})
    check("execute(get_bounds)", "error" not in r and "dimensions" in r, str(r))

    r = execute("delete", {"name": "smoke_cube"})
    check("execute(delete)", "error" not in r, str(r))

    # 5. unknown action returns structured error
    r = execute("definitely_not_real")
    check("unknown action errors", "error" in r, str(r))

    server.stop()

    if failures:
        print(f"\nFAILED: {len(failures)} check(s): {', '.join(failures)}")
        return 1
    print("\nAll checks passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
