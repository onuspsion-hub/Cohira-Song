"""
rpc_server.py — JSON-RPC 2.0 over HTTP + WebSocket + static UI for AIMail.

Exposes a single ``aimail.execute(action, params)`` entry point (plus
``aimail.list_actions``) so SONG shows one clean tool instead of dozens.

Transport:
  * HTTP POST  — JSON-RPC 2.0 request/response.
  * HTTP GET   — serves the shared web UI from ``web/`` (index.html, app.js, …).
  * WebSocket  — server push of ``aimail.*`` events (new mail, pending sends,
                 sync progress). SONG opens this when ``rpc.discover`` advertises
                 ``transport: ["http", "websocket"]``.

Both transports share a single asyncio server on one port. The ``websockets``
library's high-level ``serve()`` rejects non-GET requests at parse time, so we
drive its sans-io ``ServerProtocol`` directly for the WebSocket side and
hand-roll the (trivial) HTTP request-line dispatch for JSON-RPC + static files —
the same approach as the ComfyUI bridge.
"""

from __future__ import annotations

import asyncio
import json
import mimetypes
import os
from pathlib import Path

from websockets.server import ServerProtocol

import mail_methods
import events
from mail_methods import execute, list_actions

ERR_PARSE_ERROR = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603

WEB_DIR = Path(__file__).resolve().parent / "web"


# ── method descriptors ───────────────────────────────────────────────────────

def _method_descriptions():
    return [
        {
            "name": "aimail.execute",
            "description": (
                "Execute an AIMail operation. Single entry point for reading, "
                "searching, drafting, and sending email across multiple accounts. "
                "Pass an `action` name and a `params` object. Start with "
                "list_accounts, then sync + list_messages to read, draft to compose, "
                "and send to request a user-confirmed send. Call aimail.list_actions "
                "to see every action, or read the bundled tooldocs for details."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "description": "The operation to perform (e.g. 'list_messages')."},
                    "params": {"type": "object", "description": "Keyword arguments for the action."},
                },
                "required": ["action"],
            },
        },
        {
            "name": "aimail.list_actions",
            "description": "List every available action name.",
            "params": {"type": "object", "properties": {}},
        },
    ]


def _jsonrpc_response(rid, result=None, error=None):
    resp = {"jsonrpc": "2.0", "id": rid}
    if error is not None:
        resp["error"] = error
    else:
        resp["result"] = result
    return json.dumps(resp).encode("utf-8")


def _handle_jsonrpc(raw: bytes) -> bytes:
    """Dispatch a JSON-RPC request body and return the response body bytes."""
    try:
        req = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return _jsonrpc_response(None, error={"code": ERR_PARSE_ERROR, "message": "Invalid JSON"})

    # Batch request support.
    if isinstance(req, list):
        responses = []
        for item in req:
            body = _handle_jsonrpc(json.dumps(item).encode("utf-8"))
            parsed = json.loads(body)
            if parsed.get("id") is not None or "error" in parsed:
                responses.append(parsed)
        return json.dumps(responses).encode("utf-8")

    rid = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    try:
        if method == "rpc.ping":
            result = {"pong": True, "server": "aimail-jsonrpc", "version": "1.0.0"}
        elif method == "rpc.discover":
            result = {"methods": _method_descriptions(), "transport": ["http", "websocket"]}
        elif method == "rpc.list_methods":
            result = [m["name"] for m in _method_descriptions()]
        elif method == "rpc.get_method_info":
            name = params.get("name") if isinstance(params, dict) else None
            result = next((m for m in _method_descriptions() if m["name"] == name), None)
            if result is None:
                return _jsonrpc_response(rid, error={"code": ERR_INVALID_PARAMS, "message": f"Unknown method: {name}"})
        elif method == "aimail.list_actions":
            result = list_actions()
        elif method == "aimail.execute":
            action = params.get("action") if isinstance(params, dict) else None
            action_params = params.get("params") if isinstance(params, dict) else None
            if not action:
                return _jsonrpc_response(rid, error={"code": ERR_INVALID_PARAMS, "message": "Missing 'action'"})
            result = execute(action, action_params)
        else:
            return _jsonrpc_response(rid, error={"code": ERR_METHOD_NOT_FOUND, "message": f"Method not found: {method}"})
    except Exception as e:
        return _jsonrpc_response(rid, error={"code": ERR_INTERNAL_ERROR, "message": str(e)})

    return _jsonrpc_response(rid, result=result)


# ── WebSocket push plumbing ───────────────────────────────────────────────

class _WsConn:
    """A live WebSocket connection: the sans-io ServerProtocol + its transport."""
    __slots__ = ("proto", "transport", "is_ai")

    def __init__(self, proto, transport, is_ai):
        self.proto = proto
        self.transport = transport
        # True when this connection is Song's model channel (identified by the
        # User-Agent it sends), False for the web UI. Used for audience routing.
        self.is_ai = is_ai


# Active WebSocket connections. Only ever touched on the event loop thread
# (the worker thread schedules broadcasts via call_soon_threadsafe).
_ws_conns = set()
_loop = None


def _is_ai_client(headers) -> bool:
    """Heuristic: Song's JSON-RPC client identifies itself in the User-Agent."""
    ua = (headers.get("user-agent") or "").lower()
    return "song" in ua or "electron" in ua


def _flush_conn(conn):
    """Write any pending bytes from a connection's protocol to its transport."""
    for chunk in conn.proto.data_to_send():
        if chunk:
            conn.transport.write(chunk)
        else:
            # SEND_EOF sentinel: half-close (or close) the TCP connection.
            if conn.transport.can_write_eof():
                try:
                    conn.transport.write_eof()
                except Exception:
                    pass
            else:
                conn.transport.close()


def _broadcast_ws(message, audience="all"):
    """Send a JSON message to matching WebSocket clients (loop thread).

    ``audience`` is "all", "ai" (Song's model channel only), or "ui" (web UI only).
    """
    data = json.dumps(message).encode("utf-8")
    for conn in list(_ws_conns):
        if audience == "ai" and not conn.is_ai:
            continue
        if audience == "ui" and conn.is_ai:
            continue
        try:
            conn.proto.send_text(data)
            _flush_conn(conn)
        except Exception:
            _ws_conns.discard(conn)


def _on_push_event(method, params, audience="all"):
    """Push callback (any thread) → schedule a broadcast on the loop."""
    message = {"method": method, "params": params}
    loop = _loop
    if loop is not None and not loop.is_closed():
        loop.call_soon_threadsafe(_broadcast_ws, message, audience)


# ── static file serving ────────────────────────────────────────────────────

def _serve_static(path: str):
    """Return (status, content_type, body_bytes) for a GET path."""
    rel = path.split("?", 1)[0].lstrip("/")
    if rel in ("", "/"):
        rel = "index.html"
    # Prevent path traversal.
    target = (WEB_DIR / rel).resolve()
    try:
        target.relative_to(WEB_DIR.resolve())
    except ValueError:
        return 403, "text/plain", b"Forbidden"
    if not target.is_file():
        return 404, "text/plain", b"Not Found"
    ctype, _ = mimetypes.guess_type(str(target))
    return 200, ctype or "application/octet-stream", target.read_bytes()


# ── HTTP request parsing (request line + headers) ─────────────────────────

def _parse_head(head: bytes):
    """Parse an HTTP request head. Returns (method, path, headers_dict)."""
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


def _http_response(status, body=b"", content_type="application/json"):
    reason = {
        200: "OK", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed",
    }.get(status, "OK")
    head = (
        f"HTTP/1.1 {status} {reason}\r\n"
        f"Content-Type: {content_type}\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n"
        "\r\n"
    ).encode("latin-1")
    return head + body


# ── asyncio protocol: dispatch HTTP vs WebSocket upgrade ──────────────────

class DispatcherProtocol(asyncio.Protocol):
    def __init__(self):
        self.transport = None
        self.buffer = b""
        self.ws = None
        self._head = None
        self._body_start = 0
        self._content_length = 0
        self._method = None
        self._path = None
        self._headers = None

    def connection_made(self, transport):
        self.transport = transport

    def connection_lost(self, exc):
        if self.ws is not None:
            _ws_conns.discard(self.ws)
            self.ws = None

    def data_received(self, data):
        if self.ws is not None:
            self.ws.proto.receive_data(data)
            self.ws.proto.events_received()
            _flush_conn(self.ws)
            return

        self.buffer += data

        if self._head is None:
            idx = self.buffer.find(b"\r\n\r\n")
            if idx == -1:
                return
            self._head = self.buffer[: idx + 4]
            self._body_start = idx + 4
            self._method, self._path, self._headers = _parse_head(self._head)

            if self._method == "GET" and self._headers.get("upgrade", "").lower() == "websocket":
                self._upgrade_ws(self._head)
                return

            self._content_length = int(self._headers.get("content-length", "0") or "0")

        if len(self.buffer) - self._body_start < self._content_length:
            return

        body = self.buffer[self._body_start: self._body_start + self._content_length]
        self._respond_http(body)

    def _upgrade_ws(self, head):
        proto = ServerProtocol(origins=None)
        proto.receive_data(head)
        events_list = proto.events_received()
        if not events_list:
            self.transport.close()
            return
        request = events_list[0]
        response = proto.accept(request)
        proto.send_response(response)
        is_ai = _is_ai_client(self._headers or {})
        self.ws = _WsConn(proto, self.transport, is_ai)
        _ws_conns.add(self.ws)
        _flush_conn(self.ws)

    def _respond_http(self, body):
        if self._method == "OPTIONS":
            self.transport.write(
                b"HTTP/1.1 200 OK\r\n"
                b"Access-Control-Allow-Origin: *\r\n"
                b"Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
                b"Access-Control-Allow-Methods: POST, GET, OPTIONS\r\n"
                b"Content-Length: 0\r\n\r\n"
            )
            self.transport.close()
            return

        if self._method == "GET":
            status, ctype, payload = _serve_static(self._path or "/")
            self.transport.write(_http_response(status, payload, ctype))
            self.transport.close()
            return

        if self._method != "POST":
            self.transport.write(_http_response(405, b"Method Not Allowed", "text/plain"))
            self.transport.close()
            return

        result_body = _handle_jsonrpc(body)
        self.transport.write(_http_response(200, result_body))
        self.transport.close()


def serve(port, host="127.0.0.1", start_sync=True):
    global _loop

    loop = asyncio.new_event_loop()
    _loop = loop
    asyncio.set_event_loop(loop)

    # Wire push events → WebSocket broadcast.
    events.register_push_callback(_on_push_event)

    # Start the background sync engine (new-mail detection + push).
    if start_sync:
        import sync
        interval = int(os.environ.get("AIMAIL_SYNC_INTERVAL", "60"))
        sync.start_engine(interval=interval)

    server = loop.run_until_complete(loop.create_server(DispatcherProtocol, host, port))
    print(f"[AIMail] JSON-RPC + WebSocket + UI server listening on http://{host}:{port}")
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if start_sync:
            import sync
            sync.stop_engine()
        server.close()
        loop.run_until_complete(server.wait_closed())
        loop.close()
        print("[AIMail] server stopped")
