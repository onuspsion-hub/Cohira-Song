"""
comfyui_http_server.py — JSON-RPC 2.0 over HTTP + WebSocket push for the ComfyUI bridge.

Exposes a single `comfyui.execute(action, params)` entry point (plus
`comfyui.list_actions`) so SONG shows one clean tool instead of dozens.

Transport:
  * HTTP POST  — JSON-RPC 2.0 request/response (fast: generation is async now).
  * WebSocket  — server push of `comfyui.job_completed` events when an async
                 generation job finishes (or fails). SONG opens this connection
                 when `rpc.discover` advertises `transport: ["http", "websocket"]`.

Both transports share a single asyncio server on one port. The `websockets`
library's high-level `serve()` rejects non-GET requests at parse time, so we
drive its sans-io `ServerProtocol` directly for the WebSocket side and hand-roll
the (trivial) HTTP request-line dispatch for the JSON-RPC side.
"""

import asyncio
import json

from websockets.server import ServerProtocol

from comfyui_methods import execute, list_actions, _register_completion_callback

ERR_PARSE_ERROR = -32700
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603


def _method_descriptions():
    return [
        {
            "name": "comfyui.execute",
            "description": (
                "Execute a ComfyUI operation. Single entry point for controlling "
                "ComfyUI. Pass an `action` name and a `params` object. Start with "
                "check_server, then generate_image for simple text-to-image, "
                "img2img for image-to-image, or submit_workflow for a full custom "
                "node graph. Call comfyui.list_actions to see every action, or "
                "read the bundled tooldocs for parameter details and example graphs."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "description": "The operation to perform (e.g. 'generate_image')."},
                    "params": {"type": "object", "description": "Keyword arguments for the action."},
                },
                "required": ["action"],
            },
        },
        {
            "name": "comfyui.list_actions",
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


def _handle_jsonrpc(raw):
    """Dispatch a JSON-RPC request body and return the response body bytes."""
    try:
        req = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return _jsonrpc_response(None, error={"code": ERR_PARSE_ERROR, "message": "Invalid JSON"})

    rid = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    try:
        if method == "rpc.ping":
            result = {"pong": True, "server": "comfyui-jsonrpc", "version": "1.0.0"}
        elif method == "rpc.discover":
            result = {"methods": _method_descriptions(), "transport": ["http", "websocket"]}
        elif method == "rpc.list_methods":
            result = [m["name"] for m in _method_descriptions()]
        elif method == "rpc.get_method_info":
            name = params.get("name") if isinstance(params, dict) else None
            result = next((m for m in _method_descriptions() if m["name"] == name), None)
            if result is None:
                return _jsonrpc_response(rid, error={"code": ERR_INVALID_PARAMS, "message": f"Unknown method: {name}"})
        elif method == "comfyui.list_actions":
            result = list_actions()
        elif method == "comfyui.execute":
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
    __slots__ = ("proto", "transport")

    def __init__(self, proto, transport):
        self.proto = proto
        self.transport = transport


# Active WebSocket connections. Only ever touched on the event loop thread
# (the worker thread schedules broadcasts via call_soon_threadsafe).
_ws_conns = set()
_loop = None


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


def _broadcast_ws(message):
    """Send a JSON message to every connected WebSocket client (loop thread)."""
    data = json.dumps(message).encode("utf-8")
    for conn in list(_ws_conns):
        try:
            conn.proto.send_text(data)
            _flush_conn(conn)
        except Exception:
            _ws_conns.discard(conn)


def _on_job_complete(job_id, status, result):
    """Completion callback (worker thread) → schedule a push on the loop."""
    message = {
        "method": "comfyui.job_completed",
        "params": {"job_id": job_id, "status": status, "result": result},
    }
    loop = _loop
    if loop is not None and not loop.is_closed():
        loop.call_soon_threadsafe(_broadcast_ws, message)


# ── HTTP request parsing (request line + headers) ─────────────────────────

def _parse_head(head):
    """Parse an HTTP request head (request line + headers, ending in \\r\\n\\r\\n).

    Returns (method, path, headers_dict) where headers_dict keys are lowercased.
    """
    lines = head.decode("latin-1").split("\r\n")
    request_line = lines[0]
    parts = request_line.split(" ")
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
        200: "OK",
        405: "Method Not Allowed",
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


# ── asyncio protocol: dispatch HTTP POST vs WebSocket upgrade ─────────────

class DispatcherProtocol(asyncio.Protocol):
    def __init__(self):
        self.transport = None
        self.buffer = b""
        self.ws = None            # _WsConn once upgraded to WebSocket
        self._head = None         # parsed request head bytes (once complete)
        self._body_start = 0
        self._content_length = 0
        self._method = None
        self._headers = None

    # -- asyncio.Protocol callbacks --

    def connection_made(self, transport):
        self.transport = transport

    def connection_lost(self, exc):
        if self.ws is not None:
            _ws_conns.discard(self.ws)
            self.ws = None

    def data_received(self, data):
        if self.ws is not None:
            # WebSocket mode: feed frames to the sans-io protocol.
            self.ws.proto.receive_data(data)
            self.ws.proto.events_received()  # frames (ping/pong handled internally)
            _flush_conn(self.ws)
            return

        self.buffer += data

        if self._head is None:
            idx = self.buffer.find(b"\r\n\r\n")
            if idx == -1:
                return
            self._head = self.buffer[: idx + 4]
            self._body_start = idx + 4
            self._method, _path, self._headers = _parse_head(self._head)

            if self._method == "GET" and self._headers.get("upgrade", "").lower() == "websocket":
                self._upgrade_ws(self._head)
                return

            self._content_length = int(self._headers.get("content-length", "0") or "0")

        # Wait for the full body (if any) before responding.
        if len(self.buffer) - self._body_start < self._content_length:
            return

        body = self.buffer[self._body_start : self._body_start + self._content_length]
        self._respond_http(body)

    # -- WebSocket upgrade --

    def _upgrade_ws(self, head):
        proto = ServerProtocol(origins=None)
        # Feed the raw request head so the protocol parses the handshake request.
        proto.receive_data(head)
        events = proto.events_received()
        if not events:
            self.transport.close()
            return
        request = events[0]
        response = proto.accept(request)
        proto.send_response(response)
        self.ws = _WsConn(proto, self.transport)
        _ws_conns.add(self.ws)
        _flush_conn(self.ws)

    # -- HTTP response --

    def _respond_http(self, body):
        if self._method == "OPTIONS":
            resp = (
                b"HTTP/1.1 200 OK\r\n"
                b"Access-Control-Allow-Origin: *\r\n"
                b"Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
                b"Access-Control-Allow-Methods: POST, OPTIONS\r\n"
                b"Content-Length: 0\r\n\r\n"
            )
            self.transport.write(resp)
            self.transport.close()
            return

        if self._method != "POST":
            self.transport.write(_http_response(405, b"Method Not Allowed", "text/plain"))
            self.transport.close()
            return

        result_body = _handle_jsonrpc(body)
        self.transport.write(_http_response(200, result_body))
        self.transport.close()


def serve(port, host="127.0.0.1"):
    global _loop

    loop = asyncio.new_event_loop()
    _loop = loop
    asyncio.set_event_loop(loop)

    # Wire job completion → WebSocket push.
    _register_completion_callback(_on_job_complete)

    server = loop.run_until_complete(
        loop.create_server(DispatcherProtocol, host, port)
    )
    print(f"[ComfyUI Bridge] JSON-RPC + WebSocket server listening on http://{host}:{port}")
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.close()
        loop.run_until_complete(server.wait_closed())
        loop.close()
        print("[ComfyUI Bridge] server stopped")
