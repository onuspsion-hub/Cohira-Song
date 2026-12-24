#!/usr/bin/env python3
"""
app.py — Monaco tool bridge (SONG entry point).

One process, one port, three faces:

  * HTTP JSON-RPC 2.0   — SONG calls `monaco.execute(action, params)` here.
  * HTTP static         — serves the Monaco editor web UI (web/ + vendor/).
  * WebSocket           — the human's editor connects to /ws/ui and stays in
                          sync with the same DocumentStore the model writes to.

That shared store is the whole point: the model and the human are editing the
same buffers, and either side sees the other's changes.

Environment variables:
  Cohira_BRIDGE_PORT — port this server listens on (SONG-assigned).
  MONACO_DATA_DIR    — where documents are persisted (default ~/.song_monaco).
  MONACO_LOG_LEVEL   — DEBUG | INFO | WARNING | ERROR.
"""

from __future__ import annotations

import asyncio
import json
import logging
import mimetypes
import os
import signal
import sys
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))

import monaco_methods
from monaco_methods import ACTIONS, ACTION_DESCRIPTIONS, execute, get_store
from monaco_store import StoreError

DEFAULT_PORT = 7351
VERSION = "1.0.0"

ROOT = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
VENDOR_DIR = ROOT / "vendor"

ERR_PARSE = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL = -32603


def _configure_logging() -> None:
    level = os.environ.get("MONACO_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="[Monaco] %(levelname)s %(name)s: %(message)s",
    )


# ── method descriptors (rpc.discover) ────────────────────────────────────────

def _methods() -> List[Dict[str, Any]]:
    return [
        {
            "name": "monaco.execute",
            "description": (
                "Operate the shared Monaco editor. Single entry point for "
                "creating, reading, editing and saving documents that the human "
                "is looking at in the Monaco panel. Pass an `action` name and a "
                "`params` object. Actions: "
                + ", ".join(sorted(ACTIONS))
                + ". Typical loop: list_documents → get_content → apply_edit "
                "(or write_content) → save_file. Pass `base_version` (the "
                "version you read) so a concurrent human edit is reported as a "
                "conflict instead of being silently overwritten. "
                "Call monaco.list_actions for one-line descriptions and read the "
                "bundled tooldocs for the full parameter reference."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "Operation name, e.g. 'get_content'.",
                    },
                    "params": {
                        "type": "object",
                        "description": (
                            "Keyword arguments for the action. E.g. "
                            "get_content: {doc_id}; apply_edit: {doc_id, "
                            "old_text, new_text, base_version}; write_content: "
                            "{doc_id, content, base_version}; create_document: "
                            "{title, language, content}; open_file: {path}."
                        ),
                    },
                },
                "required": ["action"],
            },
        },
        {
            "name": "monaco.list_actions",
            "description": (
                "List every Monaco action with a one-line description of what it does."
            ),
            "params": {"type": "object", "properties": {}},
        },
    ]


# ── JSON-RPC dispatch ────────────────────────────────────────────────────────

def _response(rid: Any, result: Any = None, error: Optional[Dict[str, Any]] = None) -> bytes:
    resp: Dict[str, Any] = {"jsonrpc": "2.0", "id": rid}
    if error is not None:
        resp["error"] = error
    else:
        resp["result"] = result
    return json.dumps(resp).encode("utf-8")


def handle_jsonrpc(raw: bytes) -> bytes:
    """Dispatch one JSON-RPC request body; return the response body bytes."""
    try:
        req = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return _response(None, error={"code": ERR_PARSE, "message": "Parse error"})

    if isinstance(req, list):
        if not req:
            return _response(None, error={"code": ERR_INVALID_REQUEST,
                                          "message": "Empty batch"})
        parts = []
        for item in req:
            body = handle_jsonrpc(json.dumps(item).encode("utf-8"))
            parsed = json.loads(body)
            if parsed.get("id") is not None or "error" in parsed:
                parts.append(parsed)
        return json.dumps(parts).encode("utf-8")

    if not isinstance(req, dict):
        return _response(None, error={"code": ERR_INVALID_REQUEST,
                                      "message": "Request must be an object"})

    rid = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}
    if not isinstance(params, dict):
        return _response(rid, error={"code": ERR_INVALID_PARAMS,
                                     "message": "params must be an object"})

    try:
        if method == "rpc.ping":
            result: Any = {"pong": True, "server": "monaco", "version": VERSION}
        elif method == "rpc.discover":
            result = {"methods": _methods(), "transport": ["http", "websocket"]}
        elif method == "rpc.list_methods":
            result = [m["name"] for m in _methods()]
        elif method == "rpc.get_method_info":
            name = params.get("name")
            found = next((m for m in _methods() if m["name"] == name), None)
            if found is None:
                return _response(rid, error={"code": ERR_INVALID_PARAMS,
                                             "message": f"Unknown method: {name}"})
            result = found
        elif method == "monaco.list_actions":
            result = monaco_methods.list_actions()
        elif method == "monaco.execute":
            action = params.get("action")
            if not action:
                return _response(rid, error={"code": ERR_INVALID_PARAMS,
                                             "message": "Missing 'action'"})
            result = execute(action, params.get("params") or {})
        elif method in ("events.subscribe", "monaco.subscribe"):
            # SONG subscribes over the WebSocket; acknowledge so the client's
            # promise resolves. (Push delivery is described in _on_store_event.)
            result = {"subscribed": True}
        elif method in ("events.unsubscribe", "monaco.unsubscribe"):
            result = {"unsubscribed": True}
        else:
            return _response(rid, error={"code": ERR_METHOD_NOT_FOUND,
                                         "message": f"Method not found: {method}"})
    except Exception as exc:  # defensive
        logging.getLogger("monaco.app").exception("rpc %s failed", method)
        return _response(rid, error={"code": ERR_INTERNAL, "message": str(exc)})

    return _response(rid, result=result)


# ── WebSocket clients ────────────────────────────────────────────────────────

class _WsConn:
    """One WebSocket client: either SONG's push listener or the human's editor."""

    __slots__ = ("proto", "transport", "kind")

    def __init__(self, proto: Any, transport: Any, kind: str):
        self.proto = proto
        self.transport = transport
        self.kind = kind  # "ui" (the editor) or "song" (push listener)


_ui_clients: set = set()
_song_clients: set = set()
_loop: Optional[asyncio.AbstractEventLoop] = None


def _flush(conn: _WsConn) -> None:
    for chunk in conn.proto.data_to_send():
        if chunk:
            conn.transport.write(chunk)
        else:
            if conn.transport.can_write_eof():
                try:
                    conn.transport.write_eof()
                except Exception:
                    pass
            else:
                conn.transport.close()


def _send(conn: _WsConn, message: Dict[str, Any]) -> None:
    try:
        conn.proto.send_text(json.dumps(message).encode("utf-8"))
        _flush(conn)
    except Exception:
        _drop(conn)


def _drop(conn: _WsConn) -> None:
    if conn.kind == "ui":
        if conn in _ui_clients:
            _ui_clients.discard(conn)
            get_store().ui_attached(-1)
    else:
        _song_clients.discard(conn)


def _broadcast_ui(message: Dict[str, Any]) -> None:
    for conn in list(_ui_clients):
        _send(conn, message)


def _broadcast_song(message: Dict[str, Any]) -> None:
    """Push a JSON-RPC notification (no id) to SONG — it auto-resumes the model."""
    for conn in list(_song_clients):
        _send(conn, message)


def _on_store_event(event: Dict[str, Any]) -> None:
    """Store change → UI always; SONG only when the model asked to be told."""
    loop = _loop
    if loop is None or loop.is_closed():
        return

    store = get_store()
    payload = dict(event)

    # The editor needs the new text when the *model* changed a document.
    if payload.get("type") == "document_changed" and payload.get("source") != "human":
        try:
            payload["content"] = store.get_content(payload["doc_id"])
        except StoreError:
            pass

    loop.call_soon_threadsafe(_broadcast_ui, payload)

    # Push to the model only when the human explicitly asked to be reported on
    # (SONG auto-resumes the model on every push, so per-keystroke pushes would
    # make the model interrupt the human while they type).
    if (
        payload.get("type") == "document_changed"
        and payload.get("source") == "human"
        and store.notify_on_human_edit
    ):
        push = {
            "jsonrpc": "2.0",
            "method": "monaco.document_changed",
            "params": {
                "doc_id": payload.get("doc_id"),
                "title": payload.get("title"),
                "version": payload.get("version"),
                "chars": payload.get("chars"),
            },
        }
        loop.call_soon_threadsafe(_broadcast_song, push)


# ── UI WebSocket protocol ────────────────────────────────────────────────────

def _handle_ui_message(conn: _WsConn, text: str) -> None:
    """Apply one message from the human's editor."""
    store = get_store()
    try:
        msg = json.loads(text)
    except json.JSONDecodeError:
        return
    if not isinstance(msg, dict):
        return

    kind = msg.get("type")
    rid = msg.get("id")

    def reply(result: Any) -> None:
        if rid is not None:
            _send(conn, {"type": "rpc_result", "id": rid, "result": result})

    try:
        if kind == "hello":
            _send(conn, {"type": "snapshot", **store.snapshot()})

        elif kind == "open":
            doc = store.get(str(msg.get("doc_id")))
            _send(conn, {
                "type": "document",
                "doc_id": doc["id"],
                "title": doc["title"],
                "language": doc["language"],
                "content": doc["content"],
                "version": doc["version"],
                "dirty": doc["dirty"],
                "file_path": doc["file_path"],
            })

        elif kind == "edit":
            doc = store.update_content(
                msg["doc_id"],
                msg.get("content", ""),
                base_version=msg.get("base_version"),
                source="human",
            )
            reply({"ok": True, "version": doc["version"]})

        elif kind == "cursor":
            live = store.set_cursor(
                msg["doc_id"],
                msg.get("line", 1),
                msg.get("column", 1),
                selection_end=msg.get("selection_end"),
                source="human",
            )
            reply({"ok": True, "cursor": live})

        elif kind == "active":
            reply({"ok": True, **store.set_active(msg["doc_id"], source="human")})

        elif kind == "rpc":
            action = msg.get("action")
            params = msg.get("params") or {}
            if action in ACTIONS:
                result = execute(action, params)
            else:
                result = execute("get_status", {})
            reply(result)

        else:
            reply({"error": f"Unknown message type: {kind}"})

    except StoreError as exc:
        reply({"error": exc.message, "hint": exc.hint, "code": exc.code})
    except Exception as exc:  # defensive
        logging.getLogger("monaco.ws").exception("ui message failed")
        reply({"error": f"{type(exc).__name__}: {exc}"})


# ── HTTP request handling ────────────────────────────────────────────────────

def _parse_head(head: bytes):
    lines = head.decode("latin-1").split("\r\n")
    parts = lines[0].split(" ")
    method = parts[0]
    path = parts[1] if len(parts) > 1 else "/"
    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
    return method, path, headers


def _http(status: int, body: bytes = b"", content_type: str = "application/json") -> bytes:
    reason = {
        200: "OK", 204: "No Content", 403: "Forbidden", 404: "Not Found",
        405: "Method Not Allowed", 500: "Internal Server Error",
    }.get(status, "OK")
    head = (
        f"HTTP/1.1 {status} {reason}\r\n"
        f"Content-Type: {content_type}\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        "Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n"
        "\r\n"
    ).encode("latin-1")
    return head + body


def _browse(path: str):
    """List one directory for the Open dialog. Returns (status, ctype, body)."""
    try:
        target = Path(os.path.expanduser(path)).resolve()
    except (OSError, ValueError) as exc:
        return 400, "application/json", json.dumps({"error": str(exc)}).encode("utf-8")
    if not target.is_dir():
        return 404, "application/json", json.dumps(
            {"error": f"Not a directory: {target}"}).encode("utf-8")

    entries = []
    try:
        for child in sorted(target.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower())):
            if child.name.startswith("."):
                continue  # hidden entries are noise in a file picker
            try:
                is_dir = child.is_dir()
                size = 0 if is_dir else child.stat().st_size
            except OSError:
                continue
            entries.append({
                "name": child.name,
                "path": str(child),
                "is_dir": is_dir,
                "size": size,
            })
    except PermissionError:
        return 403, "application/json", json.dumps(
            {"error": f"Permission denied: {target}"}).encode("utf-8")

    parent = str(target.parent) if target.parent != target else None
    payload = {"path": str(target), "parent": parent, "entries": entries}
    return 200, "application/json", json.dumps(payload).encode("utf-8")


def _serve_static(path: str):
    """Serve web/ (the UI) or vendor/ (the Monaco build). Returns (status, type, body)."""
    rel = path.split("?", 1)[0].lstrip("/")
    if rel in ("", "/"):
        rel = "index.html"

    if rel.startswith("vendor/"):
        base, target = VENDOR_DIR, VENDOR_DIR / rel[len("vendor/"):]
    else:
        base, target = WEB_DIR, WEB_DIR / rel

    target = target.resolve()
    try:
        target.relative_to(base.resolve())
    except ValueError:
        return 403, "text/plain", b"Forbidden"
    if not target.is_file():
        return 404, "text/plain", b"Not Found"

    ctype, _ = mimetypes.guess_type(str(target))
    if target.suffix == ".js":
        ctype = "application/javascript"
    elif target.suffix == ".css":
        ctype = "text/css"
    elif target.suffix == ".ttf":
        ctype = "font/ttf"
    return 200, ctype or "application/octet-stream", target.read_bytes()


class DispatcherProtocol(asyncio.Protocol):
    """One TCP connection: HTTP request/response, or a WebSocket."""

    def __init__(self):
        self.transport: Any = None
        self.buffer = b""
        self.ws: Optional[_WsConn] = None
        self._head: Optional[bytes] = None
        self._body_start = 0
        self._content_length = 0
        self._method: Optional[str] = None
        self._path: Optional[str] = None
        self._headers: Dict[str, str] = {}

    def connection_made(self, transport):
        self.transport = transport

    def connection_lost(self, exc):
        if self.ws is not None:
            _drop(self.ws)
            self.ws = None

    def data_received(self, data):
        if self.ws is not None:
            self._ws_data(data)
            return

        self.buffer += data
        if self._head is None:
            idx = self.buffer.find(b"\r\n\r\n")
            if idx == -1:
                return
            self._head = self.buffer[: idx + 4]
            self._body_start = idx + 4
            self._method, self._path, self._headers = _parse_head(self._head)

            if (
                self._method == "GET"
                and self._headers.get("upgrade", "").lower() == "websocket"
            ):
                self._upgrade_ws(self._head)
                return

            self._content_length = int(self._headers.get("content-length", "0") or "0")
            if self._content_length == 0 and self._method in ("GET", "HEAD", "OPTIONS"):
                self._respond(b"")
                return

        if len(self.buffer) - self._body_start < self._content_length:
            return

        body = self.buffer[self._body_start: self._body_start + self._content_length]
        self._respond(body)

    # ── WebSocket ────────────────────────────────────────────────────────────

    def _upgrade_ws(self, head: bytes) -> None:
        from websockets.server import ServerProtocol

        path = (self._path or "/").split("?", 1)[0]
        kind = "ui" if path.startswith("/ws/ui") else "song"

        proto = ServerProtocol(origins=None)
        proto.receive_data(head)
        events = proto.events_received()
        if not events:
            self.transport.close()
            return

        response = proto.accept(events[0])
        proto.send_response(response)
        self.ws = _WsConn(proto, self.transport, kind)
        if kind == "ui":
            _ui_clients.add(self.ws)
            get_store().ui_attached(+1)
        else:
            _song_clients.add(self.ws)
        _flush(self.ws)

        if kind == "ui":
            _send(self.ws, {"type": "snapshot", **get_store().snapshot()})

    def _ws_data(self, data: bytes) -> None:
        from websockets.frames import Opcode

        conn = self.ws
        if conn is None:
            return
        conn.proto.receive_data(data)
        for event in conn.proto.events_received():
            if getattr(event, "opcode", None) is Opcode.TEXT:
                text = event.data.decode("utf-8", "replace") if isinstance(event.data, (bytes, bytearray)) else str(event.data)
                if conn.kind == "ui":
                    _handle_ui_message(conn, text)
                else:
                    _handle_song_ws_message(conn, text)
            elif getattr(event, "opcode", None) is Opcode.CLOSE:
                _drop(conn)
        _flush(conn)

    # ── HTTP ─────────────────────────────────────────────────────────────────

    def _respond(self, body: bytes) -> None:
        method = self._method
        path = self._path or "/"

        if method == "OPTIONS":
            self.transport.write(_http(204, b"", "text/plain"))
            self.transport.close()
            return

        if method == "POST":
            if path.split("?", 1)[0].startswith("/api/"):
                payload = self._handle_api_post(body)
                self.transport.write(_http(200, payload))
            else:
                self.transport.write(_http(200, handle_jsonrpc(body)))
            self.transport.close()
            return

        if method in ("GET", "HEAD"):
            clean = path.split("?", 1)[0]
            if clean == "/health" or clean == "/status":
                payload = json.dumps({
                    "service": "monaco",
                    "version": VERSION,
                    "ok": True,
                    "hint": "POST JSON-RPC 2.0 to this URL; open / for the editor.",
                }).encode("utf-8")
                self.transport.write(_http(200, payload))
            elif clean == "/api/snapshot":
                payload = json.dumps(get_store().snapshot()).encode("utf-8")
                self.transport.write(_http(200, payload))
            elif clean == "/api/browse":
                qs = urllib.parse.parse_qs(path.split("?", 1)[1] if "?" in path else "")
                target = (qs.get("path") or [None])[0]
                if not target:
                    target = os.path.expanduser("~")
                status, ctype, payload = _browse(target)
                self.transport.write(_http(status, payload, ctype))
            else:
                status, ctype, payload = _serve_static(path)
                self.transport.write(_http(status, b"" if method == "HEAD" else payload, ctype))
            self.transport.close()
            return

        self.transport.write(_http(405, b"Method Not Allowed", "text/plain"))
        self.transport.close()

    def _handle_api_post(self, body: bytes) -> bytes:
        """Small REST shim over the same store (used by the UI as a fallback)."""
        try:
            payload = json.loads(body or b"{}")
        except json.JSONDecodeError:
            return json.dumps({"error": "Invalid JSON body"}).encode("utf-8")
        action = payload.get("action")
        if not action:
            return json.dumps({"error": "Missing 'action'"}).encode("utf-8")
        return json.dumps(execute(action, payload.get("params") or {})).encode("utf-8")


def _handle_song_ws_message(conn: _WsConn, text: str) -> None:
    """SONG sends JSON-RPC requests over the WS (e.g. subscribe). Reply by id."""
    try:
        req = json.loads(text)
    except json.JSONDecodeError:
        return
    if not isinstance(req, dict) or req.get("id") is None:
        return

    rid = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    if method in ("events.subscribe", "monaco.subscribe"):
        result: Any = {"subscribed": True}
    elif method in ("events.unsubscribe", "monaco.unsubscribe"):
        result = {"unsubscribed": True}
    elif method == "rpc.ping":
        result = {"pong": True}
    elif method == "monaco.execute":
        result = execute(params.get("action"), params.get("params") or {})
    else:
        result = {"ok": True}

    _send(conn, {"jsonrpc": "2.0", "id": rid, "result": result})


# ── server lifecycle ─────────────────────────────────────────────────────────

def serve(port: int, host: str = "127.0.0.1") -> None:
    global _loop

    store = get_store()
    store.add_listener(_on_store_event)

    loop = asyncio.new_event_loop()
    _loop = loop
    asyncio.set_event_loop(loop)

    server = loop.run_until_complete(loop.create_server(DispatcherProtocol, host, port))
    print(f"[Monaco] JSON-RPC + editor UI listening on http://{host}:{port}", flush=True)
    print(f"[Monaco] Documents are stored in {store.data_dir}", flush=True)
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.close()
        loop.run_until_complete(server.wait_closed())
        loop.close()
        print("[Monaco] server stopped", flush=True)


def main() -> None:
    _configure_logging()
    log = logging.getLogger("monaco.app")

    port = DEFAULT_PORT
    if "--port" in sys.argv:
        try:
            port = int(sys.argv[sys.argv.index("--port") + 1])
        except (ValueError, IndexError):
            log.warning("Invalid --port value; using default %s", DEFAULT_PORT)
    else:
        port = int(os.environ.get("Cohira_BRIDGE_PORT", DEFAULT_PORT))

    def _shutdown(signum, _frame):
        log.info("received signal %s, shutting down", signum)
        sys.exit(0)

    # SIGTERM/SIGINT handlers: register only the signals this platform defines
    # (Windows has no SIGTERM; SONG terminates the process instead).
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    serve(port)


if __name__ == "__main__":
    main()
