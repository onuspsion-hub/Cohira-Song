#!/usr/bin/env python3
"""
test_vocal.py — smoke tests for the Vocal bridge.

Boots the JSON-RPC server on a free port and exercises the RPC surface. The
Whisper client and piper are faked (no real servers needed).

Usage:
    python3 test_vocal.py
"""

import json
import os
import socket
import sys
import tempfile
import threading
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

_TMP = tempfile.mkdtemp(prefix="vocal-test-")
os.environ["VOCAL_DATA_DIR"] = _TMP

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
    return rpc(port, "vocal.execute", {"action": name, "params": params or {}})


def main():
    # Fake whisper + piper BEFORE importing the methods module.
    import whisper_client
    import piper_client

    whisper_client.transcribe = lambda audio, filename, config: {"text": "hello world"}
    piper_client.synthesize = lambda text, config: {"audio": b"RIFFfakewav"}

    import vocal_methods
    # vocal_methods imports these by name, so patch those references too.
    vocal_methods.whisper_transcribe = lambda audio, filename, config: {"text": "hello world"}
    vocal_methods.piper_synthesize = lambda text, config: {"audio": b"RIFFfakewav"}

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
    check("rpc.discover lists execute", "vocal.execute" in methods)
    check("rpc.discover advertises websocket",
          "websocket" in disc["result"].get("transport", []))

    acts = rpc(port, "vocal.list_actions")["result"]
    check("list_actions returns surface", "speak" in acts and "get_log" in acts)

    unknown = rpc(port, "nope.method")
    check("unknown method -> -32601", unknown["error"]["code"] == -32601)

    print("actions:")
    sp = action(port, "speak", {"text": "Hello!"})["result"]
    check("speak ok", sp.get("ok") is True)

    log = action(port, "get_log")["result"]
    check("get_log has ai entry", len(log.get("log", [])) == 1)
    check("log entry speaker ai", log["log"][0]["speaker"] == "ai")

    cfg = action(port, "get_config")["result"]
    check("get_config default tts browser", cfg.get("tts_engine") == "browser")

    setc = action(port, "set_config", {"whisper_url": "http://127.0.0.1:8080"})["result"]
    check("set_config", setc.get("whisper_url") == "http://127.0.0.1:8080")

    tw = action(port, "test_whisper")["result"]
    check("test_whisper ok", tw.get("ok") is True)

    # piper path
    action(port, "set_config", {"tts_engine": "piper", "piper_model": "/tmp/x.onnx"})
    sp2 = action(port, "speak", {"text": "Hi"})["result"]
    check("piper speak ok", sp2.get("engine") == "piper")

    bad = action(port, "frobnicate")["result"]
    check("unknown action -> hint", "hint" in bad)

    missing = action(port, "speak", {})["result"]
    check("missing param -> error", "error" in missing)

    print("whisper server control:")
    st = action(port, "whisper_status")["result"]
    check("whisper_status not running", st.get("running") is False)

    # start without a model → error
    start_err = action(port, "whisper_start")["result"]
    check("whisper_start without model -> error", "error" in start_err)

    # stop when not running → ok
    stop = action(port, "whisper_stop")["result"]
    check("whisper_stop when not running -> ok", stop.get("ok") is True)

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
