#!/usr/bin/env python3
"""
test_obs.py — smoke tests for the OBS bridge.

Boots the JSON-RPC server on a free port and exercises the RPC surface. The
obs-websocket client is faked (no real OBS needed) so the action layer can be
tested without a running OBS.

Usage:
    python3 test_obs.py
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
    return rpc(port, "obs.execute", {"action": name, "params": params or {}})


def main():
    # Fake the obs client BEFORE importing the methods module.
    import obs_client

    class FakeClient:
        def __init__(self, *a, **k):
            self.is_connected = True

        def start(self):
            pass

        def stop(self):
            pass

        def register_event_callback(self, cb):
            pass

        def request(self, request_type, **params):
            # Return a canned response keyed by request type.
            if request_type == "GetVersion":
                return {"obsVersion": "30.0.0", "obsWebSocketVersion": "5.4.0"}
            if request_type == "GetSceneList":
                return {"scenes": [{"sceneName": "Intro"}, {"sceneName": "Game"}]}
            if request_type == "GetCurrentProgramScene":
                return {"currentProgramSceneName": "Game"}
            if request_type == "GetInputList":
                return {"inputs": [{"inputName": "Mic/Aux"}]}
            if request_type == "GetSceneItemList":
                return {"sceneItems": [{"sourceName": "Mic/Aux", "sceneItemId": 1}]}
            return {"ok": True}

    obs_client.ObsClient = FakeClient

    import obs_methods
    # obs_methods imports ObsClient by name, so patch that reference too.
    obs_methods.ObsClient = FakeClient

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
    check("rpc.discover lists execute", "obs.execute" in methods)
    check("rpc.discover advertises websocket",
          "websocket" in disc["result"].get("transport", []))

    acts = rpc(port, "obs.list_actions")["result"]
    check("list_actions returns surface", "set_current_scene" in acts and "start_recording" in acts)

    unknown = rpc(port, "nope.method")
    check("unknown method -> -32601", unknown["error"]["code"] == -32601)

    print("actions:")
    v = action(port, "get_version")["result"]
    check("get_version", v.get("obsVersion") == "30.0.0")

    scenes = action(port, "list_scenes")["result"]
    check("list_scenes", len(scenes.get("scenes", [])) == 2)

    switch = action(port, "set_current_scene", {"name": "Game"})["result"]
    check("set_current_scene", "error" not in switch)

    mute = action(port, "set_source_muted", {"name": "Mic/Aux", "muted": True})["result"]
    check("set_source_muted", "error" not in mute)

    vis = action(port, "set_source_visible", {"name": "Mic/Aux", "visible": False})["result"]
    check("set_source_visible", "error" not in vis)

    rec = action(port, "start_recording")["result"]
    check("start_recording", "error" not in rec)

    bad = action(port, "frobnicate")["result"]
    check("unknown action -> hint", "hint" in bad)

    missing = action(port, "set_current_scene", {})["result"]
    check("missing param -> error", "error" in missing)

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
