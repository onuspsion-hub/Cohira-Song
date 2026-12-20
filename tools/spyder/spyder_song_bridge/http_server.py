# -*- coding: utf-8 -*-
"""
http_server.py — HTTP JSON-RPC 2.0 server for the SONG Spyder bridge.

Runs inside Spyder's Python environment. Accepts standard JSON-RPC 2.0 POST
requests over HTTP so SONG's fetch()-based client can connect.

Every method call is marshalled to the Qt main thread via the plugin's
``_Bridge`` QObject (queued signal/slot), because Spyder widgets are not
thread-safe. Pure-metadata methods (rpc.ping, rpc.discover, rpc.list_methods)
are registered as thread-safe and run directly on the HTTP worker thread.
"""

from __future__ import annotations

import json
import threading
import traceback
from typing import Any, Callable, Dict, Optional

try:
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
except ImportError:  # pragma: no cover
    from BaseHTTPServer import BaseHTTPRequestHandler, HTTPServer
    from socketserver import ThreadingMixIn

    class ThreadingHTTPServer(ThreadingMixIn, HTTPServer):
        daemon_threads = True


ERR_PARSE_ERROR = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603


class JSONRPCError(Exception):
    def __init__(self, code: int, message: str, data: Any = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data


class SpyderHTTPJSONRPCServer:
    """HTTP JSON-RPC 2.0 server that dispatches to Spyder on the main thread."""

    def __init__(self, host: str, port: int, bridge, plugin):
        self.host = host
        self.port = port
        self._bridge = bridge
        self._plugin = plugin
        self._methods: Dict[str, Callable] = {}
        self._thread_safe_methods = set()
        self._server = None
        self._thread = None
        self._running = False

    # -- registration -------------------------------------------------------

    def register(self, name: str, fn: Callable) -> "SpyderHTTPJSONRPCServer":
        self._methods[name] = fn
        return self

    def register_thread_safe(self, name: str, fn: Callable) -> "SpyderHTTPJSONRPCServer":
        self._methods[name] = fn
        self._thread_safe_methods.add(name)
        return self

    def register_many(self, methods: Dict[str, Callable]) -> "SpyderHTTPJSONRPCServer":
        self._methods.update(methods)
        return self

    # -- responses ----------------------------------------------------------

    def _error(self, req_id, code, message, data=None):
        error = {"code": code, "message": message}
        if data is not None:
            error["data"] = data
        return {"jsonrpc": "2.0", "id": req_id, "error": error}

    def _success(self, req_id, result):
        return {"jsonrpc": "2.0", "id": req_id, "result": result}

    # -- dispatch -----------------------------------------------------------

    def _dispatch(self, request: dict) -> Optional[dict]:
        if request.get("jsonrpc") != "2.0":
            return self._error(request.get("id"), ERR_INVALID_REQUEST, "jsonrpc must be '2.0'")

        method_name = request.get("method")
        if not method_name or not isinstance(method_name, str):
            return self._error(request.get("id"), ERR_INVALID_REQUEST, "method required")

        req_id = request.get("id")
        is_notification = req_id is None

        fn = self._methods.get(method_name)
        if fn is None:
            if is_notification:
                return None
            return self._error(req_id, ERR_METHOD_NOT_FOUND, f"Method not found: {method_name}")

        params = request.get("params", {})
        if isinstance(params, list):
            args, kwargs = params, {}
        elif isinstance(params, dict):
            args, kwargs = [], params
        else:
            if is_notification:
                return None
            return self._error(req_id, ERR_INVALID_PARAMS, "params must be object or array")

        try:
            if method_name in self._thread_safe_methods:
                result = fn(*args, **kwargs)
            else:
                result = self._bridge.run(fn, args, kwargs)
        except JSONRPCError as e:
            if is_notification:
                return None
            return self._error(req_id, e.code, e.message, e.data)
        except TypeError as e:
            if is_notification:
                return None
            return self._error(req_id, ERR_INVALID_PARAMS, f"Invalid params: {e}")
        except Exception as e:  # noqa: BLE001
            if is_notification:
                return None
            return self._error(req_id, ERR_INTERNAL_ERROR, f"{type(e).__name__}: {e}", traceback.format_exc())

        if is_notification:
            return None
        return self._success(req_id, result)

    # -- HTTP handler -------------------------------------------------------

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

            def do_POST(self):
                try:
                    content_length = int(self.headers.get("Content-Length", 0))
                    body = self.rfile.read(content_length).decode("utf-8")
                    try:
                        request = json.loads(body)
                    except (json.JSONDecodeError, UnicodeDecodeError) as e:
                        self._send_json(server._error(None, ERR_PARSE_ERROR, f"Parse error: {e}"))
                        return
                    response = server._dispatch(request)
                    if response is not None:
                        self._send_json(response)
                    else:
                        self.send_response(204)
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()
                except Exception as e:  # noqa: BLE001
                    self._send_json(server._error(None, ERR_INTERNAL_ERROR, f"{type(e).__name__}: {e}", traceback.format_exc()))

            def _send_json(self, data):
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Access-Control-Allow-Origin", "*")
                self.end_headers()
                self.wfile.write((json.dumps(data) + "\n").encode("utf-8"))

        return Handler

    # -- lifecycle ----------------------------------------------------------

    def start(self) -> bool:
        if self._running:
            return True
        self._running = True
        handler = self._build_handler()
        self._server = ThreadingHTTPServer((self.host, self.port), handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        print(f"[SONG Spyder Bridge] JSON-RPC server listening on http://{self.host}:{self.port}")
        return True

    def stop(self):
        self._running = False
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
        print("[SONG Spyder Bridge] Server stopped")

    def is_running(self) -> bool:
        return self._running

    def list_methods(self):
        return sorted(self._methods.keys())
