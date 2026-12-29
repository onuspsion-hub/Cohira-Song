# MeshLab tool — action reference

All actions go through `meshlab.execute(action, params)`.
`meshlab.list_actions()` returns every name below.

## Coordinate space — read this first

MeshLab loads GLB/OBJ **Y-up**; Blender displays the same mesh **Z-up**.
`inspect()` reports the bbox in *MeshLab's* frame. Selection conditions are
evaluated in that frame, so translate your region before writing a condition.

```
Blender (x, y, z)   ->   MeshLab (x, z, -y)
```

Sanity check: a 1.0 m-tall character has `extent[1] ≈ 1.0` in MeshLab (Y), not
`extent[2]`. If your condition selects 0 vertices, you are probably in the wrong
frame — call `inspect()` and read the bbox.

## Load / inspect / save

| Action | Params | Notes |
|---|---|---|
| `check_dependencies` | — | Is pymeshlab importable; which formats are saveable |
| `load_mesh` | `path` | Loads GLB/OBJ/PLY/STL/OFF/DAE. Extracts embedded textures to `~/.cache`-style temp dir |
| `inspect` | — | bbox, counts, topology, texture state, selection count |
| `save` | `path`, `format` | `format` optional (from the extension). OBJ keeps the texture |

**Saveable formats:** `obj`, `ply`, `stl`, `dae`, `3ds`, `off`.
**NOT saveable:** `glb`, `gltf`, `fbx` — those raise "Unknown format for save".
Save OBJ to keep the texture, then import that into Blender.

When saving OBJ the tool writes `<name>.obj`, `<name>.obj.mtl` and the texture
PNG side by side, with `map_Kd` pointing at the PNG (MeshLab alone writes
`map_Kd texture_0` with no extension, which breaks the reload).

## Selection

| Action | Params | Notes |
|---|---|---|
| `select_by_condition` | `condselect` | MeshLab expression, e.g. `"(y > 0.40) && (y < 0.45) && (z < -0.08)"` |
| `grow_selection` | `distance` (default 0.15) | Grows the VERTEX selection geodesically |
| `shrink_selection` | `distance` (default 0.15) | Shrinks the VERTEX selection geodesically |
| `invert_selection` | — | Invert the vertex selection |
| `clear_selection` | — | Clear the vertex selection |
| `select_all` | — | Select every vertex |
| `select_bad_geometry` | — | Select non-manifold vertices |

### Condition variables (per-vertex)

`x`, `y`, `z` — coordinates. `nx`, `ny`, `nz` — normals. `r`, `g`, `b` — colour.
`q` — quality. `v` — vertex index.

Supported operators: `&&`, `||`, `!`, `<`, `<=`, `>`, `>=`, `==`, `!=`, `+`, `-`, `*`, `/`.

**Gotcha:** per-FACE conditions (`compute_selection_by_condition_per_face`) only
support `fi` (face index). Don't try `x`/`y`/`z` there.

**Gotcha:** `apply_selection_dilatation` / `apply_selection_erosion` act on the
FACE selection and silently wipe the vertex selection — that is why
`grow_selection` / `shrink_selection` here use a geodesic-distance re-select
instead. They work correctly on the vertex selection.

## Repair / smoothing

| Action | Params | Notes |
|---|---|---|
| `smooth_selection` | `steps` (5), `method`, `selected` (true) | **Selection-aware** — nothing outside moves |
| `smooth_whole_mesh` | `steps` (3), `method` | Smooths everything (use with care) |
| `close_holes` | `max_hole_size` (30), `selected` (false) | Fill holes |
| `remove_spikes` | — | Remove folded/spike faces |
| `repair_non_manifold` | — | Repair non-manifold edges + vertices |
| `merge_duplicate_vertices` | `threshold` (0.0001) | Weld close vertices |
| `remove_duplicate_faces` | — | Drop duplicate faces |
| `decimate` | `target_faces` (100000), `selected` (false) | Quadric edge-collapse |
| `remesh` | `cell_size` (0.01) | Isotropic explicit remeshing |
| `subdivide` | `iterations` (1), `method` | `midpoint`, `loop`, `catmull_clark` |

### Smoothing methods

- `laplacian` — fast, **shrinks** the surface.
- `taubin` — no shrink, good general choice.
- `hc_laplacian` — no shrink, preserves volume best for local repair.

Selection-aware smoothing was verified on a 532,299-vertex mesh: after
`smooth_selection(steps=5)` on a 14,306-vertex selection, the mean movement
inside the selection was 0.000876 and the **maximum movement outside was
exactly 0.000000**.

## Preview (try a repair before keeping it)

A preview runs the filter on a **duplicate** of the committed mesh. The real
mesh is untouched until you commit, and the live viewer shows the trial result
with a PREVIEW badge — so the user sees the repair before it is applied.

| Action | Params | Notes |
|---|---|---|
| `preview_smooth` | `steps` (5), `method` ("taubin"), `selected` (true) | Trial a smoothing pass |
| `preview_filter` | `filter_name`, `params` | Trial ANY PyMeshLab filter |
| `preview_commit` | — | Make the preview permanent |
| `preview_clear` | — | Throw the preview away |

The intended loop:

```
select_by_condition("(y > 0.40) && (y < 0.45) && (z < -0.08)")
preview_smooth(steps=6, method="taubin")     # user sees it, nothing committed
preview_smooth(steps=12, method="taubin")    # dial it up — NOT cumulative
preview_commit()                              # keep it
```

- Repeated `preview_smooth` calls always restart from the **committed** mesh, so
  dialling the strength up and down is safe and idempotent.
- The viewer's Commit / Discard buttons post to `/api/commit` / `/api/discard`
  and do the same thing as the actions — the user can act on it themselves.
- If you preview then run a non-preview filter, that filter applies to the
  preview copy. Commit or clear first if that is not what you want.

## Two MeshLab side effects you must know about

**1. Smoothing clears the vertex selection.** After a smoothing filter the
selection is empty. The bridge rebuilds it from the last `select_by_condition`
expression, so the selection survives — `smooth_selection` reports
`selection_restored: true` and `selected_after`. But a selection you made with
`select_all` / `grow_selection` (no condition) cannot be rebuilt that way.

**2. An EMPTY selection + `selected=True` smooths the WHOLE mesh.** MeshLab
treats "nothing selected" as "everything". Verified: with no selection,
`smooth_selection` moved all 532,299 vertices. `smooth_selection` therefore
**refuses** when the selection is empty and returns an error telling you to
select first. Do not work around it — select the region properly.

`inspect()` also calls `get_topological_measures()`, which clears the selection
as a side effect; the bridge restores it, so `inspect()` is safe to call
mid-workflow.

## Escape hatch

| Action | Params | Notes |
|---|---|---|
| `list_filters` | — | Every PyMeshLab filter name (400+) |
| `get_filter_params` | `filter_name` | Default parameters for a filter |
| `apply_filter` | `filter_name`, `params` | Call any filter by name |

## Async jobs

| Action | Params |
|---|---|
| `submit_job` | `action`, `params` |
| `get_job_status` | `job_id` |
| `list_jobs` | — |
| `cancel_job` | `job_id` |

Most filters on a 500k-vertex mesh finish in ~1 second. Use `submit_job` for
heavy work (remesh, subdivision, large decimation): it returns
`{job_id, status: "queued"}` immediately and pushes a `meshlab.job_completed`
event when done. Don't sleep-poll.

## Strict parameter types

PyMeshLab rejects bare floats for some filters and demands `ml.PureValue(x)` or
`ml.PercentageValue(x)`. The bridge retries automatically, so you can pass plain
numbers. If a filter still complains, call `get_filter_params(filter_name)` to
see the exact parameter names and types.

## Known limits

- MeshLab **repairs** geometry; it does not **generate** it. It can smooth a
  lumpy socket or close a small hole, but it cannot create an eyeball that is
  not in the mesh.
- MeshLab cannot write GLB/GLTF/FBX.
- Embedded GLB textures have no filename; the bridge extracts them for you, but
  a direct `save_current_mesh(save_textures=True)` outside this bridge would fail.
