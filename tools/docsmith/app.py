#!/usr/bin/env python3
"""app.py — DocSmith JSON-RPC 2.0 server (SONG entry point).

Exposes one unified entry point, docsmith.execute(action, params), plus
docsmith.list_actions. Pure stdlib HTTP transport; the only third-party
dependency is python-docx (and it is optional — see docsmith.docx_available).

SONG launches:  <venv-python> app.py --port <assigned>

Environment:
  Cohira_BRIDGE_PORT   — port to listen on (SONG-assigned)
  DOCSMITH_OUTPUT_DIR  — override the output directory
  DOCSMITH_LOG_LEVEL   — DEBUG | INFO | WARNING | ERROR
"""

from __future__ import annotations

import json
import logging
import os
import signal
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

DEFAULT_PORT = 7350
VERSION = "1.0.0"
WEB_DIR = Path(__file__).resolve().parent / "web"

ERR_PARSE = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL = -32603


def _configure_logging():
    level = os.environ.get("DOCSMITH_LOG_LEVEL", "INFO").upper()
    logging.basicConfig(
        level=getattr(logging, level, logging.INFO),
        format="[DocSmith] %(levelname)s %(name)s: %(message)s",
    )


# ── method descriptors ───────────────────────────────────────────────────────

def _methods() -> list[dict]:
    return [
        {
            "name": "docsmith.execute",
            "description": (
                "Execute a DocSmith operation. Single entry point for drafting "
                "and rendering business, operational, technical, governance and "
                "everyday-correspondence documents as .docx, .html or .md. "
                "Pass an `action` name and a `params` object. "
                "Actions: list_templates, get_template_info, validate_draft, "
                "render_document, list_actions. "
                "Start with list_templates, then get_template_info for the chosen "
                "template_id, then render_document. Rendering validates first and "
                "refuses invalid drafts with a fix-it hint. "
                "Read the bundled tooldocs (auto-loaded in CodeView) for the "
                "32 template blueprints and the writing style rules."
            ),
            "params": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "description": (
                            "Operation name: list_templates, get_template_info, "
                            "validate_draft, render_document, list_actions."
                        ),
                    },
                    "params": {
                        "type": "object",
                        "description": (
                            "Keyword arguments for the action. "
                            "render_document takes: template_id, title, metadata "
                            "{author,date,document_id,status}, sections "
                            "{section_key: markdown}, format (docx|html|md), "
                            "output_dir, filename, force."
                        ),
                    },
                },
                "required": ["action"],
            },
        },
        {
            "name": "docsmith.list_actions",
            "description": "List every available DocSmith action name.",
            "params": {"type": "object", "properties": {}},
        },
    ]


# ── JSON-RPC dispatch ────────────────────────────────────────────────────────

def _response(rid, result=None, error=None) -> bytes:
    resp: dict = {"jsonrpc": "2.0", "id": rid}
    if error is not None:
        resp["error"] = error
    else:
        resp["result"] = result
    return json.dumps(resp).encode("utf-8")


def handle_jsonrpc(raw: bytes) -> bytes:
    """Dispatch a JSON-RPC request body; return the response body bytes."""
    import docsmith  # imported late so the module is on sys.path first

    try:
        req = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError):
        return _response(None, error={"code": ERR_PARSE, "message": "Parse error"})

    if isinstance(req, list):
        if not req:
            return _response(None, error={"code": ERR_INVALID_REQUEST,
                                          "message": "Empty batch"})
        parts = []
        for item in req:
            body = handle_jsonrpc(json.dumps(item).encode("utf-8"))
            parsed = json.loads(body)
            if parsed.get("id") is not None or "error" in parsed:
                parts.append(parsed)
        return json.dumps(parts).encode("utf-8")

    if not isinstance(req, dict):
        return _response(None, error={"code": ERR_INVALID_REQUEST,
                                      "message": "Request must be an object"})

    rid = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    if not isinstance(params, dict):
        return _response(rid, error={"code": ERR_INVALID_PARAMS,
                                     "message": "params must be an object"})

    try:
        if method == "rpc.ping":
            result = {"pong": True, "server": "docsmith", "version": VERSION}
        elif method == "rpc.discover":
            result = {"methods": _methods(), "transport": ["http"]}
        elif method == "rpc.list_methods":
            result = [m["name"] for m in _methods()]
        elif method == "rpc.get_method_info":
            name = params.get("name")
            found = next((m for m in _methods() if m["name"] == name), None)
            if found is None:
                return _response(rid, error={
                    "code": ERR_INVALID_PARAMS,
                    "message": f"Unknown method: {name}"})
            result = found
        elif method == "docsmith.list_actions":
            result = docsmith.list_actions()
        elif method == "docsmith.execute":
            action = params.get("action")
            if not action:
                return _response(rid, error={
                    "code": ERR_INVALID_PARAMS,
                    "message": "Missing 'action'"})
            result = docsmith.execute(action, params.get("params") or {})
        else:
            return _response(rid, error={
                "code": ERR_METHOD_NOT_FOUND,
                "message": f"Method not found: {method}"})
    except Exception as exc:  # pragma: no cover - defensive
        logging.getLogger("docsmith.app").exception("rpc method %s failed", method)
        return _response(rid, error={"code": ERR_INTERNAL, "message": str(exc)})

    return _response(rid, result=result)


# ── the document library API (for the UI) ────────────────────────────────────
#
# A thin REST layer over the same docsmith actions the model calls. The UI and
# the model hit the same functions — there is no second implementation.

def _library_response(method: str, path: str, body: bytes) -> tuple[int, bytes]:
    """Handle /api/* for the UI. Returns (status, json_bytes)."""
    import docsmith

    def ok(payload):
        return 200, json.dumps(payload).encode("utf-8")

    def err(status, message, **extra):
        out = {"error": message}
        out.update(extra)
        return status, json.dumps(out).encode("utf-8")

    try:
        if method == "GET" and path == "/api/documents":
            return ok(docsmith.list_documents())

        if method == "GET" and path.startswith("/api/document/"):
            stem = path[len("/api/document/"):].strip("/")
            return ok(docsmith.open_document(stem))

        if method == "POST" and path == "/api/save":
            payload = json.loads(body or b"{}")
            result = docsmith.save_document(
                stem=payload.get("stem", ""),
                sections=payload.get("sections"),
                title=payload.get("title"),
                metadata=payload.get("metadata"),
                format=payload.get("format"),
                force=bool(payload.get("force")),
            )
            return ok(result)
    except json.JSONDecodeError:
        return err(400, "Invalid JSON body")
    except Exception as exc:  # pragma: no cover - defensive
        logging.getLogger("docsmith.http").exception("api %s %s failed", method, path)
        return err(500, str(exc))

    return err(404, "not found")


def _serve_static(path: str) -> tuple[int, str, bytes]:
    """Serve the UI from web/. Returns (status, content_type, body)."""
    import mimetypes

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


def _serve_rendered(stem: str) -> tuple[int, str, bytes]:
    """Serve one rendered document for the preview iframe (HTML only)."""
    import library
    import paths

    try:
        directory = paths.resolve_output_dir(None)
    except Exception:
        return 404, "text/plain", b"Not Found"
    target = library.format_path(directory, stem, "html")
    if target is None:
        return 404, "text/plain", b"Not Found"
    return 200, "text/html; charset=utf-8", target.read_bytes()


# ── HTTP transport ───────────────────────────────────────────────────────────

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def _send(self, status: int, body: bytes, content_type: str):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_OPTIONS(self):
        self._send(200, b"", "text/plain")

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
        except ValueError:
            length = 0
        raw = self.rfile.read(length) if length else b"{}"

        if self.path.split("?", 1)[0].startswith("/api/"):
            status, payload = _library_response(
                "POST", self.path.split("?", 1)[0], raw)
            self._send(status, payload, "application/json")
            return

        self._send(200, handle_jsonrpc(raw), "application/json")

    def do_GET(self):
        path = self.path.split("?", 1)[0]

        if path.startswith("/api/"):
            status, payload = _library_response("GET", path, b"")
            self._send(status, payload, "application/json")
            return

        if path.startswith("/doc/"):
            stem = path[len("/doc/"):].strip("/")
            status, ctype, body = _serve_rendered(stem)
            self._send(status, body, ctype)
            return

        if path.rstrip("/") in ("", "/health", "/status"):
            # /health is the liveness probe; / is the UI.
            if path.rstrip("/") == "":
                status, ctype, body = _serve_static("/")
                self._send(status, body, ctype)
                return
            payload = json.dumps({
                "service": "docsmith",
                "version": VERSION,
                "ok": True,
                "hint": "POST JSON-RPC 2.0 to this URL.",
            }).encode("utf-8")
            self._send(200, payload, "application/json")
            return

        status, ctype, body = _serve_static(path)
        self._send(status, body, ctype)

    def log_message(self, *args):
        logging.getLogger("docsmith.http").debug(*args)


def serve(port: int, host: str = "127.0.0.1"):
    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    print(f"[DocSmith] JSON-RPC server listening on http://{host}:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        print("[DocSmith] server stopped", flush=True)


def main():
    _configure_logging()
    log = logging.getLogger("docsmith.app")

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
