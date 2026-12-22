# FreeCAD Song Bridge — API Reference

## Table of Contents

1. [Document Management](#document-management)
2. [Part Primitives](#part-primitives)
3. [Boolean Operations](#boolean-operations)
4. [Transformations](#transformations)
5. [Sketcher](#sketcher)
6. [PartDesign Features](#partdesign-features)
7. [View Control](#view-control)
8. [Import / Export](#import--export)
9. [Measurement](#measurement)
10. [Workbench Switching](#workbench-switching)
11. [FreeCAD API Notes](#freecad-api-notes)
12. [Common Patterns](#common-patterns)
13. [Gotchas](#gotchas)

---

## Async Jobs (long-running operations)

`export_step`, `export_stl`, `recompute` (on large models), and `screenshot` can
take a while. For these, use `freecad.submit_job(action, params)` instead of
`freecad.execute` — it returns `{job_id, status:"queued", position}` immediately
and runs the job in the background (one at a time).

When a job finishes, SONG pushes a `freecad.job_completed` event with
`{job_id, status, result}`. Check progress with `freecad.get_job_status(job_id)`
or `freecad.list_jobs()`; cancel a queued job with `freecad.cancel_job(job_id)`.

Do **not** sleep-poll `get_job_status` in a tight loop — submit, then wait for
the push event.

---

## Document Management

### `create_document(name=None)`
Create a new FreeCAD document.

**Parameters:**
- `name` (str, optional) — Document name. Auto-generated if omitted.

**Returns:** `{success, result: {name, label}, error}`

**Example:**
```python
create_document("MyPart")
```

---

### `get_document(name=None)`
Get a document by name, or the active document if name is None.

**Parameters:**
- `name` (str, optional) — Document name.

**Returns:** `{success, result: {name, label, objects: [...]}, error}`

---

### `get_objects(doc_name=None)`
List all objects in a document.

**Returns:** `{success, result: [{name, label, type, visibility}], error}`

---

### `select_object(name, doc_name=None)`
Select an object by name.

**Returns:** `{success, result: {name, label}, error}`

---

### `delete_object(name, doc_name=None)`
Delete an object.

**Returns:** `{success, result: {deleted}, error}`

---

### `rename_object(old_name, new_name, doc_name=None)`
Rename an object's label.

**Returns:** `{success, result: {name, label}, error}`

---

### `recompute(doc_name=None)`
Recompute the document — **required after geometry changes**.

**Returns:** `{success, result: {recomputed}, error}`

---

## Part Primitives

All primitives are created in the active document and return `{name, label, type}`.

### `add_box(name, length, width, height, x=0, y=0, z=0, doc_name=None)`
Create a rectangular box.

**Parameters:**
- `name` — Object name
- `length`, `width`, `height` — Dimensions in mm
- `x`, `y`, `z` — Position offset

---

### `add_cylinder(name, radius, height, x=0, y=0, z=0, angle=360, doc_name=None)`
Create a cylinder.

**Parameters:**
- `radius` — Cylinder radius
- `height` — Cylinder height
- `angle` — Sweep angle (default 360 = full cylinder)

---

### `add_sphere(name, radius, x=0, y=0, z=0, doc_name=None)`
Create a sphere.

---

### `add_cone(name, radius1, radius2, height, x=0, y=0, z=0, doc_name=None)`
Create a cone (or frustum).

**Parameters:**
- `radius1` — Bottom radius
- `radius2` — Top radius (0 = pointed cone)

---

### `add_torus(name, radius1, radius2, x=0, y=0, z=0, doc_name=None)`
Create a torus.

**Parameters:**
- `radius1` — Major radius (center to tube center)
- `radius2` — Minor radius (tube radius)

---

## Boolean Operations

### `boolean_union(name, objects, doc_name=None)`
Fuse multiple objects together.

**Parameters:**
- `objects` — List of object names (minimum 2)

---

### `boolean_difference(name, base, tool, doc_name=None)`
Subtract `tool` from `base`.

---

### `boolean_intersection(name, base, tool, doc_name=None)`
Intersect two objects.

---

## Transformations

### `translate_object(name, x=0, y=0, z=0, doc_name=None)`
Move an object to absolute position `(x, y, z)`.

---

### `rotate_object(name, axis="z", angle=0, doc_name=None)`
Rotate an object around an axis by angle in **degrees**.

**Parameters:**
- `axis` — `"x"`, `"y"`, or `"z"`
- `angle` — Degrees

---

### `scale_object(name, factor, doc_name=None)`
Scale an object uniformly.

---

## Sketcher

### `new_sketch(name, plane="XY", doc_name=None)`
Create a new 2D sketch on a plane.

**Parameters:**
- `plane` — `"XY"`, `"XZ"`, or `"YZ"`

---

### `add_line(sketch_name, x1, y1, x2, y2, doc_name=None)`
Add a line segment to a sketch.

**Returns:** `{sketch, geometry_index}`

---

### `add_circle(sketch_name, cx, cy, radius, doc_name=None)`
Add a circle to a sketch.

---

### `add_rectangle(sketch_name, x, y, width, height, doc_name=None)`
Add a rectangle to a sketch.

---

### `add_constraint(sketch_name, constraint_type, *indices, value=None, doc_name=None)`
Add a geometric or dimensional constraint.

**Constraint Types:**
| Type | Description | Needs Value |
|------|-------------|-------------|
| `Coincident` | Two points coincide | No |
| `Horizontal` | Line is horizontal | No |
| `Vertical` | Line is vertical | No |
| `Parallel` | Two lines parallel | No |
| `Perpendicular` | Two lines perpendicular | No |
| `Tangent` | Curve tangent to line/curve | No |
| `Equal` | Two lengths equal | No |
| `Symmetric` | Two points symmetric about axis | No |
| `Block` | Fix geometry in place | No |
| `Distance` | Distance between entities | Yes (mm) |
| `Radius` | Circle/arc radius | Yes (mm) |
| `Diameter` | Circle diameter | Yes (mm) |
| `Angle` | Angle between entities | Yes (degrees) |

**Parameters:**
- `indices` — Geometry indices to constrain
- `value` — Required for Distance/Radius/Diameter/Angle

**Example:**
```python
add_constraint("Sketch", "Coincident", 0, 1, 3, 2)
add_constraint("Sketch", "Distance", 0, 1, value=10.0)
add_constraint("Sketch", "Radius", 4, value=5.0)
```

---

## PartDesign Features

### `add_body(name, doc_name=None)`
Create a PartDesign Body (required for feature-based modeling).

---

### `pad_feature(name, sketch_name, length, doc_name=None)`
Extrude a sketch (Pad).

---

### `pocket_feature(name, sketch_name, length, doc_name=None)`
Cut extrude a sketch (Pocket).

---

### `fillet_feature(name, edges, radius, base_name, doc_name=None)`
Round edges.

**Parameters:**
- `edges` — List of edge indices
- `radius` — Fillet radius in mm
- `base_name` — Object to fillet

---

### `chamfer_feature(name, edges, size, base_name, doc_name=None)`
Chamfer edges.

---

## View Control

### `fit_view()`
Fit all objects in the current view.

---

### `set_view(view_name)`
Set camera view.

**Options:** `isometric`, `front`, `top`, `right`, `left`, `rear`, `bottom`

---

### `screenshot(path)`
Capture the current 3D view to an image file.

---

### `set_visibility(name, visible, doc_name=None)`
Show or hide an object.

---

## Import / Export

### `export_step(path, objects=None, doc_name=None)`
Export objects as STEP file. If `objects` is None, exports all.

---

### `export_stl(path, objects=None, doc_name=None)`
Export objects as STL (for 3D printing).

---

### `import_step(path, doc_name=None)`
Import a STEP file.

---

### `import_stl(path, doc_name=None)`
Import an STL file.

---

## Measurement

### `measure_distance(name1, name2, doc_name=None)`
Measure the minimum distance between two objects.

**Returns:** `{distance, units: "mm"}`

---

### `get_bounding_box(name, doc_name=None)`
Get the axis-aligned bounding box of an object.

**Returns:** `{min: [x,y,z], max: [x,y,z], center: [x,y,z], dimensions: [dx,dy,dz]}`

---

## Workbench Switching

### `activate_workbench(name)`
Activate a workbench by name.

**Common workbenches:**
- `Part` — Basic CSG
- `PartDesign` — Feature-based modeling
- `Sketcher` — 2D sketches
- `Draft` — 2D drafting
- `Mesh` — Mesh operations
- `Arch` — Architectural/BIM
- `Spreadsheet` — Parametric tables
- `TechDraw` — Technical drawings

---

### `list_workbenches()`
List all available workbenches.

---

## Window Control (SONG panel embedding)

SONG embeds the FreeCAD window into its panel by calling these JSON-RPC
methods on the endpoint directly (not through `freecad.execute`). The same
handlers are reachable as `window_*` actions.

| Method | Params | Returns |
|--------|--------|---------|
| `window.embed` | `x`, `y`, `width`, `height`, `frameless?`, `alwaysOnTop?` | `{success, embed_config}` |
| `window.set_position` | `x`, `y`, `width`, `height` | `{success, result: {x, y, width, height}}` |
| `window.set_decorations` | `hidden` | `{success, result: {decorations_hidden}}` |
| `window.set_always_on_top` | `enabled` | `{success, result: {always_on_top, via}}` |
| `window.release` | — | `{success, result: {released}}` |

`window.embed` strips the titlebar, places the window at the given bounds and
keeps it on top. Frame and stacking are set in one flag change **before** the
geometry, because with the titlebar still on the client rect is offset from the
outer rect — positioning before the strip lands in the wrong place.

`window.set_always_on_top` toggles in place via Qt's own
`QWindow.setFlags(WindowStaysOnTopHint)` on the window handle. That changes the
flag on the **existing** native window, so it works the same on X11, Windows
and macOS, and it does not recreate the window or steal focus — cheap enough
for SONG to call on every focus change (it clears it when SONG is not the
foreground window). (`QWidget.setWindowFlags()` would destroy and recreate the
native window.) `via` is always `"qt"`.

---

## FreeCAD API Notes

### Coordinate System
- **X** = right (+X = right)
- **Y** = forward/backward (+Y = forward)
- **Z** = up (+Z = up)
- **1 unit = 1 mm** by default
- Angles in **degrees** for UI, **radians** for internal API

### Key Objects
```python
App.ActiveDocument          # Current document
FreeCAD.ActiveDocument      # Same as above
Gui.ActiveDocument          # GUI view of current document
doc.Objects                 # List of all objects in document
obj.Shape                   # Geometry shape
obj.Placement               # Position + rotation
obj.ViewObject.Visibility   # Show/hide
```

### Parametric Modeling
Every operation is recorded in the Tree View. You can:
- Edit any parameter by modifying the object's properties
- Delete features to roll back
- Recompute with `doc.recompute()`

### Placement
```python
obj.Placement.Base = App.Vector(x, y, z)
obj.Placement.Rotation = App.Rotation(axis_vector, angle_degrees)
```

### Selection
```python
Gui.Selection.addSelection(obj)
Gui.Selection.clearSelection()
```

---

## Common Patterns

### Pattern: Create → Modify → Recompute → Export
```python
create_document("Part")
add_box("Base", 10, 10, 10)
# ... more operations ...
export_step("<export_dir>/part.step")
```

### Pattern: Sketch → Pad → Fillet
```python
sketch = new_sketch("Profile", plane="XY")
add_rectangle("Profile", 0, 0, 20, 10)
body = add_body("Body")
pad_feature("Pad", "Profile", 5)
fillet_feature("Fillet", [0, 1, 2, 3], 1, "Pad")
doc.recompute()
```

### Pattern: Boolean Subtraction for Holes
```python
add_box("Block", 50, 30, 10)
add_cylinder("Hole", 3, 15, x=10, y=10, z=0)
boolean_difference("BlockWithHole", "Block", "Hole")
doc.recompute()
```

---

## Gotchas

1. **Always call `doc.recompute()`** after geometry changes. FreeCAD does not auto-update.

2. **Object names are unique** within a document. If you try to create "Box1" twice, FreeCAD will auto-rename to "Box1001".

3. **Sketcher constraints require valid geometry indices**. Use `get_objects()` to inspect the sketch after adding geometry.

4. **PartDesign requires a Body**. Always create a Body before adding PartDesign features.

5. **Boolean operations consume inputs**. The original objects are replaced by the result. Save references if needed.

6. **FreeCAD's Python API is not thread-safe**. The bridge uses a Qt timer to execute all code on the main thread — never call FreeCAD API from a background thread.

7. **STL export requires mesh conversion**. The wrapper handles this automatically, but it may fail for non-solid objects.

8. **Window geometry** is applied after FreeCAD fully initializes (in the workbench's `Initialize()` method).

9. **Workbenches must be activated** before using their features. Use `activate_workbench("PartDesign")` before creating bodies/pads.

10. **The bridge port** is set via the `Cohira_BRIDGE_PORT` environment variable (SONG injects it at launch). Default is 7333.