#!/usr/bin/env python3
"""
test_jupyter.py — smoke tests for the Jupyter bridge.

Boots the JSON-RPC server on a free port and exercises the RPC surface. The
Jupyter REST client and kernel client are faked (no real Jupyter needed).

Usage:
    python3 test_jupyter.py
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


def action(port, name, params=None):
    return rpc(port, "jupyter.execute", {"action": name, "params": params or {}})


def main():
    # Fake the REST client BEFORE importing the methods module.
    import jupyter_client

    class FakeRest:
        def __init__(self, *a, **k):
            pass

        def get(self, path, **params):
            if path == "/api/":
                return {"version": "2.14.0"}
            if path == "/api/kernelspecs":
                return {"default": "python3", "kernelspecs": {"python3": {}}}
            if path == "/api/kernels":
                return [{"id": "k1", "name": "python3"}]
            if path.startswith("/api/contents"):
                return {"name": "x.ipynb", "type": "notebook", "content": {}}
            return {}

        def post(self, path, json_body=None):
            if path == "/api/kernels":
                return {"id": "k1", "name": json_body.get("name", "python3")}
            if path == "/api/sessions":
                return {"id": "s1"}
            return {}

        def put(self, path, json_body=None):
            return {"name": "x.ipynb"}

        def delete(self, path):
            return None

        def request(self, method, path, **kwargs):
            return {}

    class FakeKernel:
        def __init__(self, *a, **k):
            pass

        def execute(self, code, timeout=60.0):
            return {"text": "2\n", "result": {"text/plain": "2"},
                    "data": None, "error": None}

    jupyter_client.JupyterRestClient = FakeRest
    jupyter_client.KernelClient = FakeKernel

    import jupyter_methods
    jupyter_methods.JupyterRestClient = FakeRest
    jupyter_methods.KernelClient = FakeKernel

    import app as app_module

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
    check("rpc.discover lists execute", "jupyter.execute" in methods)

    acts = rpc(port, "jupyter.list_actions")["result"]
    check("list_actions returns surface", "execute" in acts and "start_kernel" in acts)

    unknown = rpc(port, "nope.method")
    check("unknown method -> -32601", unknown["error"]["code"] == -32601)

    print("actions:")
    v = action(port, "get_version")["result"]
    check("get_version", v.get("version") == "2.14.0")

    specs = action(port, "list_kernelspecs")["result"]
    check("list_kernelspecs", specs.get("default") == "python3")

    k = action(port, "start_kernel", {"name": "python3"})["result"]
    check("start_kernel", k.get("id") == "k1")

    ex = action(port, "execute", {"code": "1 + 1"})["result"]
    check("execute returns result", ex.get("result", {}).get("text/plain") == "2")

    nb = action(port, "read_notebook", {"path": "x.ipynb"})["result"]
    check("read_notebook", nb.get("type") == "notebook")

    bad = action(port, "frobnicate")["result"]
    check("unknown action -> hint", "hint" in bad)

    missing = action(port, "execute", {})["result"]
    check("missing param -> error", "error" in missing)

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
