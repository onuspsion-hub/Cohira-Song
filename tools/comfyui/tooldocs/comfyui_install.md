# ComfyUI Installation & Model Catalog

This is the model's playbook for getting ComfyUI running and finding/downloading
the models each action needs. Read this when `check_server()` reports ComfyUI is
not running, or when an action returns a "model not found" error.

## Contents

1. [Installing ComfyUI](#installing-comfyui)
2. [The ComfyUI-GGUF custom node](#the-comfyui-gguf-custom-node)
3. [The bundled canvas node (`song_canvas_bridge`)](#the-bundled-canvas-node-song_canvas_bridge)
4. [Model catalog (what each action needs)](#model-catalog)
5. [Downloading models with `hf`](#downloading-models-with-hf)
6. [Guiding the user through install](#guiding-the-user-through-install)
7. [Verifying everything is ready](#verifying-everything-is-ready)

---

## Installing ComfyUI

ComfyUI is a separate, self-hosted app. The bridge does **not** bundle it — the
user installs it once, then the bridge auto-detects and launches it.

**Recommended install (Linux, NVIDIA GPU):**

```bash
git clone https://github.com/Comfy-Org/ComfyUI.git ~/ComfyUI
cd ~/ComfyUI
python3 -m venv venv
source venv/bin/activate
pip install --upgrade pip
# Install a CUDA-enabled PyTorch matching the GPU. For RTX 40-series (Ada):
pip install torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu128
pip install -r requirements.txt
```

**Start it:**

```bash
cd ~/ComfyUI
./venv/bin/python main.py --port 8188 --listen 127.0.0.1
```

The bridge auto-detects a running instance on `http://127.0.0.1:8188`, or a
checkout at `~/ComfyUI` (override with the `COMFYUI_DIR` env var), and launches
it if needed. If ComfyUI runs on a remote GPU box, set `COMFYUI_HOST` /
`COMFYUI_PORT` instead — no local checkout required.

**Notes:**
- ComfyUI needs a CUDA-enabled PyTorch. The exact `cuXXX` index depends on the
  GPU generation — check https://pytorch.org/get-started/locally/ if unsure.
- On 20-series+ GPUs ComfyUI may warn it wants `cu130`+ for optimized kernels;
  it still runs on `cu128`, just without those optimizations.
- macOS (Apple Silicon) and AMD GPUs have different torch installs — see the
  ComfyUI README.

---

## The ComfyUI-GGUF custom node

Qwen-Image-2.1 (and other GGUF-quantized models) require the **ComfyUI-GGUF**
custom node. Install it once:

```bash
cd ~/ComfyUI/custom_nodes
git clone https://github.com/leejet/ComfyUI-GGUF.git
cd ComfyUI-GGUF
~/ComfyUI/venv/bin/pip install "gguf>=0.13.0" protobuf
```

Use the **leejet** fork (not the older `city96` fork) — it has native
Qwen-Image-2.1 support. Restart ComfyUI after installing.

---

## The bundled canvas node (`song_canvas_bridge`)

The canvas actions (`canvas_ping`, `show_workflow`, `show_template`,
`list_workflows`, `save_workflow`) rely on a custom node bundled with this
tool. The install hook copies it into `<ComfyUI>/custom_nodes/song_canvas_bridge/`
at tool-install time; if ComfyUI is set up later, the tool's launcher copies it
on the next start. Either way, **restart ComfyUI** once so it loads the node,
then check with `canvas_ping()` (`last_state.hello == "song_canvas_ready"` and
`listeners > 0` with a ComfyUI browser tab open).

If the copy was skipped — e.g. ComfyUI was cloned to a non-default location — set
`COMFYUI_DIR` to the checkout and restart the tool, or copy the tool's
`song_canvas_bridge/` folder into `<ComfyUI>/custom_nodes/` by hand.

---

## Model catalog

Each action needs specific model files in specific folders. All are downloaded
from Hugging Face. The `hf` CLI (bundled with `huggingface_hub`, installed as a
ComfyUI dependency) does the download.

### Qwen-Image-2.1 (GGUF) — `generate_qwen_image`, `generate_qwen_image_edit`

Repo: **`abenzerps/Qwen-Image-2.1-Uncensored-GGUF`**
(https://huggingface.co/abenzerps/Qwen-Image-2.1-Uncensored-GGUF)

| File | Size | Target folder |
|---|---|---|
| `qwen-image-2.1-UC-Q4_K_M.gguf` | 4.6 GB | `models/diffusion_models/` |
| `text_encoders/qwen3vl_8b_int8_convrot.safetensors` | 9.35 GB | `models/text_encoders/` |
| `vae/qwen_image_2.1_vae_bf16.safetensors` | 676 MB | `models/vae/` |

Requires the ComfyUI-GGUF custom node (above). Q4_K_M is the recommended
size/quality balance; Q8_0 is higher quality but larger.

### SAM 3D Body — `generate_mesh_from_video`

Repo: **`Comfy-Org/sam-3d-body`** (https://huggingface.co/Comfy-Org/sam-3d-body)

| File | Size | Target folder | Required? |
|---|---|---|---|
| `detection/sam_3d_body_dinov3_bf16.safetensors` | 2.64 GB | `models/detection/` | **yes** |
| `checkpoints/sam3.1_multiplex_fp16.safetensors` (from `Comfy-Org/sam3.1`) | 1.63 GB | `models/checkpoints/` | optional (multi-person) |
| `geometry_estimation/moge_2_vitl_normal_fp16.safetensors` (from `Comfy-Org/MoGe`) | 631 MB | `models/geometry_estimation/` | optional (FoV) |
| `diffusion_models/rt_detr_v4-x-hgnet_fp32.safetensors` (from `Comfy-Org/SDPose`) | 236 MB | `models/diffusion_models/` | optional (bboxes) |

Only the detection model is required for single-person video→mesh.

### Trellis2 — `generate_mesh_from_image`

Trellis2 is the image-to-3D model (a separate texture VAE produces full PBR
color). This is the one command for image→3D mesh — it always produces a
textured mesh. It needs five model files across four folders:

| File | Size | Target folder |
|---|---|---|
| `diffusion_models/trellis_2_int8_convrot.safetensors` | ~5 GB | `models/diffusion_models/` |
| `vae/trellis_2_shape_vae_bf16.safetensors` | ~1 GB | `models/vae/` |
| `vae/trellis_2_texture_vae_bf16.safetensors` | ~1 GB | `models/vae/` |
| `clip_vision/dino_v3_L_naf_fp32.safetensors` | ~1 GB | `models/clip_vision/` |
| `background_removal/birefnet.safetensors` | ~900 MB | `models/background_removal/` |

Repos (all under **`Comfy-Org`** on Hugging Face):

```bash
cd ~/ComfyUI
# Diffusion model (TRELLIS.2)
./venv/bin/hf download Comfy-Org/TRELLIS.2 diffusion_models/trellis_2_int8_convrot.safetensors --local-dir models/diffusion_models
# Shape + texture VAEs (Pixal3D repo)
./venv/bin/hf download Comfy-Org/Pixal3D vae/trellis_2_shape_vae_bf16.safetensors --local-dir models/vae
./venv/bin/hf download Comfy-Org/Pixal3D vae/trellis_2_texture_vae_bf16.safetensors --local-dir models/vae
# DINOv3 clip vision (Pixal3D repo)
./venv/bin/hf download Comfy-Org/Pixal3D clip_vision/dino_v3_L_naf_fp32.safetensors --local-dir models/clip_vision
# Background removal (BiRefNet repo)
./venv/bin/hf download Comfy-Org/BiRefNet background_removal/birefnet.safetensors --local-dir models/background_removal
```

> **Note:** `hf download` preserves the repo subfolder, so the files land in
> `models/diffusion_models/diffusion_models/...` etc. Move them up one level (or
> use `--local-dir models` and let ComfyUI's folder scan find them). The exact
> final paths must be:
> - `models/diffusion_models/trellis_2_int8_convrot.safetensors`
> - `models/vae/trellis_2_shape_vae_bf16.safetensors`
> - `models/vae/trellis_2_texture_vae_bf16.safetensors`
> - `models/clip_vision/dino_v3_L_naf_fp32.safetensors`
> - `models/background_removal/birefnet.safetensors`

### Wan 2.2 5B — `generate_video`

Repo: **`Comfy-Org/Wan_2.2_ComfyUI_Repackaged`**
(https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged)

| File | Size | Target folder |
|---|---|---|
| `split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors` | 9.31 GB | `models/diffusion_models/` |
| `split_files/vae/wan2.2_vae.safetensors` | 1.31 GB | `models/vae/` |
| `split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors` (from `Comfy-Org/Wan_2.1_ComfyUI_repackaged`) | 6.27 GB | `models/text_encoders/` |

Text+Image-to-Video. The 5B model is the smaller/faster Wan 2.2 variant; the
14B models (t2v/i2v) are in the same repo but much larger.

### Wan 2.2 S2V 14B — `generate_talking_video`

Repo: **`Comfy-Org/Wan_2.2_ComfyUI_Repackaged`**
(https://huggingface.co/Comfy-Org/Wan_2.2_ComfyUI_Repackaged)

| File | Size | Target folder |
|---|---|---|
| `split_files/diffusion_models/wan2.2_s2v_14B_fp8_scaled.safetensors` | 15.27 GB | `models/diffusion_models/` |
| `split_files/vae/wan_2.1_vae.safetensors` | 242 MB | `models/vae/` |
| `split_files/audio_encoders/wav2vec2_large_english_fp16.safetensors` | 602 MB | `models/audio_encoders/` |
| `split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors` (from `Comfy-Org/Wan_2.1_ComfyUI_repackaged`) | 6.27 GB | `models/text_encoders/` (shared with Wan 2.2 5B) |

Speech/audio-driven video (talking-head). This is the **14B fp8-scaled**
variant — the smaller of the two S2V options (a 30.35 GB bf16 variant also
exists in the same repo for less degradation, at roughly double the VRAM/disk
cost). Tight on consumer hardware: budget for ~16 GB VRAM when generating, and
expect longer load times than the 5B text/image model.

### Classic SD checkpoints — `generate_image`, `img2img`

`generate_image` (text-to-image) and `img2img` (image-to-image) use the classic
**CheckpointLoaderSimple** graph, which needs a **classic SD1.5 or SDXL
checkpoint** — one that bundles its own CLIP text encoder. Image-only / video /
GGUF models (SAM3, Wan, Flux, Qwen, SD3) do **not** work here; they
have no CLIP encoder and fail with `clip input is invalid: None`. Use
`generate_qwen_image` for Qwen/Flux, and `generate_mesh_from_*` for
Trellis2/SAM3 instead.

**Recommended: SD 1.5** (small, fast, works on modest GPUs). Download the
pruned-emaonly safetensors (4.27 GB):

```bash
cd ~/ComfyUI
./venv/bin/hf download stable-diffusion-v1-5/stable-diffusion-v1-5 v1-5-pruned-emaonly.safetensors --local-dir models/checkpoints
```

This lands at `models/checkpoints/v1-5-pruned-emaonly.safetensors` (the file is
at the repo root, so no `mv` is needed).

**Alternative: SDXL** (higher quality, larger — 6.94 GB, needs more VRAM):

```bash
cd ~/ComfyUI
./venv/bin/hf download stabilityai/stable-diffusion-xl-base-1.0 sd_xl_base_1.0.safetensors --local-dir models/checkpoints
```

> **Note:** the original `runwayml/stable-diffusion-v1-5` repo is gated (401).
> Use the ungated mirror `stable-diffusion-v1-5/stable-diffusion-v1-5` above.

**Auto-pick vs. explicit:** if exactly **one** classic checkpoint is installed,
`generate_image` / `img2img` auto-pick it. If you install **more than one**
(e.g. both SD1.5 and SDXL), you must pass `checkpoint="<filename>"` explicitly —
otherwise the action returns an error listing the available choices. Community
models from https://civitai.com also work; just drop the `.safetensors` into
`models/checkpoints/`.

---

## Downloading models with `hf`

The `hf` CLI downloads a single file from a Hugging Face repo into a local
folder. General form:

```bash
cd ~/ComfyUI
./venv/bin/hf download <repo> <path/in/repo> --local-dir models/<folder>
```

**Important:** `hf download` preserves the repo's subfolder structure, so a file
at `text_encoders/foo.safetensors` lands at
`models/text_encoders/text_encoders/foo.safetensors`. Move it up one level so it
sits directly in the target folder:

```bash
mv models/text_encoders/text_encoders/foo.safetensors models/text_encoders/
rmdir models/text_encoders/text_encoders
```

**Concrete commands for the catalog above:**

```bash
cd ~/ComfyUI

# Qwen-Image-2.1 (GGUF)
./venv/bin/hf download abenzerps/Qwen-Image-2.1-Uncensored-GGUF qwen-image-2.1-UC-Q4_K_M.gguf --local-dir models/diffusion_models
./venv/bin/hf download abenzerps/Qwen-Image-2.1-Uncensored-GGUF text_encoders/qwen3vl_8b_int8_convrot.safetensors --local-dir models/text_encoders
./venv/bin/hf download abenzerps/Qwen-Image-2.1-Uncensored-GGUF vae/qwen_image_2.1_vae_bf16.safetensors --local-dir models/vae
mv models/text_encoders/text_encoders/qwen3vl_8b_int8_convrot.safetensors models/text_encoders/ && rmdir models/text_encoders/text_encoders
mv models/vae/vae/qwen_image_2.1_vae_bf16.safetensors models/vae/ && rmdir models/vae/vae

# SAM 3D Body (detection model — required)
./venv/bin/hf download Comfy-Org/sam-3d-body detection/sam_3d_body_dinov3_bf16.safetensors --local-dir models/detection
mv models/detection/detection/sam_3d_body_dinov3_bf16.safetensors models/detection/ && rmdir models/detection/detection

# Classic SD 1.5 (for generate_image / img2img)
./venv/bin/hf download stable-diffusion-v1-5/stable-diffusion-v1-5 v1-5-pruned-emaonly.safetensors --local-dir models/checkpoints

# Wan 2.2 5B (video)
./venv/bin/hf download Comfy-Org/Wan_2.2_ComfyUI_Repackaged split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors --local-dir models/diffusion_models
./venv/bin/hf download Comfy-Org/Wan_2.2_ComfyUI_Repackaged split_files/vae/wan2.2_vae.safetensors --local-dir models/vae
./venv/bin/hf download Comfy-Org/Wan_2.1_ComfyUI_repackaged split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors --local-dir models/text_encoders
mv models/diffusion_models/split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors models/diffusion_models/ && rm -rf models/diffusion_models/split_files
mv models/vae/split_files/vae/wan2.2_vae.safetensors models/vae/ && rm -rf models/vae/split_files
mv models/text_encoders/split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors models/text_encoders/ && rm -rf models/text_encoders/split_files

# Wan 2.2 S2V 14B (audio-driven talking-head video)
./venv/bin/hf download Comfy-Org/Wan_2.2_ComfyUI_Repackaged split_files/diffusion_models/wan2.2_s2v_14B_fp8_scaled.safetensors --local-dir models/diffusion_models
./venv/bin/hf download Comfy-Org/Wan_2.2_ComfyUI_Repackaged split_files/vae/wan_2.1_vae.safetensors --local-dir models/vae
./venv/bin/hf download Comfy-Org/Wan_2.2_ComfyUI_Repackaged split_files/audio_encoders/wav2vec2_large_english_fp16.safetensors --local-dir models/audio_encoders
mv models/diffusion_models/split_files/diffusion_models/wan2.2_s2v_14B_fp8_scaled.safetensors models/diffusion_models/ && rm -rf models/diffusion_models/split_files
mv models/vae/split_files/vae/wan_2.1_vae.safetensors models/vae/ && rm -rf models/vae/split_files
mv models/audio_encoders/split_files/audio_encoders/wav2vec2_large_english_fp16.safetensors models/audio_encoders/ && rm -rf models/audio_encoders/split_files
# (umt5_xxl_fp8_e4m3fn_scaled.safetensors text encoder is shared with Wan 2.2 5B above)
```

After downloading, **restart ComfyUI** so it re-scans the model folders.

---

## Guiding the user through install

When `check_server()` reports ComfyUI is not running, or an action returns a
"model not found" error, walk the user through it step by step — don't dump
everything at once. The happy path:

1. **Check what's missing.** Call `check_server()` first. If ComfyUI isn't
   running, the user needs to install/start it (see "Installing ComfyUI").
2. **Install ComfyUI** (one-time) if there's no checkout. Give the user the
   clone + venv + torch + requirements commands above, one block at a time.
3. **Install the GGUF node** if they want Qwen-Image (one-time).
4. **Download the model(s)** for the action they asked for, using the exact
   `hf download` commands from the catalog. Tell them the total size up front so
   they're not surprised by a multi-GB download.
5. **Restart ComfyUI**, then re-run `check_server()` and the relevant
   `list_*` action to confirm the model is now discoverable. If the user wants
   to see/push graphs on the canvas, also run `canvas_ping()` to confirm the
   bundled `song_canvas_bridge` node loaded (re-run this tool's launcher first
   if it was installed before ComfyUI existed).
6. **Run the generation.**

Keep it conversational: give one step, wait for the user to confirm it worked,
then give the next. Offer to run the verification (`check_server`,
`list_diffusion_models`, etc.) yourself after each step.

---

## Verifying everything is ready

After install, confirm with these actions (all return plain dicts):

- `check_server()` → `{running: true, comfyui_version, devices}` — ComfyUI is up.
- `list_diffusion_models()` → `{gguf: [...], safetensors: [...]}` — Qwen/Flux models.
- `list_text_encoders()` → `[...]` — Qwen text encoder present.
- `list_vaes()` → `[...]` — Qwen VAE present.
- `list_checkpoints()` → `[...]` — classic SD checkpoints.
- `list_models(folder="detection")` → `[...]` — SAM 3D Body detection model.
- `canvas_ping()` → `{ok: true, bridge: "song_canvas_bridge", listeners, last_state}`
  — canvas bridge node loaded (needs a ComfyUI browser tab for `listeners > 0`).

If a model is missing, the corresponding `generate_*` action returns an error
with an `available` list (or a "no models found" hint) — use that to tell the
user exactly which file to download.
