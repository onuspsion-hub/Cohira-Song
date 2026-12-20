#!/usr/bin/env python3
"""
app.py — CodeView viewer bridge (SONG entry point).

A read-only viewer for Song's CodeView workspaces. Song's main process exposes
the workspace list + file content over its orchestrator HTTP server (port 9000)
and pushes change events over a WebSocket. This tool:

  * serves the web UI (vertical bar + tabs),
  * proxies /api/workspaces and /api/content to Song's orchestrator,
  * bridges the orchestrator's /codeview/ws push to the webview's /ws.

Environment variables:
  Cohira_BRIDGE_PORT — Port this server listens on (SONG-assigned).
  SONG_ORCHESTRATOR_URL — Song's orchestrator base URL (default http://127.0.0.1:9000).
"""

import asyncio
import json
import logging
import mimetypes
import os
import signal
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

DEFAULT_PORT = 7342
WEB_DIR = Path(__file__).resolve().parent / "web"


def _configure_logging():
    level = os.environ.get("CODEVIEW_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="[CodeView] %(levelname)s %(name)s: %(message)s",
    )


def orchestrator_url() -> str:
    return os.environ.get("SONG_ORCHESTRATOR_URL", "http://127.0.0.1:9000").rstrip("/")


# ── proxy helpers ────────────────────────────────────────────────────────────

def proxy_get(path: str) -> bytes:
    """GET a path from Song's orchestrator and return the raw body bytes."""
    url = f"{orchestrator_url()}{path}"
    try:
        with urllib.request.urlopen(url, timeout=10) as resp:
            return resp.read()
    except Exception as e:
        return json.dumps({"error": f"Cannot reach Song orchestrator: {e}"}).encode()


# ── HTTP request parsing ─────────────────────────────────────────────────────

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


def _serve_static(path: str):
    rel = path.split("?", 1)[0].lstrip("/")
    if rel in ("", "/"):
        rel = "index.html"
    target = (WEB_DIR / rel).resolve()
    try:
        target.relative_to(WEB_DIR.resolve())
    except ValueError:
        return 403, "text/plain", b"Forbidden"
    if not target.is_file():
        return 404, "text/plain", b"Not Found"
    ctype, _ = mimetypes.guess_type(str(target))
    return 200, ctype or "application/octet-stream", target.read_bytes()


def _http_response(status, body=b"", content_type="application/json"):
    reason = {200: "OK", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed"}.get(status, "OK")
    head = (
        f"HTTP/1.1 {status} {reason}\r\n"
        f"Content-Type: {content_type}\r\n"
        "Access-Control-Allow-Origin: *\r\n"
        f"Content-Length: {len(body)}\r\n"
        "Connection: close\r\n"
        "\r\n"
    ).encode("latin-1")
    return head + body


# ── minimal JSON-RPC (for Song's pre_check / discover) ──────────────────────

def _handle_jsonrpc(raw: bytes) -> bytes:
    try:
        req = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}}).encode()

    rid = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    if method == "rpc.ping":
        result = {"pong": True, "server": "codeview-viewer", "version": "1.0.0"}
    elif method == "rpc.discover":
        result = {
            "methods": [
                {"name": "codeview.execute", "description": "No-op entry point (passive viewer).", "params": {"type": "object", "properties": {}}},
            ],
            "transport": ["http"],
        }
    elif method == "codeview.execute":
        result = {"ok": True, "note": "CodeView viewer is passive; it reflects Song's CodeView state."}
    elif method == "codeview.list_actions":
        result = []
    else:
        return json.dumps({"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": f"Method not found: {method}"}}).encode()

    return json.dumps({"jsonrpc": "2.0", "id": rid, "result": result}).encode()


# ── WebSocket bridge ─────────────────────────────────────────────────────────

class _WsConn:
    __slots__ = ("proto", "transport")

    def __init__(self, proto, transport):
        self.proto = proto
        self.transport = transport


_ws_conns = set()
_loop = None
_orch_ws = None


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


async def _connect_orchestrator_ws():
    """Connect to Song's orchestrator /codeview/ws and forward pushes."""
    global _orch_ws
    import websockets

    ws_url = orchestrator_url().replace("http://", "ws://").replace("https://", "wss://") + "/codeview/ws"
    while True:
        try:
            async with websockets.connect(ws_url) as ws:
                _orch_ws = ws
                logging.getLogger("codeview.app").info("connected to orchestrator WS")
                async for raw in ws:
                    _broadcast_ws({"type": "codeview-changed"})
        except Exception as e:
            logging.getLogger("codeview.app").warning("orchestrator WS error: %s", e)
        _orch_ws = None
        await asyncio.sleep(2)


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
        self._respond(body)

    def _upgrade_ws(self, head):
        from websockets.server import ServerProtocol
        proto = ServerProtocol(origins=None)
        proto.receive_data(head)
        events_list = proto.events_received()
        if not events_list:
            self.transport.close()
            return
        request = events_list[0]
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
                b"Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
                b"Content-Length: 0\r\n\r\n"
            )
            self.transport.close()
            return

        if self._method == "POST":
            self.transport.write(_http_response(200, _handle_jsonrpc(body)))
            self.transport.close()
            return

        if self._method != "GET":
            self.transport.write(_http_response(405, b"Method Not Allowed", "text/plain"))
            self.transport.close()
            return

        path = self._path or "/"
        if path.startswith("/api/workspaces"):
            payload = proxy_get("/codeview/workspaces")
        elif path.startswith("/api/content"):
            # Forward the query string (name=...).
            qs = path.split("?", 1)[1] if "?" in path else ""
            payload = proxy_get(f"/codeview/content?{qs}")
        else:
            status, ctype, payload = _serve_static(path)
            self.transport.write(_http_response(status, payload, ctype))
            self.transport.close()
            return

        self.transport.write(_http_response(200, payload))
        self.transport.close()


def serve(port, host="127.0.0.1"):
    global _loop

    loop = asyncio.new_event_loop()
    _loop = loop
    asyncio.set_event_loop(loop)

    # Start the orchestrator WS bridge in the background.
    loop.create_task(_connect_orchestrator_ws())

    server = loop.run_until_complete(loop.create_server(DispatcherProtocol, host, port))
    print(f"[CodeView] viewer server listening on http://{host}:{port}")
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.close()
        loop.run_until_complete(server.wait_closed())
        loop.close()
        print("[CodeView] server stopped")


def main():
    _configure_logging()
    log = logging.getLogger("codeview.app")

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
