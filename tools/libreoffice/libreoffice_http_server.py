# -*- coding: utf-8 -*-
"""
libreoffice_http_server.py — HTTP JSON-RPC 2.0 server for LibreOffice.

Runs in the external Python process that controls LibreOffice via UNO (pyuno).
Accepts standard JSON-RPC 2.0 POST requests over HTTP so SONG's fetch()-based
client can connect.

Unlike Blender/FreeCAD, LibreOffice is controlled via UNO remote procedure
calls over a socket, so there is no GUI main-thread constraint — method calls
can be dispatched directly from the HTTP worker thread.

Each request body is a single JSON-RPC object:
  {"jsonrpc": "2.0", "id": 1, "method": "libreoffice.execute", "params": {...}}
"""

import json
import threading
import traceback
from typing import Any, Callable, Dict, Optional

try:
    from http.server import BaseHTTPRequestHandler, HTTPServer
except ImportError:
    from BaseHTTPServer import BaseHTTPRequestHandler, HTTPServer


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


class LibreOfficeHTTPJSONRPCServer:
    """HTTP JSON-RPC 2.0 server for LibreOffice.

    Runs a threaded HTTP listener and dispatches method calls to registered
    handlers. UNO calls are safe from any thread, so no main-thread marshaling
    is required.
    """

    def __init__(self, host: str = "127.0.0.1", port: int = 7337):
        self.host = host
        self.port = port
        self._methods: Dict[str, Callable] = {}
        self._server: Optional[HTTPServer] = None
        self._thread: Optional[threading.Thread] = None
        self._running = False

    def register(self, name: str, fn: Callable) -> "LibreOfficeHTTPJSONRPCServer":
        """Register a method. Chainable."""
        self._methods[name] = fn
        return self

    def register_many(self, methods: Dict[str, Callable]) -> "LibreOfficeHTTPJSONRPCServer":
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
            if args:
                result = fn(*args)
            else:
                result = fn(**kwargs)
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
        self._server = HTTPServer((self.host, self.port), handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

        print(f"[LibreOfficeHTTPJSONRPC] Server listening on http://{self.host}:{self.port}")
        return True

    def stop(self):
        """Stop the server."""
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
        print("[LibreOfficeHTTPJSONRPC] Server stopped")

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

    SONG shows ONE tool entry per method. We expose a single `libreoffice.execute`
    entry point (plus a `libreoffice.list_actions` helper) so the model sees a
    clean, authoritative interface instead of 20+ individual tools.
    """
    return [
        {
            "name": "libreoffice.execute",
            "description": (
                "Execute a LibreOffice operation. This is the single entry point for "
                "controlling LibreOffice. Pass an `action` name and a `params` object. "
                "Available action categories: document operations (create_document, "
                "open_document, import_document, insert_document, save_document, "
                "close_document), text editing (write_text, get_document_text, "
                "get_formatted_text, get_paragraph, get_selection), spreadsheet "
                "(set_cell_value, get_cell_value, list_sheets), export (export_pdf, "
                "export_docx), and window control (bring_to_front, is_window_visible, "
                "window.set_position, window.embed, window.release). "
                "Call `libreoffice.list_actions` to enumerate every available action, "
                "or read the bundled docs (tool-libreoffice-libreoffice_reference.md) "
                "for a full API reference with parameters and examples. "
                "IMPORTANT: read before editing — call get_document_text() or "
                "get_formatted_text() to see current content before making changes."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": "The operation to perform (e.g. 'create_document', 'write_text', 'get_document_text'). May omit the 'libreoffice.' prefix."
                    },
                    "params": {
                        "type": "object",
                        "description": "Keyword arguments for the action (e.g. {'doc_type': 'writer'} or {'text_content': 'Hello'})."
                    }
                },
                "required": ["action"]
            }
        },
        {
            "name": "libreoffice.list_actions",
            "description": "List every available LibreOffice action name (without the 'libreoffice.' prefix). Use this to discover what operations are possible.",
            "params": {
                "type": "object",
                "properties": {}
            }
        },
    ]


def start_in_libreoffice(namespace: Dict[str, Callable], port: int = 7337) -> "LibreOfficeHTTPJSONRPCServer":
    """Start the HTTP JSON-RPC server with a given namespace.

    Args:
        namespace: dict of {method_name: callable} to register
        port: HTTP port to listen on

    Returns:
        The running LibreOfficeHTTPJSONRPCServer instance
    """
    server = LibreOfficeHTTPJSONRPCServer(host="127.0.0.1", port=port)
    server.register_many(namespace)
    server.register("rpc.list_methods", server.list_methods)
    server.register("rpc.get_method_info", server.get_method_info)
    server.register("rpc.ping", lambda: {"pong": True, "server": "libreoffice-jsonrpc", "version": "1.0.0"})

    method_descriptions = _build_method_descriptions()
    server.register("rpc.discover", lambda: {
        "methods": method_descriptions,
        "transport": ["http"]
    })
    server.start()
    return server
