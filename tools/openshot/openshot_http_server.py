# -*- coding: utf-8 -*-
"""
openshot_http_server.py — JSON-RPC 2.0 over HTTP (+ WebSocket push) for OpenShot.

Runs in two situations:

  * **headless mode** — inside `app.py`, dispatching directly to
    `openshot_methods.ACTIONS`.
  * **live GUI mode** — inside OpenShot's process (injected by
    `openshot_gui_bridge.py`), where every call is marshaled to the Qt main
    thread via a `QTimer` (OpenShot's `app.updates` / `app.project` /
    libopenshot are not thread-safe).

Async job completions are pushed to connected WebSocket clients as
`openshot.job_completed` events.
"""

from __future__ import annotations

import base64
import hashlib
import json
import queue
import struct
import threading
import traceback
from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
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
    """A live WebSocket connection (server -> client push only)."""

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
                if opcode == 0x8:  # close
                    self._send_frame(0x8, payload)
                    break
                if opcode == 0x9:  # ping -> pong
                    self._send_frame(0xA, payload)
        except Exception:
            pass


class JSONRPCError(Exception):
    def __init__(self, code: int, message: str, data: Any = None):
        self.code = code
        self.message = message
        self.data = data
        super().__init__(message)


class OpenShotHTTPJSONRPCServer:
    """HTTP JSON-RPC 2.0 server for OpenShot (headless and live-GUI modes)."""

    def __init__(self, host: str = "127.0.0.1", port: int = 7341,
                 marshal_to_qt: bool = False):
        self.host = host
        self.port = port
        self._methods: Dict[str, Callable] = {}
        self._server: Optional[HTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self._running = False
        # Main-thread marshaling (GUI mode): queue calls, drain via QTimer.
        self._pending: "queue.Queue" = queue.Queue()
        self._qt_timer = None
        self._qt_available = False
        self._ws_connections = set()
        self._ws_lock = threading.Lock()
        if marshal_to_qt:
            try:
                from PyQt5 import QtCore  # noqa: F401
                self._qt_available = True
            except Exception:
                self._qt_available = False

    # ── push / registration ─────────────────────────────────────────────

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

    def register(self, name: str, fn: Callable) -> "OpenShotHTTPJSONRPCServer":
        self._methods[name] = fn
        # SONG's JSON-RPC client addresses tools as `<endpoint>_<method>`
        # (e.g. `openshot_execute`), while the descriptors advertise the dotted
        # form (`openshot.execute`). Register both spellings so either works.
        if "." in name:
            self._methods.setdefault(name.replace(".", "_"), fn)
        return self

    def register_many(self, methods: Dict[str, Callable]) -> "OpenShotHTTPJSONRPCServer":
        for name, fn in methods.items():
            self.register(name, fn)
        return self

    def _lookup(self, method_name: str):
        """Resolve a method by exact name, then by dotted/underscored alias."""
        fn = self._methods.get(method_name)
        if fn is not None:
            return fn
        if "." in method_name:
            fn = self._methods.get(method_name.replace(".", "_"))
        if fn is None and "_" in method_name:
            head, _, tail = method_name.rpartition("_")
            fn = self._methods.get(f"{head}.{tail}")
        return fn

    # ── main-thread marshaling (GUI mode) ───────────────────────────────

    def _ensure_timer(self) -> None:
        if self._qt_timer is not None or not self._qt_available:
            return
        from PyQt5 import QtCore
        self._qt_timer = QtCore.QTimer()
        self._qt_timer.setInterval(20)
        self._qt_timer.timeout.connect(self._drain_pending)
        self._qt_timer.start()

    def _drain_pending(self) -> None:
        try:
            while True:
                fn, args, kwargs, holder, done = self._pending.get_nowait()
                try:
                    holder["result"] = fn(*args, **kwargs)
                    holder["exc"] = None
                except Exception as exc:
                    holder["result"] = None
                    holder["exc"] = exc
                finally:
                    done.set()
        except queue.Empty:
            pass

    def _run_on_main_thread(self, fn, args, kwargs):
        if not self._qt_available:
            return fn(*args, **kwargs)
        holder = {}
        done = threading.Event()
        self._pending.put((fn, args, kwargs, holder, done))
        self._ensure_timer()
        if not done.wait(timeout=120.0):
            raise RuntimeError("Timed out waiting for the OpenShot main thread")
        if holder.get("exc") is not None:
            raise holder["exc"]
        return holder.get("result")

    # ── JSON-RPC dispatch ───────────────────────────────────────────────

    def _make_error_response(self, req_id, code: int, message: str, data=None) -> dict:
        error = {"code": code, "message": message}
        if data is not None:
            error["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": error}

    def _make_success_response(self, req_id, result) -> dict:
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

        fn = self._lookup(method_name)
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
            if args:
                result = self._run_on_main_thread(fn, args, {})
            else:
                result = self._run_on_main_thread(fn, (), kwargs)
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

    # ── HTTP handler ────────────────────────────────────────────────────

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
                try:
                    content_length = int(self.headers.get("Content-Length", 0))
                    body = self.rfile.read(content_length).decode("utf-8")
                    try:
                        request = json.loads(body)
                    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
                        self._send_json(server._make_error_response(None, ERR_PARSE_ERROR,
                                                                    f"Parse error: {exc}"))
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

        return Handler

    # ── lifecycle ───────────────────────────────────────────────────────

    def start(self) -> bool:
        if self._running:
            return True
        self._running = True
        self._server = ThreadingHTTPServer((self.host, self.port), self._build_handler())
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        self._ensure_timer()
        return True

    def stop(self) -> None:
        self._running = False
        if self._qt_timer is not None:
            try:
                self._qt_timer.stop()
            except Exception:
                pass
            self._qt_timer = None
        if self._server:
            try:
                self._server.shutdown()
                self._server.server_close()
            except Exception:
                pass
            self._server = None
        if self._thread:
            self._thread.join(timeout=2.0)
            self._thread = None

    def is_running(self) -> bool:
        return self._running

    def list_methods(self):
        return sorted(self._methods.keys())

    def get_method_info(self, name: str) -> Optional[dict]:
        fn = self._methods.get(name)
        if fn is None:
            return None
        import inspect
        try:
            sig = str(inspect.signature(fn))
        except Exception:
            sig = "(...)"
        return {"name": name, "doc": (fn.__doc__ or ""), "signature": sig}


def _build_method_descriptions() -> list:
    return [
        {
            "name": "openshot.execute",
            "description": (
                "Execute an OpenShot video-editing operation. Single entry point: "
                "pass an `action` name and a `params` object. Manages projects "
                "(.osp), clips, titles, effects/keyframes, transitions, tracks, "
                "markers, rendering/export, and the live OpenShot window. Call "
                "openshot.list_actions to enumerate every action, or read "
                "tool-openshot-openshot_reference.md for the full API."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {"type": "string",
                               "description": "Operation name (e.g. 'add_clip')."},
                    "params": {"type": "object",
                               "description": "Keyword arguments for the action."},
                },
                "required": ["action"],
            },
        },
        {
            "name": "openshot.list_actions",
            "description": "List every available OpenShot action name.",
            "params": {"type": "object", "properties": {}},
        },
        {
            "name": "window.embed",
            "description": (
                "Configure the OpenShot window for panel embedding: frameless + "
                "always-on-top + exact bounds, applied in one flag change so the "
                "outer rect lands on the requested bounds. Called by SONG when "
                "docking the tool."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "x": {"type": "integer"},
                    "y": {"type": "integer"},
                    "width": {"type": "integer"},
                    "height": {"type": "integer"},
                    "frameless": {"type": "boolean"},
                    "alwaysOnTop": {"type": "boolean"},
                },
            },
        },
        {
            "name": "window.set_position",
            "description": "Move and resize the OpenShot window (outer rect = bounds).",
            "params": {
                "type": "object",
                "properties": {
                    "x": {"type": "integer"},
                    "y": {"type": "integer"},
                    "width": {"type": "integer"},
                    "height": {"type": "integer"},
                },
            },
        },
        {
            "name": "window.set_decorations",
            "description": "Show or hide the OpenShot window title bar/borders, in place.",
            "params": {
                "type": "object",
                "properties": {"hidden": {"type": "boolean"}},
            },
        },
        {
            "name": "window.set_always_on_top",
            "description": "Set or clear the OpenShot window's always-on-top flag, in place.",
            "params": {
                "type": "object",
                "properties": {"enabled": {"type": "boolean"}},
            },
        },
        {
            "name": "window.set_visible",
            "description": "Show or hide the OpenShot main window.",
            "params": {
                "type": "object",
                "properties": {"visible": {"type": "boolean"}},
            },
        },
        {
            "name": "window.set_minimized",
            "description": "Minimize or restore the OpenShot main window.",
            "params": {
                "type": "object",
                "properties": {"minimized": {"type": "boolean"}},
            },
        },
        {
            "name": "window.get_state",
            "description": "Return the OpenShot main window state (visible, minimized, maximized, fullscreen, active, frameless, always_on_top).",
            "params": {"type": "object", "properties": {}},
        },
        {
            "name": "window.release",
            "description": "Restore the OpenShot window to a normal decorated state (undo embed).",
            "params": {"type": "object", "properties": {}},
        },
    ]


def serve(port: int, host: str = "127.0.0.1", marshal_to_qt: bool = False):
    """Start a blocking JSON-RPC server (used by `app.py` in headless mode)."""
    import openshot_methods
    from openshot_methods import get_public_methods, register_completion_callback

    server = OpenShotHTTPJSONRPCServer(host=host, port=port, marshal_to_qt=marshal_to_qt)
    server.register_many(get_public_methods())
    # Advertised in rpc.discover; without a GUI they return a clean
    # {"success": false} rather than "Method not found".
    try:
        import openshot_gui_bridge as _bridge
        for _name, _fn in (
            ("window.embed", _bridge.window_embed),
            ("window.set_position", _bridge.window_set_position),
            ("window.set_decorations", _bridge.window_set_decorations),
            ("window.set_always_on_top", _bridge.window_set_always_on_top),
            ("window.set_visible", _bridge.window_set_visible),
            ("window.set_minimized", _bridge.window_set_minimized),
            ("window.get_state", _bridge.window_get_state),
            ("window.release", _bridge.window_release),
        ):
            server.register(_name, _fn)
    except Exception:
        pass
    server.register("rpc.list_methods", server.list_methods)
    server.register("rpc.get_method_info", server.get_method_info)
    server.register("rpc.discover", lambda: {"methods": _build_method_descriptions(),
                                             "transport": ["http", "websocket"]})
    register_completion_callback(
        lambda job_id, status, result: server.broadcast({
            "method": "openshot.job_completed",
            "params": {"job_id": job_id, "status": status, "result": result},
        })
    )
    server.start()
    print(f"[OpenShot Bridge] JSON-RPC + WebSocket server listening on http://{host}:{port}")
    return server
