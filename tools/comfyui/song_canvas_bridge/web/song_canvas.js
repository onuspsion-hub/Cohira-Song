// song_canvas.js — ComfyUI frontend extension.
//
// Loaded automatically by ComfyUI on page load (served from WEB_DIRECTORY and
// advertised via /extensions). Listens for the `song_canvas_show` server push
// and renders the graph it carries onto the canvas.
//
// Two graph shapes are supported:
//   kind === "api" -> API-format export ({"1": {class_type, inputs}, ...})
//                     rendered with app.loadApiJson(), which converts and
//                     auto-arranges the nodes.
//   kind === "ui"  -> frontend/workflow export ({"nodes": [...], "links": [...]})
//                     rendered with app.loadGraphData(), which restores exact
//                     positions.
//
// After each render it POSTs the outcome to /song_canvas/state so the SONG
// bridge can verify a push actually landed (send_sync only proves the message
// was queued, not that the page rendered it).

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

async function reportState(payload) {
  try {
    await api.fetchApi("/song_canvas/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, at: Date.now() }),
    });
  } catch (err) {
    console.warn("[song.canvas] could not report state", err);
  }
}

app.registerExtension({
  name: "song.canvas.bridge",

  async setup() {
    // Server push -> render.
    //
    // MUST be addCustomEventListener, not addEventListener: the socket handler
    // only dispatches unknown message types that were registered in
    // `_registered`; anything else hits the `default:` branch and is logged as
    // "Unknown message type". addCustomEventListener registers the type.
    api.addCustomEventListener("song_canvas_show", async (event) => {
      const detail = event?.detail ?? {};
      const graph = detail.graph;
      const kind = detail.kind || "api";
      const title = detail.title || "song_graph";

      if (!graph || typeof graph !== "object") {
        console.warn("[song.canvas] push had no graph payload", detail);
        await reportState({ nodes: 0, title, error: "push had no graph payload" });
        return;
      }

      try {
        if (kind === "ui") {
          await app.loadGraphData(graph, true, true, title);
        } else {
          // loadApiJson(graph, workflowName, options)
          await app.loadApiJson(graph, title);
        }
        const nodes = app.graph?._nodes?.length ?? 0;
        console.log("[song.canvas] rendered graph:", title, `(${kind})`, nodes, "nodes");
        await reportState({ nodes, title, error: null });
      } catch (err) {
        console.error("[song.canvas] failed to render graph", title, err);
        await reportState({
          nodes: 0,
          title,
          error: String(err?.message ?? err),
        });
      }
    });

    console.log("[song.canvas] bridge extension ready");
    // Handshake: tells the SONG bridge that this tab has the extension loaded
    // and is ready to receive pushes. Without it a push that lands on a tab
    // with no extension looks identical to a successful one.
    await reportState({ hello: "song_canvas_ready" });
  },
});
