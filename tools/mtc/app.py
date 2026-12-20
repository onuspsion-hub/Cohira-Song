#!/usr/bin/env python3
"""
app.py — MTC bridge launcher (SONG entry point).

MTC (the TradeWars 2002 helper) exposes a native JSON-RPC 2.0 server over HTTP
POST + WebSocket. This entry point:

  1. Starts a JSON-RPC 2.0 HTTP server that SONG talks to (unified
     `mtc.execute(action, params)` entry point).
  2. Starts a WebSocket server on the same port for push events — MTC's
     `mtc.event` notifications are forwarded to SONG as `mtc.event` pushes.
  3. Runs an MTC WebSocket client in a background thread (lazy connect — the
     tool starts even if MTC isn't running yet).
  4. Shuts down cleanly on SIGTERM/SIGINT.

Environment variables:
  Cohira_BRIDGE_PORT — Port this server listens on (SONG-assigned).
  MTC_RPC_URL        — MTC JSON-RPC base URL (default http://127.0.0.1:7623/).
  MTC_RPC_TOKEN      — MTC bearer token (required; MTC → Preferences → RPC).
"""

import asyncio
import json
import logging
import os
import signal
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import mtc_methods
from mtc_methods import execute, list_actions
from mtc_client import MtcEventClient, set_token

DEFAULT_PORT = 7335

ERR_PARSE_ERROR = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603


def _configure_logging():
    level = os.environ.get("MTC_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="[MTC] %(levelname)s %(name)s: %(message)s",
    )


def _method_descriptions():
    return [
        {
            "name": "mtc.execute",
            "description": (
                "Execute an MTC (TradeWars 2002 helper) operation. Single entry "
                "point for observing the live game and acting on it: read the "
                "game context, query sectors, list scripts, and send commands. "
                "Start with check_connection to verify the RPC link, then "
                "get_context to see the current game state. Call mtc.list_actions "
                "to see every action, or read the bundled tooldocs for the full "
                "catalog."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "description": "The operation to perform (e.g. 'get_context')."},
                    "params": {"type": "object", "description": "Keyword arguments for the action."},
                },
                "required": ["action"],
            },
        },
        {
            "name": "mtc.list_actions",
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
    try:
        req = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return _jsonrpc_response(None, error={"code": ERR_PARSE_ERROR, "message": "Invalid JSON"})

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
            result = {"pong": True, "server": "mtc-jsonrpc", "version": "1.0.0"}
        elif method == "rpc.discover":
            result = {"methods": _method_descriptions(), "transport": ["http", "websocket"]}
        elif method == "rpc.list_methods":
            result = [m["name"] for m in _method_descriptions()]
        elif method == "mtc.list_actions":
            result = list_actions()
        elif method == "mtc.execute":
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
    __slots__ = ("proto", "transport")

    def __init__(self, proto, transport):
        self.proto = proto
        self.transport = transport


_ws_conns = set()
_loop = None


def _flush_conn(conn):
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


def _broadcast_ws(message):
    data = json.dumps(message).encode("utf-8")
    for conn in list(_ws_conns):
        try:
            conn.proto.send_text(data)
            _flush_conn(conn)
        except Exception:
            _ws_conns.discard(conn)


def _on_mtc_event(event):
    """MTC `mtc.event` notification → push on the main loop."""
    message = {"method": "mtc.event", "params": event}
    loop = _loop
    if loop is not None and not loop.is_closed():
        loop.call_soon_threadsafe(_broadcast_ws, message)


# ── HTTP request parsing ──────────────────────────────────────────────────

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


def _http_response(status, body=b"", content_type="application/json"):
    reason = {200: "OK", 405: "Method Not Allowed"}.get(status, "OK")
    head = (
        f"HTTP/1.1 {status} {reason}\r\n"
        f"Content-Type: {content_type}\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n"
        "\r\n"
    ).encode("latin-1")
    return head + body


class DispatcherProtocol(asyncio.Protocol):
    def __init__(self):
        self.transport = None
        self.buffer = b""
        self.ws = None
        self._head = None
        self._body_start = 0
        self._content_length = 0
        self._method = None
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
            self._method, _path, self._headers = _parse_head(self._head)

            if self._method == "GET" and self._headers.get("upgrade", "").lower() == "websocket":
                self._upgrade_ws(self._head)
                return

            self._content_length = int(self._headers.get("content-length", "0") or "0")

        if len(self.buffer) - self._body_start < self._content_length:
            return

        body = self.buffer[self._body_start: self._body_start + self._content_length]
        self._respond(body)

    def _upgrade_ws(self, head):
        from websockets.server import ServerProtocol
        proto = ServerProtocol(origins=None)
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

    def _respond(self, body):
        if self._method == "OPTIONS":
            self.transport.write(
                b"HTTP/1.1 200 OK\r\n"
                b"Access-Control-Allow-Origin: *\r\n"
                b"Access-Control-Allow-Headers: Content-Type, Authorization\r\n"
                b"Access-Control-Allow-Methods: POST, OPTIONS\r\n"
                b"Content-Length: 0\r\n\r\n"
            )
            self.transport.close()
            return
        if self._method != "POST":
            self.transport.write(_http_response(405, b"Method Not Allowed", "text/plain"))
            self.transport.close()
            return

        # Capture SONG's Authorization header as the MTC token. SONG sends the
        # endpoint token (the MTC token the user pasted into the JSON-RPC
        # endpoint config) as `Authorization: Bearer <token>`.
        auth = self._headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            set_token(auth[7:].strip())

        result_body = _handle_jsonrpc(body)
        self.transport.write(_http_response(200, result_body))
        self.transport.close()


def serve(port, host="127.0.0.1"):
    global _loop

    loop = asyncio.new_event_loop()
    _loop = loop
    asyncio.set_event_loop(loop)

    # Wire MTC events → WebSocket push.
    event_client = MtcEventClient()
    event_client.register_callback(_on_mtc_event)
    event_client.start()

    server = loop.run_until_complete(loop.create_server(DispatcherProtocol, host, port))
    print(f"[MTC] JSON-RPC + WebSocket server listening on http://{host}:{port}")
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
    finally:
        event_client.stop()
        server.close()
        loop.run_until_complete(server.wait_closed())
        loop.close()
        print("[MTC] server stopped")


def main():
    _configure_logging()
    log = logging.getLogger("mtc.app")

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
