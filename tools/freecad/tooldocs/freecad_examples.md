# FreeCAD Song Bridge — Example Workflows

All examples below use the Song Bridge wrapper functions and have been verified against FreeCAD 1.1.1.
Each command returns `{"success": bool, "result": ..., "error": ...}` — check `error` if `success` is `False`.

**Paths:** Examples use `<export_dir>/...` as a placeholder for a directory that exists on the
current machine (e.g. a workspace folder, or the user's Documents). Replace it with a real
absolute path appropriate for the OS — do not write to `/tmp`, which does not exist on Windows.

---

## Example 1: Simple Box (Part Workbench)

The simplest possible model — a box, exported as STL for 3D printing.

```python
# Create a document
create_document("MyBox")

# Add a box: 10mm × 5mm × 2mm
add_box("Box", length=10, width=5, height=2)

# ALWAYS recompute after geometry changes
doc.recompute()

# Export for 3D printing
export_stl("<export_dir>/mybox.stl")

# Take a screenshot
fit_view()
set_view("isometric")
screenshot("<export_dir>/mybox.png")
```

---

## Example 2: Boolean Cut — Hole in a Plate

Create a plate with a hole using boolean difference.

```python
create_document("Plate")

# Base plate
add_box("Plate", length=50, width=30, height=5)

# Cylinder to cut through
add_cylinder("Hole", radius=4, height=10, x=25, y=15, z=-2)

# Subtract hole from plate
boolean_difference("PlateWithHole", "Plate", "Hole")
doc.recompute()

# Measure
get_bounding_box("PlateWithHole")

# Export
export_step("<export_dir>/plate.step")
export_stl("<export_dir>/plate.stl")
```

---

## Example 3: PartDesign Bracket (Sketch → Pad → Pocket → Fillet)

The classic PartDesign workflow: sketch a profile, extrude it, cut holes, and round edges.

```python
create_document("Bracket")

# Workbench names in FreeCAD 1.1 use internal class names
activate_workbench("PartDesignWorkbench")

# Create a Body (required for PartDesign)
add_body("Body")

# Create a sketch on XY plane
new_sketch("BaseSketch", plane="XY")

# Draw a rectangle: 50mm × 30mm
add_rectangle("BaseSketch", x=0, y=0, width=50, height=30)

# Pad (extrude) the sketch 5mm
pad_feature("BasePad", "BaseSketch", length=5)
doc.recompute()

# Create a sketch for mounting holes
new_sketch("HoleSketch", plane="XY")

# Four 3mm radius holes near the corners
add_circle("HoleSketch", cx=5, cy=5, radius=3)
add_circle("HoleSketch", cx=45, cy=5, radius=3)
add_circle("HoleSketch", cx=5, cy=25, radius=3)
add_circle("HoleSketch", cx=45, cy=25, radius=3)

# Pocket (cut) the holes through the part
pocket_feature("Holes", "HoleSketch", length=5)
doc.recompute()

# Add fillets to round the edges
fillet_feature("EdgeFillets", edges=[0, 1, 2, 3], radius=2, base_name="BasePad")
doc.recompute()

# Export
export_step("<export_dir>/bracket.step")

# Screenshot
fit_view()
set_view("isometric")
screenshot("<export_dir>/bracket.png")
```

---

## Example 4: Gear-like Shape (Part Workbench + Boolean Union)

Create a gear-like shape by unioning a cylinder with box teeth, then cutting a center hole.

```python
create_document("Gear")

# Base cylinder
add_cylinder("Base", radius=20, height=5)

# Create teeth around the perimeter
import math
for i in range(12):
    angle = i * 30
    rad = math.radians(angle)
    x = 20 * math.cos(rad)
    y = 20 * math.sin(rad)
    add_box(f"Tooth{i}", length=4, width=3, height=5,
            x=x-2, y=y-1.5, z=0)

# Union all teeth with the base
tooth_names = [f"Tooth{i}" for i in range(12)]
boolean_union("GearBody", ["Base"] + tooth_names)
doc.recompute()

# Center hole
add_cylinder("CenterHole", radius=5, height=10, x=0, y=0, z=-2)
boolean_difference("FinalGear", "GearBody", "CenterHole")
doc.recompute()

# Export for 3D printing
export_stl("<export_dir>/gear.stl")

fit_view()
set_view("isometric")
screenshot("<export_dir>/gear.png")
```

---

## Example 5: Parametric Hollow Box

Use variables to create a hollow box with a consistent wall thickness.

```python
create_document("HollowBox")

# Define parameters
length = 50
width = 30
height = 20
wall_thickness = 2

# Outer shell
add_box("Outer", length=length, width=width, height=height)

# Inner void (smaller by 2× wall thickness on each side)
inner_l = length - 2 * wall_thickness
inner_w = width - 2 * wall_thickness
inner_h = height - wall_thickness  # open top
add_box("Inner", length=inner_l, width=inner_w, height=inner_h,
        x=wall_thickness, y=wall_thickness, z=wall_thickness)

# Hollow it out
boolean_difference("HollowBox", "Outer", "Inner")
doc.recompute()

# Verify dimensions
get_bounding_box("HollowBox")

export_stl("<export_dir>/hollow_box.stl")
```

---

## Example 6: Table Assembly (Positioning + Boolean Union)

Position multiple primitives and union them into a single object.

```python
create_document("Table")

# Base plate
add_box("BasePlate", length=100, width=100, height=5)

# Four legs at the corners
leg_positions = [
    (5, 5, 5),     # front-left
    (85, 5, 5),    # front-right
    (5, 85, 5),    # back-left
    (85, 85, 5),   # back-right
]

for i, (x, y, z) in enumerate(leg_positions):
    add_cylinder(f"Leg{i}", radius=3, height=40, x=x, y=y, z=z)

# Union everything into one solid
all_parts = ["BasePlate"] + [f"Leg{i}" for i in range(4)]
boolean_union("Table", all_parts)
doc.recompute()

# Measure the final assembly
get_bounding_box("Table")

fit_view()
set_view("isometric")
screenshot("<export_dir>/table.png")

export_stl("<export_dir>/table.stl")
```

---

## Example 7: Import, Inspect, and Modify

Import an existing STEP file, inspect it, and add a cutout.

```python
create_document("Modify")

# Import a STEP file
import_step("/path/to/existing_part.step")
doc.recompute()

# List all objects in the document
get_objects()

# Select the imported part
select_object("Imported_Part")

# Add a cutout box
add_box("Cutout", length=10, width=10, height=10, x=20, y=20, z=0)

# Subtract the cutout
boolean_difference("Modified", "Imported_Part", "Cutout")
doc.recompute()

# Export the modified part
export_step("<export_dir>/modified_part.step")
```

---

## Example 8: Sphere + Torus + Cone (Showcase All Primitives)

Create one of each primitive type to demonstrate the full Part workbench API.

```python
create_document("Primitives")

# Box at origin
add_box("Box", length=10, width=5, height=2)

# Cylinder offset to the right
add_cylinder("Cylinder", radius=3, height=10, x=15, y=0, z=0)

# Sphere offset to the left
add_sphere("Sphere", radius=4, x=-10, y=0, z=0)

# Cone (frustum) offset forward
add_cone("Cone", radius1=3, radius2=1, height=8, x=0, y=15, z=0)

# Torus offset backward
add_torus("Torus", radius1=5, radius2=1, x=0, y=-15, z=0)

doc.recompute()

# List everything
get_objects()

# Measure distance between Box and Cylinder
measure_distance("Box", "Cylinder")

# Get bounding box of the torus
get_bounding_box("Torus")

fit_view()
set_view("isometric")
screenshot("<export_dir>/primitives.png")
```

---

## Example 9: Transformations — Move, Rotate, Scale

Demonstrate all three transformation operations.

```python
create_document("Transforms")

# Create a box to transform
add_box("Box", length=10, width=5, height=2)
doc.recompute()

# Move it to a new position
translate_object("Box", x=20, y=10, z=5)
doc.recompute()

# Rotate 45° around Z axis
rotate_object("Box", axis="z", angle=45)
doc.recompute()

# Scale by 2×
scale_object("Box", factor=2.0)
doc.recompute()

# Verify
get_bounding_box("Box")

fit_view()
screenshot("<export_dir>/transforms.png")
```

---

## Example 10: Selection, Visibility, and Rename

Control object visibility, rename labels, and manage selection.

```python
create_document("Visibility")

# Create a few objects
add_box("Box", length=10, width=5, height=2)
add_sphere("Sphere", radius=4, x=15, y=0, z=0)
add_cylinder("Cylinder", radius=3, height=10, x=-10, y=0, z=0)
doc.recompute()

# Select the box
select_object("Box")

# Hide it
set_visibility("Box", visible=False)

# Show it again
set_visibility("Box", visible=True)

# Rename the box label (the internal Name stays the same)
rename_object("Box", "MyRenamedBox")

# Delete the cylinder
delete_object("Cylinder")
doc.recompute()

# List remaining objects
get_objects()
```

---

## Example 11: Sketcher — Constrained Rectangle

Create a fully constrained sketch with geometric and dimensional constraints.

```python
create_document("ConstrainedSketch")

new_sketch("Sketch", plane="XY")

# Draw a rectangle: 4 lines forming a closed loop
add_line("Sketch", x1=0, y1=0, x2=10, y2=0)   # bottom edge
add_line("Sketch", x1=10, y1=0, x2=10, y2=10)  # right edge
add_line("Sketch", x1=10, y1=10, x2=0, y2=10)  # top edge
add_line("Sketch", x1=0, y1=10, x2=0, y2=0)    # left edge

# Add a circle in the center
add_circle("Sketch", cx=5, cy=5, radius=2)

# Constrain: make the bottom-left and top-right corners coincident
# (closes the rectangle loop)
add_constraint("Sketch", "Coincident", 0, 1, 3, 2)

# Constrain: set the bottom edge length to 10mm
add_constraint("Sketch", "Distance", 0, 1, value=10.0)

doc.recompute()
```

---

## Example 12: View Control — All Camera Angles

Cycle through all available camera views and capture screenshots.

```python
create_document("Views")
add_box("Box", length=10, width=5, height=2)
add_sphere("Sphere", radius=4, x=15, y=0, z=0)
doc.recompute()

# Fit all objects in view
fit_view()

# Cycle through views
for view in ["isometric", "front", "top", "right", "left", "rear", "bottom"]:
    set_view(view)
    screenshot(f"<export_dir>/view_{view}.png")
```

---

## Example 13: Workbench Switching

Switch between workbenches programmatically.

```python
create_document("Workbenches")

# List all available workbenches
list_workbenches()

# Switch to Part workbench (for CSG primitives)
activate_workbench("PartWorkbench")
add_box("Box", length=10, width=5, height=2)
doc.recompute()

# Switch to PartDesign (for feature-based modeling)
activate_workbench("PartDesignWorkbench")
add_body("Body")
new_sketch("Sketch", plane="XY")
add_rectangle("Sketch", x=0, y=0, width=20, height=10)
pad_feature("Pad", "Sketch", length=5)
doc.recompute()

# Switch to Sketcher
activate_workbench("SketcherWorkbench")

# Switch to Mesh
activate_workbench("MeshWorkbench")
```

---

## Example 14: Measure and Inspect

Inspect object properties, measure distances, and get bounding boxes.

```python
create_document("Inspect")

# Create objects at known positions
add_box("Box", length=10, width=5, height=2, x=0, y=0, z=0)
add_cylinder("Cylinder", radius=3, height=10, x=15, y=0, z=0)
add_sphere("Sphere", radius=4, x=-10, y=0, z=0)
doc.recompute()

# Measure distance between Box and Cylinder
measure_distance("Box", "Cylinder")

# Measure distance between Box and Sphere
measure_distance("Box", "Sphere")

# Get bounding box of each object
get_bounding_box("Box")
get_bounding_box("Cylinder")
get_bounding_box("Sphere")

# List all objects with their types
get_objects()
```

---

## Example 15: Full Workflow — Design → Export → Screenshot

A complete end-to-end workflow combining multiple techniques.

```python
# 1. Create document
create_document("CompletePart")

# 2. PartDesign: sketch-based base
activate_workbench("PartDesignWorkbench")
add_body("Body")
new_sketch("BaseSketch", plane="XY")
add_rectangle("BaseSketch", x=0, y=0, width=60, height=40)
pad_feature("BasePad", "BaseSketch", length=10)
doc.recompute()

# 3. Add a sketch on the top face for a pocket
new_sketch("PocketSketch", plane="XY")
add_circle("PocketSketch", cx=30, cy=20, radius=8)
pocket_feature("CenterPocket", "PocketSketch", length=5)
doc.recompute()

# 4. Add fillets to round all edges
fillet_feature("AllFillets", edges=[0, 1, 2, 3], radius=3, base_name="BasePad")
doc.recompute()

# 5. Switch to Part and add a decorative sphere
activate_workbench("PartWorkbench")
add_sphere("DecoSphere", radius=5, x=30, y=20, z=10)
doc.recompute()

# 6. Measure the final part
get_bounding_box("BasePad")

# 7. Export in both formats
export_step("<export_dir>/complete_part.step")
export_stl("<export_dir>/complete_part.stl")

# 8. Screenshots from multiple angles
fit_view()
set_view("isometric")
screenshot("<export_dir>/complete_iso.png")
set_view("front")
screenshot("<export_dir>/complete_front.png")
set_view("top")
screenshot("<export_dir>/complete_top.png")
```

---

## Quick Reference: Workbench Names (FreeCAD 1.1)

| Display Name | Internal Name (use with `activate_workbench`) |
|-------------|----------------------------------------------|
| Part | `PartWorkbench` |
| PartDesign | `PartDesignWorkbench` |
| Sketcher | `SketcherWorkbench` |
| Draft | `DraftWorkbench` |
| Mesh | `MeshWorkbench` |
| TechDraw | `TechDrawWorkbench` |
| FEM | `FemWorkbench` |
| CAM/Path | `CAMWorkbench` |
| Assembly | `AssemblyWorkbench` |
| BIM/Arch | `BIMWorkbench` |
| Spreadsheet | `SpreadsheetWorkbench` |

Use `list_workbenches()` to get the full list for your FreeCAD version.

---

## Tips for AI Models

1. **Always `doc.recompute()` after geometry changes** — FreeCAD does not auto-update.
2. **Check `success` in every response** — if `False`, read `error` for the message.
3. **Use `get_objects()` to discover what's in the document** — object names may differ from what you expect.
4. **PartDesign requires a Body** — create one with `add_body()` before using `pad_feature()`, `pocket_feature()`, etc.
5. **STL export works best with Part primitives** — PartDesign features may need the Body to be meshed first.
6. **Workbench names are internal class names** — `PartWorkbench`, not `Part`.
7. **Sketches are automatically moved into the Body** by `pad_feature()` and `pocket_feature()`.
8. **Boolean operations consume their inputs** — the original objects are replaced by the result.
