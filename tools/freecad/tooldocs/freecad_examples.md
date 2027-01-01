# FreeCAD Song Bridge — Verified Example Workflows

Every example below uses **only** `freecad.execute(action, params)` calls (shown as
`call(action, params)` shorthand) and has been verified against FreeCAD 1.1 on this
bridge. No raw Python (`doc.recompute()`, `import math`) is needed or allowed inside
`params` — everything goes through bridge actions.

**Calling convention:**
```json
{"action": "add_box", "params": {"name": "Box1", "length": 10, "width": 5, "height": 2}}
```
Each action returns `{success: true, result: {...}, error: null}` or
`{success: false, result: null, error: "..."}`. Always check `success` / `error`.

**Paths:** Replace `<export_dir>` with a real absolute folder path (e.g.
`/home/psion/cad_exports` on Linux). Directories are created automatically.

---

## Example 1: Simple Box → STL + Screenshot

```python
call("create_document", {"name": "MyBox"})
call("add_box", {"name": "Box", "length": 10, "width": 5, "height": 2})
call("export_stl", {"path": "<export_dir>/mybox.stl"})
call("set_view", {"view_name": "isometric"})
call("screenshot", {"path": "<export_dir>/mybox.png"})
```

---

## Example 2: Plate with a Hole (Part Boolean Cut)

Note: make the cutter slightly taller and start it below the plate so it cuts cleanly through.

```python
call("create_document", {"name": "Plate"})
call("add_box", {"name": "Plate", "length": 50, "width": 30, "height": 5})
call("add_cylinder", {"name": "HoleCutter", "radius": 4, "height": 10, "x": 25, "y": 15, "z": -2})
call("boolean_difference", {"name": "PlateWithHole", "base": "Plate", "tool": "HoleCutter"})
call("get_bounding_box", {"name": "PlateWithHole"})
call("export_step", {"path": "<export_dir>/plate.step"})
call("export_stl", {"path": "<export_dir>/plate.stl"})
```

---

## Example 3: PartDesign Bracket (Sketch → Pad → Pocket → Fillet)

Key points:
- Pass `body_name` to `new_sketch` so the sketch attaches to the Body's origin plane.
- Put the hole sketch at `offset=5` (the top face of the 5mm pad) so `pocket_feature` cuts down into it.
- Fillet edges are **1-based** (`Edge1`, `Edge2`, ...).

```python
call("create_document", {"name": "Bracket"})
call("add_body", {"name": "Body"})
call("new_sketch", {"name": "BaseSketch", "plane": "XY", "body_name": "Body"})
call("add_rectangle", {"sketch_name": "BaseSketch", "x": 0, "y": 0, "width": 50, "height": 30})
call("pad_feature", {"name": "BasePad", "sketch_name": "BaseSketch", "length": 5, "body_name": "Body"})

call("new_sketch", {"name": "HoleSketch", "plane": "XY", "body_name": "Body", "offset": 5})
call("add_circle", {"sketch_name": "HoleSketch", "cx": 8, "cy": 8, "radius": 3})
call("add_circle", {"sketch_name": "HoleSketch", "cx": 42, "cy": 8, "radius": 3})
call("add_circle", {"sketch_name": "HoleSketch", "cx": 8, "cy": 22, "radius": 3})
call("add_circle", {"sketch_name": "HoleSketch", "cx": 42, "cy": 22, "radius": 3})
call("pocket_feature", {"name": "Holes", "sketch_name": "HoleSketch", "length": 5, "body_name": "Body"})

call("part_fillet", {"name": "CornerFillets", "base_name": "Body", "edges": [1, 2], "radius": 2})
call("export_step", {"path": "<export_dir>/bracket.step"})
call("set_view", {"view_name": "isometric"})
call("screenshot", {"path": "<export_dir>/bracket.png"})
```

---

## Example 4: True Involute Gears — 3:1 Gear Pair

Use `add_gear` (FreeCAD's native `PartDesign::InvoluteGear` profile) — never fake gears with boxes.

For module `m=2`, pinion `z1=20`, gear `z2=60` (ratio `60/20 = 3:1`):
- Center distance = `m * (z1 + z2) / 2` = **80 mm**
- Pinion at `(0, 0, 0)` with `rotation=0`
- Gear at `(80, 0, 0)` with `rotation=3.0` (`180 / z2 = 3°` phase offset)

```python
call("create_document", {"name": "GearTrain"})
call("add_gear", {"name": "Pinion", "module": 2, "teeth": 20, "thickness": 12, "bore_radius": 4, "x": 0, "y": 0, "rotation": 0})
call("add_gear", {"name": "Gear", "module": 2, "teeth": 60, "thickness": 12, "bore_radius": 8, "x": 80, "y": 0, "rotation": 3.0})
call("set_color", {"name": "Pinion_Gear", "color": "#4da6ff"})
call("set_color", {"name": "Gear_Gear", "color": "#ffaa33"})

# Verify they touch without overlapping
call("check_interference", {"name1": "Pinion_Gear", "name2": "Gear_Gear"})

# Rotate to a new pose keeping 3:1 ratio: pinion +30 deg -> gear -10 deg
call("set_rotation", {"name": "Pinion_Gear", "axis": "z", "angle": 30})
call("set_rotation", {"name": "Gear_Gear", "axis": "z", "angle": -7.0})

call("save_document", {"path": "<export_dir>/gears.FCStd"})
call("export_step", {"path": "<export_dir>/gears.step"})
```

---

## Example 5: Rack and Pinion

`add_gear_rack` builds a rack along X with teeth pointing +Y and pitch line at local `Y=0`.
Place the pinion **above** the rack at `(0, m*z/2, z_offset)` with phase
`(-90 - 0.5*(360/z)) % (360/z)` (for `z=20`, that is `9.0°`).

```python
call("create_document", {"name": "RackPinion"})
call("add_gear_rack", {"name": "Rack", "module": 2, "teeth": 20, "thickness": 12, "height": 8, "x": 0, "y": 0, "z": 0})
call("add_gear", {"name": "Pinion", "module": 2, "teeth": 20, "thickness": 12, "bore_radius": 4, "x": 0, "y": 20, "z": 0, "rotation": 9.0})
call("check_interference", {"name1": "Rack", "name2": "Pinion_Gear"})
```

---

## Example 6: Hollow Enclosure (Open Top)

```python
call("create_document", {"name": "Enclosure"})
call("add_box", {"name": "Outer", "length": 60, "width": 40, "height": 25})
call("add_box", {"name": "InnerVoid", "length": 56, "width": 36, "height": 23, "x": 2, "y": 2, "z": 2})
call("boolean_difference", {"name": "Shell", "base": "Outer", "tool": "InnerVoid"})
call("export_stl", {"path": "<export_dir>/enclosure.stl"})
```

---

## Example 7: Bolt Circle (PartDesign Sketch Pattern)

Cleanest single-solid bolt circle: one sketch with N circles on a radius R + Pocket.

```python
call("create_document", {"name": "FlangePD"})
call("add_body", {"name": "Body"})
call("new_sketch", {"name": "DiskSketch", "plane": "XY", "body_name": "Body"})
call("add_circle", {"sketch_name": "DiskSketch", "cx": 0, "cy": 0, "radius": 40})
call("pad_feature", {"name": "Disk", "sketch_name": "DiskSketch", "length": 8, "body_name": "Body"})

call("new_sketch", {"name": "BoltSketch", "plane": "XY", "body_name": "Body", "offset": 8})
# 6 holes on radius 28 at angles 0, 60, 120, 180, 240, 300 deg
for cx, cy in [(28, 0), (14, 24.25), (-14, 24.25), (-28, 0), (-14, -24.25), (14, -24.25)]:
    call("add_circle", {"sketch_name": "BoltSketch", "cx": cx, "cy": cy, "radius": 3})
call("pocket_feature", {"name": "BoltHoles", "sketch_name": "BoltSketch", "length": 8, "body_name": "Body"})
call("export_stl", {"path": "<export_dir>/flange.stl"})
```

---

## Example 8: Coil Spring, Pipe, Loft, and Wedge

```python
call("create_document", {"name": "MechanicalParts"})
call("add_spring", {"name": "Spring", "coil_radius": 8, "wire_radius": 1.2, "pitch": 4, "turns": 6, "x": 0, "y": 0})
call("add_tube", {"name": "Pipe", "outer_radius": 10, "inner_radius": 8, "height": 40, "x": 30, "y": 0})
call("add_loft", {"name": "Nozzle", "radii": [15, 10, 5], "heights": [0, 15, 30], "x": 60, "y": 0})
call("add_wedge", {"name": "Gusset", "length": 25, "width": 10, "height": 20, "x": 90, "y": 0})
call("set_view", {"view_name": "isometric"})
call("screenshot", {"path": "<export_dir>/mechanical_parts.png"})
```

---

## Example 9: Symmetric Part with Mirror

```python
call("create_document", {"name": "Symmetric"})
call("add_box", {"name": "HalfBase", "length": 20, "width": 40, "height": 10, "x": 0, "y": 0, "z": 0})
call("mirror_object", {"name": "OtherHalf", "source_name": "HalfBase", "plane": "YZ", "offset": 0})
call("boolean_union", {"name": "FullBase", "objects": ["HalfBase", "OtherHalf"]})
```

---

## Example 10: Sketcher Constraints (Correct Indices & Angles)

Geometry indices are **0-based**; point positions are **1=start, 2=end, 3=center**.
`add_rectangle` already closes the loop — only add dimensional constraints to it.

```python
call("create_document", {"name": "SketchDemo"})
call("new_sketch", {"name": "Sk", "plane": "XY"})
call("add_rectangle", {"sketch_name": "Sk", "x": 0, "y": 0, "width": 20, "height": 10})
call("add_constraint", {"sketch_name": "Sk", "constraint_type": "Distance", "indices": [0], "value": 25})
call("add_constraint", {"sketch_name": "Sk", "constraint_type": "Distance", "indices": [1], "value": 15})

# Angle constraint between line 0 and line 4 (value in DEGREES)
call("add_line", {"sketch_name": "Sk", "x1": 0, "y1": 0, "x2": 10, "y2": 10})
call("add_constraint", {"sketch_name": "Sk", "constraint_type": "Angle", "indices": [0, 4], "value": 45})
```

---

## Example 11: Save, Close, Reopen, Import/Export

```python
call("save_document", {"path": "<export_dir>/project.FCStd"})
call("close_document", {})
call("open_document", {"path": "<export_dir>/project.FCStd"})
call("import_step", {"path": "<export_dir>/gears.step"})
call("list_documents", {})
```

---

## Quick Reference: Workbench Names

`activate_workbench` accepts either friendly names or internal names:

| Friendly | Internal (`PartWorkbench` etc. also work) |
|---|---|
| `Part` | `PartWorkbench` |
| `PartDesign` | `PartDesignWorkbench` |
| `Sketcher` | `SketcherWorkbench` |
| `Draft` | `DraftWorkbench` |
| `Mesh` | `MeshWorkbench` |
| `TechDraw` | `TechDrawWorkbench` |
| `Fem` | `FemWorkbench` |
| `CAM` / `Path` | `CAMWorkbench` |
| `Assembly` | `AssemblyWorkbench` |
| `BIM` / `Arch` | `BIMWorkbench` |
| `Spreadsheet` | `SpreadsheetWorkbench` |

---

## Golden Rules for Models

1. **Use bridge actions only** — never put `doc.recompute()` or `import ...` in `params`.
2. **Call `recompute` after multi-step edits** — most `add_*` actions already recompute and verify.
3. **Check `success` and `error`** — failed features are removed automatically so the tree stays clean.
4. **1-based edges for fillets/chamfers** (`Edge1` = `1`), **0-based geometry indices for sketches**.
5. **Pocket direction** — pockets cut opposite the sketch normal. Put hole sketches at `offset = pad_height`.
6. **Export clean solids** — `export_stl`/`export_step` default to visible top-level solids (or pass `objects=[...]` explicitly).
