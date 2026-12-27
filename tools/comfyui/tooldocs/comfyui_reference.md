# ComfyUI Tool Reference


**Paths:** Examples use `<export_dir>/...` as a placeholder for a directory that exists on the
current machine (e.g. a workspace folder, or the user's Documents). Replace it with a real
absolute path appropriate for the OS — do not write to `/tmp`, which does not exist on Windows.

## Contents

1. [Overview](#overview)
2. [Quick Start](#quick-start)
3. [Actions: Connection & Diagnostics](#actions-connection--diagnostics)
4. [Actions: Discovery](#actions-discovery)
5. [Actions: Generation](#actions-generation)
6. [Actions: Power User / Raw Workflows](#actions-power-user--raw-workflows)
7. [Actions: Queue & History](#actions-queue--history)
8. [Actions: Canvas](#actions-canvas-show-a-graph-in-the-live-comfyui-ui)
9. [Example: Custom Raw Workflow](#example-custom-raw-workflow)
10. [Guidelines](#guidelines)
11. [Troubleshooting](#troubleshooting)

> **Installing ComfyUI or downloading models?** See the companion doc
> `comfyui_install.md` (also auto-loaded into CodeView) — it has the full install
> steps, the ComfyUI-GGUF custom-node setup, and a Hugging Face model catalog
> with ready-to-paste `hf download` commands for every action.

## Overview

ComfyUI is a node-graph Stable Diffusion engine. Every action is invoked the
same way:

```
comfyui.execute(action="<name>", params={...})
```

All actions return a plain dict. Failures return `{"error": "...", "hint": "..."}`
instead of raising — always check for an `"error"` key.

> **Generation is ASYNC.** Every `generate_*` action (and `img2img`) returns a
> `job_id` immediately and runs in the background. The finished result arrives
> via a `comfyui.job_completed` push event (or `get_job_status(job_id)`). See
> [Async Generation](#async-generation) below.

## Quick Start

```
comfyui.execute(action="check_server")
comfyui.execute(action="generate_image", params={"prompt": "a red fox in snow, photorealistic"})
# → {"job_id": "...", "status": "queued", "position": 0}
# … wait for the comfyui.job_completed push event, which carries the result …
```

## Async Generation

All `generate_*` actions and `img2img` are asynchronous. They build the
workflow, enqueue it on a single background worker (jobs run **one at a time**),
and return immediately:

```
{"job_id": "…", "status": "queued", "position": 0}
```

The correct flow:

1. Call the `generate_*` action → get a `job_id`.
2. Tell the user the job is queued/running.
3. Wait for the `comfyui.job_completed` push event:
   `{"job_id", "status", "result"}` where `status` is `"completed"` or
   `"failed"` and `result` holds the saved `images` / `meshes` / `videos`.
4. To check on a job without waiting for the push, call
   `get_job_status(job_id)` → `{"job_id", "status", "action", "result"}` with
   `status` one of `"queued"`, `"running"`, `"completed"`, `"failed"`,
   `"cancelled"`.

Do **not** sleep-poll `get_job_status` in a tight loop — submit, then rely on
the push event. Do **not** submit a second generation while one is still
running unless you intend for it to queue behind the first.

Job-management actions:

- `get_job_status(job_id)` — status/result of one async job.
- `list_jobs()` — all async jobs (queued/running/finished) with status.
- `cancel_job(job_id)` — cancel a queued (not yet running) job.
- `reset_jobs()` — clear and reset ALL jobs (queued/running/finished) and
  ComfyUI's own queue. Use this when a job is stuck in `"running"` (e.g. the
  user stopped it in the ComfyUI UI) and new jobs won't start — it interrupts
  ComfyUI, clears its queue, and aborts the blocked worker so you can submit
  fresh.

These are the **SONG-side** job queue — distinct from ComfyUI's own queue
(`get_queue` / `clear_queue` / `cancel_queued`), which manage ComfyUI's
internal prompt queue.

## Actions: Connection & Diagnostics

### `check_server()`
Verifies ComfyUI is reachable. Call this first, every session. Returns
`{running, host, port, comfyui_version, devices}` or an `error` with a `hint`
explaining how to fix it.

### `set_server(host=None, port=None)`
Point the bridge at a different ComfyUI instance (e.g. a remote GPU box).

### `get_system_stats()`
Raw `/system_stats` passthrough (devices, RAM/VRAM, versions).

## Actions: Discovery

Always discover before referencing a name in a graph — an unknown checkpoint,
LoRA, or node input silently fails the whole submission.

- `list_checkpoints()` — classic checkpoint filenames (CheckpointLoaderSimple).
- `list_diffusion_models()` — diffusion models as `{gguf: [...], safetensors: [...]}` (Qwen-Image / Flux / SD3-style models).
- `list_text_encoders()` — available text encoder (CLIP) filenames.
- `list_loras()` — available LoRA filenames.
- `list_vaes()` — available VAE filenames (the built-in `pixel_space` sentinel is filtered out).
- `list_audio_encoders()` — available audio encoder filenames (for Wan 2.2 S2V audio→video).
- `list_samplers_and_schedulers()` — valid `sampler_name` / `scheduler` values for KSampler.
- `list_models(folder=None)` — list model folders, or files within one (`checkpoints`, `loras`, `vae`, `controlnet`, `upscale_models`, ...).
- `get_object_info(node_class=None)` — full input/output schema for one node class (or everything, if omitted — large).

## Actions: Generation

> All actions in this section are **asynchronous** — they return a `job_id`
> immediately and the result arrives via the `comfyui.job_completed` push event
> (or `get_job_status`). See [Async Generation](#async-generation).

### `generate_image(prompt, negative_prompt="", checkpoint=None, width=512, height=512, steps=20, cfg=7.0, sampler_name="euler", scheduler="normal", seed=None, batch_size=1, timeout=300, as_base64=False)`
Text-to-image. Builds CheckpointLoaderSimple → CLIPTextEncode ×2 → EmptyLatentImage
→ KSampler → VAEDecode → SaveImage, enqueues it, and returns a `job_id`.

Returns `{"job_id": "...", "status": "queued", "position": 0}` immediately. The
finished result (via the push event or `get_job_status`) is
`{"prompt_id": "...", "images": [{"filename", "subfolder", "type", "path"}]}`
(or `"base64"` instead of `"path"` if `as_base64=True`). `seed=None` picks a random seed.

### `img2img(image_path, prompt, negative_prompt="", checkpoint=None, steps=20, cfg=7.0, sampler_name="euler", scheduler="normal", seed=None, denoise=0.75, timeout=300, as_base64=False)`
Image-to-image from a local file path. `denoise` controls how much of the
source survives: near `1.0` ≈ ignore it (like txt2img), `0.4`-`0.6` keeps
strong resemblance. Returns a `job_id` immediately; the final result shape is
the same as `generate_image`.

### `generate_qwen_image(prompt, negative_prompt="", unet_name=None, clip_name=None, vae_name=None, width=1024, height=1024, steps=25, cfg=1.0, sampler_name="euler", scheduler="simple", seed=None, resolution=1024, timeout=600, as_base64=False)`
Text-to-image using a **Qwen-Image-2.1** model (GGUF diffusion model + separate
text encoder + VAE). Use this for Qwen-Image / Flux-style models; use
`generate_image` for classic SD checkpoints.

Model files are **auto-picked when there is exactly one candidate** of each
kind. If a requested file is missing, or there are multiple candidates, it
returns an error with the `available` choices so you can pick explicitly:

```
{"error": "Requested diffusion model 'x.gguf' is not available.",
 "hint": "Available diffusion model files: [...]",
 "available": [...]}
```

`cfg` defaults to `1.0` (Qwen-Image's official path); raise it only if you
supply a `negative_prompt`. Returns a `job_id` immediately; the final result
shape is the same `{"prompt_id", "images": [...]}` as `generate_image`.

### `generate_qwen_image_edit(image_path, prompt, negative_prompt="", unet_name=None, clip_name=None, vae_name=None, steps=25, cfg=1.0, sampler_name="euler", scheduler="simple", seed=None, resolution=1024, timeout=600, as_base64=False)`
**Edit an image** with Qwen-Image-2.1: keep the subject in `image_path` and
re-scene / transform it per `prompt`. This is the image-edit counterpart to
`generate_qwen_image` (txt2img) — use it for "turn this photo of X into Y"
requests (e.g. "turn this person into a wizard casting a spell in a glowing
pentagram").

`image_path` is a local image file — uploaded to ComfyUI's input directory
automatically. Model files auto-pick when there is exactly one candidate;
otherwise an error with `available` choices is returned. Returns a `job_id`
immediately; the final result shape is the same `{"prompt_id", "images": [...]}`
as `generate_image`.

### `generate_mesh_from_video(video_path, model_file=None, mesh_style="scail", run_hand_refinement=True, fov=0, batch_size=64, smooth_strength=1.0, smooth_method="gaussian", smooth_window=7, fps=24.0, camera_translation="off", track_index=-1, timeout=900)`
Extract an **animated 3D human mesh (GLB)** from a video using SAM 3D Body.
`video_path` is a local video file — it is uploaded to ComfyUI's input
directory automatically. `model_file` is the SAM3D-Body detection model
(`sam_3d_body_dinov3_bf16.safetensors`); auto-picked when there is exactly one,
otherwise an error with `available` choices is returned.

`mesh_style` controls the output rig:
- `"scail"` (default) — SCAIL 3D capsule rig (lightweight, Blender-friendly)
- `"body_mesh"` — real armature (127 bones, skinning, TRS keyframes, face morphs)
- `"bones_only"` — bone-shape primitives at each joint (preview armature)
- `"openpose"` — OpenPose-18 3D skeleton from keypoints

Returns a `job_id` immediately; the final result is
`{"prompt_id", "meshes": [{"filename", "subfolder", "type", "path"}]}`
where each mesh is a GLB saved under `~/.song_comfyui/output/` — import it into
Blender (or any GLB-capable tool) directly.

### `generate_mesh_from_image(image_path, unet_name=None, shape_vae_name=None, texture_vae_name=None, clip_vision_name=None, bg_removal_name=None, seed=None, timeout=1800)`
Generate a **textured 3D mesh (GLB with base_color + metallic + roughness)** from
a single image using **Trellis2**. This is THE one command for image→3D mesh —
it always produces a fully textured mesh (color + PBR), ready to import into
Blender.

`image_path` is a local image file — uploaded to ComfyUI's input directory
automatically. Trellis2 is a multi-stage pipeline (structure → shape → texture →
mesh postprocess → PBR bake), so it is slower and heavier than a single-stage
model, but it is the only path that gives color + texture.

All five model files auto-pick when there is exactly one candidate; otherwise an
error with `available` choices is returned:
- `unet_name` — `trellis_2_int8_convrot.safetensors` (diffusion_models)
- `shape_vae_name` — `trellis_2_shape_vae_bf16.safetensors` (vae)
- `texture_vae_name` — `trellis_2_texture_vae_bf16.safetensors` (vae)
- `clip_vision_name` — `dino_v3_L_naf_fp32.safetensors` (clip_vision)
- `bg_removal_name` — `birefnet.safetensors` (background_removal)

Returns a `job_id` immediately; the final result is
`{"prompt_id", "meshes": [{"filename", "subfolder", "type", "path"}]}`
where each mesh is a textured GLB saved under `~/.song_comfyui/output/`.

### `generate_video(prompt, negative_prompt="", unet_name=None, clip_name=None, vae_name=None, start_image_path=None, width=1280, height=704, length=49, steps=20, cfg=5.0, sampler_name="uni_pc", scheduler="simple", seed=None, shift=8.0, fps=24.0, timeout=1200)`
Generate a **short video clip** with Wan 2.2 5B (Text+Image-to-Video).
`prompt` describes the scene. Optionally pass `start_image_path` (a local image)
to start the video from that frame (image-to-video); omit it for pure
text-to-video. `length` is the number of frames (step 4; 49 ≈ ~2s at 24fps).

Model files (diffusion model, text encoder, VAE) auto-pick when there is exactly
one candidate; otherwise an error with `available` choices is returned.

Returns a `job_id` immediately; the final result is
`{"prompt_id", "videos": [{"filename", "subfolder", "type", "path"}]}`
where each video is an MP4 saved under `~/.song_comfyui/output/`.

### `generate_talking_video(prompt, audio_path, ref_image_path=None, negative_prompt="", unet_name=None, clip_name=None, vae_name=None, audio_encoder_name=None, width=640, height=640, length=77, steps=20, cfg=6.0, sampler_name="uni_pc", scheduler="simple", seed=None, shift=8.0, fps=16.0, timeout=1800)`
Generate an **audio-driven talking-head video** with Wan 2.2 S2V 14B
(Speech-to-Video). `audio_path` is a local audio file (mp3/wav) — uploaded to
ComfyUI's input directory automatically. `ref_image_path` is an optional
reference image of the speaker (also uploaded); when omitted the model
hallucinates a subject from the prompt alone. `prompt` describes the scene/
action (e.g. "The man is playing guitar and singing"). `length` is frames (step
4; 77 ≈ ~4.8s at 16fps — the model's minimum supported length).

Model files (diffusion model, text encoder, VAE, audio encoder) auto-pick when
there is exactly one candidate; otherwise an error with `available` choices is
returned. This is a 14B model (fp8-scaled, ~16GB on disk) — heavier than
`generate_video`'s 5B model; expect longer load/generation times and higher VRAM
use, especially at higher `length`/`width`/`height`.

Returns a `job_id` immediately; the final result is
`{"prompt_id", "videos": [{"filename", "subfolder", "type", "path"}]}`
where each video is an MP4 (with the original audio muxed in) saved under
`~/.song_comfyui/output/`.

### Audio → Video (worked example)

`generate_talking_video` turns an **audio file** (speech, singing, music) into a
video. The audio drives the motion; a reference image (or the prompt alone)
supplies the subject.

```python
# 1. Discover what's installed (audio encoder + the S2V model files).
comfyui.execute("list_audio_encoders")
# → ["wav2vec2_large_english_fp16.safetensors"]
comfyui.execute("list_diffusion_models")   # look for wan2.2_s2v_14B_*.safetensors
comfyui.execute("list_text_encoders")      # look for umt5_*.safetensors
comfyui.execute("list_vaes")               # look for wan_2.1_vae.safetensors

# 2. Generate. audio_path is a local mp3/wav; ref_image_path is optional.
comfyui.execute("generate_talking_video", {
    "prompt": "A woman is speaking to the camera, gesturing with her hands",
    "audio_path": "/home/user/audio/speech.mp3",
    "ref_image_path": "/home/user/images/portrait.png",   # optional
    "length": 77,        # frames (step 4; 77 ≈ ~4.8s at 16fps)
    "width": 640,
    "height": 640,
})
# → {"job_id": "...", "status": "queued", "position": 0}
# … wait for the comfyui.job_completed push event …
# → {"job_id": "...", "status": "completed", "result": {"videos": [{"path": "..."}]}}
```

Notes:
- The audio file is uploaded to ComfyUI automatically; the finished MP4 has the
  original audio muxed back in.
- `ref_image_path` is optional — omit it to let the model hallucinate a subject
  from the prompt alone.
- This is the **14B** S2V model (fp8-scaled, ~16 GB on disk) — heavier than
  `generate_video`'s 5B model. Budget ~16 GB VRAM and expect longer load times.
- Model files auto-pick when there is exactly one candidate of each kind; if
  there are multiple (or none), pass `unet_name` / `clip_name` / `vae_name` /
  `audio_encoder_name` explicitly (or download the missing file — see
  `comfyui_install.md`).

## Actions: Power User / Raw Workflows

### `submit_workflow(workflow)`
Submit a raw API-format graph — a dict of `node_id -> {"class_type": ..., "inputs": {...}}`,
exactly what ComfyUI's "Save (API Format)" export produces. Returns
`{"prompt_id", "number"}` immediately (does not wait).

### `wait_for_prompt(prompt_id, timeout=300, as_base64=False)`
Block until `prompt_id` finishes, then collect any SaveImage/PreviewImage
outputs the same way `generate_image` does.

### `get_image(filename, subfolder="", image_type="output", as_base64=False)`
Fetch one specific image by name (e.g. one referenced in a history entry).

### `upload_image(image_path, subfolder="", image_type="input")`
Upload a local file so a `LoadImage` node can reference it. Returns
`{"name", "subfolder", "type"}` — pass `"name"` as the LoadImage node's `image` input.

## Actions: Canvas (show a graph in the live ComfyUI UI)

The canvas is client-side litegraph, so these actions go through a small custom
node shipped with this tool: `<ComfyUI>/custom_nodes/song_canvas_bridge/`. It
registers `/song_canvas/ping`, `/song_canvas/show` and `/song_canvas/state`, and
serves `web/song_canvas.js` — a frontend extension that listens for a
`song_canvas_show` server push and renders the graph with `app.loadApiJson()`
(API format) or `app.loadGraphData()` (UI format).

**Setup:** the node is bundled with this tool (`song_canvas_bridge/`) and is
copied into `<ComfyUI>/custom_nodes/` by the install hook, or by the launcher
on the next start if ComfyUI was set up later. It needs a ComfyUI restart once
after install, and a browser tab must have loaded the extension (`canvas_ping`
→ `last_state.hello == "song_canvas_ready"`). `listeners: 0` means no ComfyUI
UI is open at all.

### `canvas_ping()`
Check the bridge is installed and a tab is listening. Returns
`{ok, bridge, version, listeners, last_state}`. `last_state` is what the browser
last reported: `{nodes, title, at, error, loaded_at, hello}`.

**`pushed: true` from `show` does NOT mean it rendered** — it only means the
message was queued to the socket. Confirm with
`canvas_ping()` → `last_state.nodes > 0 and last_state.error is None`.

### `show_workflow(prompt_id=None, job_id=None, graph=None, kind="api", title=None)`
Render a graph on the canvas. Pass exactly one of:
- `prompt_id` — a ComfyUI prompt id; the API-format graph is read back from `/history`
- `job_id` — a SONG async job id (from a `generate_*` call); its `prompt_id` is used
- `graph` — a graph dict supplied directly

`kind="api"` auto-arranges nodes (`loadApiJson`); `kind="ui"` restores exact
positions (`loadGraphData`).

```
comfyui.execute("show_workflow", {"job_id": "dfa3a6e8-..."})
```

**Gotcha:** ComfyUI's `/history` is in-memory — a ComfyUI restart wipes it.
Output PNGs carry their API-format graph in the `prompt` tEXt chunk, so you can
recover a graph from the image file and pass it as `graph=`.

### `list_templates(query=None, limit=25)`
List the bundled workflow templates (`name`, `title`, `category`, `tags`,
`description`). Use a `name` with `show_template`.

### `show_template(name, as_ui=True)`
Render a bundled template on the canvas. Templates are frontend-format, so they
keep their authored node positions. E.g. `image_qwen_image_2_1_image_edit`.

### `list_workflows()` / `save_workflow(name, graph)`
List / save workflow JSON files in ComfyUI's `userdata/workflows/` folder —
what the Workflows sidebar shows. `save_workflow` writes
`userdata/workflows/<name>.json`; refresh the sidebar to see it.

`graph` must be **frontend-format** (a UI export with a `nodes` list) — that is
what the sidebar loads. An API-format graph is rejected with a hint rather than
saved as a file that would not open.

## Actions: Queue & History

### Async job queue (SONG-side)

- `get_job_status(job_id)` — status/result of one async generation job.
- `list_jobs()` — all async jobs (queued/running/finished) with status.
- `cancel_job(job_id)` — cancel a queued (not yet running) job.
- `reset_jobs()` — clear and reset ALL jobs (queued/running/finished) and
  ComfyUI's own queue. Use when a job is stuck in `"running"` (e.g. stopped in
  the ComfyUI UI) and new jobs won't start.

### ComfyUI's own queue/history

- `get_queue()` — current running/pending queue.
- `get_history(prompt_id=None, max_items=None)` — completed executions.
- `clear_queue()` — remove all pending (not running) prompts.
- `cancel_queued(prompt_ids)` — remove specific queued prompts by id.
- `clear_history()` — clear ComfyUI's history cache.
- `interrupt()` — stop whatever is currently executing.
- `free_memory(unload_models=True, free_memory=True)` — unload models / free VRAM.

## Example: Custom Raw Workflow

Upscaling isn't a dedicated action — submit it directly instead:

```python
image = comfyui.execute("upload_image", {"image_path": "<export_dir>/source.png"})

workflow = {
    "1": {"class_type": "LoadImage", "inputs": {"image": image["name"]}},
    "2": {"class_type": "UpscaleModelLoader", "inputs": {"model_name": "4x_ESRGAN.pth"}},
    "3": {"class_type": "ImageUpscaleWithModel", "inputs": {"upscale_model": ["2", 0], "image": ["1", 0]}},
    "4": {"class_type": "SaveImage", "inputs": {"images": ["3", 0], "filename_prefix": "upscaled"}},
}

submitted = comfyui.execute("submit_workflow", {"workflow": workflow})
result = comfyui.execute("wait_for_prompt", {"prompt_id": submitted["prompt_id"]})
```

Check `get_object_info("UpscaleModelLoader")` first to confirm the exact
`model_name` values installed — they come from `models/upscale_models/`.

## Guidelines

- Always `check_server()` at the start of a session before assuming ComfyUI is up.
- Discover model/node names (`list_checkpoints`, `list_loras`, `get_object_info`)
  rather than guessing — a wrong filename fails the entire submission, not just
  one field.
- Prefer `generate_image` / `img2img` for classic SD checkpoints,
  `generate_qwen_image` for Qwen-Image / Flux-style txt2img,
  `generate_qwen_image_edit` for Qwen-Image image-editing (subject → new scene),
  `generate_mesh_from_video` for SAM 3D Body video→mesh,
  `generate_mesh_from_image` for Trellis2 image→textured-mesh, and
  `generate_video` for Wan 2.2 5B text/image→video, and
  `generate_talking_video` for Wan 2.2 S2V 14B audio-driven talking-head video.
  Reach for `submit_workflow` only for capabilities they don't expose
  (ControlNet, LoRA stacking, upscaling, video nodes, custom community nodes).
- When a model file is missing or ambiguous, `generate_qwen_image` returns an
  error with an `available` list — relay those choices to the user (or pick
  one) rather than guessing a filename.
- Generated images are saved under `~/.song_comfyui/output/` and returned as
  file paths by default — only request `as_base64=True` for small images you
  need inline, since full-resolution renders can be several MB.
- A `submit_workflow` failure almost always means a wrong input name or type
  on one node — re-check `get_object_info(node_class)` for that node before
  retrying.
- Generation is **async**: submit → get a `job_id` → wait for the
  `comfyui.job_completed` push event (or check `get_job_status`). Never
  sleep-poll in a tight loop, and never run two generations concurrently
  unless you mean to queue them.
- Generation can take anywhere from seconds to minutes depending on model size,
  resolution, and hardware; `timeout` defaults to 300s (600s for Qwen, 900s+
  for mesh/video) — raise it for large batches or slow hardware instead of
  assuming failure.

## Troubleshooting

- **`check_server` reports not running**: ComfyUI isn't installed, isn't
  running, or is on a different host/port. Relay the returned `hint` to the
  user; use `set_server(host, port)` if it's running somewhere non-default.
- **`generate_image`/`img2img` returns an error with `node_errors`**: usually
  an invalid checkpoint/LoRA/VAE filename — call the matching `list_*` action
  to get valid names.
- **A render seems stuck**: call `get_queue()` to see if it's still queued
  behind other work, or `interrupt()` to cancel the current execution.
- **Out of memory / VRAM errors**: call `free_memory()` between generations,
  or lower `width`/`height`/`batch_size`.
