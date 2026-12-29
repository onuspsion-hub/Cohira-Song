# MeshLab tool — worked examples

## Example 1: repair a deformed eye region on a Trellis2 mesh

This is the canonical workflow: a 532k-vertex character mesh whose eye sockets
are over-carved, and we want to smooth only that region.

```
# 1. load (also extracts the embedded 2048x2048 texture)
meshlab.execute(action="load_mesh", params={
    "path": "/home/psion/.song_comfyui/output/song_trellis2_00007.glb"})
# -> vertices 532299, faces 695687
#    bbox extent [0.658, 1.002, 0.385]   <-- Y is height (MeshLab is Y-up)

# 2. inspect to read the bbox in MeshLab's frame
meshlab.execute(action="inspect")

# 3. select ONLY the eye region. In MeshLab's Y-up frame the head is at
#    y ~ 0.50, the face points -z, and the eyes sit around y 0.40-0.45.
meshlab.execute(action="select_by_condition", params={
    "condselect": "(y > 0.40) && (y < 0.45) && (z < -0.08)"})
# -> selected_vertices 14306  (2.69% of the mesh)

# 4. smooth ONLY that selection
meshlab.execute(action="smooth_selection", params={
    "steps": 5, "method": "laplacian"})
# -> vertices INSIDE moved (mean 0.000876); OUTSIDE moved exactly 0.000000

# 5. save to OBJ — writes the mesh, .mtl and the texture PNG together
meshlab.execute(action="save", params={
    "path": "/tmp/eye_fixed.obj", "format": "obj"})
# -> bytes 144855645, textures_written ["texture_0.png"]
```

Then in Blender: `blender.execute(action="import_file", params={"path": "/tmp/eye_fixed.obj"})`.

### Tuning the selection

A too-small selection leaves the defect half-fixed; a too-large one smooths
features you want to keep.

```
# widen it: grow by a geodesic distance (in mesh units, ~0.15 = a few mm here)
meshlab.execute(action="grow_selection", params={"distance": 0.15})

# tighten it
meshlab.execute(action="shrink_selection", params={"distance": 0.15})
```

### Checking you selected the right thing

```
meshlab.execute(action="select_by_condition", params={
    "condselect": "(y > 99)"})
# -> selected_vertices 0, with a hint: "0 selected - check the condition
#    against the bbox frame from inspect(). MeshLab is Y-up; Blender is Z-up."
```

A selection returning 0 is a wrong condition, not an empty mesh.

## Example 1b: PREVIEW the repair before committing (recommended)

The user is watching the viewer. Preview lets them see the fix before it lands,
and lets you dial the strength.

```
meshlab.execute(action="load_mesh", params={
    "path": "/home/psion/.song_comfyui/output/song_trellis2_00007.glb"})
meshlab.execute(action="select_by_condition", params={
    "condselect": "(y > 0.40) && (y < 0.45) && (z < -0.08)"})
# -> selected_vertices 14306

# try it — the viewer shows the result with a PREVIEW badge, real mesh untouched
meshlab.execute(action="preview_smooth", params={"steps": 6, "method": "taubin"})
# -> {"preview": true, "label": "smooth taubin x6", ...}

# not strong enough? run it again — always restarts from the COMMITTED mesh
meshlab.execute(action="preview_smooth", params={"steps": 12, "method": "taubin"})

# happy with it? keep it
meshlab.execute(action="preview_commit")
# -> {"committed": true, "vertices": 532299}

# or throw it away and go back to the committed mesh
meshlab.execute(action="preview_clear")
```

The viewer's Commit / Discard buttons do the same thing, so the user can decide
themselves — the model does not have to be the one to commit.

Preview any filter, not just smoothing:

```
meshlab.execute(action="preview_filter", params={
    "filter_name": "meshing_close_holes",
    "params": {"maxholesize": 30}})
meshlab.execute(action="preview_commit")
```

## Example 2: smooth without shrinking

Laplacian smoothing shrinks a curved surface (a socket will pull inward).
Taubin or HC-Laplacian avoid that.

```
meshlab.execute(action="select_by_condition", params={
    "condselect": "(y > 0.40) && (y < 0.45) && (z < -0.08)"})
meshlab.execute(action="smooth_selection", params={
    "steps": 8, "method": "taubin"})       # or "hc_laplacian"
```

## Example 3: fix topology before smoothing

Non-manifold geometry confuses smoothing and can cause spikes.

```
meshlab.execute(action="load_mesh", params={"path": "/path/to/mesh.ply"})
meshlab.execute(action="select_bad_geometry")
meshlab.execute(action="repair_non_manifold")
meshlab.execute(action="remove_spikes")
meshlab.execute(action="merge_duplicate_vertices", params={"threshold": 0.0001})
meshlab.execute(action="close_holes", params={"max_hole_size": 30})
```

## Example 4: decimate a heavy mesh before export

```
meshlab.execute(action="load_mesh", params={"path": "/path/to/big.glb"})
meshlab.execute(action="decimate", params={"target_faces": 150000})
meshlab.execute(action="save", params={"path": "/tmp/lighter.obj", "format": "obj"})
```

To decimate only a region (e.g. keep the face dense, thin out the body):

```
meshlab.execute(action="select_by_condition", params={"condselect": "(y < 0.3)"})
meshlab.execute(action="decimate", params={
    "target_faces": 20000, "selected": True})
```

## Example 5: any filter not wrapped by a named action

```
meshlab.execute(action="list_filters")
meshlab.execute(action="get_filter_params", params={
    "filter_name": "apply_coord_laplacian_smoothing"})
# -> parameters: stepsmoothnum, boundary, cotangentweight, selected

meshlab.execute(action="apply_filter", params={
    "filter_name": "apply_coord_laplacian_smoothing",
    "params": {"stepsmoothnum": 3, "selected": True}})
```

## Example 6: long-running work as an async job

```
job = meshlab.submit_job(action="remesh", params={"cell_size": 0.005})
# -> {"job_id": "...", "status": "queued"}

# wait for the meshlab.job_completed push, or check on demand:
meshlab.get_job_status(job_id="...")
```

## Gotchas seen in practice

| Symptom | Cause | Fix |
|---|---|---|
| 0 vertices selected | condition written in Blender's Z-up frame | read `inspect()` bbox; use MeshLab's Y-up |
| `Unknown format for save: glb` | MeshLab cannot write GLB | save `obj` (keeps texture) |
| Texture missing after save | MeshLab writes `map_Kd texture_0` with no extension | the bridge fixes this automatically for OBJ |
| Selection wiped to 0 after "dilate" | `apply_selection_dilatation` acts on faces | use `grow_selection` (geodesic) |
| Filter rejects a number | needs `ml.PureValue(x)` | the bridge retries automatically; or `get_filter_params` |
| Smoothing shrinks the shape | laplacian shrinks | use `taubin` or `hc_laplacian` |
| "Nothing selected — refusing to smooth" | MeshLab smooths the WHOLE mesh when nothing is selected | call `select_by_condition` first (check the Y-up bbox) |
| Selection vanished after a filter | MeshLab clears it internally | the bridge restores it from the last condition; re-select if you used `select_all` |
| Preview not showing in the viewer | viewer polls every 1.2 s | wait a moment; check `inspect()["viewer"]` |
