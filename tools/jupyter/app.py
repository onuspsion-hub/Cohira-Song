#!/usr/bin/env python3
"""
app.py — Jupyter bridge launcher (SONG entry point).

Jupyter runs as a web server with a REST API + kernel WebSockets. This entry
point starts a JSON-RPC 2.0 HTTP server that SONG talks to, and lazily connects
to the Jupyter server on first use.

  1. Starts the JSON-RPC HTTP server on the SONG-assigned port (--port /
     Cohira_BRIDGE_PORT).
  2. The Jupyter REST client connects lazily, so the tool still starts even if
     Jupyter isn't running yet — the model can call get_version() and guide the
     user to start it.
  3. Shuts down cleanly on SIGTERM/SIGINT.

Environment variables:
  Cohira_BRIDGE_PORT — Port this server listens on (SONG-assigned).
  JUPYTER_URL        — Jupyter server URL (default http://127.0.0.1:8888).
  JUPYTER_TOKEN      — Jupyter server token.
"""

import asyncio
import json
import logging
import os
import signal
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from jupyter_methods import execute, list_actions

DEFAULT_PORT = 7339

ERR_PARSE_ERROR = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603


def _configure_logging():
    level = os.environ.get("JUPYTER_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="[Jupyter] %(levelname)s %(name)s: %(message)s",
    )


def _method_descriptions():
    return [
        {
            "name": "jupyter.execute",
            "description": (
                "Execute a Jupyter operation. Single entry point for driving "
                "Jupyter Notebooks/Lab: start/manage kernels, run code in live "
                "kernels (returning text + rich output as JSON), and create/read/"
                "save notebooks. Start with get_version to verify the server, then "
                "list_kernelspecs and start_kernel before running code. Call "
                "jupyter.list_actions to see every action, or read the bundled "
                "tooldocs for the full reference."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {"type": "string", "description": "The operation to perform (e.g. 'execute')."},
                    "params": {"type": "object", "description": "Keyword arguments for the action."},
                },
                "required": ["action"],
            },
        },
        {
            "name": "jupyter.list_actions",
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
            result = {"pong": True, "server": "jupyter-jsonrpc", "version": "1.0.0"}
        elif method == "rpc.discover":
            result = {"methods": _method_descriptions(), "transport": ["http"]}
        elif method == "rpc.list_methods":
            result = [m["name"] for m in _method_descriptions()]
        elif method == "jupyter.list_actions":
            result = list_actions()
        elif method == "jupyter.execute":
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
        self._head = None
        self._body_start = 0
        self._content_length = 0
        self._method = None

    def connection_made(self, transport):
        self.transport = transport

    def data_received(self, data):
        self.buffer += data
        if self._head is None:
            idx = self.buffer.find(b"\r\n\r\n")
            if idx == -1:
                return
            self._head = self.buffer[: idx + 4]
            self._body_start = idx + 4
            self._method, _path, self._headers = _parse_head(self._head)
            self._content_length = int(self._headers.get("content-length", "0") or "0")

        if len(self.buffer) - self._body_start < self._content_length:
            return

        body = self.buffer[self._body_start: self._body_start + self._content_length]
        self._respond(body)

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
        result_body = _handle_jsonrpc(body)
        self.transport.write(_http_response(200, result_body))
        self.transport.close()


def serve(port, host="127.0.0.1"):
    loop = asyncio.new_event_loop()
    asyncio.set_event_loop(loop)
    server = loop.run_until_complete(loop.create_server(DispatcherProtocol, host, port))
    print(f"[Jupyter] JSON-RPC server listening on http://{host}:{port}")
    try:
        loop.run_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.close()
        loop.run_until_complete(server.wait_closed())
        loop.close()
        print("[Jupyter] server stopped")


def main():
    _configure_logging()
    log = logging.getLogger("jupyter.app")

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
