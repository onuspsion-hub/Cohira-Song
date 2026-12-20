#!/usr/bin/env python3
"""
test_audacity.py — smoke tests for the Audacity bridge.

Boots the JSON-RPC server on a free port and exercises the RPC surface. The
named pipe is faked (no real Audacity needed) so the action layer can be tested
without a running Audacity.

Usage:
    python3 test_audacity.py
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
    return rpc(port, "audacity.execute", {"action": name, "params": params or {}})


def main():
    # Fake the pipe BEFORE importing the methods module.
    import audacity_pipe

    class FakePipe:
        def __init__(self, *a, **k):
            self.to_path = "/tmp/fake.to"
            self.is_connected = True

        def connect(self):
            return self

        def close(self):
            pass

        def send(self, command):
            return f"BatchCommand finished: OK\n"

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

    audacity_pipe.AudacityPipe = FakePipe

    import audacity_methods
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
    check("rpc.discover lists execute", "audacity.execute" in methods)
    check("rpc.discover transport http", "http" in disc["result"].get("transport", []))

    acts = rpc(port, "audacity.list_actions")["result"]
    check("list_actions returns surface", "import_audio" in acts and "normalize" in acts)

    unknown = rpc(port, "nope.method")
    check("unknown method -> -32601", unknown["error"]["code"] == -32601)

    print("actions:")
    p = action(port, "ping")["result"]
    check("ping ok", p.get("ok") is True)

    imp = action(port, "import_audio", {"path": "/tmp/x.wav"})["result"]
    check("import_audio ok", imp.get("ok") is True)

    norm = action(port, "normalize", {"peak_level": -1.0})["result"]
    check("normalize ok", norm.get("ok") is True)

    exp = action(port, "export_audio", {"path": "/tmp/out.mp3"})["result"]
    check("export_audio ok", exp.get("ok") is True)

    bad = action(port, "frobnicate")["result"]
    check("unknown action -> hint", "hint" in bad)

    missing = action(port, "import_audio", {})["result"]
    check("missing param -> error", "error" in missing)

    # Verify the command strings are built correctly (via a recording fake).
    recorded = []
    class RecordingPipe(FakePipe):
        def send(self, command):
            recorded.append(command)
            return "BatchCommand finished: OK\n"
    # audacity_methods imported AudacityPipe by name, so patch that reference too.
    audacity_methods.AudacityPipe = RecordingPipe
    audacity_methods._pipe = None  # reset so a new pipe is created
    action(port, "tone", {"frequency": 440.0, "duration": 5.0})
    check("tone builds Tone: command", any("Tone:" in c and "Frequency=440.0" in c for c in recorded))

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
