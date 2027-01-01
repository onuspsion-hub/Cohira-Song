# FreeCAD Design Cookbook — How to Design Anything in Song

This guide is auto-loaded into CodeView as **`tool-freecad-freecad_cookbook.md`**.
Read it alongside:
- `tool-freecad-freecad_reference.md` — parameter-level API reference
- `tool-freecad-freecad_examples.md` — copy-paste verified workflows

All operations go through `freecad.execute(action, params)`. Units are **mm** and **degrees**.

---

## 1. Choose the Right Modeling Strategy (Decision Tree)

| What you want to build | Best approach | Key actions |
|---|---|---|
| Simple block, box, spacer, standoff | Part primitives + booleans | `add_box`, `add_cylinder`, `add_tube`, `boolean_difference` |
| Plate with holes / cutouts | Part boolean OR PartDesign sketch+pocket | `add_box` + `add_cylinder` + `boolean_difference`, or `add_body` + `new_sketch` + `add_circle` + `pocket_feature` |
| Bracket / extruded profile with L or U cross-section | PartDesign sketch + Pad | `add_body`, `new_sketch`, `add_line` + `add_constraint` (closed wire!), `pad_feature` |
| Gear (spur, any ratio) | **`add_gear`** (native involute) — never fake with boxes | `add_gear`, `set_rotation`, `check_interference` |
| Rack and pinion | **`add_gear_rack`** + `add_gear` | `add_gear_rack`, `add_gear` |
| Spring (coil) | **`add_spring`** | `add_spring` (coil_radius, wire_radius, pitch, turns) |
| Pipe, sleeve, washer, bushing | **`add_tube`** | `add_tube` (outer_radius, inner_radius, height) |
| Ramp, gusset, triangular bracket | **`add_wedge`** | `add_wedge` (length, width, height) |
| Funnel, nozzle, duct, fairing | **`add_loft`** | `add_loft` (radii=[...], heights=[...]) |
| Rounded or beveled edges on any solid | `part_fillet` / `part_chamfer` (Part) or `fillet_feature` (PartDesign) | `part_fillet`, `part_chamfer` |
| Symmetric part | Build half → mirror → union | `mirror_object`, `boolean_union` |
| Repeated features (fins, spokes, teeth-like patterns) | `array_object` (linear/polar) or circles in one sketch | `array_object` |
| Multi-part assembly (gears + shafts + housing) | Separate named parts positioned in space + interference check | `translate_object`, `set_rotation`, `check_interference`, `set_color` |

**Rule of thumb:** Part primitives + booleans are the fastest and most forgiving for arbitrary shapes. Use PartDesign (Body + Sketch + Pad/Pocket) when you want a parametric feature tree that a user can edit in FreeCAD's GUI.

---

## 2. Gear Design Cheat Sheet (Verified Math)

### Spur Gears (`add_gear`)
`add_gear` uses FreeCAD's native `PartDesign::InvoluteGear` generator (true involute flanks, 20° pressure angle by default, high precision).

Parameters:
- `module` (mm): tooth size. Standard modules: 1, 1.5, 2, 2.5, 3, 4.
- `teeth`: integer ≥ 6 (avoid < 17 teeth for standard 20° full-depth without profile shift if you care about undercut, though FreeCAD handles 12+ fine for 3D printing).
- `thickness`: face width along Z (mm).
- `bore_radius`: shaft hole radius (mm). 0 = solid hub.
- `pressure_angle`: default `20.0` degrees.
- `rotation`: initial Z rotation in degrees.
- Returns object name `<name>_Gear` (e.g. `add_gear(name="Pinion")` → object `"Pinion_Gear"`).

**Geometry formulas:**
- Pitch diameter: `d = module * teeth`
- Pitch radius: `r = module * teeth / 2`
- Tip (outer) diameter: `d_tip = module * (teeth + 2)`
- Root diameter: `d_root = module * (teeth - 2.5)`

**Meshing two parallel-axis spur gears (`z1` pinion, `z2` gear, same `module`):**
1. **Center distance:** `C = module * (z1 + z2) / 2`. Place gear 2 at `(C, 0, 0)` relative to gear 1 (or along any angle — rotate gear 2's position vector by that angle).
2. **Phase alignment** (when gear 1 is at `(0,0)` with `rotation=0` and gear 2 is directly along `+X` at `(C, 0)`):
   - Gear 2 `rotation = 180 / z2` (half a tooth pitch on gear 2).
   - Example: `z1=20, z2=60` → gear 2 `rotation = 3.0°`.
3. **Kinematics (rotation relation):**
   - `gear2_angle = phase - pinion_angle * (z1 / z2)` (opposite directions).
   - Ratio = `z2 / z1`. For 3:1: `z1=20, z2=60` → `gear2_angle = 3.0 - pinion_angle / 3`.
4. **Verify:** call `check_interference(name1, name2)` — `overlap_volume` must be `0` (or `< 0.001`).

**Compound gear trains (e.g. 9:1 from two 3:1 stages):**
- Stage 1: 20T pinion drives 60T gear on an intermediate shaft.
- Stage 2: a second 20T pinion on that same intermediate shaft drives a 60T output gear.
- Total ratio = `(60/20) * (60/20) = 9:1`.

### Rack and Pinion (`add_gear_rack`)
`add_gear_rack(name, module, teeth=20, thickness=12, height=10, pressure_angle=20, x=0, y=0, z=0)`:
- Builds a rack along **X**, teeth pointing **+Y**, pitch line at local **`Y=0`**, tooth 0 centered at `X=0`.
- Pitch of teeth: `p = pi * module` (linear distance per tooth).

**Meshing a pinion above the rack:**
- Pinion center at `(0, r_pitch, z)` where `r_pitch = module * z / 2` (same Z range as rack).
- Pinion `rotation` phase = `(-90 - 0.5 * (360 / z)) % (360 / z)`:
  - For `z=20`: `phase = 9.0°`
  - For `z=21`: `phase = 4.2857°`
- **Rolling without slipping:** when rack moves by `s` mm along X, pinion angle is `phase + degrees(s / r_pitch)` (rack right → pinion counterclockwise; rack left → pinion clockwise).

---

## 3. Sketcher & PartDesign Without Tears

### Coordinates and Planes
- `XY` plane: sketch X = world X, sketch Y = world Y, normal = `+Z`. `offset` moves along `+Z`.
- `XZ` plane: normal = `-Y` (attached to Body origin) or `+Y` (unattached). Prefer `body_name` so attachment is exact.
- `YZ` plane: normal = `+X`.

### Sketch Geometry Indices (0-based) vs Point Positions
- First line/circle added has geometry index `0`, next `1`, etc.
- `add_rectangle` returns `geometry_indices: [i0, i1, i2, i3]` (bottom, right, top, left) and **already adds Coincident + Horizontal + Vertical constraints** — do NOT add Coincident constraints to it again (over-constrains the sketch!).
- Point positions for constraints: `1` = start point, `2` = end point, `3` = center (circles/arcs).
  - Example: coincident between end of line 0 and start of line 1 → `indices=[0, 2, 1, 1]`.

### Constraints (`add_constraint`)
- `Coincident`: `indices=[geo1, pt1, geo2, pt2]` (4 ints)
- `Horizontal` / `Vertical` / `Block`: `indices=[geo]` (1 int)
- `Parallel` / `Perpendicular` / `Equal`: `indices=[geo1, geo2]` (2 ints)
- `Distance`: `indices=[geo]` (line length) or `indices=[geo, pt, geo2, pt2]` (point-to-point), plus `value` in mm
- `Radius` / `Diameter`: `indices=[circle_geo]`, plus `value` in mm
- `Angle`: `indices=[geo1, geo2]`, plus `value` in **degrees** (bridge converts to radians)

### Pockets and Pads
- `pad_feature` extrudes **along the sketch normal** (`reversed=True` flips it, `midplane=True` extrudes symmetrically both ways).
- `pocket_feature` cuts **opposite the sketch normal** by default.
  - To cut a hole into the top of a 10mm pad on XY: create sketch with `plane="XY", offset=10` (top face height) and `pocket_feature(..., length=10)` — it cuts downward into the pad.
  - Or use `pocket_type="ThroughAll"` to cut all the way through.
- **Multiple bodies:** always pass `body_name` to `new_sketch`, `pad_feature`, `pocket_feature`, `fillet_feature`, `chamfer_feature`.

### Fillets and Chamfers: Which One to Use?
- **`part_fillet(name, base_name, edges, radius)`** and **`part_chamfer(name, base_name, edges, size)`**: work on **ANY** solid (boxes, cylinders, boolean results, PartDesign Bodies). Most reliable — use these first.
- `fillet_feature` / `chamfer_feature`: PartDesign dress-up features inside a Body.
- **Edge numbers are 1-based** (`edges=[1, 2]` means `Edge1`, `Edge2`). `0` is rejected with a helpful error.
- If a fillet fails (radius too large for that edge), the bridge removes the broken feature and returns `success: False` — **retry with a smaller radius or different edges** rather than giving up. Note: filleting a curved edge of an existing fillet often fails — fillet sharp edges of the base solid.

---

## 4. Specialized FreeCAD Packages on This Machine

This FreeCAD 1.1 installation includes these workbenches/modules:

| Package / Module | What it does | How to use from Song |
|---|---|---|
| **Part** | CSG solids, booleans, fillets, chamfers, lofts, sweeps, helixes | Direct bridge actions (`add_box`, `boolean_*`, `part_fillet`, `add_loft`, `add_spring`, `add_tube`, `add_wedge`) |
| **PartDesign** | Parametric Body + Sketch + Pad/Pocket/Fillet/Chamfer, InvoluteGear | Bridge actions (`add_body`, `new_sketch`, `pad_feature`, `pocket_feature`, `add_gear`) |
| **Sketcher** | 2D constrained sketches | Bridge actions (`new_sketch`, `add_line`, `add_circle`, `add_rectangle`, `add_constraint`) |
| **Draft** | 2D drafting, arrays, wires, dimensions | `activate_workbench("Draft")` for GUI work; bridge `array_object` / `mirror_object` cover most array needs without Draft |
| **Import / ImportGui** | STEP / IGES / BREP import & export | Bridge `import_step`, `export_step` (uses `Import` module — works headless and GUI) |
| **Mesh / MeshPart** | STL/OBJ meshes, tessellation, mesh repair | Bridge `import_stl`, `export_stl` (uses `Mesh` module) |
| **Assembly** | FreeCAD 1.x built-in assembly workbench (joints, constraints between parts) | `activate_workbench("Assembly")` in GUI. For AI-driven assemblies, positioning parts with `translate_object` / `set_rotation` + verifying with `check_interference` is simpler and fully scriptable via bridge actions. |
| **TechDraw** | 2D engineering drawings from 3D views | `activate_workbench("TechDraw")` in GUI (no bridge actions for drawing views yet) |
| **Spreadsheet** | Parametric spreadsheets & expressions | `activate_workbench("Spreadsheet")` in GUI (no bridge actions yet) |
| **BIM / Arch** | Architectural walls, doors, windows, structures | `activate_workbench("BIM")` or `"Arch"` in GUI |
| **FEM** | Finite element analysis | `activate_workbench("Fem")` in GUI (requires solver like CalculiX installed separately) |
| **CAM (Path)** | CNC toolpaths / G-code | `activate_workbench("CAM")` in GUI |
| **Surface / Points / Robot / Plot / Measure / Inspection / Material / OpenSCAD** | Niche modules | Available in FreeCAD's Python environment; not wrapped as bridge actions. Use bridge primitives/booleans first. |

**Advanced / custom operations:** Use `run_python(code)` to run Python directly inside FreeCAD's main thread (namespace includes `App`, `Gui`, `Part`, `Sketcher`, `doc`, `math`). Ideal for smooth animation loops (`Gui.updateGui()` + `time.sleep`), Draft/Assembly/TechDraw features, or custom `Part` sweeps. Prefer bridge actions for standard modeling.

**Important:** Bridge actions are the reliable, verified path. Only switch workbenches (`activate_workbench`) when the human asks you to use a specific GUI workbench or you need a feature not covered by bridge actions.

---

## 5. Multi-Part Assembly Workflow (Designing Complete Machines)

When designing a machine (gearbox, robotic arm, bracket assembly):

1. **Create one document** (`create_document("Gearbox")`).
2. **Build each part with a distinct name** (`Pinion`, `Gear`, `ShaftA`, `ShaftB`, `Housing`).
   - Use `add_gear` for gears (remember returned name is `<name>_Gear`), `add_tube` for spacers/bearings, `add_cylinder` for shafts.
3. **Position parts** with `translate_object` (absolute X, Y, Z) and `set_rotation` (absolute angle around X/Y/Z).
   - Note: `translate_object` sets the **Placement.Base** (origin of the part, which for `add_gear` is its center axis at the bottom face).
4. **Color-code parts** with `set_color` (`"#4da6ff"` blue, `"#ffaa33"` orange, `"#66cc66"` green, `"#cccccc"` steel) so screenshots and the human's view clearly distinguish parts.
5. **Verify fit:**
   - `check_interference(name1, name2)` → `overlap_volume` must be ~0 for moving parts (gears, shafts in bores — leave 0.1–0.2mm radial clearance between shafts and bores!).
   - `measure_distance(name1, name2)` → minimum gap in mm.
   - `get_bounding_box(name)` → check overall dimensions and alignment.
   - `get_mass_properties(name)` → volume, area, center of mass.
6. **Visual check:** `set_view("isometric")` then `screenshot(path)` (auto-fits view) and **look at the screenshot** with `image_open` to catch visual mistakes numbers miss.
7. **Save & export:**
   - `save_document(path=".../machine.FCStd")` — preserves the full parametric tree.
   - `export_step(path=".../machine.step")` — preserves separate named solids for CAD interchange.
   - `export_stl(path=".../part.stl", objects=["PartName"])` — export individual printable parts by name!

---

## 6. Error Recovery Playbook

| Symptom / Error | Likely cause | Fix |
|---|---|---|
| `No active document` | No document created/opened yet | Call `create_document("Name")` first |
| `Object 'X' not found` | Wrong name (e.g. `add_gear(name="Pinion")` creates `"Pinion_Gear"`) | Call `get_objects` to list exact names |
| `Feature ... failed to compute` | Bad fillet radius, pocket missing solid, open sketch wire, self-intersecting profile | Read `hint`, adjust dimensions/edges/offset, retry — failed feature was already cleaned up |
| `Edge0 is out of range` | Used 0-based edge index | Use 1-based (`1` for `Edge1`) |
| `Pocket removed no material` | Sketch plane doesn't intersect solid, or wrong direction | Set `offset` to top face height, or try `reversed=True` |
| `Multiple PartDesign Bodies exist` | Ambiguous target Body | Pass `body_name="BodyName"` explicitly |
| `Unknown action` | Typo or non-existent action | Call `freecad.list_actions` to see exact names |
| Screenshot is blank or zoomed wrong | Camera not fitted or wrong view | Call `fit_view()` then `set_view("isometric")` (or pass `fit=True` to `screenshot`, which is default) |
| Export contains extra overlapping solids | Exported hidden operands or multiple parts unintentionally | Pass `objects=["FinalPart"]` explicitly to `export_stl` / `export_step` |
