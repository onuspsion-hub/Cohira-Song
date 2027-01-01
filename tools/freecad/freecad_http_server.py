# -*- coding: utf-8 -*-
"""
freecad_http_server.py — HTTP JSON-RPC 2.0 server for FreeCAD.

Runs inside FreeCAD's Python environment. Accepts standard JSON-RPC 2.0
POST requests over HTTP so SONG's fetch()-based client can connect.

FreeCAD's document/object API (App.*, Gui.*) is NOT thread-safe and must run
on FreeCAD's Qt main thread. The HTTP server runs in a background thread, so
every method call is marshaled to the main thread via a QTimer and the result
is returned to the waiting HTTP thread.

Each request body is a single JSON-RPC object:
  {"jsonrpc": "2.0", "id": 1, "method": "freecad.execute", "params": {...}}
"""

import base64
import hashlib
import json
import queue
import struct
import threading
import traceback
from typing import Any, Callable, Dict, Optional

try:
    from http.server import BaseHTTPRequestHandler, HTTPServer, ThreadingHTTPServer
except ImportError:
    from BaseHTTPServer import BaseHTTPRequestHandler, HTTPServer
    from socketserver import ThreadingMixIn

    class ThreadingHTTPServer(ThreadingMixIn, HTTPServer):
        daemon_threads = True


# WebSocket GUID (RFC 6455) for the Sec-WebSocket-Accept handshake.
_WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def _ws_accept_key(key):
    """Compute the Sec-WebSocket-Accept value from a Sec-WebSocket-Key."""
    digest = hashlib.sha1((key + _WS_GUID).encode("utf-8")).digest()
    return base64.b64encode(digest).decode("ascii")


def _ws_encode_frame(opcode, payload=b""):
    """Encode a single unmasked (server→client) WebSocket frame."""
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
    """A live WebSocket connection (server→client push only)."""

    def __init__(self, rfile, wfile):
        self.rfile = rfile
        self.wfile = wfile
        self._write_lock = threading.Lock()

    def send_text(self, text):
        frame = _ws_encode_frame(0x1, text.encode("utf-8"))
        with self._write_lock:
            self.wfile.write(frame)
            self.wfile.flush()

    def _send_frame(self, opcode, payload=b""):
        with self._write_lock:
            self.wfile.write(_ws_encode_frame(opcode, payload))
            self.wfile.flush()

    def _read_exact(self, n):
        data = b""
        while len(data) < n:
            chunk = self.rfile.read(n - len(data))
            if not chunk:
                raise ConnectionError("WebSocket closed")
            data += chunk
        return data

    def _read_frame(self):
        """Read one masked (client→server) frame. Returns (opcode, payload) or None on EOF."""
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

    def read_loop(self):
        """Block reading frames until the client closes or errors."""
        try:
            while True:
                frame = self._read_frame()
                if frame is None:
                    break
                opcode, payload = frame
                if opcode == 0x8:  # close
                    self._send_frame(0x8, payload)
                    break
                elif opcode == 0x9:  # ping → pong
                    self._send_frame(0xA, payload)
        except Exception:
            pass


class JSONRPCError(Exception):
    """JSON-RPC 2.0 error with code and message."""
    def __init__(self, code: int, message: str, data: Any = None):
        self.code = code
        self.message = message
        self.data = data
        super().__init__(message)


# Standard JSON-RPC 2.0 error codes
ERR_PARSE_ERROR = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603
ERR_SERVER_ERROR = -32000


def import_qt_core():
    """Import QtCore using a consistent cross-version fallback order.

    Tries qtpy, PySide6, PySide2, and PySide (FreeCAD 0.20/0.21/1.x).
    Returns the QtCore module, or None if unavailable.
    """
    for mod_name in ("qtpy.QtCore", "PySide6.QtCore", "PySide2.QtCore", "PySide.QtCore"):
        try:
            module = __import__(mod_name, fromlist=["QtCore"])
            return module
        except Exception:
            continue
    return None


def import_qt_widgets():
    """Import QtWidgets using a consistent cross-version fallback order."""
    for mod_name in ("qtpy.QtWidgets", "PySide6.QtWidgets", "PySide2.QtWidgets", "PySide.QtWidgets"):
        try:
            module = __import__(mod_name, fromlist=["QtWidgets"])
            return module
        except Exception:
            continue
    return None


class FreeCADHTTPJSONRPCServer:
    """HTTP JSON-RPC 2.0 server for FreeCAD.

    Runs a threaded HTTP listener and dispatches method calls to registered
    handlers. All handler calls are marshaled to FreeCAD's Qt main thread via
    a QTimer, because FreeCAD's App/Gui API is not thread-safe.
    """

    def __init__(self, host: str = "127.0.0.1", port: int = 7333):
        self.host = host
        self.port = port
        self._methods: Dict[str, Callable] = {}
        self._server: Optional[HTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self._running = False
        # Main-thread marshaling: App.* / Gui.* are NOT thread-safe and must
        # run on FreeCAD's Qt main thread. The HTTP server runs in a background
        # thread, so we queue calls and drain them on the main thread via a
        # QTimer.
        self._pending = queue.Queue()
        self._qt_timer = None
        self._qt_available = False
        # Live WebSocket connections (server→client push).
        self._ws_connections = set()
        self._ws_lock = threading.Lock()
        self._qt_available = self._has_qt_event_loop()

    @staticmethod
    def _has_qt_event_loop() -> bool:
        """True only when a real Qt QApplication event loop is running (GUI mode).

        In `freecadcmd` (headless CLI), QtCore is importable but there is no
        QApplication event loop — QTimer never fires there and calls would
        block until timeout.
        """
        try:
            from freecad_http_server import import_qt_widgets
            QtWidgets = import_qt_widgets()
            return QtWidgets is not None and QtWidgets.QApplication.instance() is not None
        except Exception:
            return False

    def broadcast(self, message: dict):
        """Push a JSON message to every connected WebSocket client."""
        data = json.dumps(message)
        with self._ws_lock:
            conns = list(self._ws_connections)
        for conn in conns:
            try:
                conn.send_text(data)
            except Exception:
                with self._ws_lock:
                    self._ws_connections.discard(conn)

    def register(self, name: str, fn: Callable) -> "FreeCADHTTPJSONRPCServer":
        """Register a method (both dotted and underscored spellings). Chainable."""
        self._methods[name] = fn
        if "." in name:
            self._methods[name.replace(".", "_")] = fn
        else:
            self._methods[name.replace("_", ".", 1)] = fn
        return self

    def register_many(self, methods: Dict[str, Callable]) -> "FreeCADHTTPJSONRPCServer":
        """Register multiple methods at once. Chainable."""
        for name, fn in methods.items():
            self.register(name, fn)
        return self

    def _lookup(self, name: str):
        fn = self._methods.get(name)
        if fn is not None:
            return fn
        if "." in name:
            return self._methods.get(name.replace(".", "_"))
        return self._methods.get(name.replace("_", ".", 1))

    def _make_error_response(self, req_id: Any, code: int, message: str, data: Any = None) -> dict:
        error = {"code": code, "message": message}
        if data is not None:
            error["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": error}

    def _make_success_response(self, req_id: Any, result: Any) -> dict:
        return {"jsonrpc": "2.0", "id": req_id, "result": result}

    def _ensure_timer(self):
        """Register the Qt main-thread drain mechanism (idempotent).

        Uses a QObject signal with Qt.QueuedConnection connected to a slot on
        the QApplication (which lives on FreeCAD's main thread). Unlike QTimer,
        a signal connected with QueuedConnection works even when `_ensure_timer`
        is first called from a non-main thread, because Qt delivers the slot
        call to the receiver object's thread (main thread).
        """
        if self._qt_timer is not None or not self._has_qt_event_loop():
            if self._qt_timer is None:
                self._qt_available = False
            return
        QtCore = import_qt_core()
        QtWidgets = import_qt_widgets()
        if QtCore is None or QtWidgets is None:
            return
        try:
            qapp = QtWidgets.QApplication.instance()
            if qapp is None:
                return
            # Create a dispatcher QObject parented to qapp so it lives on main thread
            dispatcher = QtCore.QObject(qapp)
            signal_obj = self._make_dispatcher_signal(dispatcher)
            self._qt_timer = (dispatcher, signal_obj)
            signal_obj.connect(self._drain_pending, QtCore.Qt.QueuedConnection)
        except Exception:
            self._qt_timer = None
            self._qt_available = False

    @staticmethod
    def _make_dispatcher_signal(dispatcher):
        """Create a signal on `dispatcher` via a small QObject subclass."""
        QtCore = import_qt_core()
        # PySide2 / PySide6 support defining Signal on a subclass
        class _Bridge(QtCore.QObject):
            trigger = QtCore.Signal()
        b = _Bridge(dispatcher)
        # Keep reference on dispatcher so Python GC doesn't collect it
        dispatcher._song_bridge = b
        return b.trigger

    def _drain_pending(self):
        """QTimer callback — runs on FreeCAD's Qt main thread.

        Executes every queued job and signals the waiting HTTP thread.
        """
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
        """Execute fn(*args, **kwargs) on FreeCAD's main thread and return its result.

        App.* / Gui.* are not thread-safe; calling them from the HTTP worker
        thread can crash FreeCAD. This marshals the call to the Qt main thread
        and blocks until the result is ready, re-raising any exception so the
        caller's existing error handling applies.
        """
        if not self._qt_available:
            return fn(*args, **kwargs)

        holder = {}
        done = threading.Event()
        self._pending.put((fn, args, kwargs, holder, done))
        self._ensure_timer()
        if self._qt_timer is not None:
            self._qt_timer[1].emit()

        if not done.wait(timeout=60.0):
            raise RuntimeError("Timed out waiting for FreeCAD main thread")

        exc = holder.get("exc")
        if exc is not None:
            raise exc
        return holder.get("result")

    def _dispatch(self, request: dict) -> Optional[dict]:
        """Dispatch a single JSON-RPC request. Returns response or None for notifications."""
        if request.get("jsonrpc") != "2.0":
            return self._make_error_response(
                request.get("id"), ERR_INVALID_REQUEST, "Invalid Request: jsonrpc must be '2.0'"
            )

        method_name = request.get("method")
        if not method_name or not isinstance(method_name, str):
            return self._make_error_response(
                request.get("id"), ERR_INVALID_REQUEST, "Invalid Request: method required"
            )

        req_id = request.get("id")
        is_notification = req_id is None

        fn = self._lookup(method_name)
        if fn is None:
            if is_notification:
                return None
            return self._make_error_response(
                req_id, ERR_METHOD_NOT_FOUND, f"Method not found: {method_name}"
            )

        params = request.get("params", {})
        if isinstance(params, list):
            args = params
            kwargs = {}
        elif isinstance(params, dict):
            args = []
            kwargs = params
        else:
            if is_notification:
                return None
            return self._make_error_response(
                req_id, ERR_INVALID_PARAMS, "Invalid params: must be object or array"
            )

        try:
            if args:
                result = self._run_on_main_thread(fn, args, {})
            else:
                result = self._run_on_main_thread(fn, (), kwargs)
        except JSONRPCError as e:
            if is_notification:
                return None
            return self._make_error_response(req_id, e.code, e.message, e.data)
        except TypeError as e:
            if is_notification:
                return None
            return self._make_error_response(req_id, ERR_INVALID_PARAMS, f"Invalid params: {e}")
        except Exception as e:
            if is_notification:
                return None
            tb = traceback.format_exc()
            return self._make_error_response(
                req_id, ERR_INTERNAL_ERROR, f"{type(e).__name__}: {e}", tb
            )

        if is_notification:
            return None
        return self._make_success_response(req_id, result)

    def _build_handler(self):
        """Build the HTTP request handler class with access to this server's dispatch."""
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
                # WebSocket upgrade (server→client push of job-completion events).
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
                    content_length = int(self.headers.get('Content-Length', 0))
                    body = self.rfile.read(content_length).decode('utf-8')

                    try:
                        request = json.loads(body)
                    except (json.JSONDecodeError, UnicodeDecodeError) as e:
                        response = server._make_error_response(None, ERR_PARSE_ERROR, f"Parse error: {e}")
                        self._send_json(response)
                        return

                    response = server._dispatch(request)
                    if response is not None:
                        self._send_json(response)
                    else:
                        self.send_response(204)
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()

                except Exception as e:
                    tb = traceback.format_exc()
                    response = server._make_error_response(None, ERR_INTERNAL_ERROR, f"{type(e).__name__}: {e}", tb)
                    self._send_json(response)

            def _send_json(self, data: dict):
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write((json.dumps(data) + "\n").encode("utf-8"))

        return Handler

    def start(self) -> bool:
        """Start the HTTP server in a background thread."""
        if self._running:
            return True
        self._running = True

        handler = self._build_handler()
        # ThreadingHTTPServer so a long-lived WebSocket connection (which blocks
        # its handler thread in read_loop) doesn't starve JSON-RPC requests.
        self._server = ThreadingHTTPServer((self.host, self.port), handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

        # Register the Qt main-thread drain timer so App/Gui calls are marshaled
        # off the HTTP worker thread (prevents crashes from thread-unsafe access).
        self._ensure_timer()

        print(f"[FreeCADHTTPJSONRPC] Server listening on http://{self.host}:{self.port}")
        return True

    def stop(self):
        """Stop the server."""
        self._running = False
        if self._qt_timer is not None:
            try:
                self._qt_timer[1].disconnect()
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
        print("[FreeCADHTTPJSONRPC] Server stopped")

    def is_running(self) -> bool:
        return self._running

    def list_methods(self):
        """Return list of registered method names."""
        return sorted(self._methods.keys())

    def get_method_info(self, name: str) -> Optional[dict]:
        """Return method docstring and signature info."""
        fn = self._methods.get(name)
        if fn is None:
            return None
        import inspect
        sig = str(inspect.signature(fn)) if hasattr(inspect, "signature") else "(...)"
        return {"name": name, "doc": fn.__doc__ or "", "signature": sig}


def _build_method_descriptions() -> list:
    """Build the unified method descriptors for rpc.discover.

    SONG shows ONE tool entry per method. We expose a single `freecad.execute`
    entry point (plus a `freecad.list_actions` helper) so the model sees a
    clean, authoritative interface instead of 40+ individual tools.
    """
    return [
        {
            "name": "freecad.execute",
            "description": (
                "Execute a FreeCAD operation. This is the single entry point for "
                "controlling FreeCAD. Pass an `action` name and a `params` object. "
                "Available action categories: document management (create_document, "
                "open_document, save_document, close_document, list_documents, "
                "get_document, get_objects, select_object, delete_object, "
                "rename_object, recompute), Part primitives (add_box, add_cylinder, "
                "add_sphere, add_cone, add_torus), boolean operations "
                "(boolean_union, boolean_difference, boolean_intersection), "
                "transformations (translate_object, rotate_object, scale_object), "
                "Sketcher (new_sketch, add_line, add_circle, add_rectangle, "
                "add_constraint), PartDesign features (add_body, pad_feature, "
                "pocket_feature, fillet_feature, chamfer_feature), view control "
                "(fit_view, set_view, screenshot, set_visibility), import/export "
                "(export_step, export_stl, import_step, import_stl), measurement "
                "(measure_distance, get_bounding_box), workbench switching "
                "(activate_workbench, list_workbenches), and window control "
                "(window.set_position, window.embed, window.release). "
                "Call `freecad.list_actions` to enumerate every available action, "
                "or read the bundled docs (tool-freecad-freecad_reference.md) for "
                "a full API reference with parameters and examples. "
                "Inspect state before mutating: use get_objects / get_document to "
                "verify names first, and call recompute after geometry changes."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "The operation to perform (e.g. 'add_box', 'pad_feature', 'get_objects'). May omit the 'freecad.' prefix."
                    },
                    "params": {
                        "type": "object",
                        "description": "Keyword arguments for the action (e.g. {'name': 'Box1', 'length': 10, 'width': 5, 'height': 2})."
                    }
                },
                "required": ["action"]
            }
        },
        {
            "name": "freecad.list_actions",
            "description": "List every available FreeCAD action name (without the 'freecad.' prefix). Use this to discover what operations are possible.",
            "params": {
                "type": "object",
                "properties": {}
            }
        },
    ]


def start_in_freecad(namespace: Dict[str, Callable], port: int = 7333) -> "FreeCADHTTPJSONRPCServer":
    """Start the HTTP JSON-RPC server inside FreeCAD with a given namespace.

    Args:
        namespace: dict of {method_name: callable} to register
        port: HTTP port to listen on

    Returns:
        The running FreeCADHTTPJSONRPCServer instance
    """
    server = FreeCADHTTPJSONRPCServer(host="127.0.0.1", port=port)
    server.register_many(namespace)
    server.register("rpc.list_methods", server.list_methods)
    server.register("rpc.get_method_info", server.get_method_info)
    server.register("rpc.ping", lambda: {"pong": True, "server": "freecad-jsonrpc", "version": "1.0.0"})

    method_descriptions = _build_method_descriptions()
    server.register("rpc.discover", lambda: {
        "methods": method_descriptions,
        "transport": ["http", "websocket"]
    })

    # Wire async job completion → WebSocket push (freecad.job_completed).
    try:
        import freecad_methods
        freecad_methods._register_completion_callback(
            lambda job_id, status, result: server.broadcast({
                "method": "freecad.job_completed",
                "params": {"job_id": job_id, "status": status, "result": result},
            })
        )
    except Exception:
        pass

    server.start()
    return server
