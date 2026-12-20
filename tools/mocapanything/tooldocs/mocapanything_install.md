# MoCapAnything Installation & Setup

This is the model's playbook for getting MoCapAnything V2 running. Read this
when `check_install()` reports not ready, or when an action returns a
"checkout not found" / "venv not found" error.

## What the install hook does

The `.songtool` install hook (`install_hook.py`) does everything automatically:

1. Clones `https://github.com/phongdaot/MocapAnything.git` into
   `~/.song_mocapanything/MoCapAnything`.
2. Creates a dedicated venv and installs the ML stack (torch + deps).
3. Downloads the V2 weights from Hugging Face.

This is a heavy install (torch + weights), so it can take several minutes.

## Manual install (if the hook fails)

```bash
git clone https://github.com/phongdaot/MocapAnything.git ~/.song_mocapanything/MoCapAnything
cd ~/.song_mocapanything/MoCapAnything
python3 -m venv venv
source venv/bin/activate
pip install --upgrade pip
pip install torch torchvision numpy opencv-python pillow matplotlib scipy \
    scikit-image trimesh roma pyyaml tqdm huggingface_hub transformers \
    gradio imageio-ffmpeg
# Weights → ./checkpoints/
hf download kehong/MoCapAnythingV2-weights --local-dir ./checkpoints
```

> **PyTorch/CUDA:** pip's default `torch` wheel targets the newest CUDA and may
> fail on older drivers. If you hit "NVIDIA driver too old", install a build
> matching your driver, e.g. `pip install torch torchvision --index-url
> https://download.pytorch.org/whl/cu126`.

## Blender (optional, for 3D mesh render)

The pipeline produces BVH + pose `.npy` + skeleton videos without Blender. For
the textured 3D mesh render, set `BLENDER_BIN` to a Blender 4.x/5.x binary.

## Verifying

```bash
cd ~/.song_mocapanything/MoCapAnything
./venv/bin/python -c "import torch; print(torch.__version__, torch.cuda.is_available())"
```

Then call `mocap.execute(action="check_install")` — it should report `ready: true`.

## Bring your own rig

The custom-rig workflow prepares a rigged FBX for inference:

```bash
export BLENDER=/path/to/blender PYTHON=/path/to/torch/python
bash examples/custom_rig/run.sh MyRig
python -m inference.video2pose2rot --config examples/custom_rig/inference.yaml
```

Layout:
```
Truebone_Z-OO/
└── MyRig/
    ├── MyRig.fbx          # base: mesh + skeleton (shortest name → detected as base)
    └── MyRig-Walk.fbx     # one or more motions
videos/
└── MyRig#clip.mp4         # input footage; prefix before '#' must match rig name
```

## Gotchas

- **Bone names matter** — MoCapAnything embeds joint names with T5. Use
  descriptive names (Hips, Spine, LeftArm, ...).
- **Leaf bones** — the leaf-bone cleanup assumes 3ds Max Biped conventions.
  Avoid weightless leaf bones in hand-built rigs.
- **Facing direction** — if auto-alignment fails ("Symmetry of size >= 3"),
  set `front.npy` explicitly (a unit vector in rig-local coords pointing out of
  the character's front).
