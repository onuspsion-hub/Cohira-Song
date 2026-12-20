#!/usr/bin/env python3
"""
test_codeview.py — smoke tests for the CodeView viewer bridge.

Boots the viewer server on a free port and exercises the RPC + static + proxy
surface. The orchestrator proxy is faked (no real Song needed).

Usage:
    python3 test_codeview.py
"""

import json
import socket
import sys
import threading
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

PASS = 0
FAIL = 0


def check(label, cond):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}")


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def rpc(port, method, params=None, rid=1):
    body = json.dumps({"jsonrpc": "2.0", "id": rid, "method": method,
                       "params": params or {}}).encode()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/", data=body,
        headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read())


def http_get(port, path):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=10) as resp:
        return resp.status, resp.headers.get("Content-Type"), resp.read()


def main():
    # Fake the orchestrator proxy BEFORE importing app.
    import app as app_module

    app_module.proxy_get = lambda path: json.dumps({
        "workspaces": [{"name": "main.py", "path": "/x/main.py", "lineCount": 10, "modified": True}]
    }).encode() if path == "/codeview/workspaces" else json.dumps({"content": "print('hi')\n"}).encode()

    port = free_port()
    t = threading.Thread(target=app_module.serve, args=(port,), daemon=True)
    t.start()

    for _ in range(50):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                break
        except OSError:
            time.sleep(0.1)

    print(f"server on port {port}\n")

    print("json-rpc:")
    ping = rpc(port, "rpc.ping")
    check("rpc.ping", ping.get("result", {}).get("pong") is True)

    disc = rpc(port, "rpc.discover")
    methods = [m["name"] for m in disc["result"]["methods"]]
    check("rpc.discover lists execute", "codeview.execute" in methods)

    unknown = rpc(port, "nope.method")
    check("unknown method -> -32601", unknown["error"]["code"] == -32601)

    print("proxy + static:")
    status, ctype, body = http_get(port, "/api/workspaces")
    data = json.loads(body)
    check("workspaces proxy", status == 200 and len(data["workspaces"]) == 1)

    status, ctype, body = http_get(port, "/api/content?name=main.py")
    data = json.loads(body)
    check("content proxy", status == 200 and data["content"] == "print('hi')\n")

    status, ctype, body = http_get(port, "/")
    check("GET / serves index.html", status == 200 and b"CodeView" in body)

    status, ctype, body = http_get(port, "/app.js")
    check("GET /app.js", status == 200 and b"codeview-changed" in body)

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
