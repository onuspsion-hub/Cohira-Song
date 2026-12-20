#!/usr/bin/env python3
"""
rpc_server.py — AI Web Browser JSON-RPC 2.0 server for SONG.

Self-contained entry point. Wraps the Playwright-based WebBrowserService
(web_browser.py) behind a standard JSON-RPC 2.0 HTTP interface, and serves
the live page mirror on the same port so SONG's webview can display the
content the AI is working with.

Ports:
  - JSON-RPC + mirror UI:  --port <n>  (or Cohira_BRIDGE_PORT env var)
  - Internal mirror cache: 7334 (fixed, used by get_mirror_url)

SONG launches this file as:  <venv-python> rpc_server.py --port <assigned>
"""

import sys
import os
import json
import re
import threading
import traceback
from pathlib import Path
from typing import Any, Dict, Optional

# Ensure this directory is importable so web_browser.py resolves its deps.
sys.path.insert(0, str(Path(__file__).resolve().parent))

from web_browser import WebBrowserService


# ── JSON-RPC error codes ────────────────────────────────────────────────────
ERR_PARSE_ERROR = -32700
ERR_INVALID_REQUEST = -32600
ERR_METHOD_NOT_FOUND = -32601
ERR_INVALID_PARAMS = -32602
ERR_INTERNAL_ERROR = -32603


def _method_descriptions() -> list:
    """Build the rpc.discover method descriptors (browser.* surface)."""
    def m(name, desc, props=None, required=None):
        return {
            "name": name,
            "description": desc,
            "params": {
                "type": "object",
                "properties": props or {},
                "required": required or []
            }
        }

    return [
        m("browser.check_browser_ready",
          "Check if the browser is ready. Returns {ready, playwright_installed, browsers_installed, errors, fix_commands}."),
        m("browser.simple_browse",
          "Easiest browsing: navigate to a URL and return the page title + text content (capped at 5k chars).",
          {"url": {"type": "string", "description": "Full URL to load"}}, ["url"]),
        m("browser.help",
          "Show a quick reference of browser commands."),
        m("browser.goto",
          "Navigate to a URL (auto-starts the browser if needed).",
          {"url": {"type": "string", "description": "Full URL to load"}}, ["url"]),
        m("browser.back", "Go back in history."),
        m("browser.forward", "Go forward in history."),
        m("browser.refresh", "Reload the current page."),
        m("browser.click",
          "Click an element by CSS selector.",
          {"selector": {"type": "string"}, "timeout": {"type": "integer"}}, ["selector"]),
        m("browser.type",
          "Type text into an input field.",
          {"selector": {"type": "string"}, "text": {"type": "string"},
           "clear": {"type": "boolean"}, "timeout": {"type": "integer"}},
          ["selector", "text"]),
        m("browser.scroll",
          "Scroll the page.",
          {"direction": {"type": "string"}, "amount": {"type": "integer"}}),
        m("browser.wait_for",
          "Wait for an element to appear.",
          {"selector": {"type": "string"}, "timeout": {"type": "integer"}}, ["selector"]),
        m("browser.get_page_text", "Extract all visible text from the current page."),
        m("browser.get_title", "Get the current page title."),
        m("browser.get_current_url", "Get the current URL."),
        m("browser.get_links", "Extract all links (href + text) from the page."),
        m("browser.get_forms", "Extract all forms (inputs, actions) from the page."),
        m("browser.get_images", "Extract all images (src + alt) from the page."),
        m("browser.set_user_agent",
          "Set a specific user agent string.",
          {"user_agent": {"type": "string"}}, ["user_agent"]),
        m("browser.rotate_fingerprint", "Rotate the browser fingerprint (UA + viewport)."),
        m("browser.clear_cookies", "Clear all cookies."),
        m("browser.set_viewport",
          "Set the viewport size.",
          {"width": {"type": "integer"}, "height": {"type": "integer"}}, ["width", "height"]),
        m("browser.screenshot",
          "Take a PNG screenshot (saved to ~/.web_browser_screenshots/).",
          {"filename": {"type": "string"}}),
        m("browser.start_browser",
          "Start the browser manually.",
          {"headless": {"type": "boolean"}, "browser": {"type": "string"}}),
        m("browser.close", "Close the browser."),
        m("browser.get_status", "Get current browser status."),
        m("browser.get_app_info", "Get application info."),
        m("browser.get_service_status", "Get service status."),
        m("browser.get_mirror_url", "Get the mirror server URL for live page viewing."),
        m("browser.get_page_mirror", "Get the raw HTML of the mirrored page."),
    ]


class WebBrowserRPCServer:
    """JSON-RPC 2.0 dispatcher over the WebBrowserService."""

    def __init__(self, browser_service: WebBrowserService):
        self.browser = browser_service
        self._methods = self._build_method_map()

    def _build_method_map(self) -> Dict[str, Any]:
        ns = self.browser._create_bridge_namespace()
        return {
            "browser.check_browser_ready": ns["check_browser_ready"],
            "browser.simple_browse": ns["simple_browse"],
            "browser.help": ns["help"],
            "browser.goto": ns["goto"],
            "browser.back": ns["back"],
            "browser.forward": ns["forward"],
            "browser.refresh": ns["refresh"],
            "browser.click": ns["click"],
            "browser.type": ns["type"],
            "browser.scroll": ns["scroll"],
            "browser.wait_for": ns["wait_for"],
            "browser.get_page_text": ns["get_page_text"],
            "browser.get_title": ns["get_title"],
            "browser.get_current_url": ns["get_current_url"],
            "browser.get_links": ns["get_links"],
            "browser.get_forms": ns["get_forms"],
            "browser.get_images": ns["get_images"],
            "browser.set_user_agent": ns["set_user_agent"],
            "browser.rotate_fingerprint": ns["rotate_fingerprint"],
            "browser.clear_cookies": ns["clear_cookies"],
            "browser.set_viewport": ns["set_viewport"],
            "browser.screenshot": ns["screenshot"],
            "browser.start_browser": ns["start_browser"],
            "browser.close": ns["close"],
            "browser.get_status": ns["get_service_status"],
            "browser.get_app_info": ns["get_app_info"],
            "browser.get_service_status": ns["get_service_status"],
            "browser.get_mirror_url": ns["get_mirror_url"],
            "browser.get_page_mirror": ns["get_page_mirror"],
            # JSON-RPC protocol methods
            "rpc.ping": lambda: {"pong": True, "server": "aiweb-jsonrpc", "version": "2.0.0"},
            "rpc.discover": lambda: {"methods": _method_descriptions(), "transport": ["http"]},
        }

    def handle_request(self, request: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        req_id = request.get("id")
        method_name = request.get("method", "")
        params = request.get("params", {})

        if request.get("jsonrpc") != "2.0":
            return self._error(req_id, ERR_INVALID_REQUEST, "Invalid Request: jsonrpc must be '2.0'")
        if not method_name:
            return self._error(req_id, ERR_INVALID_REQUEST, "Invalid Request: missing method")

        fn = self._methods.get(method_name)
        if fn is None:
            return self._error(req_id, ERR_METHOD_NOT_FOUND, f"Method not found: {method_name}")

        try:
            if isinstance(params, list):
                result = fn(*params)
            elif isinstance(params, dict):
                result = fn(**params)
            else:
                result = fn()
            return {"jsonrpc": "2.0", "id": req_id, "result": result}
        except Exception as e:
            traceback.print_exc()
            return self._error(req_id, ERR_INTERNAL_ERROR, f"Server error: {e}")

    @staticmethod
    def _error(req_id, code, message):
        return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def _build_mirror_html(svc: WebBrowserService) -> str:
    """Build the live page-mirror HTML served to SONG's webview.

    Preserves the page's <head> (stylesheets, scripts) and injects a <base>
    tag so relative CSS/JS/image URLs resolve against the original site. This
    keeps the mirrored page styled correctly instead of rendering unstyled
    (which previously caused e.g. SVG icons to stretch to fill the viewport).
    """
    title = svc._last_page_title or "AI Web Browser"
    current_url = svc._last_page_url or ""
    raw_html = svc._last_page_html or (
        "<html><body><h1>AI Web Browser</h1>"
        "<p>No page loaded yet. Ask the AI to browse a URL (e.g. browser.goto).</p>"
        "</body></html>"
    )

    head_match = re.search(r"<head[^>]*>(.*?)</head>", raw_html, re.DOTALL | re.IGNORECASE)
    body_match = re.search(r"<body[^>]*>(.*?)</body>", raw_html, re.DOTALL | re.IGNORECASE)
    head_content = head_match.group(1) if head_match else ""
    body_content = body_match.group(1) if body_match else raw_html

    # Inject <base> so relative URLs resolve against the original site.
    base_tag = ""
    if current_url and "<base" not in head_content.lower():
        base_tag = f'<base href="{current_url}">'

    url_bar = ""
    if current_url:
        url_bar = (
            '<div style="display:flex;align-items:center;gap:8px;padding:10px 14px;'
            'background:#2d2d2d;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,sans-serif;'
            'font-size:13px;border-bottom:1px solid #444;min-height:22px;">'
            '<span style="color:#8ab4f8;font-weight:600;white-space:nowrap;">🔗</span>'
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#8ab4f8;">'
            f'{title or "Loading..."}</span>'
            '<span style="color:#666;">—</span>'
            '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#aaa;">'
            f'{current_url}</span>'
            '</div>'
        )

    return (
        '<!DOCTYPE html><html><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"{base_tag}"
        f"{head_content[:500000] if len(head_content) > 500000 else head_content}"
        "<style>html,body{margin:0;padding:0;height:100%;background:#fff;overflow:auto}"
        "#_mirror_content{padding:0;margin:0;height:100%;overflow:auto}</style>"
        "</head><body>"
        + url_bar +
        '<div id="_mirror_content">'
        f"{body_content[:500000] if len(body_content) > 500000 else body_content}"
        "</div>"
        '<script>'
        '  var _loading=false;'
        '  function _poll(){'
        '    if(_loading) return; _loading=true;'
        '    fetch(window.location.href,{headers:{"X-Mirror-Poll":"1"}})'
        '      .then(function(r){return r.text()})'
        '      .then(function(html){document.getElementById("_mirror_content").innerHTML=html;})'
        '      .catch(function(){})'
        '      .finally(function(){_loading=false;});'
        '  }'
        '  setInterval(_poll, 2000);'
        "</script>"
        "</body></html>"
    )


def run_rpc_server(port: int = 7331):
    """Start the browser service + HTTP JSON-RPC server + mirror UI."""
    from http.server import HTTPServer, BaseHTTPRequestHandler

    browser_service = WebBrowserService()
    # Start the async event loop thread (needed for Playwright calls).
    browser_service._start_event_loop_thread()
    # Start the internal mirror cache server (used by get_mirror_url).
    browser_service.start_mirror_server()

    # Start the browser in the background. Headless is used because the live
    # page is mirrored into SONG's webview via the HTTP mirror — the Chromium
    # window itself does not need to be visible.
    def _start_browser():
        try:
            browser_service._run_async(browser_service.start_browser(headless=True))
            print("🌐 Browser ready")
        except Exception as e:
            print(f"❌ Failed to start browser: {e}")

    threading.Thread(target=_start_browser, daemon=True).start()

    rpc_server = WebBrowserRPCServer(browser_service)

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(length).decode("utf-8", errors="replace")
            try:
                request = json.loads(body)
            except json.JSONDecodeError:
                self._send_json({"jsonrpc": "2.0", "id": None,
                                 "error": {"code": ERR_PARSE_ERROR, "message": "Parse error"}})
                return

            if isinstance(request, list):
                responses = [r for r in (rpc_server.handle_request(req) for req in request) if r is not None]
                self._send_json(responses if responses else None)
                return

            response = rpc_server.handle_request(request)
            if response is not None:
                self._send_json(response)

        def do_GET(self):
            is_poll = self.headers.get("X-Mirror-Poll") == "1"
            if is_poll:
                raw = browser_service._last_page_html or ""
                m = re.search(r"<body[^>]*>(.*)</body>", raw, re.DOTALL | re.IGNORECASE)
                content = m.group(1) if m else raw
                body = content[:500000] if len(content) > 500000 else content
            else:
                body = _build_mirror_html(browser_service)
            self._send_html(body)

        def _send_json(self, obj):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            if obj is not None:
                self.wfile.write(json.dumps(obj).encode("utf-8"))

        def _send_html(self, html):
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(html.encode("utf-8"))

        def do_OPTIONS(self):
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
            self.end_headers()

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", port), Handler)
    print(f"🌐 AI Web Browser JSON-RPC server on http://127.0.0.1:{port}")
    print(f"   Mirror UI: http://127.0.0.1:{port}/")

    # Handle SIGTERM/SIGINT so SONG can stop the tool cleanly (no force-kill).
    import signal
    def _shutdown(signum, frame):
        print(f"\n🛑 Received signal {signum}, shutting down...")
        threading.Thread(target=server.shutdown, daemon=True).start()

    # SIGTERM/SIGINT handlers: register only the signals this platform defines
    # (Windows has no SIGTERM; SONG terminates the process instead).
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _shutdown)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _shutdown)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n🛑 Shutting down...")
    finally:
        browser_service.stop_mirror_server()
        server.server_close()


if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description="AI Web Browser JSON-RPC server")
    parser.add_argument("--port", type=int, default=None, help="JSON-RPC HTTP port")
    args = parser.parse_args()

    port = args.port or int(os.environ.get("Cohira_BRIDGE_PORT", "7331"))
    run_rpc_server(port=port)
