# -*- coding: utf-8 -*-
"""
meshlab_http_server.py — JSON-RPC 2.0 over HTTP (+ WebSocket push) for MeshLab.

Same shape as the other SONG bridge servers: ThreadingHTTPServer, one POST
endpoint for JSON-RPC, and an optional WebSocket for server-pushed job
completions (`meshlab.job_completed`).
"""

from __future__ import annotations

import base64
import hashlib
import json
import struct
import threading
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Dict, Optional

ERR_PARSE_ERROR = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603

_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def _ws_accept_key(key: str) -> str:
    digest = hashlib.sha1((key + _WS_GUID).encode("utf-8")).digest()
    return base64.b64encode(digest).decode("ascii")


def _ws_encode_frame(opcode: int, payload: bytes = b"") -> bytes:
    header = bytearray([0x80 | opcode])
    n = len(payload)
    if n < 126:
        header.append(n)
    elif n < 65536:
        header.append(126)
        header += struct.pack(">H", n)
    else:
        header.append(127)
        header += struct.pack(">Q", n)
    return bytes(header) + payload


class _WsConnection:
    def __init__(self, rfile, wfile):
        self.rfile = rfile
        self.wfile = wfile
        self._write_lock = threading.Lock()

    def send_text(self, text: str) -> None:
        frame = _ws_encode_frame(0x1, text.encode("utf-8"))
        with self._write_lock:
            self.wfile.write(frame)
            self.wfile.flush()

    def _send_frame(self, opcode: int, payload: bytes = b"") -> None:
        with self._write_lock:
            self.wfile.write(_ws_encode_frame(opcode, payload))
            self.wfile.flush()

    def _read_exact(self, n: int) -> bytes:
        data = b""
        while len(data) < n:
            chunk = self.rfile.read(n - len(data))
            if not chunk:
                raise ConnectionError("WebSocket closed")
            data += chunk
        return data

    def _read_frame(self):
        try:
            b1 = self._read_exact(1)[0]
        except ConnectionError:
            return None
        opcode = b1 & 0x0F
        b2 = self._read_exact(1)[0]
        masked = (b2 & 0x80) != 0
        length = b2 & 0x7F
        if length == 126:
            length = struct.unpack(">H", self._read_exact(2))[0]
        elif length == 127:
            length = struct.unpack(">Q", self._read_exact(8))[0]
        mask = self._read_exact(4) if masked else b""
        payload = self._read_exact(length) if length else b""
        if masked:
            payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        return opcode, payload

    def read_loop(self) -> None:
        try:
            while True:
                frame = self._read_frame()
                if frame is None:
                    break
                opcode, payload = frame
                if opcode == 0x8:
                    self._send_frame(0x8, payload)
                    break
                if opcode == 0x9:
                    self._send_frame(0xA, payload)
        except Exception:
            pass


class JSONRPCError(Exception):
    def __init__(self, code: int, message: str, data: Any = None):
        self.code = code
        self.message = message
        self.data = data
        super().__init__(message)


class MeshLabHTTPJSONRPCServer:
    def __init__(self, host: str = "127.0.0.1", port: int = 7343):
        self.host = host
        self.port = port
        self._methods: Dict[str, Callable] = {}
        self._server: Optional[ThreadingHTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self._running = False
        self._ws_connections = set()
        self._ws_lock = threading.Lock()

    def broadcast(self, message: dict) -> None:
        data = json.dumps(message)
        with self._ws_lock:
            conns = list(self._ws_connections)
        for conn in conns:
            try:
                conn.send_text(data)
            except Exception:
                with self._ws_lock:
                    self._ws_connections.discard(conn)

    def register(self, name: str, fn: Callable) -> "MeshLabHTTPJSONRPCServer":
        self._methods[name] = fn
        return self

    def register_many(self, methods: Dict[str, Callable]) -> "MeshLabHTTPJSONRPCServer":
        self._methods.update(methods)
        return self

    def list_methods(self) -> Dict[str, Any]:
        return {"methods": sorted(self._methods.keys())}

    def get_method_info(self, name: str = "") -> Dict[str, Any]:
        fn = self._methods.get(name)
        if fn is None:
            return {"error": f"Unknown method: {name}", "methods": sorted(self._methods.keys())}
        return {"name": name, "description": (fn.__doc__ or "").strip()}

    def _make_error_response(self, req_id, code, message, data=None):
        error = {"code": code, "message": message}
        if data is not None:
            error["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": error}

    def _make_success_response(self, req_id, result):
        return {"jsonrpc": "2.0", "id": req_id, "result": result}

    def _dispatch(self, request: dict) -> Optional[dict]:
        if request.get("jsonrpc") != "2.0":
            return self._make_error_response(request.get("id"), ERR_INVALID_REQUEST,
                                             "Invalid Request: jsonrpc must be '2.0'")
        method_name = request.get("method")
        if not method_name or not isinstance(method_name, str):
            return self._make_error_response(request.get("id"), ERR_INVALID_REQUEST,
                                             "Invalid Request: method required")
        req_id = request.get("id")
        is_notification = req_id is None

        fn = self._methods.get(method_name)
        if fn is None:
            if is_notification:
                return None
            return self._make_error_response(req_id, ERR_METHOD_NOT_FOUND,
                                             f"Method not found: {method_name}")
        params = request.get("params", {})
        if isinstance(params, list):
            args, kwargs = params, {}
        elif isinstance(params, dict):
            args, kwargs = [], params
        else:
            if is_notification:
                return None
            return self._make_error_response(req_id, ERR_INVALID_PARAMS,
                                             "Invalid params: must be object or array")
        try:
            result = fn(*args, **kwargs)
        except JSONRPCError as exc:
            if is_notification:
                return None
            return self._make_error_response(req_id, exc.code, exc.message, exc.data)
        except TypeError as exc:
            if is_notification:
                return None
            return self._make_error_response(req_id, ERR_INVALID_PARAMS, f"Invalid params: {exc}")
        except Exception as exc:
            if is_notification:
                return None
            return self._make_error_response(req_id, ERR_INTERNAL_ERROR,
                                             f"{type(exc).__name__}: {exc}",
                                             traceback.format_exc())
        if is_notification:
            return None
        return self._make_success_response(req_id, result)

    # ── live viewer hooks (implemented by meshlab_viewer) ───────────────

    def _viewer_record(self, path: str):
        try:
            import meshlab_viewer
            meshlab_viewer.VIEW.record(path)
        except Exception:
            pass

    def _viewer_html(self):
        import meshlab_viewer
        return meshlab_viewer.VIEWER_HTML

    def _three_js(self):
        import meshlab_viewer
        return meshlab_viewer.THREE_JS

    def _viewer_state(self):
        import meshlab_viewer
        return meshlab_viewer.state_payload()

    def _viewer_geometry(self):
        import meshlab_viewer
        return meshlab_viewer.geometry_payload()

    def _viewer_texture(self):
        import meshlab_viewer
        return meshlab_viewer.texture_path()

    def _viewer_action(self, path: str):
        import meshlab_methods
        if path == "/api/invert":
            meshlab_methods.invert_selection()
        elif path == "/api/clear":
            meshlab_methods.clear_selection()
        elif path == "/api/commit":
            result = meshlab_methods.preview_commit()
            if isinstance(result, dict) and result.get("error"):
                raise RuntimeError(result["error"])
            meshlab_methods._bump_viewer()
        elif path == "/api/discard":
            result = meshlab_methods.preview_clear()
            if isinstance(result, dict) and result.get("error"):
                raise RuntimeError(result["error"])
            meshlab_methods._bump_viewer()

    def _build_handler(self):
        server = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format, *args):
                pass

            def do_OPTIONS(self):
                self.send_response(200)
                self.send_header("Access-Control-Allow-Origin", "*")
                self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
                self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
                self.end_headers()

            def do_GET(self):
                path = (self.path or "/").split("?")[0]
                if path != "/" and not path.startswith("/api/") and path != "/three.min.js":
                    # anything that is not the WebSocket upgrade is a plain 404
                    pass
                # ── live viewer routes (SONG renders this in a WebContentsView) ──
                if path in ("/", "/index.html", "/viewer.html"):
                    server._viewer_record(path)
                    self._serve_file(server._viewer_html(), "text/html; charset=utf-8")
                    return
                if path == "/three.min.js":
                    self._serve_file(server._three_js(), "text/javascript; charset=utf-8")
                    return
                if path == "/api/state":
                    server._viewer_record(path)
                    self._send_json(server._viewer_state())
                    return
                if path == "/api/geometry":
                    server._viewer_record(path)
                    self._send_json(server._viewer_geometry())
                    return
                if path == "/api/texture":
                    server._viewer_record(path)
                    self._serve_texture(server._viewer_texture())
                    return

                if self.headers.get("Upgrade", "").lower() != "websocket":
                    self.send_response(400)
                    self.end_headers()
                    return
                key = self.headers.get("Sec-WebSocket-Key", "")
                accept = _ws_accept_key(key)
                self.send_response(101, "Switching Protocols")
                self.send_header("Upgrade", "websocket")
                self.send_header("Connection", "Upgrade")
                self.send_header("Sec-WebSocket-Accept", accept)
                self.end_headers()
                conn = _WsConnection(self.rfile, self.wfile)
                with server._ws_lock:
                    server._ws_connections.add(conn)
                try:
                    conn.read_loop()
                finally:
                    with server._ws_lock:
                        server._ws_connections.discard(conn)

            def do_POST(self):
                path = (self.path or "/").split("?")[0]
                # viewer buttons (the page posts here, not over JSON-RPC)
                if path in ("/api/invert", "/api/clear", "/api/commit", "/api/discard"):
                    try:
                        server._viewer_action(path)
                        self._send_json({"ok": True})
                    except Exception as exc:
                        self._send_json({"ok": False, "error": str(exc)})
                    return
                try:
                    content_length = int(self.headers.get("Content-Length", 0))
                    body = self.rfile.read(content_length).decode("utf-8")
                    try:
                        request = json.loads(body)
                    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
                        self._send_json(server._make_error_response(
                            None, ERR_PARSE_ERROR, f"Parse error: {exc}"))
                        return
                    response = server._dispatch(request)
                    if response is not None:
                        self._send_json(response)
                    else:
                        self.send_response(204)
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()
                except Exception as exc:
                    self._send_json(server._make_error_response(
                        None, ERR_INTERNAL_ERROR, f"{type(exc).__name__}: {exc}",
                        traceback.format_exc()))

            def _send_json(self, data: dict):
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write((json.dumps(data) + "\n").encode("utf-8"))

            def _serve_file(self, path, content_type: str):
                if path is None or not Path(path).is_file():
                    self.send_response(404)
                    self.end_headers()
                    return
                body = Path(path).read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

            def _serve_texture(self, path):
                if path is None or not Path(path).is_file():
                    self.send_response(404)
                    self.end_headers()
                    return
                body = Path(path).read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "image/png")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(body)

        return Handler

    def start(self) -> bool:
        if self._running:
            return True
        self._running = True
        self._server = ThreadingHTTPServer((self.host, self.port), self._build_handler())
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        return True

    def stop(self) -> None:
        self._running = False
        if self._server is not None:
            try:
                self._server.shutdown()
                self._server.server_close()
            except Exception:
                pass

    def is_running(self) -> bool:
        return self._running


def _build_method_descriptions() -> list:
    return [
        {
            "name": "meshlab.execute",
            "description": (
                "Execute a MeshLab mesh-repair operation. Single entry point: pass "
                "an `action` name and a `params` object. Load meshes, inspect them, "
                "select a region by coordinate condition, and repair that region "
                "locally (smoothing, hole filling, decimation, remeshing). Call "
                "meshlab.list_actions to enumerate every action."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {"type": "string",
                               "description": "Operation name (e.g. 'load_mesh')."},
                    "params": {"type": "object",
                               "description": "Keyword arguments for the action."},
                },
                "required": ["action"],
            },
        },
        {
            "name": "meshlab.list_actions",
            "description": "List every available MeshLab action name.",
            "params": {"type": "object", "properties": {}},
        },
        {
            "name": "meshlab.submit_job",
            "description": "Queue a long-running action and return a job_id immediately.",
            "params": {"type": "object", "properties": {
                "action": {"type": "string"},
                "params": {"type": "object"},
            }},
        },
        {
            "name": "meshlab.get_job_status",
            "description": "Status/result for a queued job.",
            "params": {"type": "object", "properties": {"job_id": {"type": "string"}}},
        },
        {
            "name": "meshlab.list_jobs",
            "description": "List all async jobs with their status.",
            "params": {"type": "object", "properties": {}},
        },
        {
            "name": "meshlab.cancel_job",
            "description": "Cancel a queued (not yet running) job.",
            "params": {"type": "object", "properties": {"job_id": {"type": "string"}}},
        },
    ]


def serve(port: int, host: str = "127.0.0.1"):
    """Start the blocking JSON-RPC server."""
    import meshlab_methods
    from meshlab_methods import get_public_methods, register_completion_callback

    server = MeshLabHTTPJSONRPCServer(host=host, port=port)
    server.register_many(get_public_methods())
    server.register("rpc.list_methods", server.list_methods)
    server.register("rpc.get_method_info", server.get_method_info)
    server.register("rpc.discover", lambda: {
        "methods": _build_method_descriptions(),
        "transport": ["http", "websocket"],
    })
    register_completion_callback(
        lambda job_id, status, result: server.broadcast({
            "method": "meshlab.job_completed",
            "params": {"job_id": job_id, "status": status, "result": result},
        })
    )
    server.start()
    print(f"[MeshLab Bridge] JSON-RPC + WebSocket server listening on http://{host}:{port}")
    return server
