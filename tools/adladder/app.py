#!/usr/bin/env python3
"""app.py - AD Ladder JSON-RPC 2.0 server + webview UI for SONG.

Exposes ladder.* methods over JSON-RPC and serves the ladder-diagram webview
on the same port. Pure stdlib; no pip requirements.

SONG launches:  <venv-python> app.py --port <assigned>
"""
import sys
import os
import json
import traceback
from http.server import HTTPServer, BaseHTTPRequestHandler

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import ladder_model as model
import ladder_render as render
import ladder_export as export
import ckp_decoder as ckp
import ladder_import as imp

ERR_PARSE = -32700
ERR_INVALID = -32600
ERR_METHOD = -32601
ERR_PARAMS = -32602
ERR_INTERNAL = -32603

# name of the program currently shown in the webview
CURRENT = {"name": None}


def _help():
    return {
        "methods": [
            "ladder.list_programs()",
            "ladder.new_program(name, controller=CLICK|DOMORE|PROD3000)",
            "ladder.add_rung(name, comment='', logic=[...], outputs=[...])",
            "ladder.get_program(name)",
            "ladder.render(name)  -> shows diagram in webview",
            "ladder.export_rll(name)  -> .rll XML string",
            "ladder.import_rll(xml, name=..., controller=...) -> parse .rll into a program",
            "ladder.delete_program(name)",
            "ladder.decode_ckp(path)  -> decode a CLICK .ckp file (read-only)",
        ],
        "element_kinds": sorted(model.VALID_KINDS),
        "controllers": sorted(model.CONTROLLERS),
    }


def _methods():
    def m(name, desc, props=None, required=None):
        return {"name": name, "description": desc, "params": {
            "type": "object", "properties": props or {}, "required": required or []}}

    return [
        m("ladder.help", "Quick reference of ladder.* methods and element kinds."),
        m("ladder.list_programs", "List saved programs."),
        m("ladder.new_program", "Create a new program.",
          {"name": {"type": "string"}, "controller": {"type": "string"}}, ["name"]),
        m("ladder.add_rung", "Add a rung to a program.",
          {"name": {"type": "string"}, "comment": {"type": "string"},
           "logic": {"type": "array"}, "outputs": {"type": "array"}}, ["name", "logic", "outputs"]),
        m("ladder.get_program", "Get full program JSON.",
          {"name": {"type": "string"}}, ["name"]),
        m("ladder.render", "Render program to SVG and show it in the webview.",
          {"name": {"type": "string"}}, ["name"]),
        m("ladder.export_rll", "Export program as .rll XML (best-effort).",
          {"name": {"type": "string"}}, ["name"]),
        m("ladder.import_rll", "Import .rll XML (new or old schema) into a program.",
          {"xml": {"type": "string"}, "name": {"type": "string"},
           "controller": {"type": "string"}}, ["xml", "name"]),
        m("ladder.delete_program", "Delete a program.",
          {"name": {"type": "string"}}, ["name"]),
        m("ladder.decode_ckp", "Decode a CLICK .ckp binary file (read-only). Returns project name, tags, rung comments, instruction vocabulary.",
          {"path": {"type": "string"}}, ["path"]),
    ]


def dispatch(method, params):
    if method == "rpc.ping":
        return {"pong": True, "server": "adladder", "version": "0.2.0"}
    if method == "rpc.discover":
        return {"methods": _methods(), "transport": ["http"]}
    if method == "ladder.help":
        return _help()
    if method == "ladder.list_programs":
        return model.list_programs()
    if method == "ladder.new_program":
        return model.new_program(params.get("name"), params.get("controller", "CLICK"))
    if method == "ladder.add_rung":
        return model.add_rung(params.get("name"), params.get("comment", ""),
                              params.get("logic"), params.get("outputs"))
    if method == "ladder.get_program":
        return model.get_program(params.get("name"))
    if method == "ladder.render":
        name = params.get("name")
        prog = model.get_program(name)
        if "error" in prog:
            return prog
        svg = render.render_program(prog)
        CURRENT["name"] = name
        return {"ok": True, "name": name, "svg_bytes": len(svg),
                "webview": "http://127.0.0.1:<port>/"}
    if method == "ladder.export_rll":
        prog = model.get_program(params.get("name"))
        if "error" in prog:
            return prog
        return {"ok": True, "rll": export.export_rll(prog)}
    if method == "ladder.import_rll":
        res = imp.import_rll(params.get("xml", ""), params.get("name"),
                             params.get("controller", "PROD3000"))
        if "error" in res:
            return res
        return model.save_program(res["program"])
    if method == "ladder.delete_program":
        return model.delete_program(params.get("name"))
    if method == "ladder.decode_ckp":
        return ckp.decode_file(params.get("path", ""))
    return None


# ── webview HTML ────────────────────────────────────────────────────────────
def _webview_html():
    return """<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>AD Ladder</title>
<style>
  html,body{margin:0;padding:0;background:#f5f5f7;font-family:ui-sans-serif,system-ui,sans-serif}
  #bar{display:flex;align-items:center;gap:10px;padding:10px 14px;background:#1a1a2e;color:#eee}
  #bar h1{font-size:15px;margin:0;font-weight:600;color:#fff}
  #bar .sub{color:#8ab4f8;font-size:12px}
  #wrap{padding:16px;overflow:auto}
  #svgbox{background:#fff;border:1px solid #ddd;border-radius:6px;padding:12px;
          box-shadow:0 1px 3px rgba(0,0,0,.08)}
  #svgbox svg{display:block;margin:0 auto;max-width:100%;height:auto}
  #empty{color:#888;font-style:italic;padding:40px;text-align:center}
</style></head><body>
<div id="bar"><h1>&#9889; AD Ladder</h1><span class="sub" id="sub">no program loaded</span></div>
<div id="wrap">
  <div id="svgbox"><div id="empty">Ask the AI to create a program and render it.
  <br>e.g. <code>ladder.new_program("demo","CLICK")</code> then
  <code>ladder.add_rung(...)</code> then <code>ladder.render("demo")</code>.</div></div>
</div>
<script>
  function poll(){
    fetch(window.location.href,{headers:{"X-Ladder-Poll":"1"}})
      .then(function(r){return r.text()})
      .then(function(html){ if(html && html.trim()) apply(html); })
      .catch(function(){});
  }
  function apply(html){
    var box=document.getElementById("svgbox");
    if(html.indexOf("<svg")>=0){ box.innerHTML=html; }
    else { box.innerHTML='<div id="empty">'+html+'</div>'; }
    var m=document.title.match(/.+/);
  }
  setInterval(poll,1500);
  poll();
</script></body></html>"""


def _render_current_svg():
    name = CURRENT.get("name")
    if not name:
        return ""
    prog = model.get_program(name)
    if "error" in prog:
        return ""
    return render.render_program(prog)


# ── HTTP server ─────────────────────────────────────────────────────────────
def run(port):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            ln = int(self.headers.get("Content-Length", 0))
            body = self.rfile.read(ln).decode("utf-8", "replace")
            try:
                req = json.loads(body)
            except json.JSONDecodeError:
                self._json({"jsonrpc": "2.0", "id": None,
                            "error": {"code": ERR_PARSE, "message": "Parse error"}})
                return
            if isinstance(req, list):
                resp = [r for r in (dispatch_one(x) for x in req) if r is not None]
                self._json(resp or None)
                return
            resp = dispatch_one(req)
            if resp is not None:
                self._json(resp)

        def do_GET(self):
            if self.headers.get("X-Ladder-Poll") == "1":
                self._html(_render_current_svg())
            else:
                self._html(_webview_html())

        def _json(self, obj):
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            if obj is not None:
                self.wfile.write(json.dumps(obj).encode("utf-8"))

        def _html(self, s):
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(s.encode("utf-8"))

        def do_OPTIONS(self):
            self.send_response(200)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def log_message(self, *a):
            pass

    def dispatch_one(req):
        rid = req.get("id")
        method = req.get("method", "")
        params = req.get("params", {})
        if req.get("jsonrpc") != "2.0":
            return {"jsonrpc": "2.0", "id": rid,
                    "error": {"code": ERR_INVALID, "message": "jsonrpc must be 2.0"}}
        fn_result = dispatch(method, params if isinstance(params, dict) else {})
        if fn_result is None:
            return {"jsonrpc": "2.0", "id": rid,
                    "error": {"code": ERR_METHOD, "message": f"Method not found: {method}"}}
        return {"jsonrpc": "2.0", "id": rid, "result": fn_result}

    server = HTTPServer(("127.0.0.1", port), Handler)
    print(f"⚡ AD Ladder JSON-RPC server on http://127.0.0.1:{port}")
    print(f"   Webview UI: http://127.0.0.1:{port}/")

    import signal
    def _shutdown(sig, frame):
        print(f"\n🛑 signal {sig}, shutting down")
        import threading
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
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    import argparse
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=None)
    a = p.parse_args()
    port = a.port or int(os.environ.get("Cohira_BRIDGE_PORT", "7371"))
    run(port)
