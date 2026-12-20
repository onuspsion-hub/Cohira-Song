#!/usr/bin/env python3
"""
test_rpc.py — end-to-end smoke test for the AIMail JSON-RPC server.

Boots the real server on a free port (with a throwaway data dir), then exercises
the HTTP JSON-RPC surface, static UI serving, and the WebSocket push channel.

Requires the `websockets` package (for the WS client). If it is missing, the
HTTP/static checks still run and the WS check is skipped.

Usage:
    python3 test_rpc.py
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

_TMP = tempfile.mkdtemp(prefix="aimail-rpc-test-")
os.environ["AIMAIL_DATA_DIR"] = _TMP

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
    return rpc(port, "aimail.execute", {"action": name, "params": params or {}})


def http_get(port, path):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=10) as resp:
        return resp.status, resp.headers.get("Content-Type"), resp.read()


def main():
    import store
    store.init_db()

    import rpc_server

    port = free_port()
    t = threading.Thread(target=rpc_server.serve, args=(port,), daemon=True)
    t.start()

    # Wait for the server to accept connections.
    for _ in range(50):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                break
        except OSError:
            time.sleep(0.1)

    print(f"server on port {port}\n")

    # ── JSON-RPC core ──────────────────────────────────────────────────────
    print("json-rpc:")
    ping = rpc(port, "rpc.ping")
    check("rpc.ping", ping.get("result", {}).get("pong") is True)

    disc = rpc(port, "rpc.discover")
    methods = [m["name"] for m in disc["result"]["methods"]]
    check("rpc.discover lists execute", "aimail.execute" in methods)
    check("rpc.discover advertises websocket",
          "websocket" in disc["result"].get("transport", []))

    acts = rpc(port, "aimail.list_actions")["result"]
    check("list_actions returns surface", "list_accounts" in acts and "send" in acts)

    unknown = rpc(port, "nope.method")
    check("unknown method -> -32601", unknown["error"]["code"] == -32601)

    # ── action layer over RPC ──────────────────────────────────────────────
    print("actions:")
    accounts = action(port, "list_accounts")["result"]
    check("list_accounts empty", accounts["count"] == 0)

    bad = action(port, "get_message", {"account_id": "nope", "uid": 1})["result"]
    check("unknown account -> structured error", "error" in bad)

    unknown_action = action(port, "frobnicate")["result"]
    check("unknown action -> hint", "hint" in unknown_action)

    # Add an account (no network needed — just stores it).
    added = action(port, "add_account", {
        "name": "Test", "email": "me@example.com",
        "imap_host": "imap.example.com", "smtp_host": "smtp.example.com",
        "username": "me@example.com", "password": "hunter2",
    })["result"]
    check("add_account", added.get("status") == "added")
    aid = added["account_id"]

    accounts = action(port, "list_accounts")["result"]
    check("account now listed", accounts["count"] == 1)
    check("account hides secret", "password" not in json.dumps(accounts))

    # Draft + send-request flow (no SMTP — send only creates a pending row).
    d = action(port, "draft", {
        "account_id": aid, "to": ["you@example.com"],
        "subject": "Hi", "body_html": "<p>Hello</p>",
    })["result"]
    check("draft created", d.get("status") == "draft")
    did = d["draft_id"]

    s = action(port, "send", {"draft_id": did})["result"]
    check("send returns pending_confirmation", s.get("status") == "pending_confirmation")
    check("send did NOT send", "message_id" not in s)
    cid = s["confirmation_id"]

    pending = action(port, "list_pending_sends")["result"]
    check("pending send listed", pending["count"] == 1)

    cancelled = action(port, "cancel_send", {"confirmation_id": cid})["result"]
    check("cancel_send", cancelled.get("status") == "cancelled")
    check("no pending after cancel", action(port, "list_pending_sends")["result"]["count"] == 0)

    # ── static UI ──────────────────────────────────────────────────────────
    print("static ui:")
    status, ctype, body = http_get(port, "/")
    check("GET / serves index.html", status == 200 and b"AIMail" in body)
    check("index content-type html", "text/html" in (ctype or ""))
    check("index has four panes", b"pane-accounts" in body and b"pane-view" in body)
    check("index has confirm banner", b"confirm-banner" in body)
    check("index has compose", b"compose-view" in body)

    status, ctype, body = http_get(port, "/app.js")
    check("GET /app.js", status == 200 and b"aimail.execute" in body)
    check("app.js handles push", b"aimail.new_message" in body)

    status, ctype, body = http_get(port, "/styles.css")
    check("GET /styles.css", status == 200 and b"--bg" in body)

    try:
        http_get(port, "/../store.py")
        check("path traversal blocked", False)
    except urllib.error.HTTPError as e:
        check("path traversal blocked", e.code in (403, 404))

    # ── sanitized message rendering ─────────────────────────────────────────
    print("sanitize:")
    store.upsert_message(
        aid, "INBOX", 500,
        subject="Danger", from_addr="x@y.com", date_utc=1_700_000_000.0,
        body_html='<p>Hi</p><script>alert(1)</script><img src="http://tracker/x.gif">',
        body_text="Hi", body_loaded=True,
    )
    raw = action(port, "get_message", {"account_id": aid, "uid": 500})["result"]
    check("raw get_message keeps script", "<script" in (raw["message"]["body_html"] or ""))

    clean = action(port, "get_message",
                   {"account_id": aid, "uid": 500, "sanitize": True})["result"]
    html = clean["message"]["body_html"] or ""
    check("sanitized strips script", "<script" not in html.lower())
    check("sanitized strips remote image", "tracker" not in html)
    check("sanitized keeps safe content", "Hi" in html)

    # ── WebSocket push ─────────────────────────────────────────────────────
    print("websocket:")
    try:
        import asyncio
        import websockets  # type: ignore

        received = []

        async def ws_client():
            async with websockets.connect(f"ws://127.0.0.1:{port}/ws") as ws:
                # Trigger a push by adding another account.
                await asyncio.get_event_loop().run_in_executor(
                    None, lambda: action(port, "add_account", {
                        "name": "Second", "email": "two@example.com",
                        "imap_host": "imap.example.com", "smtp_host": "smtp.example.com",
                        "username": "two@example.com", "password": "pw",
                    }))
                try:
                    msg = await asyncio.wait_for(ws.recv(), timeout=5)
                    received.append(json.loads(msg))
                except asyncio.TimeoutError:
                    pass

        asyncio.run(ws_client())
        check("ws push received", len(received) == 1)
        if received:
            check("ws push is state_changed",
                  received[0].get("method") == "aimail.state_changed")
    except ImportError:
        print("  skip websockets not installed")

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
