#!/usr/bin/env python3
"""
app.py — Vocal bridge launcher (SONG entry point).

Vocal lets the AI and the user talk. This entry point hosts, on one asyncio loop:

  * POST /            — JSON-RPC 2.0 (the standard SONG surface).
  * POST /transcribe  — multipart audio upload from the webview (mic capture),
                        forwarded to Whisper; the transcript is logged and pushed.
  * GET /             — static web/ UI (the webview).
  * WebSocket /ws     — push channel (vocal.speak, vocal.transcript, …).

Environment variables:
  Cohira_BRIDGE_PORT — Port this server listens on (SONG-assigned).
  VOCAL_DATA_DIR     — data dir (default ~/.song_vocal).
  PIPER_BINARY       — piper binary path (default "piper").
"""

import asyncio
import json
import logging
import mimetypes
import os
import signal
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import events
import store
import vocal_methods
import whisper_server
from vocal_methods import execute, list_actions
from whisper_client import transcribe as whisper_transcribe

DEFAULT_PORT = 7341
WEB_DIR = Path(__file__).resolve().parent / "web"

ERR_PARSE_ERROR = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603


def _configure_logging():
    level = os.environ.get("VOCAL_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="[Vocal] %(levelname)s %(name)s: %(message)s",
    )


def _method_descriptions():
    return [
        {
            "name": "vocal.execute",
            "description": (
                "Execute a Vocal operation. Single entry point for talking to the "
                "user: speak(text) to talk (text-to-speech), get_transcript() to "
                "hear the user's reply (speech-to-text via Whisper), and get_log() "
                "to read the shared conversation. Start with test_whisper() to "
                "verify the Whisper server, then speak() and end your turn — the "
                "user's reply arrives as a vocal.transcript push. Call "
                "vocal.list_actions to see every action."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "description": "The operation to perform (e.g. 'speak')."},
                    "params": {"type": "object", "description": "Keyword arguments for the action."},
                },
                "required": ["action"],
            },
        },
        {
            "name": "vocal.list_actions",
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
            result = {"pong": True, "server": "vocal-jsonrpc", "version": "1.0.0"}
        elif method == "rpc.discover":
            result = {"methods": _method_descriptions(), "transport": ["http", "websocket"]}
        elif method == "rpc.list_methods":
            result = [m["name"] for m in _method_descriptions()]
        elif method == "vocal.list_actions":
            result = list_actions()
        elif method == "vocal.execute":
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
    __slots__ = ("proto", "transport", "is_ai")

    def __init__(self, proto, transport, is_ai):
        self.proto = proto
        self.transport = transport
        self.is_ai = is_ai


_ws_conns = set()
_loop = None


def _is_ai_client(path: str) -> bool:
    """Classify a WebSocket connection by its path.

    The webview connects to `/ws`; Song's AI client (jsonRpcManager) connects to
    the endpoint root (no `/ws` path). We must NOT use the User-Agent here: the
    webview is itself an Electron WebContentsView, so its UA contains "Electron"
    and would be misclassified as the AI client.
    """
    return path != "/ws"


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


def _broadcast_ws(message, audience="all"):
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
    message = {"method": method, "params": params}
    loop = _loop
    if loop is not None and not loop.is_closed():
        loop.call_soon_threadsafe(_broadcast_ws, message, audience)


# ── static file serving ────────────────────────────────────────────────────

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


def _parse_multipart(body: bytes, boundary: str):
    """Parse a multipart/form-data body into {name: (filename, bytes)}."""
    parts = {}
    delim = f"--{boundary}".encode()
    for chunk in body.split(delim):
        chunk = chunk.strip(b"\r\n")
        if not chunk or chunk == b"--":
            continue
        head, _, content = chunk.partition(b"\r\n\r\n")
        headers = {}
        for line in head.decode("latin-1").split("\r\n"):
            if ":" in line:
                k, v = line.split(":", 1)
                headers[k.strip().lower()] = v.strip()
        disp = headers.get("content-disposition", "")
        name = ""
        filename = None
        for part in disp.split(";"):
            part = part.strip()
            if part.startswith("name="):
                name = part[5:].strip('"')
            elif part.startswith("filename="):
                filename = part[9:].strip('"')
        parts[name] = (filename, content)
    return parts


def _handle_transcribe(body: bytes, headers: dict) -> bytes:
    """Handle POST /transcribe — forward audio to Whisper, log, push."""
    ctype = headers.get("content-type", "")
    if "multipart/form-data" not in ctype:
        return _http_response(400, json.dumps({"error": "Expected multipart/form-data"}).encode())

    boundary = None
    for part in ctype.split(";"):
        part = part.strip()
        if part.startswith("boundary="):
            boundary = part[9:].strip('"')
    if not boundary:
        return _http_response(400, json.dumps({"error": "Missing boundary"}).encode())

    parts = _parse_multipart(body, boundary)
    file_entry = parts.get("file") or parts.get("audio")
    if not file_entry:
        return _http_response(400, json.dumps({"error": "No audio file"}).encode())

    filename, audio = file_entry
    cfg = store.get_config()
    result = whisper_transcribe(audio, filename or "audio.webm", cfg)

    if "error" in result:
        return _http_response(200, json.dumps(result).encode())

    text = result["text"]
    entry = store.append_log("user", text)
    events.push_event("vocal.transcript", {"text": text, "timestamp": entry["timestamp"]}, audience="all")
    events.push_event("vocal.log_updated", {"entry": entry}, audience="ui")
    return _http_response(200, json.dumps({"text": text}).encode())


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
        is_ai = _is_ai_client(self._path or "/")
        self.ws = _WsConn(proto, self.transport, is_ai)
        _ws_conns.add(self.ws)
        _flush_conn(self.ws)

    def _respond(self, body):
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

        if self._path == "/transcribe":
            result_body = _handle_transcribe(body, self._headers or {})
        else:
            result_body = _handle_jsonrpc(body)
        self.transport.write(_http_response(200, result_body))
        self.transport.close()


def serve(port, host="127.0.0.1"):
    global _loop

    loop = asyncio.new_event_loop()
    _loop = loop
    asyncio.set_event_loop(loop)

    events.register_push_callback(_on_push_event)

    server = loop.run_until_complete(loop.create_server(DispatcherProtocol, host, port))
    print(f"[Vocal] JSON-RPC + WebSocket + UI server listening on http://{host}:{port}")
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.close()
        loop.run_until_complete(server.wait_closed())
        loop.close()
        print("[Vocal] server stopped")


def main():
    _configure_logging()
    log = logging.getLogger("vocal.app")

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
        whisper_server.stop()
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
