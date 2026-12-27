"""
comfyui_methods.py — the unified action table for the ComfyUI bridge.

Follows the SONG RPC tool convention: one `execute(action, params)` entry
point plus `list_actions()`, instead of exposing dozens of individual
JSON-RPC methods. See tooldocs/comfyui_reference.md for the full write-up.
"""

import base64
import os
import queue
import threading
import time
import uuid

from comfyui_client import ComfyUIClient, ComfyUIError
from workflow_templates import (
    build_img2img_workflow,
    build_qwen_image_edit_workflow,
    build_qwen_image_workflow,
    build_sam3d_body_workflow,
    build_trellis2_textured_workflow,
    build_txt2img_workflow,
    build_wan22_5b_workflow,
    build_wan22_s2v_workflow,
)

OUTPUT_DIR = os.path.expanduser("~/.song_comfyui/output")

_client = ComfyUIClient(
    host=os.environ.get("COMFYUI_HOST", "127.0.0.1"),
    port=int(os.environ.get("COMFYUI_PORT", "8188")),
)


# ── async job queue ──────────────────────────────────────────────────────
# Generation actions are fire-and-forget: they enqueue a job and return a
# job_id immediately. A single background worker runs jobs one-at-a-time so
# two models never run concurrently (ComfyUI would otherwise silently queue
# them). Completion is reported via a callback (wired to the WebSocket server
# in comfyui_http_server.py) and via get_job_status().

_job_queue = queue.Queue()
_jobs = {}                       # job_id -> {"status", "action", "result", "error"}
_jobs_lock = threading.Lock()
_completion_callbacks = []       # list of callables(job_id, status, result)
_abort_current = threading.Event()  # set by reset_jobs to stop a blocked worker


def _register_completion_callback(cb):
    """Register a callback invoked on every job completion/failure. Used by the
    WebSocket server to push comfyui.job_completed events."""
    _completion_callbacks.append(cb)


def _notify_completion(job_id, status, result):
    for cb in list(_completion_callbacks):
        try:
            cb(job_id, status, result)
        except Exception:
            pass


def _run_job(job_id, workflow, result_kind, as_base64, timeout):
    """Execute one job: submit the workflow, poll /history until done, save
    outputs. Returns the result dict (or an error dict)."""
    try:
        submitted = _client.post_prompt(workflow)
    except ComfyUIError as e:
        return _err(str(e))

    prompt_id = submitted.get("prompt_id")
    if not prompt_id:
        return _err("ComfyUI rejected the workflow.", node_errors=submitted.get("node_errors"))

    try:
        entry = _client.wait_for_prompt(
            prompt_id, timeout=timeout, should_abort=_abort_current.is_set
        )
    except ComfyUIError as e:
        return _err(str(e), prompt_id=prompt_id)

    status = entry.get("status", {})
    if status.get("status_str") == "error":
        return _err(
            _extract_execution_error(status) or "ComfyUI reported an execution error.",
            prompt_id=prompt_id,
            status=status,
        )

    if result_kind == "meshes":
        meshes = _save_3d_outputs(entry)
        _unload_models()
        return {"prompt_id": prompt_id, "meshes": meshes}
    if result_kind == "videos":
        videos = _save_outputs(entry)
        _unload_models()
        return {"prompt_id": prompt_id, "videos": videos}
    # default: images
    images = _save_outputs(entry, as_base64=as_base64)
    _unload_models()
    return {"prompt_id": prompt_id, "images": images}


def _worker():
    """Single background worker: pops jobs off the queue and runs them serially."""
    while True:
        item = _job_queue.get()
        if item is None:
            break
        job_id, workflow, result_kind, as_base64, timeout = item
        with _jobs_lock:
            if _jobs.get(job_id, {}).get("status") == "cancelled":
                _job_queue.task_done()
                continue
            _jobs[job_id]["status"] = "running"
        _abort_current.clear()
        result = _run_job(job_id, workflow, result_kind, as_base64, timeout)
        is_err = isinstance(result, dict) and "error" in result
        final_status = "failed" if is_err else "completed"
        with _jobs_lock:
            _jobs[job_id]["status"] = final_status
            _jobs[job_id]["result"] = result
        _notify_completion(job_id, final_status, result)
        _job_queue.task_done()


_worker_thread = threading.Thread(target=_worker, daemon=True)
_worker_thread.start()


def _enqueue_job(action, workflow, result_kind, as_base64=False, timeout=300):
    """Enqueue a job and return {job_id, status, position} immediately."""
    job_id = str(uuid.uuid4())
    with _jobs_lock:
        position = _job_queue.qsize()
        _jobs[job_id] = {"status": "queued", "action": action, "result": None}
    _job_queue.put((job_id, workflow, result_kind, as_base64, timeout))
    return {"job_id": job_id, "status": "queued", "position": position}


def _err(message, **extra):
    return {"error": message, **extra}


def _extract_execution_error(status):
    """Pull the most useful error message out of a ComfyUI /history status
    entry. ComfyUI nests the real cause (e.g. "clip input is invalid: None")
    inside `messages` → `execution_error` → `exception_message`. Returns None if
    nothing useful is found."""
    try:
        for msg in status.get("messages", []):
            if msg and msg[0] == "execution_error":
                data = msg[1] or {}
                exc = data.get("exception_message")
                if exc:
                    node_type = data.get("node_type")
                    node_id = data.get("node_id")
                    prefix = f"[node {node_id} {node_type}] " if node_type else ""
                    return f"{prefix}{exc.strip()}"
    except (TypeError, IndexError, AttributeError):
        pass
    return None


def _ensure_output_dir():
    os.makedirs(OUTPUT_DIR, exist_ok=True)


def _unload_models():
    """Best-effort unload of models / free VRAM after a generation completes.

    Never raises and never affects the caller's result — if ComfyUI is busy or
    the free call fails, we silently skip it. This keeps VRAM from being held
    between generations.
    """
    try:
        _client.free(unload_models=True, free_memory=True)
    except ComfyUIError:
        pass


def _save_outputs(history_entry, as_base64=False):
    """Extract SaveImage/PreviewImage outputs from a /history entry and save them
    to disk (or return base64 data URIs if `as_base64` is set). Returns a list of
    {"filename", "subfolder", "type", "path"} or {... "base64"} dicts.
    """
    images = []
    outputs = history_entry.get("outputs", {}) if isinstance(history_entry, dict) else {}
    for node_output in outputs.values():
        for img in node_output.get("images", []):
            filename = img.get("filename")
            subfolder = img.get("subfolder", "")
            image_type = img.get("type", "output")
            if not filename:
                continue
            data = _client.view_image_bytes(filename, subfolder, image_type)
            if as_base64:
                images.append({
                    "filename": filename,
                    "subfolder": subfolder,
                    "type": image_type,
                    "base64": base64.b64encode(data).decode("ascii"),
                })
            else:
                _ensure_output_dir()
                dest = os.path.join(OUTPUT_DIR, filename)
                with open(dest, "wb") as f:
                    f.write(data)
                images.append({
                    "filename": filename,
                    "subfolder": subfolder,
                    "type": image_type,
                    "path": dest,
                })
    return images


def _save_3d_outputs(history_entry):
    """Extract Save3DAdvanced outputs (a "3d" list of {filename, subfolder, type})
    from a /history entry and download each file to disk. Returns a list of
    {"filename", "subfolder", "type", "path"} dicts.
    """
    files = []
    outputs = history_entry.get("outputs", {}) if isinstance(history_entry, dict) else {}
    for node_output in outputs.values():
        for item in node_output.get("3d", []):
            filename = item.get("filename")
            subfolder = item.get("subfolder", "")
            file_type = item.get("type", "output")
            if not filename:
                continue
            data = _client.view_image_bytes(filename, subfolder, file_type)
            _ensure_output_dir()
            dest = os.path.join(OUTPUT_DIR, filename)
            with open(dest, "wb") as f:
                f.write(data)
            files.append({
                "filename": filename,
                "subfolder": subfolder,
                "type": file_type,
                "path": dest,
            })
    return files


# ── connection / diagnostics ─────────────────────────────────────────────

def check_server():
    """Verify ComfyUI is reachable and return basic system info. Call this first."""
    try:
        stats = _client.system_stats()
        return {
            "running": True,
            "host": _client.host,
            "port": _client.port,
            "comfyui_version": stats.get("system", {}).get("comfyui_version"),
            "devices": stats.get("devices", []),
        }
    except ComfyUIError as e:
        return _err(
            str(e),
            hint=(
                f"ComfyUI is not reachable at http://{_client.host}:{_client.port}. "
                "Start it (python main.py in your ComfyUI checkout), or call "
                "set_server(host, port) to point at a different instance."
            ),
        )


def set_server(host=None, port=None):
    """Point this bridge at a different ComfyUI instance. Returns the new target."""
    if host:
        _client.host = host
    if port:
        _client.port = int(port)
    return {"host": _client.host, "port": _client.port}


def get_system_stats():
    return _client.system_stats()


# ── model / node discovery ───────────────────────────────────────────────

def _enum_from_node(node_class, field):
    """Read an enum list from a node's required input. Returns [] on any failure.

    ComfyUI serializes enum inputs in two shapes:
      - [["a", "b"]]                       (list directly at index 0)
      - ["COMBO", {"options": ["a", "b"]}]  (options nested in a dict)
    """
    try:
        info = _client.object_info(node_class)
        spec = info[node_class]["input"]["required"][field]
        if isinstance(spec, list) and spec and isinstance(spec[0], list):
            return spec[0]
        if isinstance(spec, list) and len(spec) > 1 and isinstance(spec[1], dict):
            return spec[1].get("options", [])
        return []
    except (KeyError, IndexError, TypeError):
        return []


def list_checkpoints():
    """List available checkpoint (model) filenames (classic CheckpointLoaderSimple)."""
    return _enum_from_node("CheckpointLoaderSimple", "ckpt_name")


# Filename substrings that mark a checkpoint as NOT a classic SD1.5/SDXL
# text-to-image checkpoint (they have no CLIP text encoder, so the standard
# Checkpoint/CLIP/KSampler graph fails with "clip input is invalid: None").
_NON_CLASSIC_CHECKPOINT_MARKERS = (
    "sam3",
    "sam_3",
    "wan",
    "flux",
    "qwen",
    "sd3",
    "sd3.5",
    "sdxl_lightning",
)


def _pick_classic_checkpoint(checkpoint):
    """Resolve a CLASSIC text-to-image checkpoint for generate_image/img2img.

    Classic checkpoints bundle a CLIP text encoder; image-only / video / GGUF
    models (SAM3, Wan, Flux, Qwen, SD3) do not, so blindly using
    `checkpoints[0]` produces "clip input is invalid: None". This filters those
    out and, when none remain, returns an error pointing at the right action.
    """
    checkpoints = list_checkpoints()
    if not checkpoints or isinstance(checkpoints, dict):
        return None, _err(
            "No checkpoints found.",
            hint="Place a classic SD1.5/SDXL checkpoint in ComfyUI's models/checkpoints folder.",
        )

    def _is_classic(name):
        low = name.lower()
        return not any(m in low for m in _NON_CLASSIC_CHECKPOINT_MARKERS)

    classic = [c for c in checkpoints if _is_classic(c)]

    if checkpoint:
        if checkpoint in classic:
            return checkpoint, None
        if checkpoint in checkpoints:
            return None, _err(
                f"Checkpoint '{checkpoint}' is not a classic text-to-image model "
                "(it has no CLIP text encoder).",
                hint=(
                    "Use generate_qwen_image for Qwen/Flux-style models, or "
                    "generate_mesh_from_image / generate_mesh_from_video for "
                    "Trellis2 / SAM3. Classic checkpoints available: "
                    f"{classic or 'none'}"
                ),
                available=classic,
            )
        return None, _err(
            f"Requested checkpoint '{checkpoint}' is not available.",
            hint=f"Available classic checkpoints: {classic or 'none'}",
            available=classic,
        )

    if len(classic) == 1:
        return classic[0], None
    if not classic:
        return None, _err(
            "No classic text-to-image checkpoint is installed — the available "
            "checkpoints are image-only/video models without a CLIP text encoder.",
            hint=(
                "Use generate_qwen_image for Qwen/Flux-style text-to-image, or "
                "generate_mesh_from_image / generate_mesh_from_video for "
                "Trellis2 / SAM3. To use generate_image, install a classic "
                "SD1.5/SDXL checkpoint."
            ),
            available=checkpoints,
        )
    return None, _err(
        "Multiple classic checkpoints available — specify one explicitly.",
        hint=f"Pass checkpoint with one of: {classic}",
        available=classic,
    )


def list_diffusion_models():
    """List available diffusion models — both GGUF (via UnetLoaderGGUF) and
    safetensors (via UNETLoader). This is what Qwen-Image / Flux / SD3-style
    models use, as opposed to classic checkpoints."""
    gguf = _enum_from_node("UnetLoaderGGUF", "unet_name")
    safetensors = _enum_from_node("UNETLoader", "unet_name")
    return {"gguf": gguf, "safetensors": safetensors}


def list_text_encoders():
    """List available text encoder (CLIP) files."""
    return _enum_from_node("CLIPLoader", "clip_name")


def list_loras():
    return _enum_from_node("LoraLoader", "lora_name")


def list_vaes():
    # "pixel_space" is a built-in ComfyUI sentinel (no VAE), not a real file.
    return [v for v in _enum_from_node("VAELoader", "vae_name") if v != "pixel_space"]


def list_audio_encoders():
    """List available audio encoder files (for Wan 2.2 S2V audio→video)."""
    return _enum_from_node("AudioEncoderLoader", "audio_encoder_name")


def list_samplers_and_schedulers():
    """Return the valid `sampler_name` / `scheduler` enum values for KSampler."""
    info = _client.object_info("KSampler")
    try:
        required = info["KSampler"]["input"]["required"]
        return {
            "samplers": required["sampler_name"][0],
            "schedulers": required["scheduler"][0],
        }
    except (KeyError, IndexError, TypeError):
        return _err("Could not read sampler/scheduler lists from ComfyUI's object_info.")


def get_object_info(node_class=None):
    """Raw node metadata (inputs/outputs/types) for one node class, or all classes
    if `node_class` is omitted. Use this to inspect a node before referencing it
    in a custom `submit_workflow` graph — result can be large for the full list.
    """
    return _client.object_info(node_class)


def list_models(folder=None):
    """List model folder names, or files within one folder (e.g. 'checkpoints',
    'loras', 'vae', 'controlnet', 'upscale_models')."""
    return _client.models(folder)


# ── generation (high-level) ──────────────────────────────────────────────

def generate_image(
    prompt,
    negative_prompt="",
    checkpoint=None,
    width=512,
    height=512,
    steps=20,
    cfg=7.0,
    sampler_name="euler",
    scheduler="normal",
    seed=None,
    batch_size=1,
    timeout=300,
    as_base64=False,
):
    """Text-to-image. Builds the standard Checkpoint/CLIP/KSampler/VAE/Save graph,
    submits it, waits for completion, and returns the resulting image(s).

    `checkpoint` must be a CLASSIC SD1.5/SDXL checkpoint (one that bundles a
    CLIP text encoder) from list_checkpoints(). If omitted, the single classic
    checkpoint is auto-picked; image-only/video models (SAM3, Wan,
    Qwen, Flux, SD3) are excluded and produce an error pointing at the right
    action. Returns {"prompt_id", "images": [...]} where each image has a
    "path" (default) or "base64" (if as_base64=True).
    """
    checkpoint, err = _pick_classic_checkpoint(checkpoint)
    if err:
        return err

    workflow = build_txt2img_workflow(
        prompt=prompt,
        negative_prompt=negative_prompt,
        checkpoint=checkpoint,
        width=width,
        height=height,
        steps=steps,
        cfg=cfg,
        sampler_name=sampler_name,
        scheduler=scheduler,
        seed=seed,
        batch_size=batch_size,
    )
    return _submit_async(workflow, "generate_image", timeout=timeout, as_base64=as_base64)


def img2img(
    image_path,
    prompt,
    negative_prompt="",
    checkpoint=None,
    steps=20,
    cfg=7.0,
    sampler_name="euler",
    scheduler="normal",
    seed=None,
    denoise=0.75,
    timeout=300,
    as_base64=False,
):
    """Image-to-image. Uploads `image_path` (a local file) then runs it through
    KSampler at the given `denoise` (1.0 = ignore source image, ~0.5-0.8 = keep
    strong resemblance to it). Returns the same shape as generate_image().
    """
    checkpoint, err = _pick_classic_checkpoint(checkpoint)
    if err:
        return err

    try:
        uploaded = _client.upload_image(image_path)
    except ComfyUIError as e:
        return _err(str(e))

    workflow = build_img2img_workflow(
        image_name=uploaded.get("name"),
        prompt=prompt,
        negative_prompt=negative_prompt,
        checkpoint=checkpoint,
        steps=steps,
        cfg=cfg,
        sampler_name=sampler_name,
        scheduler=scheduler,
        seed=seed,
        denoise=denoise,
    )
    return _submit_async(workflow, "img2img", timeout=timeout, as_base64=as_base64)


def _resolve_qwen_models(unet_name=None, clip_name=None, vae_name=None):
    """Resolve the three Qwen-Image model files, auto-picking when there is
    exactly one candidate and returning a structured error (with the available
    choices) when a requested file is missing or ambiguous.

    Returns (unet, clip, vae) on success, or a dict error on failure.
    """
    gguf = _enum_from_node("UnetLoaderGGUF", "unet_name")
    clips = _enum_from_node("CLIPLoader", "clip_name")
    # "pixel_space" is a built-in ComfyUI sentinel (no VAE), not a real file.
    vaes = [v for v in _enum_from_node("VAELoader", "vae_name") if v != "pixel_space"]

    def _pick(requested, available, label, param_name, prefer=None):
        # Narrow to the relevant model family when substrings are given, so
        # auto-pick works even when other families' files share the folder.
        if prefer:
            available = [a for a in available if any(p in a.lower() for p in prefer)]
        if requested:
            if requested in available:
                return requested, None
            return None, _err(
                f"Requested {label} '{requested}' is not available.",
                hint=f"Available {label} files: {available}",
                available=available,
            )
        if len(available) == 1:
            return available[0], None
        if not available:
            return None, _err(
                f"No {label} files found.",
                hint=f"Place a {label} file in ComfyUI's models folder, then retry.",
            )
        return None, _err(
            f"Multiple {label} files available — specify one explicitly.",
            hint=f"Pass {param_name} with one of: {available}",
            available=available,
        )

    unet, err = _pick(unet_name, gguf, "diffusion model", "unet_name", prefer=("qwen",))
    if err:
        return err
    clip, err = _pick(clip_name, clips, "text encoder", "clip_name", prefer=("qwen3vl",))
    if err:
        return err
    vae, err = _pick(vae_name, vaes, "VAE", "vae_name", prefer=("qwen_image",))
    if err:
        return err
    return unet, clip, vae


def generate_qwen_image(
    prompt,
    negative_prompt="",
    unet_name=None,
    clip_name=None,
    vae_name=None,
    width=1024,
    height=1024,
    steps=25,
    cfg=1.0,
    sampler_name="euler",
    scheduler="simple",
    seed=None,
    resolution=1024,
    timeout=600,
    as_base64=False,
):
    """Text-to-image using a Qwen-Image-2.1 model (GGUF diffusion model + separate
    text encoder + VAE). This is the right action for Qwen-Image / Flux-style
    models, as opposed to `generate_image` (classic SD checkpoints).

    Model files are auto-picked when there is exactly one candidate; if a
    requested file is missing, or there are multiple candidates, an error with
    the available choices is returned so the caller can pick explicitly.

    Returns {"prompt_id", "images": [...]} where each image has a "path"
    (default) or "base64" (if as_base64=True).
    """
    resolved = _resolve_qwen_models(unet_name, clip_name, vae_name)
    if isinstance(resolved, dict):
        return resolved
    unet, clip, vae = resolved

    workflow = build_qwen_image_workflow(
        prompt=prompt,
        negative_prompt=negative_prompt,
        unet_name=unet,
        clip_name=clip,
        vae_name=vae,
        width=width,
        height=height,
        steps=steps,
        cfg=cfg,
        sampler_name=sampler_name,
        scheduler=scheduler,
        seed=seed,
        resolution=resolution,
    )
    return _submit_async(workflow, "generate_qwen_image", timeout=timeout, as_base64=as_base64)


def generate_qwen_image_edit(
    image_path,
    prompt,
    negative_prompt="",
    unet_name=None,
    clip_name=None,
    vae_name=None,
    steps=25,
    cfg=1.0,
    sampler_name="euler",
    scheduler="simple",
    seed=None,
    resolution=1024,
    timeout=600,
    as_base64=False,
):
    """Edit an image with Qwen-Image-2.1: keep the subject in `image_path` and
    re-scene / transform it per `prompt` (e.g. "turn this person into a wizard
    casting a spell in a glowing pentagram"). This is the image-edit counterpart
    to `generate_qwen_image` (txt2img).

    `image_path` is a local image file — uploaded to ComfyUI's input directory
    automatically. Model files auto-pick when there is exactly one candidate;
    otherwise an error with `available` choices is returned.

    Returns {"prompt_id", "images": [...]} where each image has a "path"
    (default) or "base64" (if as_base64=True).
    """
    resolved = _resolve_qwen_models(unet_name, clip_name, vae_name)
    if isinstance(resolved, dict):
        return resolved
    unet, clip, vae = resolved

    try:
        uploaded = _client.upload_image(image_path, subfolder="", image_type="input")
    except ComfyUIError as e:
        return _err(str(e))
    image_name = uploaded.get("name")
    if not image_name:
        return _err("Image upload did not return a filename.")

    workflow = build_qwen_image_edit_workflow(
        image_name=image_name,
        prompt=prompt,
        negative_prompt=negative_prompt,
        unet_name=unet,
        clip_name=clip,
        vae_name=vae,
        steps=steps,
        cfg=cfg,
        sampler_name=sampler_name,
        scheduler=scheduler,
        seed=seed,
        resolution=resolution,
    )
    return _submit_async(workflow, "generate_qwen_image_edit", timeout=timeout, as_base64=as_base64)


def _submit_async(workflow, action, timeout=300, as_base64=False):
    """Enqueue an image-generation workflow and return {job_id, status, position}
    immediately. The background worker runs it and the result is available via
    get_job_status(job_id) or the comfyui.job_completed push event."""
    return _enqueue_job(action, workflow, "images", as_base64=as_base64, timeout=timeout)


def generate_mesh_from_video(
    video_path,
    model_file=None,
    mesh_style="scail",
    run_hand_refinement=True,
    fov=0,
    batch_size=64,
    smooth_strength=1.0,
    smooth_method="gaussian",
    smooth_window=7,
    fps=24.0,
    camera_translation="off",
    track_index=-1,
    timeout=900,
):
    """Extract an animated 3D human mesh (GLB) from a video using SAM 3D Body.

    `video_path` is a local video file — it is uploaded to ComfyUI's input
    directory automatically. `model_file` is the SAM3D-Body detection model
    (auto-picked if there is exactly one; otherwise an error with `available`
    choices is returned). `mesh_style` is one of "scail" (default), "body_mesh",
    "bones_only", or "openpose".

    Returns {"prompt_id", "meshes": [{"filename", "subfolder", "type", "path"}]}
    where each mesh is a GLB saved under ~/.song_comfyui/output/.
    """
    # Resolve the SAM3D-Body detection model.
    detection = _enum_from_node("SAM3DBody_Loader", "model_file")
    if model_file:
        if model_file not in detection:
            return _err(
                f"Requested SAM3D-Body model '{model_file}' is not available.",
                hint=f"Available detection models: {detection}",
                available=detection,
            )
    else:
        if len(detection) == 1:
            model_file = detection[0]
        elif not detection:
            return _err(
                "No SAM3D-Body detection model found.",
                hint="Place sam_3d_body_dinov3_bf16.safetensors in ComfyUI's models/detection folder.",
            )
        else:
            return _err(
                "Multiple SAM3D-Body models available — specify one explicitly.",
                hint=f"Pass model_file with one of: {detection}",
                available=detection,
            )

    # Upload the video to ComfyUI's input directory.
    try:
        uploaded = _client.upload_image(video_path, subfolder="", image_type="input")
    except ComfyUIError as e:
        return _err(str(e))
    video_name = uploaded.get("name")
    if not video_name:
        return _err("Video upload did not return a filename.")

    workflow = build_sam3d_body_workflow(
        video_file=video_name,
        model_file=model_file,
        mesh_style=mesh_style,
        run_hand_refinement=run_hand_refinement,
        fov=fov,
        batch_size=batch_size,
        smooth_strength=smooth_strength,
        smooth_method=smooth_method,
        smooth_window=smooth_window,
        fps=fps,
        camera_translation=camera_translation,
        track_index=track_index,
    )

    return _enqueue_job("generate_mesh_from_video", workflow, "meshes", timeout=timeout)


def generate_mesh_from_image(
    image_path,
    unet_name=None,
    shape_vae_name=None,
    texture_vae_name=None,
    clip_vision_name=None,
    bg_removal_name=None,
    seed=None,
    timeout=1800,
):
    """Generate a textured 3D mesh (GLB with base_color + metallic + roughness)
    from a single image using Trellis2.

    This is THE action for image→3D mesh. It produces a fully textured mesh
    (color + PBR) ready to import into Blender. There is no separate
    "geometry-only" path — this one command always gives you a textured mesh.

    `image_path` is a local image file — uploaded to ComfyUI's input directory
    automatically. All five model files auto-pick when there is exactly one
    candidate; otherwise an error with `available` choices is returned.

    Returns {"prompt_id", "meshes": [{"filename", "subfolder", "type", "path"}]}
    where each mesh is a textured GLB saved under ~/.song_comfyui/output/.
    """
    def _pick(requested, available, label, param_name, prefer=None):
        if prefer:
            available = [a for a in available if any(p in a.lower() for p in prefer)]
        if requested:
            if requested in available:
                return requested, None
            return _err(
                f"Requested {label} '{requested}' is not available.",
                hint=f"Available {label} files: {available}",
                available=available,
            )
        if len(available) == 1:
            return available[0], None
        if not available:
            return None, _err(
                f"No {label} files found.",
                hint=f"Place a {label} file in ComfyUI's models folder, then retry.",
            )
        return None, _err(
            f"Multiple {label} files available — specify one explicitly.",
            hint=f"Pass {param_name} with one of: {available}",
            available=available,
        )

    unets = _enum_from_node("UNETLoader", "unet_name")
    shape_vaes = [v for v in _enum_from_node("VAELoader", "vae_name") if v != "pixel_space"]
    texture_vaes = [v for v in _enum_from_node("VAELoader", "vae_name") if v != "pixel_space"]
    clip_visions = _enum_from_node("CLIPVisionLoader", "clip_name")
    bg_removals = _enum_from_node("LoadBackgroundRemovalModel", "bg_removal_name")

    unet, err = _pick(unet_name, unets, "diffusion model", "unet_name", prefer=("trellis_2",))
    if err:
        return err
    shape_vae, err = _pick(shape_vae_name, shape_vaes, "shape VAE", "shape_vae_name", prefer=("shape_vae",))
    if err:
        return err
    texture_vae, err = _pick(texture_vae_name, texture_vaes, "texture VAE", "texture_vae_name", prefer=("texture_vae",))
    if err:
        return err
    clip_vision, err = _pick(clip_vision_name, clip_visions, "clip vision", "clip_vision_name", prefer=("dino",))
    if err:
        return err
    bg_removal, err = _pick(bg_removal_name, bg_removals, "background removal model", "bg_removal_name", prefer=("birefnet",))
    if err:
        return err

    # Upload the image to ComfyUI's input directory.
    try:
        uploaded = _client.upload_image(image_path, subfolder="", image_type="input")
    except ComfyUIError as e:
        return _err(str(e))
    image_name = uploaded.get("name")
    if not image_name:
        return _err("Image upload did not return a filename.")

    workflow = build_trellis2_textured_workflow(
        image_name=image_name,
        unet_name=unet,
        shape_vae_name=shape_vae,
        texture_vae_name=texture_vae,
        clip_vision_name=clip_vision,
        bg_removal_name=bg_removal,
        seed=seed,
    )

    return _enqueue_job("generate_mesh_from_image", workflow, "meshes", timeout=timeout)


def generate_video(
    prompt,
    negative_prompt="",
    unet_name=None,
    clip_name=None,
    vae_name=None,
    start_image_path=None,
    width=1280,
    height=704,
    length=49,
    steps=20,
    cfg=5.0,
    sampler_name="uni_pc",
    scheduler="simple",
    seed=None,
    shift=8.0,
    fps=24.0,
    timeout=1200,
):
    """Generate a short video clip with Wan 2.2 5B (Text+Image-to-Video).

    `prompt` describes the scene. Optionally pass `start_image_path` (a local
    image) to start the video from that frame (image-to-video); omit it for pure
    text-to-video. `length` is the number of frames (step 4; 49 ≈ ~2s at 24fps).

    Model files (diffusion model, text encoder, VAE) auto-pick when there is
    exactly one candidate; otherwise an error with `available` choices is returned.

    Returns {"prompt_id", "videos": [{"filename", "subfolder", "type", "path"}]}
    where each video is saved under ~/.song_comfyui/output/.
    """
    # Resolve the Wan 2.2 model files.
    unets = _enum_from_node("UNETLoader", "unet_name")
    clips = _enum_from_node("CLIPLoader", "clip_name")
    vaes = _enum_from_node("VAELoader", "vae_name")

    def _pick(requested, available, label, param_name, prefer=None):
        if prefer:
            available = [a for a in available if any(p in a.lower() for p in prefer)]
        if requested:
            if requested in available:
                return requested, None
            return None, _err(
                f"Requested {label} '{requested}' is not available.",
                hint=f"Available {label} files: {available}",
                available=available,
            )
        if len(available) == 1:
            return available[0], None
        if not available:
            return None, _err(
                f"No {label} files found.",
                hint=f"Place a {label} file in ComfyUI's models folder, then retry.",
            )
        return None, _err(
            f"Multiple {label} files available — specify one explicitly.",
            hint=f"Pass {param_name} with one of: {available}",
            available=available,
        )

    unet, err = _pick(unet_name, unets, "diffusion model", "unet_name", prefer=("ti2v_5b",))
    if err:
        return err
    clip, err = _pick(clip_name, clips, "text encoder", "clip_name", prefer=("umt5",))
    if err:
        return err
    vae, err = _pick(vae_name, vaes, "VAE", "vae_name", prefer=("wan2.2",))
    if err:
        return err

    start_image_name = None
    if start_image_path:
        try:
            uploaded = _client.upload_image(start_image_path, subfolder="", image_type="input")
        except ComfyUIError as e:
            return _err(str(e))
        start_image_name = uploaded.get("name")
        if not start_image_name:
            return _err("Image upload did not return a filename.")

    workflow = build_wan22_5b_workflow(
        prompt=prompt,
        negative_prompt=negative_prompt,
        unet_name=unet,
        clip_name=clip,
        vae_name=vae,
        start_image_name=start_image_name,
        width=width,
        height=height,
        length=length,
        steps=steps,
        cfg=cfg,
        sampler_name=sampler_name,
        scheduler=scheduler,
        seed=seed,
        shift=shift,
        fps=fps,
    )

    return _enqueue_job("generate_video", workflow, "videos", timeout=timeout)


def generate_talking_video(
    prompt,
    audio_path,
    ref_image_path=None,
    negative_prompt="",
    unet_name=None,
    clip_name=None,
    vae_name=None,
    audio_encoder_name=None,
    width=640,
    height=640,
    length=77,
    steps=20,
    cfg=6.0,
    sampler_name="uni_pc",
    scheduler="simple",
    seed=None,
    shift=8.0,
    fps=16.0,
    timeout=1800,
):
    """Generate an audio-driven talking-head video with Wan 2.2 S2V 14B.

    `audio_path` is a local audio file (mp3/wav) — uploaded to ComfyUI's input
    directory automatically. `ref_image_path` is an optional reference image of
    the speaker (also uploaded). `prompt` describes the scene/action. `length` is
    frames (step 4; 77 ≈ ~4.8s at 16fps).

    Model files (diffusion model, text encoder, VAE, audio encoder) auto-pick when
    there is exactly one candidate; otherwise an error with `available` choices is
    returned.

    Returns {"prompt_id", "videos": [{"filename", "subfolder", "type", "path"}]}
    where each video is saved under ~/.song_comfyui/output/.
    """
    unets = _enum_from_node("UNETLoader", "unet_name")
    clips = _enum_from_node("CLIPLoader", "clip_name")
    vaes = _enum_from_node("VAELoader", "vae_name")
    audio_encoders = _enum_from_node("AudioEncoderLoader", "audio_encoder_name")

    def _pick(requested, available, label, param_name, prefer=None):
        if prefer:
            available = [a for a in available if any(p in a.lower() for p in prefer)]
        if requested:
            if requested in available:
                return requested, None
            return None, _err(
                f"Requested {label} '{requested}' is not available.",
                hint=f"Available {label} files: {available}",
                available=available,
            )
        if len(available) == 1:
            return available[0], None
        if not available:
            return None, _err(
                f"No {label} files found.",
                hint=f"Place a {label} file in ComfyUI's models folder, then retry.",
            )
        return None, _err(
            f"Multiple {label} files available — specify one explicitly.",
            hint=f"Pass {param_name} with one of: {available}",
            available=available,
        )

    unet, err = _pick(unet_name, unets, "diffusion model", "unet_name", prefer=("s2v_14b",))
    if err:
        return err
    clip, err = _pick(clip_name, clips, "text encoder", "clip_name", prefer=("umt5",))
    if err:
        return err
    vae, err = _pick(vae_name, vaes, "VAE", "vae_name", prefer=("wan2.2",))
    if err:
        return err
    audio_encoder, err = _pick(audio_encoder_name, audio_encoders, "audio encoder", "audio_encoder_name", prefer=("wav2vec2",))
    if err:
        return err

    # Upload the audio file.
    try:
        uploaded_audio = _client.upload_image(audio_path, subfolder="", image_type="input")
    except ComfyUIError as e:
        return _err(str(e))
    audio_name = uploaded_audio.get("name")
    if not audio_name:
        return _err("Audio upload did not return a filename.")

    ref_image_name = None
    if ref_image_path:
        try:
            uploaded_img = _client.upload_image(ref_image_path, subfolder="", image_type="input")
        except ComfyUIError as e:
            return _err(str(e))
        ref_image_name = uploaded_img.get("name")
        if not ref_image_name:
            return _err("Image upload did not return a filename.")

    workflow = build_wan22_s2v_workflow(
        prompt=prompt,
        negative_prompt=negative_prompt,
        unet_name=unet,
        clip_name=clip,
        vae_name=vae,
        audio_encoder_name=audio_encoder,
        audio_name=audio_name,
        ref_image_name=ref_image_name,
        width=width,
        height=height,
        length=length,
        steps=steps,
        cfg=cfg,
        sampler_name=sampler_name,
        scheduler=scheduler,
        seed=seed,
        shift=shift,
        fps=fps,
    )

    return _enqueue_job("generate_talking_video", workflow, "videos", timeout=timeout)


# ── power-user / raw graph access ────────────────────────────────────────

def submit_workflow(workflow):
    """Submit a raw API-format workflow graph (a dict of node_id -> {class_type,
    inputs}), exactly as ComfyUI's 'Save (API Format)' export produces. Use
    get_object_info(node_class) to check a node's exact input names first.
    Returns {"prompt_id", "number"} — poll with wait_for_prompt or get_history.
    """
    try:
        return _client.post_prompt(workflow)
    except ComfyUIError as e:
        return _err(str(e))


def wait_for_prompt(prompt_id, timeout=300, as_base64=False):
    """Poll until `prompt_id` (from submit_workflow) finishes, then fetch any
    SaveImage/PreviewImage outputs the same way generate_image does."""
    try:
        entry = _client.wait_for_prompt(prompt_id, timeout=timeout)
    except ComfyUIError as e:
        return _err(str(e))
    images = _save_outputs(entry, as_base64=as_base64)
    return {"prompt_id": prompt_id, "status": entry.get("status", {}), "images": images}


def get_image(filename, subfolder="", image_type="output", as_base64=False):
    """Fetch one specific output image by name (as returned in a history entry)."""
    try:
        data = _client.view_image_bytes(filename, subfolder, image_type)
    except ComfyUIError as e:
        return _err(str(e))
    if as_base64:
        return {"filename": filename, "base64": base64.b64encode(data).decode("ascii")}
    _ensure_output_dir()
    dest = os.path.join(OUTPUT_DIR, filename)
    with open(dest, "wb") as f:
        f.write(data)
    return {"filename": filename, "path": dest}


def upload_image(image_path, subfolder="", image_type="input"):
    """Upload a local image so a LoadImage node can reference it. Returns
    {"name", "subfolder", "type"} — pass "name" as the LoadImage 'image' input."""
    try:
        return _client.upload_image(image_path, subfolder=subfolder, image_type=image_type)
    except ComfyUIError as e:
        return _err(str(e))


# ── queue / history management ───────────────────────────────────────────

def get_queue():
    return _client.queue()


def get_history(prompt_id=None, max_items=None):
    return _client.history(prompt_id, max_items=max_items)


def clear_queue():
    return _client.queue_clear()


def cancel_queued(prompt_ids):
    """Remove specific not-yet-started prompts from the queue by id."""
    return _client.queue_delete(prompt_ids)


def clear_history():
    return _client.history_clear()


def interrupt():
    """Stop the currently executing prompt."""
    return _client.interrupt()


def free_memory(unload_models=True, free_memory=True):
    """Ask ComfyUI to unload models / free VRAM-RAM between generations."""
    return _client.free(unload_models=unload_models, free_memory=free_memory)


# ── async job management ─────────────────────────────────────────────────

def get_job_status(job_id):
    """Return the status of an async generation job: {"job_id", "status",
    "action", "result"}. `status` is one of "queued", "running", "completed",
    "failed", or "cancelled". When "completed", `result` holds the saved outputs
    (images/meshes/videos)."""
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'.", hint="Call list_jobs to see active jobs.")
        return {
            "job_id": job_id,
            "status": job["status"],
            "action": job.get("action"),
            "result": job.get("result"),
        }


def list_jobs():
    """List all async generation jobs (queued, running, and finished) with their
    status. This is the SONG-side job queue — distinct from ComfyUI's own queue
    (see get_queue)."""
    with _jobs_lock:
        return [
            {
                "job_id": job_id,
                "status": job["status"],
                "action": job.get("action"),
            }
            for job_id, job in _jobs.items()
        ]


def cancel_job(job_id):
    """Cancel a queued (not yet running) async job. Running jobs cannot be
    cancelled — use interrupt() to stop the currently executing prompt instead."""
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'.", hint="Call list_jobs to see active jobs.")
        if job["status"] == "queued":
            job["status"] = "cancelled"
            return {"job_id": job_id, "status": "cancelled"}
        return _err(
            f"Job '{job_id}' is '{job['status']}' and cannot be cancelled.",
            hint="Only queued jobs can be cancelled; use interrupt() to stop a running prompt.",
        )


def reset_jobs():
    """Clear and reset ALL async jobs (queued, running, and finished) plus
    ComfyUI's own queue, so the model can start fresh after a job was stopped
    externally (e.g. interrupted in the ComfyUI UI).

    This is the "unstick" action: it interrupts ComfyUI, clears its queue, marks
    every SONG-side job cancelled, and aborts the background worker if it is
    blocked waiting on a prompt that no longer exists. Call it when a job appears
    stuck in "running" and new jobs won't start.
    """
    # 1. Stop ComfyUI's current execution and clear its queue.
    try:
        _client.interrupt()
    except ComfyUIError:
        pass
    try:
        _client.queue_clear()
    except ComfyUIError:
        pass

    # 2. Abort the worker if it is blocked in wait_for_prompt.
    _abort_current.set()

    # 3. Mark every SONG-side job cancelled and drop finished results.
    with _jobs_lock:
        cancelled = []
        for job_id, job in _jobs.items():
            if job.get("status") in ("queued", "running"):
                job["status"] = "cancelled"
                cancelled.append(job_id)
        _jobs.clear()

    # 4. Drain any queued items still sitting in the worker queue.
    drained = 0
    while True:
        try:
            _job_queue.get_nowait()
            _job_queue.task_done()
            drained += 1
        except queue.Empty:
            break

    return {
        "cancelled": cancelled,
        "drained": drained,
        "message": "All jobs reset. ComfyUI interrupted and queue cleared.",
    }


# ── canvas: push a graph into the live ComfyUI UI ─────────────────────────
# The canvas is client-side, so the bridge cannot touch it over plain REST.
# These actions POST to the `song_canvas_bridge` custom node, which uses
# PromptServer.send_sync() to broadcast to every connected browser tab; the
# bundled extension (web/song_canvas.js) then calls app.loadApiJson() /
# app.loadGraphData() to render the graph. See the docstring of that node.

def canvas_ping():
    """Check that the canvas bridge is installed and that a browser tab is
    listening. Returns {"ok", "bridge", "version", "listeners", "last_state"}.

    `listeners` is the number of connected websocket clients (0 means no
    ComfyUI UI is open). `last_state` is what the browser last reported:
    {nodes, title, at, error, loaded_at, hello}. A push is only confirmed when
    last_state.nodes > 0 and last_state.error is None — `pushed: true` from
    show_workflow only means the message was queued to the socket."""
    try:
        return _client.canvas_ping()
    except ComfyUIError as e:
        return _err(
            str(e),
            hint=(
                "The canvas bridge custom node may not be installed. It lives at "
                "<ComfyUI>/custom_nodes/song_canvas_bridge/ and needs a ComfyUI restart."
            ),
        )


def show_workflow(prompt_id=None, job_id=None, graph=None, kind="api", title=None):
    """Render a workflow graph on the live ComfyUI canvas.

    Pass exactly one of:
      prompt_id — a ComfyUI prompt id (from submit_workflow / a job result);
                  the API-format graph is read back from /history.
      job_id    — a SONG async job id (from generate_*); its result's prompt_id
                  is used.
      graph     — a graph dict you supply directly ("api" or "ui" format).

    `kind` is "api" for API-format graphs (auto-arranged by loadApiJson) or
    "ui" for frontend workflow exports (exact node positions preserved).
    """
    if prompt_id is None and job_id is not None:
        with _jobs_lock:
            job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'.", hint="Call list_jobs to see active jobs.")
        result = job.get("result") or {}
        prompt_id = result.get("prompt_id")
        if not prompt_id:
            return _err(
                f"Job '{job_id}' has no prompt_id yet (status: {job['status']}).",
                hint="Wait for the job to finish, or pass prompt_id directly.",
            )

    if graph is None:
        if not prompt_id:
            return _err("Provide one of: prompt_id, job_id, or graph.")
        try:
            entry = _client.history(prompt_id).get(prompt_id)
        except ComfyUIError as e:
            return _err(str(e))
        if entry is None:
            return _err(
                f"No history entry for prompt '{prompt_id}'.",
                hint="Use get_history() to list completed prompts, or pass a graph dict.",
            )
        # /history stores the submitted prompt under prompt[2] in ComfyUI.
        raw_prompt = entry.get("prompt")
        if isinstance(raw_prompt, list) and len(raw_prompt) > 2:
            graph = raw_prompt[2]
        elif isinstance(raw_prompt, dict):
            graph = raw_prompt
        if not isinstance(graph, dict):
            return _err(f"Could not read a graph out of the history entry for '{prompt_id}'.")
        kind = "api"
        title = title or f"prompt {str(prompt_id)[:8]}"

    try:
        return _client.canvas_show(graph, kind=kind, title=title or "song_graph")
    except ComfyUIError as e:
        return _err(
            str(e),
            hint=(
                "Is the song_canvas_bridge custom node installed (custom_nodes/song_canvas_bridge) "
                "and is a ComfyUI browser tab open? Call canvas_ping() to check."
            ),
        )


def list_templates(query=None, limit=25):
    """List bundled ComfyUI workflow templates (name/title/description/tags).

    Use the returned `name` with show_template() or template_json().
    """
    try:
        index = _client.templates_index()
    except ComfyUIError as e:
        return _err(str(e), hint="ComfyUI may be running without the bundled templates package.")

    rows = []
    q = (query or "").lower().strip()

    def _walk(node, category=None):
        if isinstance(node, list):
            for item in node:
                _walk(item, category)
            return
        if not isinstance(node, dict):
            return
        if isinstance(node.get("templates"), list):
            _walk(node["templates"], node.get("category") or node.get("title") or category)
            return
        name = node.get("name")
        if not name:
            return
        hay = " ".join(
            str(x) for x in [name, node.get("title"), node.get("description"),
                             " ".join(node.get("tags") or [])]
        ).lower()
        if q and q not in hay:
            return
        rows.append(
            {
                "name": name,
                "title": node.get("title"),
                "category": category,
                "tags": node.get("tags"),
                "description": (node.get("description") or "")[:200],
            }
        )

    _walk(index)
    return {"total": len(rows), "shown": min(len(rows), int(limit)), "templates": rows[: int(limit)]}


def show_template(name, as_ui=True):
    """Render a bundled workflow template on the live ComfyUI canvas.

    `name` is a template name from list_templates() (e.g.
    "image_qwen_image_2_1_image_edit"). Templates are frontend-format, so
    they render with exact node positions (kind="ui").
    """
    try:
        graph = _client.template_json(name)
    except ComfyUIError as e:
        return _err(
            str(e),
            hint="Call list_templates() for valid names.",
        )
    try:
        return _client.canvas_show(graph, kind="ui" if as_ui else "api", title=name)
    except ComfyUIError as e:
        return _err(str(e), hint="Call canvas_ping() to check the canvas bridge.")


def list_workflows():
    """List workflow JSON files saved in ComfyUI's userdata/workflows folder
    (these are what the Workflows sidebar shows)."""
    try:
        return _client.userdata_list("workflows")
    except ComfyUIError as e:
        return _err(str(e))


def save_workflow(name, graph):
    """Save a graph as a workflow file in ComfyUI's userdata/workflows folder so
    it shows up in the Workflows sidebar. `name` should end in .json.

    `graph` must be frontend-format (a UI export: {"nodes": [...], "links": [...]})
    — that is what the sidebar loads. An API-format graph would be saved but
    would not open as a workflow.
    """
    if not name.endswith(".json"):
        name = name + ".json"
    if not isinstance(graph, dict) or "nodes" not in graph:
        return _err(
            "save_workflow expects a frontend-format graph (with a 'nodes' list).",
            hint=(
                "An API-format graph (node-id -> class_type) is not a workflow file. "
                "Use show_workflow() to render an API graph, or pass a UI export here."
            ),
        )
    try:
        import json as _json

        payload = _json.dumps(graph).encode("utf-8")
        status, raw = _client.userdata_save(f"workflows/{name}", payload)
        return {"saved": f"workflows/{name}", "status": status}
    except ComfyUIError as e:
        return _err(str(e))


# ── dispatch table ────────────────────────────────────────────────────────

ACTIONS = {
    "check_server": check_server,
    "set_server": set_server,
    "get_system_stats": get_system_stats,
    "list_checkpoints": list_checkpoints,
    "list_diffusion_models": list_diffusion_models,
    "list_text_encoders": list_text_encoders,
    "list_loras": list_loras,
    "list_vaes": list_vaes,
    "list_audio_encoders": list_audio_encoders,
    "list_samplers_and_schedulers": list_samplers_and_schedulers,
    "get_object_info": get_object_info,
    "list_models": list_models,
    "generate_image": generate_image,
    "generate_qwen_image": generate_qwen_image,
    "generate_qwen_image_edit": generate_qwen_image_edit,
    "generate_mesh_from_video": generate_mesh_from_video,
    "generate_mesh_from_image": generate_mesh_from_image,
    "generate_video": generate_video,
    "generate_talking_video": generate_talking_video,
    "img2img": img2img,
    "submit_workflow": submit_workflow,
    "wait_for_prompt": wait_for_prompt,
    "get_image": get_image,
    "upload_image": upload_image,
    "get_queue": get_queue,
    "get_history": get_history,
    "clear_queue": clear_queue,
    "cancel_queued": cancel_queued,
    "clear_history": clear_history,
    "interrupt": interrupt,
    "free_memory": free_memory,
    "get_job_status": get_job_status,
    "list_jobs": list_jobs,
    "cancel_job": cancel_job,
    "reset_jobs": reset_jobs,
    "canvas_ping": canvas_ping,
    "show_workflow": show_workflow,
    "list_templates": list_templates,
    "show_template": show_template,
    "list_workflows": list_workflows,
    "save_workflow": save_workflow,
}


def execute(action, params=None):
    fn = ACTIONS.get(action)
    if fn is None:
        return _err(
            f"Unknown action '{action}'.",
            hint="Call list_actions to see everything available.",
            available=sorted(ACTIONS.keys()),
        )
    try:
        return fn(**(params or {}))
    except TypeError as e:
        return _err(f"Bad params for '{action}': {e}", hint="Check the parameter names against tooldocs.")
    except Exception as e:
        return _err(f"'{action}' failed: {e}")


def list_actions():
    return sorted(ACTIONS.keys())
