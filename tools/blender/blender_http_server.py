# -*- coding: utf-8 -*-
"""
blender_http_server.py — HTTP JSON-RPC 2.0 server for Blender.

Runs inside Blender's Python environment. Accepts standard JSON-RPC 2.0
POST requests over HTTP so SONG's fetch()-based client can connect.

Each request body is a single JSON-RPC object:
  {"jsonrpc": "2.0", "id": 1, "method": "add_cube", "params": {"size": 2}}

Response:
  {"jsonrpc": "2.0", "id": 1, "result": "Cube"}
  {"jsonrpc": "2.0", "id": 1, "error": {"code": -32601, "message": "Method not found"}}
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
    """A live WebSocket connection (server→client push only).

    Reads happen on the handler thread (via rfile); writes are serialized with
    a lock because the main-thread broadcast and the handler's pong/close both
    write to the same socket.
    """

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
        """Block reading frames until the client closes or errors. Responds to
        ping (pong) and close (echo close)."""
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
                # text/binary/continuation frames are ignored (push-only server)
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


class BlenderHTTPJSONRPCServer:
    """HTTP JSON-RPC 2.0 server for Blender.
    Runs a threaded HTTP listener and dispatches method calls to registered handlers."""

    def __init__(self, host: str = "127.0.0.1", port: int = 7332):
        self.host = host
        self.port = port
        self._methods: Dict[str, Callable] = {}
        self._server: Optional[HTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self._running = False
        # Main-thread marshaling: bpy.ops.* / bpy.data / bpy.context are NOT
        # thread-safe and must run on Blender's main thread. The HTTP server
        # runs in a background thread, so we queue calls and drain them on the
        # main thread via bpy.app.timers.
        self._pending = queue.Queue()
        self._timer_registered = False
        # Methods that never touch bpy and can run directly on the HTTP worker
        # thread (no main-thread marshaling). This keeps ping/discover fast and
        # lets them respond even when the main thread is busy (e.g. headless
        # smoke tests that block the main thread to keep Blender alive).
        self._thread_safe_methods = set()
        # Live WebSocket connections (server→client push). Guarded by a lock
        # because the main-thread broadcast and the handler thread both touch it.
        self._ws_connections = set()
        self._ws_lock = threading.Lock()
        try:
            import bpy  # noqa: F401
            self._bpy_available = True
        except Exception:
            self._bpy_available = False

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

    def register(self, name: str, fn: Callable) -> "BlenderHTTPJSONRPCServer":
        """Register a method. Chainable."""
        self._methods[name] = fn
        return self

    def register_thread_safe(self, name: str, fn: Callable) -> "BlenderHTTPJSONRPCServer":
        """Register a method that is safe to run on the HTTP worker thread.

        Use this for pure-metadata methods (rpc.ping, rpc.discover, etc.) that
        never touch bpy. They bypass main-thread marshaling entirely.
        """
        self._methods[name] = fn
        self._thread_safe_methods.add(name)
        return self

    def register_many(self, methods: Dict[str, Callable]) -> "BlenderHTTPJSONRPCServer":
        """Register multiple methods at once. Chainable."""
        self._methods.update(methods)
        return self

    def _make_error_response(self, req_id: Any, code: int, message: str, data: Any = None) -> dict:
        error = {"code": code, "message": message}
        if data is not None:
            error["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": error}

    def _make_success_response(self, req_id: Any, result: Any) -> dict:
        return {"jsonrpc": "2.0", "id": req_id, "result": result}

    def _ensure_timer(self):
        """Register the main-thread drain timer (idempotent).

        CRITICAL: bpy.app.timers are CLEARED whenever a file is loaded
        (open_mainfile / open_file). The `_timer_registered` flag alone is not
        enough — after a file load the flag is still True but the timer is gone,
        so every marshalled call blocks forever. We must re-check the actual
        registration state via bpy.app.timers.is_registered() and re-register
        if the timer was silently cleared.
        """
        if not self._bpy_available:
            return
        try:
            import bpy
            if bpy.app.timers.is_registered(self._drain_pending):
                self._timer_registered = True
                return
            bpy.app.timers.register(self._drain_pending, first_interval=0.05)
            self._timer_registered = True
        except Exception:
            self._timer_registered = False

    def _drain_pending(self):
        """Timer callback — runs on Blender's main thread.

        Executes every queued job and signals the waiting HTTP thread.
        Returns the interval (seconds) until the next invocation.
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
        return 0.05

    def _run_on_main_thread(self, fn, args, kwargs):
        """Execute fn(*args, **kwargs) on Blender's main thread and return its result.

        bpy.ops.* and bpy.data/bpy.context are not thread-safe; calling them from
        the HTTP worker thread segfaults Blender. This marshals the call to the
        main thread and blocks until the result is ready, re-raising any
        exception so the caller's existing error handling applies.
        """
        if not self._bpy_available:
            return fn(*args, **kwargs)

        holder = {}
        done = threading.Event()
        self._pending.put((fn, args, kwargs, holder, done))
        self._ensure_timer()

        if not done.wait(timeout=60.0):
            raise RuntimeError("Timed out waiting for Blender main thread")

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

        fn = self._methods.get(method_name)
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
            if method_name in self._thread_safe_methods:
                # Pure-metadata method — safe to run directly on this thread.
                if args:
                    result = fn(*args)
                else:
                    result = fn(**kwargs)
            elif args:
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
                # Suppress default HTTP logging; use print for Blender console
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
                        # Notification — 204 No Content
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

        # Register the main-thread drain timer so bpy calls are marshaled off
        # the HTTP worker thread (prevents segfaults from bpy.ops.*).
        self._ensure_timer()

        print(f"[BlenderHTTPJSONRPC] Server listening on http://{self.host}:{self.port}")
        return True

    def stop(self):
        """Stop the server."""
        self._running = False
        if self._timer_registered:
            try:
                import bpy
                if bpy.app.timers.is_registered(self._drain_pending):
                    bpy.app.timers.unregister(self._drain_pending)
            except Exception:
                pass
            self._timer_registered = False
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
        print("[BlenderHTTPJSONRPC] Server stopped")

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

    SONG shows ONE tool entry per method. We expose a single `blender.execute`
    entry point (plus a `blender.list_actions` helper) so the model sees a
    clean, authoritative interface instead of 200+ individual tools.

    The full 200+ operations remain reachable through `blender.execute` with
    an `action` name. The operator index (natural-language → action mapping)
    lives in `tooldocs/blender_operator_index.md`, which SONG auto-loads into
    CodeView for on-demand reading.
    """
    return [
        {
            "name": "blender.execute",
            "description": (
                "Execute a Blender operation. This is the single entry point for "
                "controlling Blender. Pass an `action` name and a `params` object. "
                "Core building blocks: create (returns a handle), get_object, "
                "get_scene_graph, delete, set_name, duplicate, get_transform, "
                "set_transform, set_visibility, set_parent, set_material, select, "
                "edit, keyframe, render, render_animation, viewport_screenshot, "
                "create_mesh, aim_camera, set_render_denoise. "
                "Scene queries (get_objects, get_selected, get_active_object, "
                "get_materials, get_mesh_info, get_vertices, get_edges, get_faces), "
                "modifiers (modifier_add, modifier_set, modifier_apply, "
                "modifier_list), sculpting (sculpt_brush_list, sculpt_brush_select, "
                "sculpt_symmetry_set, sculpt_mode_toggle), physics (rigidbody_add, "
                "rigidbody_set, physics_bake), curves (add_bezier_curve, "
                "add_nurbs_curve, curve_subdivide), animation (set_frame, keyframe, "
                "play_animation), rigging (add_armature, add_bone, add_constraint, "
                "add_driver), materials (new_material, new_glass_material, "
                "set_material_property), world (set_world, set_world_hdri), and "
                "window control (window.set_position, window.embed, "
                "window.release). "
                "Call `blender.list_actions` to enumerate every available action, "
                "or read the bundled docs (tool-blender-blender_operator_index.md) "
                "for a natural-language → action mapping with tips and workflows. "
                "Inspect state before mutating: use get_objects / get_object / "
                "get_mesh_info to verify names and selections first."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "The operation to perform (e.g. 'create', 'set_transform', 'get_objects'). May omit the 'blender.' prefix."
                    },
                    "params": {
                        "type": "object",
                        "description": "Keyword arguments for the action (e.g. {'type': 'cube', 'name': 'box', 'location': [0,0,1]})."
                    }
                },
                "required": ["action"]
            }
        },
        {
            "name": "blender.list_actions",
            "description": "List every available Blender action name (without the 'blender.' prefix). Use this to discover what operations are possible.",
            "params": {
                "type": "object",
                "properties": {}
            }
        },
    ]


def start_in_blender(namespace: Dict[str, Callable], port: int = 7332) -> "BlenderHTTPJSONRPCServer":
    """Start the HTTP JSON-RPC server inside Blender with a given namespace.

    Args:
        namespace: dict of {method_name: callable} to register
        port: HTTP port to listen on

    Returns:
        The running BlenderHTTPJSONRPCServer instance
    """
    server = BlenderHTTPJSONRPCServer(host="127.0.0.1", port=port)
    server.register_many(namespace)
    # Pure-metadata methods never touch bpy, so register them as thread-safe.
    # They respond directly on the HTTP worker thread without main-thread
    # marshaling — faster, and they work even when the main thread is blocked.
    server.register_thread_safe("rpc.list_methods", server.list_methods)
    server.register_thread_safe("rpc.get_method_info", server.get_method_info)
    server.register_thread_safe("rpc.ping", lambda: {"pong": True, "server": "blender-jsonrpc", "version": "3.0.0"})

    # Build unified rpc.discover response (single blender.execute entry point)
    method_descriptions = _build_method_descriptions()
    server.register_thread_safe("rpc.discover", lambda: {
        "methods": method_descriptions,
        "transport": ["http", "websocket"]
    })

    # Wire async job completion → WebSocket push (blender.job_completed).
    try:
        import blender_methods
        blender_methods._register_completion_callback(
            lambda job_id, status, result: server.broadcast({
                "method": "blender.job_completed",
                "params": {"job_id": job_id, "status": status, "result": result},
            })
        )
    except Exception:
        pass

    server.start()
    return server
