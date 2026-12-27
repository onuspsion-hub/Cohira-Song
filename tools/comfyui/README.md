# SONG ComfyUI Bridge

JSON-RPC 2.0 bridge between SONG and [ComfyUI](https://github.com/comfyanonymous/ComfyUI),
a node-graph Stable Diffusion engine.

This tool does **not** bundle ComfyUI — it's a separate app with its own Python
environment, GPU-specific PyTorch build, and model files. The bridge:

1. Connects to an already-running ComfyUI instance (default `http://127.0.0.1:8188`), or
2. Launches one from a checkout it finds (`COMFYUI_DIR`, or `~/ComfyUI`), or
3. Prints setup instructions and starts anyway, so the model can relay them to the user.

## Async generation & WebSocket push

Every `generate_*` action (and `img2img`) is **asynchronous**. Calling one returns
`{"job_id", "status": "queued", "position"}` immediately; a single background
worker runs jobs one-at-a-time (ComfyUI would otherwise silently queue them).
When a job finishes, the bridge pushes a `comfyui.job_completed` event over a
WebSocket on the same port (`{job_id, status, result}`), which SONG routes back
to the model as a tool result — **not** into chat. `get_job_status(job_id)` and
`list_jobs()` let the model poll status without relying on the push.

This requires the `websockets` pip dependency (auto-installed from
`requirements.txt`).

## Setup

```bash
git clone https://github.com/comfyanonymous/ComfyUI.git ~/ComfyUI
cd ~/ComfyUI && python3 -m venv venv
source venv/bin/activate && pip install -r requirements.txt
# install a torch build matching your GPU — see the ComfyUI README
```

Place at least one checkpoint in `~/ComfyUI/models/checkpoints/`.

## Files

- `app.py` — launcher: finds/starts/connects to ComfyUI, then starts the JSON-RPC server. Also copies the canvas bridge node into ComfyUI on launch if missing.
- `comfyui_client.py` — stdlib-only HTTP client over ComfyUI's REST API.
- `workflow_templates.py` — builds txt2img/img2img API-format node graphs.
- `comfyui_methods.py` — the unified `execute(action, params)` action table.
- `comfyui_http_server.py` — the JSON-RPC 2.0 HTTP + WebSocket server SONG talks to.
- `install_hook.py` — install/update hook: copies `song_canvas_bridge/` into `<ComfyUI>/custom_nodes/`.
- `song_canvas_bridge/` — bundled ComfyUI custom node (`__init__.py` routes + `web/song_canvas.js` frontend extension) enabling the canvas actions (`canvas_ping`, `show_workflow`, `show_template`, `list_workflows`, `save_workflow`).
- `bridge_context.json` — the tool manifest: `systemPrompt` (model instructions), `methods`, `install_notes`, and `installHook`.
- `tooldocs/comfyui_reference.md` — full action reference, auto-loaded into CodeView.
- `tooldocs/comfyui_install.md` — install guide + Hugging Face model catalog, auto-loaded into CodeView. This is what the model reads to walk the user through a painless install.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `COMFYUI_DIR` | auto-detect (`~/ComfyUI`) | Path to a ComfyUI checkout |
| `COMFYUI_HOST` | `127.0.0.1` | Host ComfyUI listens on |
| `COMFYUI_PORT` | `8188` | Port ComfyUI listens on |
| `Cohira_BRIDGE_PORT` | SONG-assigned | Port this JSON-RPC bridge listens on |

## Model selection (classic vs. Qwen/Flux)

`generate_image` and `img2img` require a **classic** SD1.5/SDXL checkpoint — one
that bundles a CLIP text encoder. Image-only / video / GGUF models (SAM3, Wan,
Flux, Qwen, SD3) have no CLIP, so the standard
Checkpoint/CLIP/KSampler graph fails with `clip input is invalid: None`. The
bridge filters those out and returns an error with a `hint` pointing at the
right action (`generate_qwen_image`, `generate_mesh_from_image`, etc.) instead
of blindly using `checkpoints[0]`. The model is instructed to discover installed
models first (`list_checkpoints` / `list_diffusion_models` /
`list_text_encoders`) and, on a failed job, to read `result.error` + `result.hint`
and retry rather than just reporting the failure.
