"""
song_canvas_bridge — lets the SONG ComfyUI bridge push a graph into the live
ComfyUI canvas.

ComfyUI's canvas is client-side (litegraph) and the SONG bridge only speaks
HTTP to the server, so it has no direct handle on the page. This custom node
closes that gap with the two wires ComfyUI already has:

  1. WEB_DIRECTORY  — ComfyUI serves web/song_canvas.js at
                      /extensions/song_canvas_bridge/song_canvas.js and the
                      frontend auto-imports it on page load.
  2. PromptServer.send_sync() — broadcasts a JSON message to every connected
                      browser socket. The extension listens for the event and
                      calls app.loadApiJson() / app.loadGraphData().

Routes (all under the /api prefix too, courtesy of PromptServer.add_routes):
  GET  /song_canvas/ping    -> bridge info + `listeners` + what the browser
                               last reported (`last_state`)
  POST /song_canvas/show    -> {"graph": {...}, "kind": "api"|"ui", "title": "..."}
  POST /song_canvas/state   -> the extension's report-back: either a render
                               outcome {nodes, title, error, at} or a load
                               handshake {hello: "song_canvas_ready", at}

`pushed: true` from /show only means send_sync() queued the message; it does
not prove a page rendered it. Confirm via `last_state.nodes > 0` on /ping.
"""

import logging

from aiohttp import web

WEB_DIRECTORY = "./web"

NODE_CLASS_MAPPINGS = {}
NODE_DISPLAY_NAME_MAPPINGS = {}

log = logging.getLogger(__name__)

try:
    from server import PromptServer

    _routes = PromptServer.instance.routes

    def _sockets():
        try:
            return len(PromptServer.instance.sockets)
        except Exception:
            return 0

    # What the browser last reported about the canvas. Written by the
    # extension's POST /song_canvas/state after it renders (or fails to), so
    # the bridge can verify a push actually landed instead of trusting that
    # send_sync() queued it.
    _last_state = {
        "nodes": 0,
        "title": None,
        "at": None,
        "error": None,
        "loaded_at": None,   # when the extension's setup() last ran
        "hello": None,       # anything the extension said at load time
    }

    @_routes.get("/song_canvas/ping")
    async def song_canvas_ping(request):
        return web.json_response(
            {
                "ok": True,
                "bridge": "song_canvas_bridge",
                "version": 1,
                "listeners": _sockets(),
                "last_state": _last_state,
            }
        )

    @_routes.post("/song_canvas/state")
    async def song_canvas_state(request):
        """The extension reports back what it rendered (or why it failed)."""
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid JSON body"}, status=400)
        if payload.get("hello"):
            _last_state["hello"] = payload["hello"]
            _last_state["loaded_at"] = payload.get("at")
        else:
            _last_state.update(
                {
                    "nodes": payload.get("nodes", 0),
                    "title": payload.get("title"),
                    "at": payload.get("at"),
                    "error": payload.get("error"),
                }
            )
        return web.json_response({"ok": True})

    @_routes.post("/song_canvas/show")
    async def song_canvas_show(request):
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"ok": False, "error": "invalid JSON body"}, status=400)

        graph = payload.get("graph")
        if not isinstance(graph, dict) or not graph:
            return web.json_response({"ok": False, "error": "missing 'graph' object"}, status=400)

        kind = payload.get("kind") or "api"
        title = payload.get("title") or "song_graph"

        PromptServer.instance.send_sync(
            "song_canvas_show",
            {"graph": graph, "kind": kind, "title": title},
        )
        return web.json_response(
            {"ok": True, "pushed": True, "kind": kind, "title": title, "listeners": _sockets()}
        )

    log.info("[song_canvas_bridge] canvas push routes registered")

except Exception as e:  # pragma: no cover - never break ComfyUI startup
    log.warning(f"[song_canvas_bridge] could not register routes: {e}")


__all__ = ["NODE_CLASS_MAPPINGS", "NODE_DISPLAY_NAME_MAPPINGS", "WEB_DIRECTORY"]
