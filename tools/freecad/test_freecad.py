# -*- coding: utf-8 -*-
"""
test_freecad.py — end-to-end tests for the FreeCAD SONG bridge.

Run with FreeCAD's Python (GUI or freecadcmd):
    freecad-daily test_freecad.py        # GUI (includes screenshot + async timer tests)
    freecadcmd-daily test_freecad.py     # headless (skips GUI-only screenshot test)

Exercises the real JSON-RPC HTTP server and `freecad.execute` dispatcher and
verifies actual geometry (volumes, bounding boxes, file round-trips), not just
return shapes.
"""

import json
import math
import os
import socket
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

try:
    sys.stdout.reconfigure(line_buffering=True)
except Exception:
    pass

import FreeCAD as App  # noqa: E402
import FreeCADGui as Gui  # noqa: E402

import freecad_methods  # noqa: E402
from freecad_http_server import start_in_freecad, import_qt_core  # noqa: E402

PASS = 0
FAIL = 0


def check(label, cond, detail=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}" + (f"  ({detail})" if detail else ""))


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def rpc(port, method, params=None):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}).encode()
    req = urllib.request.Request(f"http://127.0.0.1:{port}/", data=body,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())


def act(port, action, params=None):
    """Run an action and return a dict with `success`, `error`, and inner fields merged."""
    outer = rpc(port, "freecad.execute", {"action": action, "params": params or {}}).get("result")
    if not isinstance(outer, dict):
        return {"success": False, "error": str(outer)}
    if outer.get("success") is True:
        inner = outer.get("result")
        out = {"success": True, "error": None}
        if isinstance(inner, dict):
            out.update(inner)
        else:
            out["value"] = inner
        return out
    return outer


def pump_qt(seconds):
    """Process Qt events for `seconds` so QTimer callbacks fire (works in GUI & cmd)."""
    QtCore = import_qt_core()
    app = QtCore.QCoreApplication.instance() if QtCore else None
    deadline = time.time() + seconds
    while time.time() < deadline:
        if app is not None:
            app.processEvents()
        time.sleep(0.05)


def main():
    tmp = Path(tempfile.mkdtemp(prefix="fc_test_"))
    port = free_port()

    methods = freecad_methods.get_public_methods()
    server = start_in_freecad(methods, port=port)
    freecad_methods.start_job_timer()

    print(f"FreeCAD {App.Version()[0]}.{App.Version()[1]} — test server on port {port}\n")

    print("rpc & discovery:")
    check("rpc.ping", rpc(port, "rpc.ping")["result"]["pong"] is True)
    check("freecad_execute underscore alias works",
          rpc(port, "freecad_execute", {"action": "list_actions"}).get("result") is not None)

    actions = rpc(port, "freecad.list_actions")["result"]
    expected = [
        "create_document", "open_document", "save_document", "close_document",
        "add_box", "add_cylinder", "add_sphere", "add_cone", "add_torus",
        "boolean_union", "boolean_difference", "boolean_intersection",
        "new_sketch", "add_line", "add_circle", "add_rectangle", "add_constraint",
        "add_body", "pad_feature", "pocket_feature", "fillet_feature", "chamfer_feature",
        "set_visibility", "export_step", "export_stl", "import_step", "import_stl",
        "measure_distance", "get_bounding_box", "activate_workbench", "list_workbenches",
        "fit_view", "set_view", "screenshot",
    ]
    missing = [a for a in expected if a not in actions]
    check("all documented actions registered", not missing, f"missing={missing}")
    check("no corrupted/window actions in list_actions",
          "set_visset_minimized" not in actions and "window.embed" not in actions)

    print("primitives, booleans, transforms:")
    act(port, "create_document", {"name": "TestDoc"})
    b = act(port, "add_box", {"name": "Box1", "length": 20, "width": 20, "height": 20})
    check("add_box volume = 8000", b.get("volume") == 8000, str(b))

    sc = act(port, "scale_object", {"name": "Box1", "factor": 2})
    check("scale_object factor=2 gives volume 64000 (8x)",
          sc.get("volume") == 64000, str(sc))

    cyl = act(port, "add_cylinder", {"name": "Cyl1", "radius": 5, "height": 30, "x": 10, "y": 10, "z": -5})
    cut = act(port, "boolean_difference", {"name": "Cut1", "base": "Box1", "tool": "Cyl1"})
    check("boolean_difference cuts overlapping cylinder (volume < 8000)",
          cut.get("volume", 8000) < 8000, str(cut))
    bad_cut = act(port, "boolean_difference", {"name": "BadCut", "base": "Box1", "tool": "Ghost"})
    check("boolean_difference with missing tool returns error", bad_cut.get("success") is False)

    # Non-intersecting cut removes no material? (Volume stays 8000 — allowed for Part::Cut, just valid)
    bb = act(port, "get_bounding_box", {"name": "Box1_scale"})
    check("get_bounding_box dimensions 40x40x40", bb and bb["dimensions"] == [40.0, 40.0, 40.0], str(bb))

    act(port, "translate_object", {"name": "Cyl1", "x": 100, "y": 0, "z": 0})
    dist = act(port, "measure_distance", {"name1": "Box1", "name2": "Cyl1"})
    check("measure_distance returns positive mm", dist and dist["distance"] > 50, str(dist))

    print("sketcher & constraints:")
    sk = act(port, "new_sketch", {"name": "SketchA", "plane": "XY"})
    check("new_sketch succeeds", sk.get("success") is True)
    rect = act(port, "add_rectangle", {"sketch_name": "SketchA", "x": 0, "y": 0, "width": 30, "height": 20})
    check("add_rectangle produces a closed wire by default", rect.get("closed") is True, str(rect))

    # Constraint forms: indices list, bare positional, Angle in degrees
    c1 = act(port, "add_constraint", {"sketch_name": "SketchA", "constraint_type": "Distance",
                                      "indices": [0], "value": 30.0})
    check("add_constraint with indices list + value", c1.get("success") is True, str(c1))

    act(port, "new_sketch", {"name": "SketchAng", "plane": "XY"})
    act(port, "add_line", {"sketch_name": "SketchAng", "x1": 0, "y1": 0, "x2": 10, "y2": 0})
    act(port, "add_line", {"sketch_name": "SketchAng", "x1": 0, "y1": 0, "x2": 0, "y2": 10})
    ca = act(port, "add_constraint", {"sketch_name": "SketchAng", "constraint_type": "Angle",
                                      "indices": [0, 1], "value": 90})
    check("Angle constraint value=90 (degrees) succeeds", ca.get("success") is True, str(ca))
    # Verify solver didn't distort lines into 90 radians
    bb_ang = act(port, "get_bounding_box", {"name": "SketchAng"})
    check("Angle=90 deg keeps perpendicular lines orthogonal",
          bb_ang and abs(bb_ang["dimensions"][0] - 10) < 0.1 and abs(bb_ang["dimensions"][1] - 10) < 0.1,
          str(bb_ang))

    # Bare positional list params (JSON-RPC params array)
    res_pos = rpc(port, "freecad.execute", {"action": "add_constraint",
                                            "params": ["SketchAng", "Coincident", 0, 1, 1, 1]})["result"]
    check("add_constraint via positional params list works", res_pos.get("success") is True, str(res_pos))

    print("PartDesign pad / pocket / fillet / chamfer:")
    act(port, "create_document", {"name": "PDDoc"})
    act(port, "add_body", {"name": "Body"})
    act(port, "new_sketch", {"name": "BaseSketch", "plane": "XY", "body_name": "Body"})
    act(port, "add_rectangle", {"sketch_name": "BaseSketch", "x": 0, "y": 0, "width": 60, "height": 40})
    pad = act(port, "pad_feature", {"name": "BasePad", "sketch_name": "BaseSketch", "length": 10, "body_name": "Body"})
    check("pad_feature volume = 60*40*10 = 24000", pad.get("volume") == 24000, str(pad))

    # Sketch on top face plane (offset=10) and pocket downward
    act(port, "new_sketch", {"name": "HoleSketch", "plane": "XY", "body_name": "Body", "offset": 10})
    act(port, "add_circle", {"sketch_name": "HoleSketch", "cx": 30, "cy": 20, "radius": 5})
    pock = act(port, "pocket_feature", {"name": "Hole", "sketch_name": "HoleSketch", "length": 10, "body_name": "Body"})
    expected_vol = 24000 - math.pi * 25 * 10
    check("pocket_feature cuts through top face (volume ~ 24000 - pi*25*10)",
          pock.get("success") and abs(pock["volume"] - expected_vol) < 1.0, str(pock))

    # Pocket on XY at z=0 (outside solid) should fail loudly, not silently succeed
    act(port, "new_sketch", {"name": "MissSketch", "plane": "XY", "body_name": "Body", "offset": -20})
    act(port, "add_circle", {"sketch_name": "MissSketch", "cx": 30, "cy": 20, "radius": 5})
    miss = act(port, "pocket_feature", {"name": "MissPocket", "sketch_name": "MissSketch", "length": 5, "body_name": "Body"})
    check("pocket that misses the solid returns an error", miss.get("success") is False, str(miss))

    # Fillet with 1-based edges (Edge1..Edge4 vertical edges of pad)
    fil = act(port, "fillet_feature", {"name": "Fillet1", "base_name": "Hole", "edges": [1, 2], "radius": 2})
    check("fillet_feature with 1-based edges succeeds", fil.get("success") is True, str(fil))
    bad_fil = act(port, "fillet_feature", {"name": "BadFillet", "base_name": "Hole", "edges": [1], "radius": 500})
    check("fillet with impossible radius 500 returns error and cleans up", bad_fil.get("success") is False, str(bad_fil))
    body_after = act(port, "get_bounding_box", {"name": "Body"})
    check("Body still has valid solid shape after failed fillet cleanup",
          body_after.get("volume", 0) > 20000, str(body_after))
    bad_idx = act(port, "fillet_feature", {"name": "BadIdx", "base_name": "Hole", "edges": [0], "radius": 1})
    check("fillet with Edge0 (0-based mistake) gives clear range error", bad_idx.get("success") is False and "1-based" in bad_idx.get("error", ""), str(bad_idx))

    # Chamfer
    ch = act(port, "chamfer_feature", {"name": "Chamfer1", "base_name": "BasePad", "edges": [1], "size": 1})
    check("chamfer_feature succeeds", ch.get("success") is True, str(ch))

    print("visibility, export/import, save/open:")
    act(port, "create_document", {"name": "ExportDoc"})
    act(port, "add_box", {"name": "Base", "length": 20, "width": 20, "height": 10})
    act(port, "add_cylinder", {"name": "Pin", "radius": 3, "height": 20, "x": 5, "y": 5})
    act(port, "boolean_union", {"name": "Fused", "objects": ["Base", "Pin"]})
    # Base and Pin are operands of Fused — default export should export ONLY Fused
    stl_path = tmp / "part.stl"
    exp_stl = act(port, "export_stl", {"path": str(stl_path)})
    check("export_stl exports only top-level solid (count=1)",
          exp_stl.get("success") and exp_stl.get("count") == 1 and exp_stl.get("objects") == ["Fused"], str(exp_stl))
    check("STL file exists and non-empty", stl_path.exists() and stl_path.stat().st_size > 100)

    step_path = tmp / "part.step"
    exp_step = act(port, "export_step", {"path": str(step_path)})
    check("export_step succeeds", exp_step.get("success") and step_path.exists(), str(exp_step))

    act(port, "create_document", {"name": "ImportDoc"})
    imp = act(port, "import_step", {"path": str(step_path)})
    check("import_step imports geometry", imp.get("success") and len(imp.get("objects", [])) > 0, str(imp))

    fcstd = tmp / "model.FCStd"
    sv = act(port, "save_document", {"path": str(fcstd), "doc_name": "ExportDoc"})
    check("save_document writes .FCStd", sv.get("success") and fcstd.exists(), str(sv))
    act(port, "close_document", {"name": "ExportDoc"})
    op = act(port, "open_document", {"path": str(fcstd)})
    check("open_document reopens saved model", op.get("success") and "Fused" in op.get("objects", []), str(op))

    print("involute gears (3:1 pair):")
    act(port, "create_document", {"name": "GearDoc"})
    pg = act(port, "add_gear", {"name": "Pinion", "module": 2.0, "teeth": 20, "thickness": 10, "bore_radius": 3})
    gg = act(port, "add_gear", {"name": "Gear", "module": 2.0, "teeth": 60, "thickness": 10, "bore_radius": 5,
                                "x": 80.0, "rotation": 3.0})
    check("add_gear 20T pitch diameter = 40", pg.get("pitch_diameter") == 40.0, str(pg))
    check("add_gear 60T pitch diameter = 120", gg.get("pitch_diameter") == 120.0, str(gg))
    d = act(port, "measure_distance", {"name1": pg["name"], "name2": gg["name"]})
    check("meshing gears touch without overlap (distance ~ 0)", d.get("distance", 99) < 0.01, str(d))
    act(port, "set_rotation", {"name": pg["name"], "axis": "z", "angle": 30})
    act(port, "set_rotation", {"name": gg["name"], "axis": "z", "angle": 3.0 - 10.0})
    d2 = act(port, "measure_distance", {"name1": pg["name"], "name2": gg["name"]})
    check("3:1 rotation keeps gears meshed (distance ~ 0)", d2.get("distance", 99) < 0.01, str(d2))

    print("extended mechanical tools:")
    act(port, "create_document", {"name": "ExtDoc"})
    tb = act(port, "add_tube", {"name": "Tube1", "outer_radius": 10, "inner_radius": 6, "height": 20})
    import math as _m
    exp_tube = _m.pi * (100 - 36) * 20
    check("add_tube volume correct", abs(tb.get("volume", 0) - exp_tube) < 1.0, str(tb))
    wg = act(port, "add_wedge", {"name": "Wedge1", "length": 10, "width": 20, "height": 10})
    check("add_wedge volume = 0.5*10*20*10 = 1000", abs(wg.get("volume", 0) - 1000) < 0.5, str(wg))
    sp = act(port, "add_spring", {"name": "Spring1", "coil_radius": 8, "wire_radius": 1.2, "pitch": 4, "turns": 5})
    check("add_spring valid solid", sp.get("volume", 0) > 500, str(sp))
    lf = act(port, "add_loft", {"name": "Loft1", "radii": [10, 5], "heights": [0, 20]})
    check("add_loft valid solid", lf.get("volume", 0) > 1000, str(lf))

    # Part fillet/chamfer on a plain box
    act(port, "add_box", {"name": "PFBox", "length": 20, "width": 20, "height": 20})
    pf = act(port, "part_fillet", {"name": "PF1", "base_name": "PFBox", "edges": [1, 2], "radius": 2})
    check("part_fillet on box succeeds", pf.get("success") is True, str(pf))
    pc = act(port, "part_chamfer", {"name": "PC1", "base_name": "PFBox", "edges": [3], "size": 1})
    check("part_chamfer on box succeeds", pc.get("success") is True, str(pc))

    # Mirror & array
    act(port, "add_box", {"name": "MBox", "length": 10, "width": 10, "height": 10, "x": 5})
    mr = act(port, "mirror_object", {"name": "Mir1", "source_name": "MBox", "plane": "YZ", "offset": 0})
    check("mirror_object succeeds", mr.get("success") is True, str(mr))
    ar = act(port, "array_object", {"name": "Arr1", "source_name": "MBox", "count": 4, "kind": "linear", "spacing": 20})
    check("array_object linear count=4 volume = 4x box", abs(ar.get("volume", 0) - 4000) < 1.0, str(ar))
    arp = act(port, "array_object", {"name": "ArrP", "source_name": "MBox", "count": 6, "kind": "polar", "center_x": 50, "center_y": 50})
    check("array_object polar count=6 volume = 6x box", abs(arp.get("volume", 0) - 6000) < 1.0, str(arp))

    # Interference & mass properties
    act(port, "add_box", {"name": "Ov1", "length": 10, "width": 10, "height": 10, "x": 0})
    act(port, "add_box", {"name": "Ov2", "length": 10, "width": 10, "height": 10, "x": 5})
    ci = act(port, "check_interference", {"name1": "Ov1", "name2": "Ov2"})
    check("check_interference detects overlap volume 500", ci.get("interfering") is True and abs(ci.get("overlap_volume", 0) - 500) < 1, str(ci))
    mp = act(port, "get_mass_properties", {"name": "Ov1"})
    check("get_mass_properties volume=1000", mp.get("volume") == 1000, str(mp))

    # Gear rack + pinion mesh
    act(port, "add_gear_rack", {"name": "Rack1", "module": 2, "teeth": 16, "thickness": 10})
    act(port, "add_gear", {"name": "RPin", "module": 2, "teeth": 20, "thickness": 10, "x": 0, "y": 20, "rotation": 9.0})
    rp_int = act(port, "check_interference", {"name1": "Rack1", "name2": "RPin_Gear"})
    check("rack and pinion mesh without collision", rp_int.get("interfering") is False, str(rp_int))

    print("workbenches & visibility:")
    wbs = act(port, "list_workbenches")
    if App.GuiUp:
        check("list_workbenches returns workbenches", wbs.get("success") and len(wbs.get("workbenches", [])) > 0)
        wb = act(port, "activate_workbench", {"name": "PartDesign"})
        check("activate_workbench('PartDesign') alias works", wb.get("success") and wb.get("workbench") == "PartDesignWorkbench", str(wb))
    else:
        check("list_workbenches returns clean error in headless freecadcmd", wbs.get("success") is False and "GUI" in wbs.get("error", ""))
    vis = act(port, "set_visibility", {"name": "Pinion_Gear", "visible": False, "doc_name": "GearDoc"})
    check("set_visibility works", vis.get("success") is True, str(vis))

    print("async jobs & screenshots:")
    sub = rpc(port, "freecad.submit_job", {"action": "add_box", "params": {"name": "AsyncBox", "length": 5, "width": 5, "height": 5}})
    jid = sub["result"]["job_id"]
    pump_qt(1.5)
    st = rpc(port, "freecad.get_job_status", {"job_id": jid})["result"]
    check("submit_job completes via Qt timer", st.get("status") == "completed", str(st))

    if App.GuiUp and App.ActiveDocument is not None:
        act(port, "set_view", {"view_name": "isometric"})
        shot = act(port, "screenshot", {"path": str(tmp / "view.png")})
        check("screenshot writes non-trivial PNG (fitAll applied)",
              shot.get("success") and (tmp / "view.png").stat().st_size > 5000, str(shot))
    else:
        print("  (skipping screenshot test — no GUI main window)")

    server.stop()
    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ in ("__main__", "test_freecad") and not os.environ.get("_FC_TEST_RAN"):
    os.environ["_FC_TEST_RAN"] = "1"
    _rc = main()
    if __name__ == "__main__":
        sys.exit(_rc)
