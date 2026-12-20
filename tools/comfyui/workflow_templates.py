"""
workflow_templates.py — builds ComfyUI API-format node graphs for common tasks.

An API-format workflow is a dict of {node_id: {"class_type": ..., "inputs": {...}}}.
Building these by hand is the single biggest barrier to an LLM using ComfyUI, so
this module hides it behind plain keyword-argument builders. Power users (or the
model, for anything these builders don't cover) can still submit a raw graph via
`comfyui.submit_workflow`.

Node ids are plain strings ("1", "2", ...) — ComfyUI only cares that they're
unique within the graph.
"""

import random


def _seed(seed):
    if seed is None or seed < 0:
        return random.randint(0, 2**32 - 1)
    return int(seed)


def build_txt2img_workflow(
    prompt,
    negative_prompt="",
    checkpoint="",
    width=512,
    height=512,
    steps=20,
    cfg=7.0,
    sampler_name="euler",
    scheduler="normal",
    seed=None,
    batch_size=1,
    denoise=1.0,
    filename_prefix="song_comfyui",
):
    """Classic checkpoint → CLIP encode → empty latent → KSampler → VAE decode → save."""
    return {
        "1": {
            "class_type": "CheckpointLoaderSimple",
            "inputs": {"ckpt_name": checkpoint},
        },
        "2": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": prompt, "clip": ["1", 1]},
        },
        "3": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": negative_prompt, "clip": ["1", 1]},
        },
        "4": {
            "class_type": "EmptyLatentImage",
            "inputs": {"width": int(width), "height": int(height), "batch_size": int(batch_size)},
        },
        "5": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["1", 0],
                "positive": ["2", 0],
                "negative": ["3", 0],
                "latent_image": ["4", 0],
                "seed": _seed(seed),
                "steps": int(steps),
                "cfg": float(cfg),
                "sampler_name": sampler_name,
                "scheduler": scheduler,
                "denoise": float(denoise),
            },
        },
        "6": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["5", 0], "vae": ["1", 2]},
        },
        "7": {
            "class_type": "SaveImage",
            "inputs": {"images": ["6", 0], "filename_prefix": filename_prefix},
        },
    }


def build_img2img_workflow(
    image_name,
    prompt,
    negative_prompt="",
    checkpoint="",
    steps=20,
    cfg=7.0,
    sampler_name="euler",
    scheduler="normal",
    seed=None,
    denoise=0.75,
    filename_prefix="song_comfyui",
):
    """Like txt2img but starts from an uploaded image (LoadImage → VAEEncode) instead
    of an empty latent. `image_name` is the `name` returned by `upload_image`.
    `denoise` controls how much of the source image survives (1.0 = ignore it
    entirely, like txt2img; lower values stay closer to the input).
    """
    return {
        "1": {
            "class_type": "CheckpointLoaderSimple",
            "inputs": {"ckpt_name": checkpoint},
        },
        "2": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": prompt, "clip": ["1", 1]},
        },
        "3": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": negative_prompt, "clip": ["1", 1]},
        },
        "4": {
            "class_type": "LoadImage",
            "inputs": {"image": image_name},
        },
        "5": {
            "class_type": "VAEEncode",
            "inputs": {"pixels": ["4", 0], "vae": ["1", 2]},
        },
        "6": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["1", 0],
                "positive": ["2", 0],
                "negative": ["3", 0],
                "latent_image": ["5", 0],
                "seed": _seed(seed),
                "steps": int(steps),
                "cfg": float(cfg),
                "sampler_name": sampler_name,
                "scheduler": scheduler,
                "denoise": float(denoise),
            },
        },
        "7": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["6", 0], "vae": ["1", 2]},
        },
        "8": {
            "class_type": "SaveImage",
            "inputs": {"images": ["7", 0], "filename_prefix": filename_prefix},
        },
    }


def build_qwen_image_workflow(
    prompt,
    negative_prompt="",
    unet_name="",
    clip_name="",
    vae_name="",
    width=1024,
    height=1024,
    steps=25,
    cfg=1.0,
    sampler_name="euler",
    scheduler="simple",
    seed=None,
    resolution=1024,
    filename_prefix="song_qwen",
):
    """Qwen-Image-2.1 text-to-image graph (GGUF diffusion model + separate text
    encoder + VAE). Uses the `TextEncodeQwenImage21` node, which emits BOTH the
    positive (slot 0) and negative (slot 1) conditioning, and `UnetLoaderGGUF`
    for the quantized diffusion model. `cfg` defaults to 1.0 (Qwen-Image's
    official path); raise it only if you supply a negative prompt.
    """
    return {
        "1": {
            "class_type": "UnetLoaderGGUF",
            "inputs": {"unet_name": unet_name},
        },
        "2": {
            "class_type": "CLIPLoader",
            "inputs": {"clip_name": clip_name, "type": "qwen_image"},
        },
        "3": {
            "class_type": "VAELoader",
            "inputs": {"vae_name": vae_name},
        },
        "4": {
            "class_type": "TextEncodeQwenImage21",
            "inputs": {
                "clip": ["2", 0],
                "prompt": prompt,
                "negative_prompt": negative_prompt,
                "resolution": int(resolution),
            },
        },
        "5": {
            "class_type": "EmptyLatentImage",
            "inputs": {"width": int(width), "height": int(height), "batch_size": 1},
        },
        "6": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["1", 0],
                "positive": ["4", 0],
                "negative": ["4", 1],
                "latent_image": ["5", 0],
                "seed": _seed(seed),
                "steps": int(steps),
                "cfg": float(cfg),
                "sampler_name": sampler_name,
                "scheduler": scheduler,
                "denoise": 1.0,
            },
        },
        "7": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["6", 0], "vae": ["3", 0]},
        },
        "8": {
            "class_type": "SaveImage",
            "inputs": {"images": ["7", 0], "filename_prefix": filename_prefix},
        },
    }


def build_qwen_image_edit_workflow(
    image_name,
    prompt,
    negative_prompt="",
    unet_name="",
    clip_name="",
    vae_name="",
    steps=25,
    cfg=1.0,
    sampler_name="euler",
    scheduler="simple",
    seed=None,
    resolution=1024,
    filename_prefix="song_qwen_edit",
):
    """Qwen-Image-2.1 image-edit graph: keep the subject in `image_name` and
    re-scene / transform it per `prompt`. Unlike txt2img, the `TextEncodeQwenImage21`
    node is fed the reference image (`images.image_1`) and the VAE, and it emits
    a `latent` (slot 2) that the KSampler uses as its starting point — this is
    what preserves the subject's identity while changing the scene.

    `image_name` is the `name` returned by `upload_image` (a LoadImage input).
    `cfg` defaults to 1.0 (Qwen-Image's official path).
    """
    return {
        "1": {
            "class_type": "UnetLoaderGGUF",
            "inputs": {"unet_name": unet_name},
        },
        "2": {
            "class_type": "CLIPLoader",
            "inputs": {"clip_name": clip_name, "type": "qwen_image"},
        },
        "3": {
            "class_type": "VAELoader",
            "inputs": {"vae_name": vae_name},
        },
        "4": {
            "class_type": "LoadImage",
            "inputs": {"image": image_name},
        },
        "5": {
            "class_type": "TextEncodeQwenImage21",
            "inputs": {
                "clip": ["2", 0],
                "prompt": prompt,
                "negative_prompt": negative_prompt,
                "resolution": int(resolution),
                "images.image_1": ["4", 0],
                "vae": ["3", 0],
            },
        },
        "6": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["1", 0],
                "positive": ["5", 0],
                "negative": ["5", 1],
                "latent_image": ["5", 2],
                "seed": _seed(seed),
                "steps": int(steps),
                "cfg": float(cfg),
                "sampler_name": sampler_name,
                "scheduler": scheduler,
                "denoise": 1.0,
            },
        },
        "7": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["6", 0], "vae": ["3", 0]},
        },
        "8": {
            "class_type": "SaveImage",
            "inputs": {"images": ["7", 0], "filename_prefix": filename_prefix},
        },
    }


def build_sam3d_body_workflow(
    video_file,
    model_file="",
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
    filename_prefix="3d/song_mesh",
):
    """SAM 3D Body: extract an animated 3D human mesh (GLB) from a video.

    `video_file` must already be uploaded to ComfyUI's input directory (see
    `upload_image` with type="input", or `generate_mesh_from_video` which does
    this for you). `model_file` is the SAM3D-Body detection model
    (sam_3d_body_dinov3_bf16.safetensors). `mesh_style` is one of:
      - "scail"       — SCAIL 3D capsule rig (default; lightweight, Blender-friendly)
      - "body_mesh"   — real armature (127 bones, skinning, TRS keyframes, face morphs)
      - "bones_only"  — bone-shape primitives at each joint (preview armature)
      - "openpose"    — OpenPose-18 3D skeleton from keypoints

    Output is an animated GLB written by Save3DAdvanced.
    """
    fmt = {
        "format": "glb",
        "format.mesh_style": mesh_style,
        "format.bone_smooth_window": 0,
    }
    if mesh_style == "body_mesh":
        fmt["format.mesh_style.bone_vis"] = "off"
        fmt["format.mesh_style.shader"] = "default"
    elif mesh_style == "bones_only":
        fmt["format.mesh_style.bone_vis"] = "octahedrons"
    elif mesh_style == "openpose":
        fmt["format.mesh_style.marker_radius_m"] = 0.01
        fmt["format.mesh_style.stick_radius_m"] = 0.008
        fmt["format.mesh_style.include_hands"] = False
        fmt["format.mesh_style.face_style"] = "disabled"
    else:  # scail
        fmt["format.mesh_style.stick_radius_m"] = 0.022
        fmt["format.mesh_style.marker_radius_m"] = 0.0
        fmt["format.mesh_style.material_roughness"] = 0.3
        fmt["format.mesh_style.include_hands"] = False
        fmt["format.mesh_style.hand_marker_radius_m"] = 0.005
        fmt["format.mesh_style.hand_stick_radius_m"] = 0.003
        fmt["format.mesh_style.face_style"] = "disabled"

    return {
        "1": {"class_type": "LoadVideo", "inputs": {"file": video_file}},
        "2": {"class_type": "GetVideoComponents", "inputs": {"video": ["1", 0]}},
        "3": {"class_type": "SAM3DBody_Loader", "inputs": {"model_file": model_file}},
        "4": {"class_type": "SAM3DBody_Predict", "inputs": {
            "sam3d_body_model": ["3", 0],
            "image": ["2", 0],
            "run_hand_refinement": bool(run_hand_refinement),
            "fov": float(fov),
            "batch_size": int(batch_size),
        }},
        "5": {"class_type": "SAM3DBody_Smooth", "inputs": {
            "mhr_pose_data": ["4", 0],
            "strength": float(smooth_strength),
            "method": smooth_method,
            "window": int(smooth_window),
            "rotation_threshold_degrees": 15.0,
        }},
        "6": {"class_type": "BuildPoseFile", "inputs": {
            "pose_data": ["5", 0],
            "sam3d_body_model": ["3", 0],
            "fps": float(fps),
            "camera_translation": camera_translation,
            "track_index": int(track_index),
            **fmt,
        }},
        "7": {"class_type": "Save3DAdvanced", "inputs": {
            "model_3d": ["6", 0],
            "filename_prefix": filename_prefix,
            "viewport_state": {},
            "width": 1024,
            "height": 1024,
        }},
    }


def build_wan22_5b_workflow(
    prompt,
    negative_prompt="",
    unet_name="",
    clip_name="",
    vae_name="",
    start_image_name=None,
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
    filename_prefix="video/song_wan",
):
    """Wan 2.2 5B Text(+Image)-to-Video graph. Generates a short video clip from
    a text prompt, optionally starting from a reference image (`start_image_name`).

    `unet_name` is the Wan 2.2 5B diffusion model (wan2.2_ti2v_5B_fp16.safetensors),
    `clip_name` the umT5 text encoder, `vae_name` the Wan 2.2 VAE. `length` is the
    number of frames (step 4; 49 ≈ ~2s at 24fps). `start_image_name` is the `name`
    returned by `upload_image` — omit for pure text-to-video.

    Output is a video file written by SaveVideo.
    """
    nodes = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": unet_name, "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": clip_name, "type": "wan"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": vae_name}},
        "4": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["1", 0], "shift": float(shift)}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": prompt}},
        "6": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": negative_prompt}},
        "7": {"class_type": "Wan22ImageToVideoLatent", "inputs": {
            "vae": ["3", 0],
            "width": int(width),
            "height": int(height),
            "length": int(length),
            "batch_size": 1,
        }},
        "8": {"class_type": "KSampler", "inputs": {
            "model": ["4", 0],
            "positive": ["5", 0],
            "negative": ["6", 0],
            "latent_image": ["7", 0],
            "seed": _seed(seed),
            "steps": int(steps),
            "cfg": float(cfg),
            "sampler_name": sampler_name,
            "scheduler": scheduler,
            "denoise": 1.0,
        }},
        "9": {"class_type": "VAEDecode", "inputs": {"samples": ["8", 0], "vae": ["3", 0]}},
        "10": {"class_type": "CreateVideo", "inputs": {"images": ["9", 0], "fps": float(fps)}},
        "11": {"class_type": "SaveVideo", "inputs": {
            "video": ["10", 0],
            "filename_prefix": filename_prefix,
            "format": "auto",
        }},
    }
    if start_image_name:
        nodes["12"] = {"class_type": "LoadImage", "inputs": {"image": start_image_name}}
        nodes["7"]["inputs"]["start_image"] = ["12", 0]
    return nodes


def build_wan22_s2v_workflow(
    prompt,
    negative_prompt="",
    unet_name="",
    clip_name="",
    vae_name="",
    audio_encoder_name="",
    audio_name=None,
    ref_image_name=None,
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
    filename_prefix="video/song_s2v",
):
    """Wan 2.2 S2V (Speech-to-Video) 14B graph. Generates a talking-head / audio-
    driven video from a reference image + an audio clip.

    `unet_name` is the S2V diffusion model (wan2.2_s2v_14B_fp8_scaled.safetensors),
    `clip_name` the umT5 text encoder, `vae_name` the Wan 2.1 VAE,
    `audio_encoder_name` the wav2vec2 audio encoder. `audio_name` is the `name`
    returned by `upload_image` (an audio file in the input dir); `ref_image_name`
    is the reference image (also an uploaded input). `length` is frames (step 4;
    77 ≈ ~4.8s at 16fps).

    Output is a video file written by SaveVideo.
    """
    nodes = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": unet_name, "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": clip_name, "type": "wan"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": vae_name}},
        "4": {"class_type": "AudioEncoderLoader", "inputs": {"audio_encoder_name": audio_encoder_name}},
        "5": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["1", 0], "shift": float(shift)}},
        "6": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": prompt}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": negative_prompt}},
        "8": {"class_type": "AudioEncoderEncode", "inputs": {
            "audio_encoder": ["4", 0],
            "audio": ["9", 0],
        }},
        "9": {"class_type": "LoadAudio", "inputs": {"audio": audio_name}},
        "10": {"class_type": "WanSoundImageToVideo", "inputs": {
            "positive": ["6", 0],
            "negative": ["7", 0],
            "vae": ["3", 0],
            "audio_encoder_output": ["8", 0],
            "ref_image": ["11", 0],
            "width": int(width),
            "height": int(height),
            "length": int(length),
            "batch_size": 1,
        }},
        "11": {"class_type": "LoadImage", "inputs": {"image": ref_image_name}},
        "12": {"class_type": "KSampler", "inputs": {
            "model": ["5", 0],
            "positive": ["10", 0],
            "negative": ["10", 1],
            "latent_image": ["10", 2],
            "seed": _seed(seed),
            "steps": int(steps),
            "cfg": float(cfg),
            "sampler_name": sampler_name,
            "scheduler": scheduler,
            "denoise": 1.0,
        }},
        "13": {"class_type": "VAEDecode", "inputs": {"samples": ["12", 0], "vae": ["3", 0]}},
        "14": {"class_type": "CreateVideo", "inputs": {"images": ["13", 0], "fps": float(fps), "audio": ["9", 0]}},
        "15": {"class_type": "SaveVideo", "inputs": {
            "video": ["14", 0],
            "filename_prefix": filename_prefix,
            "format": "auto",
        }},
    }
    return nodes


def build_trellis2_textured_workflow(
    image_name,
    unet_name="",
    shape_vae_name="",
    texture_vae_name="",
    clip_vision_name="",
    bg_removal_name="",
    seed=None,
    filename_prefix="3d/song_trellis2",
):
    """Trellis2 image-to-3D graph with full PBR texture (base_color + metallic +
    roughness). This is THE image→3D mesh workflow — it always produces a
    textured mesh.

    Trellis2 is a multi-stage pipeline: structure → shape → texture, then mesh
    postprocess (remesh/decimate/smooth/UV-unwrap) and PBR texture baking. The
    model files are:
      - `unet_name`        — trellis_2_int8_convrot.safetensors (diffusion_models)
      - `shape_vae_name`   — trellis_2_shape_vae_bf16.safetensors (vae)
      - `texture_vae_name` — trellis_2_texture_vae_bf16.safetensors (vae)
      - `clip_vision_name` — dino_v3_L_naf_fp32.safetensors (clip_vision)
      - `bg_removal_name`  — birefnet.safetensors (background_removal)

    `image_name` is the `name` returned by `upload_image` (a LoadImage input).
    Output is a textured GLB written by Save3DAdvanced.
    """
    nodes = {
        # ── input: load image, remove background, crop to mask ──
        "1": {"class_type": "LoadImage", "inputs": {"image": image_name}},
        "2": {"class_type": "LoadBackgroundRemovalModel", "inputs": {"bg_removal_name": bg_removal_name}},
        "3": {"class_type": "RemoveBackground", "inputs": {"bg_removal_model": ["2", 0], "image": ["1", 0]}},
        "4": {"class_type": "ImageCropToMask", "inputs": {
            "images": ["1", 0],
            "masks": ["3", 0],
            "width": 1024,
            "height": 1024,
            "pad_factor": 1.1,
            "grow_mask": 0,
            "background": "#000000",
        }},

        # ── conditioning: DINOv3 clip vision + preprocessed image ──
        "5": {"class_type": "CLIPVisionLoader", "inputs": {"clip_name": clip_vision_name}},
        "6": {"class_type": "Trellis2Conditioning", "inputs": {
            "clip_vision_model": ["5", 0],
            "image": ["4", 0],
        }},

        # ── model: UNET + CFG override + rescale + sampling ──
        "7": {"class_type": "UNETLoader", "inputs": {"unet_name": unet_name, "weight_dtype": "default"}},
        "8": {"class_type": "CFGOverride", "inputs": {"model": ["7", 0], "cfg": 1.0, "start_percent": 0.667, "end_percent": 1.0}},
        "9": {"class_type": "RescaleCFG", "inputs": {"model": ["8", 0], "multiplier": 0.7}},
        "10": {"class_type": "ModelSamplingSD3", "inputs": {"model": ["9", 0], "shift": 5.0}},

        # ── structure stage: empty latent → KSampler → decode structure voxel ──
        "11": {"class_type": "EmptyTrellis2LatentStructure", "inputs": {"batch_size": 1}},
        "12": {"class_type": "KSampler", "inputs": {
            "model": ["10", 0],
            "positive": ["6", 0],
            "negative": ["6", 1],
            "latent_image": ["11", 0],
            "seed": _seed(seed),
            "steps": 42,
            "cfg": 7.5,
            "sampler_name": "euler",
            "scheduler": "simple",
            "denoise": 1.0,
        }},
        "13": {"class_type": "VAELoader", "inputs": {"vae_name": shape_vae_name}},
        "14": {"class_type": "VaeDecodeStructureTrellis2", "inputs": {
            "samples": ["12", 0],
            "vae": ["13", 0],
            "resolution": "32",
        }},

        # ── shape stage: shape stage → KSampler → upsample → KSampler → decode mesh ──
        "15": {"class_type": "Trellis2ShapeStage", "inputs": {
            "positive": ["6", 0],
            "negative": ["6", 1],
            "voxel": ["14", 0],
        }},
        "16": {"class_type": "KSampler", "inputs": {
            "model": ["9", 0],
            "positive": ["15", 0],
            "negative": ["15", 1],
            "latent_image": ["15", 2],
            "seed": _seed(seed),
            "steps": 20,
            "cfg": 7.5,
            "sampler_name": "euler",
            "scheduler": "normal",
            "denoise": 1.0,
        }},
        "17": {"class_type": "Trellis2UpsampleStage", "inputs": {
            "positive": ["15", 0],
            "negative": ["15", 1],
            "shape_latent": ["16", 0],
            "vae": ["13", 0],
            "target_resolution": 1536,
        }},
        "18": {"class_type": "KSampler", "inputs": {
            "model": ["9", 0],
            "positive": ["17", 0],
            "negative": ["17", 1],
            "latent_image": ["17", 2],
            "seed": _seed(seed),
            "steps": 20,
            "cfg": 7.5,
            "sampler_name": "euler",
            "scheduler": "normal",
            "denoise": 1.0,
        }},
        "19": {"class_type": "VaeDecodeShapeTrellis", "inputs": {
            "samples": ["18", 0],
            "vae": ["13", 0],
        }},

        # ── texture stage: texture stage → KSampler → decode texture voxel ──
        "20": {"class_type": "Trellis2TextureStage", "inputs": {
            "positive": ["17", 0],
            "negative": ["17", 1],
            "shape_latent": ["18", 0],
        }},
        "21": {"class_type": "KSampler", "inputs": {
            "model": ["9", 0],
            "positive": ["20", 0],
            "negative": ["20", 1],
            "latent_image": ["20", 2],
            "seed": _seed(seed),
            "steps": 12,
            "cfg": 7.5,
            "sampler_name": "euler",
            "scheduler": "normal",
            "denoise": 1.0,
        }},
        "22": {"class_type": "VAELoader", "inputs": {"vae_name": texture_vae_name}},
        "23": {"class_type": "VaeDecodeTextureTrellis", "inputs": {
            "samples": ["21", 0],
            "vae": ["22", 0],
            "shape_subdivides": ["19", 1],
        }},

        # ── mesh postprocess: remesh → decimate → smooth → UV unwrap ──
        "24": {"class_type": "RemeshMesh", "inputs": {
            "mesh": ["19", 0],
            "resolution": 768,
            "sign_mode": "udf",
            # DynamicCombo sub-inputs are serialized with dotted names.
            "sign_mode.qef": False,
            "sign_mode.drop_inverted_components": False,
            "sign_mode.drop_enclosed_components": False,
            "band": 1.0,
            "project_back": 0.0,
            "fix_poles": False,
            "smooth_iters": 20,
            "drop_small_components": 0.01,
            "precluster_max_verts": 20000000,
        }},
        "25": {"class_type": "DecimateMesh", "inputs": {
            "mesh": ["24", 0],
            "target_face_count": 700000,
            "placement_mode": "midpoint",
        }},
        "26": {"class_type": "MeshSmoothNormals", "inputs": {"mesh": ["25", 0], "crease_angle": 180.0}},
        "27": {"class_type": "UnwrapMesh", "inputs": {
            "mesh": ["26", 0],
            "segmenter": "pec",
            "resolution": 2048,
            "padding": 1,
            "weld_distance": 0.0002,
        }},

        # ── texture bake: bake PBR from voxel colors onto UVs ──
        "28": {"class_type": "BakeTextureFromVoxel", "inputs": {
            "mesh": ["27", 0],
            "voxel_colors": ["23", 0],
            "texture_size": 2048,
        }},

        # ── apply texture + save ──
        "29": {"class_type": "ApplyTextureToMesh", "inputs": {
            "mesh": ["27", 0],
            "base_color": ["28", 0],
            "metallic": ["28", 1],
            "roughness": ["28", 2],
        }},
        "30": {"class_type": "MeshSmoothNormals", "inputs": {"mesh": ["29", 0], "crease_angle": 180.0}},
        "31": {"class_type": "MeshToFile3D", "inputs": {"mesh": ["30", 0]}},
        "32": {"class_type": "Save3DAdvanced", "inputs": {
            "model_3d": ["31", 0],
            "filename_prefix": filename_prefix,
            "viewport_state": {},
            "width": 1024,
            "height": 1024,
        }},
    }
    return nodes
