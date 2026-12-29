#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
test_meshlab.py — smoke tests for the MeshLab bridge.

Boots the JSON-RPC server on a free port and exercises the whole action surface
end-to-end against a generated noisy sphere (no external assets needed):
discovery, load/inspect, coordinate selection, selection-aware smoothing
(asserting NOTHING moves outside the selection), repair filters, save formats,
the OBJ+texture round-trip, and the async job queue.

Usage:
    python3 test_meshlab.py
"""

import json
import socket
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

PASS = 0
FAIL = 0


def check(label, cond):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}")


def free_port():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    return port


def rpc(port, method, params=None, rid=1):
    body = json.dumps({"jsonrpc": "2.0", "id": rid, "method": method,
                       "params": params or {}}).encode()
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/", data=body,
        headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=300) as resp:
        return json.loads(resp.read())


def action(port, name, params=None):
    return rpc(port, "meshlab.execute", {"action": name, "params": params or {}})["result"]


def main():
    import meshlab_http_server

    port = free_port()
    server = meshlab_http_server.serve(port)
    time.sleep(0.5)

    tmp = Path(tempfile.mkdtemp(prefix="test_meshlab_"))
    try:
        print("json-rpc:")
        check("rpc.ping", rpc(port, "rpc.ping")["result"].get("pong") is True)
        disc = rpc(port, "rpc.discover")["result"]
        names = [m["name"] for m in disc["methods"]]
        check("rpc.discover lists execute", "meshlab.execute" in names)
        check("rpc.discover transport http", "http" in disc.get("transport", []))
        check("list_actions non-empty", len(action(port, "list_actions")) >= 20)
        unknown = rpc(port, "nope.method")
        check("unknown method -> -32601", unknown["error"]["code"] == -32601)

        print("dependencies:")
        deps = action(port, "check_dependencies")
        check("pymeshlab available", deps.get("pymeshlab") is True)
        check("obj saveable", "obj" in deps.get("save_formats", []))

        print("load / inspect:")
        empty = action(port, "inspect")
        check("inspect before load -> error", "error" in empty)
        missing = action(port, "load_mesh", {"path": "/nope/missing.ply"})
        check("load_mesh missing file -> error", "error" in missing)

        # Build a noisy sphere to test on.
        import pymeshlab as ml
        import numpy as np
        src = tmp / "noisy.ply"
        ms = ml.MeshSet()
        ms.create_sphere()
        ms.apply_coord_random_displacement(displacement=ml.PureValue(0.05))
        ms.save_current_mesh(str(src))

        loaded = action(port, "load_mesh", {"path": str(src)})
        check("load_mesh returns vertices", loaded.get("vertices", 0) > 0)
        check("load_mesh reports bbox", "bbox" in loaded)
        info = action(port, "inspect")
        check("inspect has topology", "topology" in info)
        check("inspect reports selection block", "selection" in info)

        print("selection:")
        sel = action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        check("select_by_condition selects verts", sel.get("selected_vertices", 0) > 0)
        zero = action(port, "select_by_condition", {"condselect": "(y > 99)"})
        check("empty selection reports 0", zero.get("selected_vertices") == 0)
        check("empty selection carries a hint", bool(zero.get("hint")))
        before_grow = action(port, "inspect")["selection"]["selected_vertices"]
        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        grown = action(port, "grow_selection")
        check("grow_selection increases count", grown["selected_vertices"] > 0)
        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        cleared = action(port, "clear_selection")
        check("clear_selection zeroes count", cleared["selected_vertices"] == 0)

        print("local smoothing (selection-aware):")
        action(port, "load_mesh", {"path": str(src)})
        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        sel_arr = np.asarray(
            __import__("meshlab_methods").STATE.ms.current_mesh().vertex_selection_array())
        before = np.asarray(
            __import__("meshlab_methods").STATE.ms.current_mesh().vertex_matrix()).copy()
        res = action(port, "smooth_selection", {"steps": 5, "method": "laplacian"})
        after = np.asarray(
            __import__("meshlab_methods").STATE.ms.current_mesh().vertex_matrix())
        moved = np.linalg.norm(after - before, axis=1)
        check("smooth_selection succeeded", "error" not in res)
        check("vertices INSIDE selection moved", moved[sel_arr].mean() > 0)
        check("vertices OUTSIDE selection did NOT move", moved[~sel_arr].max() == 0.0)
        taubin = action(port, "smooth_selection", {"steps": 3, "method": "taubin"})
        check("taubin smoothing works", "error" not in taubin)
        bad = action(port, "smooth_selection", {"method": "nope"})
        check("unknown method -> error", "error" in bad)

        print("repair filters:")
        for name, params in (
            ("close_holes", {"max_hole_size": 30}),
            ("remove_spikes", {}),
            ("repair_non_manifold", {}),
            ("merge_duplicate_vertices", {"threshold": 0.0001}),
            ("remove_duplicate_faces", {}),
        ):
            r = action(port, name, params)
            check(f"{name} runs", "error" not in r)
        dec = action(port, "decimate", {"target_faces": 300})
        check("decimate reduces faces", dec.get("faces", 99999) <= 400)

        print("save:")
        obj = action(port, "save", {"path": str(tmp / "out.obj")})
        check("save obj writes a file", obj.get("bytes", 0) > 0)
        ply = action(port, "save", {"path": str(tmp / "out.ply")})
        check("save ply writes a file", ply.get("bytes", 0) > 0)
        glb = action(port, "save", {"path": str(tmp / "out.glb")})
        check("save glb refused with guidance", "error" in glb and "obj" in glb["error"].lower())

        print("obj round-trip:")
        action(port, "load_mesh", {"path": str(tmp / "out.obj")})
        rt = action(port, "inspect")
        check("reloaded obj has verts", rt.get("vertices", 0) > 0)

        print("async jobs:")
        # the async job needs a selection (smooth_selection refuses without one)
        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        job = rpc(port, "meshlab.submit_job",
                  {"action": "smooth_selection", "params": {"steps": 1}})["result"]
        check("submit_job returns job_id", bool(job.get("job_id")))
        deadline = time.time() + 60
        status = None
        while time.time() < deadline:
            status = rpc(port, "meshlab.get_job_status", {"job_id": job["job_id"]})["result"]
            if status.get("status") in ("completed", "failed"):
                break
            time.sleep(0.3)
        check("async job completes", status and status.get("status") == "completed")
        jobs = rpc(port, "meshlab.list_jobs")["result"]
        check("list_jobs lists the job", jobs.get("total", 0) >= 1)
        cancel = rpc(port, "meshlab.cancel_job", {"job_id": "nope"})["result"]
        check("cancel unknown job -> error", "error" in cancel)

        print("filters escape hatch:")
        filters = action(port, "list_filters")
        check("list_filters returns many", filters.get("total", 0) > 100)
        params = action(port, "get_filter_params", {"filter_name": "apply_coord_laplacian_smoothing"})
        check("get_filter_params lists selected", "selected" in params.get("parameters", {}))
        ap = action(port, "apply_filter", {
            "filter_name": "apply_coord_laplacian_smoothing",
            "params": {"stepsmoothnum": 1, "selected": False},
        })
        check("apply_filter runs a raw filter", "error" not in ap)

        print("live viewer:")
        # The viewer is a webview the user sees in the tool panel. It is served
        # from the same port as the JSON-RPC endpoint, so SONG's auto-derived
        # uiUrl (http://127.0.0.1:<port>) lands on it.
        import urllib.request

        def http_get(path):
            with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=120) as r:
                return r.status, r.read()

        st, html = http_get("/")
        check("GET / serves the viewer", st == 200 and b"three.min.js" in html)
        check("viewer has a canvas", b"<canvas" in html)
        st, three = http_get("/three.min.js")
        check("GET /three.min.js serves three.js", st == 200 and len(three) > 500000)

        action(port, "load_mesh", {"path": str(src)})
        st, body = http_get("/api/state")
        state = json.loads(body)
        check("api/state reports loaded", state.get("loaded") is True)
        check("api/state has a revision", isinstance(state.get("revision"), int))
        rev_before = state["revision"]

        st, body = http_get("/api/geometry")
        geo = json.loads(body)
        check("api/geometry has positions", len(geo.get("positions", [])) > 0)
        check("api/geometry has indices", len(geo.get("indices", [])) > 0)
        check("api/geometry has bounds", "bounds" in geo)
        check("positions are per-vertex xyz", len(geo["positions"]) % 3 == 0)

        # mutating actions must bump the revision so the viewer re-fetches
        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        st, body = http_get("/api/state")
        state2 = json.loads(body)
        check("selection bumps the revision", state2["revision"] > rev_before)
        check("api/state reports the selected count", state2["selected"] > 0)
        st, body = http_get("/api/geometry")
        geo2 = json.loads(body)
        check("api/geometry carries the selection indices",
              len(geo2.get("selection", [])) == state2["selected"])

        # viewer buttons post here
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/clear",
                                     data=b"{}", method="POST",
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            cleared = json.loads(r.read())
        check("POST /api/clear works", cleared.get("ok") is True)
        st, body = http_get("/api/state")
        check("clear emptied the selection", json.loads(body)["selected"] == 0)

        try:
            st, png = http_get("/api/texture")
            check("api/texture returns a PNG when present", st == 200 and len(png) > 0)
        except urllib.error.HTTPError as exc:
            check("api/texture 404s when the mesh has no texture", exc.code == 404)

        print("preview (non-destructive trial):")
        import meshlab_methods as _M

        action(port, "load_mesh", {"path": str(src)})
        # guard: an empty selection must NOT smooth the whole mesh
        guard = action(port, "smooth_selection", {"steps": 5, "method": "taubin"})
        check("empty selection refuses to smooth", "error" in guard)
        check("guard explains the risk", "ENTIRE" in guard.get("error", ""))

        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        sel_before = action(port, "inspect")["selection"]["selected_vertices"]

        # selection survives a smoothing filter (it clears it internally)
        sm = action(port, "smooth_selection", {"steps": 3, "method": "taubin"})
        check("selection is restored after smoothing",
              sm.get("selection_restored") is True and sm.get("selected_after", 0) > 0)

        # preview must not touch the committed mesh
        action(port, "load_mesh", {"path": str(src)})
        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        committed = _M.STATE.ms.current_mesh().vertex_matrix().copy()
        prev = action(port, "preview_smooth", {"steps": 4, "method": "taubin"})
        check("preview_smooth reports a preview", prev.get("preview") is True)
        check("preview has a label", bool(prev.get("label")))
        check("preview keeps the selection", prev.get("selected_vertices", 0) > 0)

        import numpy as np
        _M.STATE.ms.set_current_mesh(_M.STATE.committed_id)
        untouched = np.allclose(committed, _M.STATE.ms.current_mesh().vertex_matrix())
        check("committed mesh is untouched during preview", untouched)
        check("preview adds a second mesh to the set",
              _M.STATE.ms.mesh_number() == 2)

        # the viewer serves the preview geometry and flags it
        st, body = http_get("/api/state")
        vstate = json.loads(body)
        check("api/state flags the preview", vstate.get("preview") is True)
        check("api/state carries the preview label", bool(vstate.get("preview_label")))
        st, body = http_get("/api/geometry")
        check("api/geometry flags the preview", json.loads(body).get("preview") is True)

        # repeated previews are not cumulative
        a1 = np.asarray(_M.STATE.active_mesh().vertex_matrix()).copy()
        action(port, "preview_smooth", {"steps": 4, "method": "taubin"})
        a2 = np.asarray(_M.STATE.active_mesh().vertex_matrix())
        check("repeated previews are idempotent", np.allclose(a1, a2))

        # discard returns to the committed mesh
        dis = action(port, "preview_clear")
        check("preview_clear discards", dis.get("preview") is False)
        check("mesh set back to one mesh", _M.STATE.ms.mesh_number() == 1)

        # commit makes the preview permanent
        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        action(port, "preview_smooth", {"steps": 4, "method": "laplacian"})
        preview_geo = np.asarray(_M.STATE.active_mesh().vertex_matrix()).copy()
        com = action(port, "preview_commit")
        check("preview_commit commits", com.get("committed") is True)
        check("mesh set back to one mesh after commit", _M.STATE.ms.mesh_number() == 1)
        final = np.asarray(_M.STATE.ms.current_mesh().vertex_matrix())
        check("committed geometry equals the preview", np.allclose(final, preview_geo))
        check("committed geometry differs from the original",
              not np.allclose(final, committed))

        # viewer commit/discard endpoints
        action(port, "select_by_condition", {"condselect": "(y > 0.5)"})
        action(port, "preview_smooth", {"steps": 2, "method": "taubin"})
        req = urllib.request.Request(f"http://127.0.0.1:{port}/api/discard",
                                     data=b"{}", method="POST",
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as r:
            check("POST /api/discard works", json.loads(r.read()).get("ok") is True)
        check("discard endpoint cleared the preview", _M.STATE.has_preview() is False)

        noc = action(port, "preview_commit")
        check("commit with no preview -> error", "error" in noc)

    finally:
        server.stop()

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
