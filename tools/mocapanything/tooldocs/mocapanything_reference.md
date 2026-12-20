# MoCapAnything Reference — SONG Bridge Actions

This is the authoritative reference for the `mocap.execute(action, params)`
entry point.

## Actions

| Action | Params | Returns |
|--------|--------|---------|
| `check_install` | — | `{checkout, mocap_dir, venv_python, blender_bin, ready, hint}` |
| `list_rigs` | — | `{rigs: [...]}` |
| `preprocess_rig` | `fbx_path`, `rig_name?` | `{job_id, status, position}` (async) |
| `extract` | `video_path`, `rig_name?`, `config?` | `{job_id, status, position}` (async) |
| `get_job_status` | `job_id` | `{job_id, status, action, result}` |
| `list_jobs` | — | `[{job_id, status, action}]` |
| `cancel_job` | `job_id` | `{job_id, status}` |

## Async model

`preprocess_rig` and `extract` are **asynchronous**. They return a `job_id`
immediately and run in the background (one at a time). Poll `get_job_status`
to check progress — `status` is `queued`, `running`, `completed`, or `failed`.
When `completed`, `result` holds the BVH path(s).

## Workflows

### Prepare a rigged FBX
```
preprocess_rig(fbx_path="/path/to/rig.fbx") -> job_id
get_job_status(job_id) -> {status: "completed", result: {rig, fbx, output}}
```

### Extract motion from video
```
extract(video_path="/path/to/clip.mp4", rig_name="MyRig") -> job_id
get_job_status(job_id) -> {status: "completed", result: {video, rig, bvh: [...]}}
```

### Full pipeline (with the Blender tool)
1. Blender: `add_humanoid_rig` → `bind` → `export_scene` (FBX)
2. MoCapAnything: `preprocess_rig(fbx_path=...)`
3. MoCapAnything: `extract(video_path=..., rig_name=...)`
4. Blender: `import_file(path=...bvh)` → animate → `export_scene` (FBX)

## Environment

- `MOCAP_DIR` — MoCapAnything checkout (default `~/.song_mocapanything/MoCapAnything`)
- `MOCAP_VENV` — venv Python (default `<MOCAP_DIR>/venv/bin/python`)
- `BLENDER_BIN` — Blender binary (for the optional 3D mesh render)

## Notes

- The rig's bone names matter — MoCapAnything embeds joint names with T5, so
  use descriptive names (Hips, Spine, LeftArm, ...).
- The custom-rig workflow is validated on Truebones Zoo rigs; hand-built Blender
  rigs are the unvalidated case. Avoid weightless leaf bones and set `front.npy`
  explicitly if the auto-alignment fails.
