#!/usr/bin/env python3
"""test_monaco.py — end-to-end smoke test for the Monaco tool.

Boots the real server on a free port with a throwaway data directory, then
exercises:

  * the JSON-RPC surface (rpc.discover, rpc.ping, monaco.list_actions),
  * every action in the unified `monaco.execute` entry point,
  * optimistic concurrency (base_version → version_conflict),
  * the shared-store contract (a "human" edit through the same store the
    editor uses, and the model seeing it),
  * the WebSocket push path (subscribe, notify-off silence, notify-on push),
  * static asset serving (index.html + the vendored Monaco build),
  * persistence across a store reload.

Usage:
    python test_monaco.py
"""

import json
import os
import shutil
import socket
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

_TMP = tempfile.mkdtemp(prefix="monaco-test-")
os.environ["MONACO_DATA_DIR"] = _TMP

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


def post(port, payload, path="/"):
    body = json.dumps(payload).encode()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}{path}",
        data=body,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        return json.loads(resp.read())


def rpc(port, method, params=None, rid=1):
    return post(port, {"jsonrpc": "2.0", "id": rid, "method": method,
                       "params": params or {}})


def act(port, action, params=None):
    out = rpc(port, "monaco.execute", {"action": action, "params": params or {}})
    return out.get("result", out)


def get(port, path):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=10) as r:
        return r.status, r.headers.get("Content-Type", ""), r.read()


def main():
    port = free_port()
    sys.argv = ["app.py", "--port", str(port)]

    import app as monaco_app
    from monaco_methods import get_store

    t = threading.Thread(target=monaco_app.serve, args=(port,), daemon=True)
    t.start()

    for _ in range(60):
        try:
            get(port, "/health")
            break
        except Exception:
            time.sleep(0.1)

    print("\n── JSON-RPC surface ──")
    check("rpc.ping", rpc(port, "rpc.ping")["result"].get("pong") is True)
    disc = rpc(port, "rpc.discover")["result"]
    names = [m["name"] for m in disc["methods"]]
    check("rpc.discover lists monaco.execute", "monaco.execute" in names)
    check("rpc.discover advertises websocket", "websocket" in disc.get("transport", []))
    actions = rpc(port, "monaco.list_actions")["result"]
    check("list_actions returns 18 actions", len(actions) == 18)
    check("list_actions has descriptions", all(a.get("description") for a in actions))
    check("unknown method -> -32601",
          rpc(port, "nope.nope").get("error", {}).get("code") == -32601)

    print("\n── create / read / edit ──")
    r = act(port, "create_document", {"title": "demo.py", "language": "python",
                                      "content": "x = 1\ny = 2\n"})
    check("create_document", r.get("ok") and r.get("doc_id"))
    doc = r["doc_id"]

    r = act(port, "get_content", {"doc_id": doc})
    check("get_content returns content", r.get("content") == "x = 1\ny = 2\n")
    check("get_content returns version 1", r.get("version") == 1)

    r = act(port, "list_documents")
    check("list_documents shows it active", r.get("active_id") == doc)

    r = act(port, "apply_edit", {"doc_id": doc, "old_text": "x = 1",
                                 "new_text": "x = 42", "base_version": 1})
    check("apply_edit (text mode)", r.get("ok") and r.get("version") == 2)
    check("apply_edit reports matched_line", r.get("matched_line") == 1)

    r = act(port, "apply_edit", {"doc_id": doc, "old_text": "nope", "new_text": "z"})
    check("apply_edit missing text -> not_found", r.get("code") == "not_found")
    check("apply_edit missing text has hint", bool(r.get("hint")))

    r = act(port, "apply_edit", {"doc_id": doc, "start_line": 2, "end_line": 2,
                                 "new_text": "y = 99"})
    check("apply_edit (line mode)", r.get("ok") and r.get("matched_line") == 2)

    r = act(port, "get_lines", {"doc_id": doc, "start_line": 1, "end_line": 2})
    check("get_lines returns the slice",
          r.get("lines") == ["x = 42", "y = 99"])

    r = act(port, "search_document", {"doc_id": doc, "query": "y = 99"})
    check("search_document finds it", r.get("count") == 1 and r["matches"][0]["line"] == 2)

    r = act(port, "insert_text", {"doc_id": doc, "line": 1, "column": 1, "text": "# top\n"})
    check("insert_text at a position", r.get("inserted_at") == {"line": 1, "column": 1})
    check("insert_text changed the content",
          act(port, "get_content", {"doc_id": doc})["content"].startswith("# top\n"))

    print("\n── optimistic concurrency ──")
    r = act(port, "apply_edit", {"doc_id": doc, "old_text": "# top",
                                 "new_text": "# bottom", "base_version": 1})
    check("stale base_version -> version_conflict", r.get("code") == "version_conflict")
    check("conflict carries a hint", bool(r.get("hint")))
    ver = act(port, "get_content", {"doc_id": doc})["version"]
    r = act(port, "apply_edit", {"doc_id": doc, "old_text": "# top",
                                 "new_text": "# bottom", "base_version": ver})
    check("re-read then re-apply succeeds", r.get("ok") and r.get("version") == ver + 1)

    print("\n── whole-file write ──")
    r = act(port, "write_content", {"doc_id": doc, "content": "print('rewritten')\n"})
    check("write_content replaces everything", r.get("ok"))
    r2 = act(port, "write_content", {"doc_id": doc, "content": "print('rewritten')\n"})
    check("write_content with same content is a no-op", r2.get("version") == r.get("version"))

    print("\n── the human's half of the store ──")
    store = get_store()
    # The editor writes to the same DocumentStore through the WebSocket handler.
    store.update_content(doc, "print('human edited this')\n", source="human")
    r = act(port, "get_content", {"doc_id": doc})
    check("model reads the human's edit", r.get("content") == "print('human edited this')\n")
    check("the edit bumped the version", r.get("version") == r2.get("version") + 1)

    live = store.set_cursor(doc, 1, 7)
    r = act(port, "get_cursor", {"doc_id": doc})
    check("get_cursor reports the human's cursor",
          r.get("cursor", {}).get("line") == 1 and r["cursor"].get("column") == 7)
    check("get_cursor reports ui_attached", r.get("ui_attached") is False)

    r = act(port, "insert_text", {"doc_id": doc, "text": "# at cursor\n"})
    check("insert_text with no line uses the human's cursor",
          r.get("inserted_at") == {"line": 1, "column": 7})
    check("the cursor insert landed in the text",
          "# at cursor" in act(port, "get_content", {"doc_id": doc})["content"])

    print("\n── file binding ──")
    target = Path(_TMP) / "bound.py"
    r = act(port, "save_file", {"doc_id": doc, "path": str(target)})
    check("save_file writes the file", r.get("ok") and target.is_file())
    check("the file has the buffer text", target.read_text() == act(port, "get_content", {"doc_id": doc})["content"])
    check("save clears dirty", act(port, "get_content", {"doc_id": doc})["dirty"] is False)

    r = act(port, "open_file", {"path": str(target)})
    check("open_file reuses the already-open document", r.get("doc_id") == doc)

    other = Path(_TMP) / "fresh.md"
    other.write_text("# hello\n")
    r = act(port, "open_file", {"path": str(other)})
    check("open_file infers the language", r.get("language") == "markdown")
    check("open_file creates a new document", r.get("doc_id") != doc)

    r = act(port, "open_file", {"path": str(Path(_TMP) / "missing.txt")})
    check("open_file on a missing file -> not_found", r.get("code") == "not_found")

    print("\n── managing documents ──")
    r = act(port, "set_language", {"doc_id": doc, "language": "javascript"})
    check("set_language", r.get("language") == "javascript")
    r = act(port, "rename_document", {"doc_id": doc, "title": "renamed.py"})
    check("rename_document", r.get("title") == "renamed.py")
    r = act(port, "set_active_document", {"doc_id": doc})
    check("set_active_document", r.get("active_id") == doc)
    r = act(port, "delete_document", {"doc_id": doc})
    check("delete_document removes the buffer", r.get("deleted") == doc)
    check("delete_document does not touch the file", target.is_file())

    print("\n── errors ──")
    r = act(port, "no_such_action")
    check("unknown action is an error dict", "error" in r and "hint" in r)
    r = act(port, "get_content", {"doc_id": "ghost"})
    check("get_content on a missing doc -> not_found", r.get("code") == "not_found")
    r = rpc(port, "monaco.execute", {"params": {}})["error"]
    check("missing action -> -32602", r.get("code") == -32602)

    print("\n── file browser (the Open dialog) ──")
    status, _, body = get(port, "/api/browse")
    listing = json.loads(body)
    check("/api/browse lists a directory", status == 200 and "entries" in listing)
    check("/api/browse reports the path and parent",
          listing.get("path") and "parent" in listing)

    status, _, body = get(port, "/api/browse?path=" + urllib.parse.quote(_TMP))
    listing = json.loads(body)
    names = [e["name"] for e in listing.get("entries", [])]
    check("/api/browse?path= lists that directory", "bound.py" in names)
    check("/api/browse marks directories", any(e["is_dir"] for e in listing["entries"]))
    check("/api/browse hides dotfiles", not any(n.startswith(".") for n in names))

    try:
        get(port, "/api/browse?path=" + urllib.parse.quote(str(Path(_TMP) / "nope")))
        check("/api/browse on a missing dir -> 404", False)
    except urllib.error.HTTPError as e:
        check("/api/browse on a missing dir -> 404", e.code == 404)

    print("\n── static assets ──")
    status, ctype, body = get(port, "/")
    check("index.html is served", status == 200 and b"Monaco" in body)
    status, _, body = get(port, "/vendor/vs/loader.js")
    check("the vendored Monaco loader is served", status == 200 and len(body) > 1000)
    status, _, body = get(port, "/vendor/vs/editor/editor.main.js")
    check("the vendored Monaco editor is served", status == 200 and len(body) > 100000)
    status, _, body = get(port, "/app.js")
    check("the UI client is served", status == 200 and b"MonacoEnvironment" in body)
    try:
        get(port, "/../../etc/passwd")
        check("path traversal is blocked", False)
    except urllib.error.HTTPError as e:
        check("path traversal is blocked", e.code in (403, 404))

    print("\n── WebSocket push ──")
    try:
        import asyncio
        import websockets

        async def ws_check():
            async with websockets.connect(f"ws://127.0.0.1:{port}") as ws:
                await ws.send(json.dumps({"jsonrpc": "2.0", "id": "s1",
                                          "method": "monaco.subscribe", "params": {}}))
                reply = json.loads(await asyncio.wait_for(ws.recv(), 3))
                ok_sub = reply.get("result", {}).get("subscribed") is True

                # notify off (default) -> a human edit must NOT push
                store.set_notifications(False)
                store.update_content(
                    act(port, "list_documents")["active_id"], "a", source="human")
                try:
                    await asyncio.wait_for(ws.recv(), 0.8)
                    silent = False
                except asyncio.TimeoutError:
                    silent = True

                # notify on -> the next human edit pushes
                store.set_notifications(True)
                store.update_content(
                    act(port, "list_documents")["active_id"], "b", source="human")
                try:
                    pushed = json.loads(await asyncio.wait_for(ws.recv(), 3))
                    pushed_ok = pushed.get("method") == "monaco.document_changed"
                except asyncio.TimeoutError:
                    pushed_ok = False
                return ok_sub, silent, pushed_ok

        ok_sub, silent, pushed_ok = asyncio.new_event_loop().run_until_complete(ws_check())
        check("WebSocket subscribe is acknowledged", ok_sub)
        check("no push while notifications are off", silent)
        check("human edit pushes when notifications are on", pushed_ok)
    except ImportError:
        check("websockets available for the push test", False)

    print("\n── persistence ──")
    from monaco_store import DocumentStore
    reloaded = DocumentStore(data_dir=_TMP)
    ids = {d["id"] for d in reloaded.list_documents()}
    check("documents survive a store reload", len(ids) >= 1)

    print("\n── done ──")
    print(f"  {PASS} passed, {FAIL} failed")
    shutil.rmtree(_TMP, ignore_errors=True)
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
