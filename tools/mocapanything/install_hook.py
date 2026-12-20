#!/usr/bin/env python3
"""
install_hook.py — Install MoCapAnything V2 for the SONG tool.

SONG runs this during `.songtool` installation (via the manifest's installHook).
It:

  1. Clones the MoCapAnything repo into ~/.song_mocapanything/MoCapAnything.
  2. Creates a dedicated venv and installs the ML stack (torch + deps).
  3. Downloads the V2 weights from Hugging Face.

This is a heavy install (torch + weights), so it can take several minutes.

Usage:
    python install_hook.py <toolDir>

Exit code 0 = success, non-zero = failure.
"""

import os
import subprocess
import sys
from pathlib import Path

REPO_URL = "https://github.com/phongdaot/MocapAnything.git"
INSTALL_ROOT = Path(os.environ.get("MOCAP_INSTALL_ROOT", os.path.expanduser("~/.song_mocapanything")))
CHECKOUT = INSTALL_ROOT / "MoCapAnything"
VENV_PYTHON = CHECKOUT / "venv" / ("Scripts" if os.name == "nt" else "bin") / ("python.exe" if os.name == "nt" else "python")

# Minimal ML stack from RUN.md (V2 demo does not need TripoSG).
PIP_PACKAGES = [
    "torch",
    "torchvision",
    "numpy",
    "opencv-python",
    "pillow",
    "matplotlib",
    "scipy",
    "scikit-image",
    "trimesh",
    "roma",
    "pyyaml",
    "tqdm",
    "huggingface_hub",
    "transformers",
    "gradio",
    "imageio-ffmpeg",
]


def _run(cmd, cwd=None, timeout=1800):
    print(f"[MoCapAnything Install] Running: {' '.join(cmd)}")
    return subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)


def main():
    if len(sys.argv) < 2:
        print("Usage: python install_hook.py <toolDir>", file=sys.stderr)
        sys.exit(2)

    INSTALL_ROOT.mkdir(parents=True, exist_ok=True)

    # 1. Clone the repo (skip if already present).
    if not (CHECKOUT / "inference" / "video2pose2rot.py").exists():
        print(f"[MoCapAnything Install] Cloning {REPO_URL} ...")
        r = _run(["git", "clone", "--depth", "1", REPO_URL, str(CHECKOUT)])
        if r.returncode != 0:
            print(f"[MoCapAnything Install] Clone failed:\n{r.stdout}\n{r.stderr}", file=sys.stderr)
            sys.exit(r.returncode)
    else:
        print("[MoCapAnything Install] Checkout already present, skipping clone.")

    # 2. Create venv + install deps.
    if not VENV_PYTHON.exists():
        print("[MoCapAnything Install] Creating venv ...")
        r = _run([sys.executable, "-m", "venv", str(CHECKOUT / "venv")])
        if r.returncode != 0:
            print(f"[MoCapAnything Install] venv creation failed:\n{r.stderr}", file=sys.stderr)
            sys.exit(r.returncode)

    print("[MoCapAnything Install] Installing ML stack (torch + deps) — this can take several minutes ...")
    r = _run([str(VENV_PYTHON), "-m", "pip", "install", "--upgrade", "pip"])
    if r.returncode != 0:
        print(f"[MoCapAnything Install] pip upgrade failed:\n{r.stderr}", file=sys.stderr)
        sys.exit(r.returncode)

    r = _run([str(VENV_PYTHON), "-m", "pip", "install", *PIP_PACKAGES], timeout=3600)
    if r.returncode != 0:
        print(f"[MoCapAnything Install] pip install failed:\n{r.stdout}\n{r.stderr}", file=sys.stderr)
        sys.exit(r.returncode)

    # 3. Download weights (best-effort — RMBG-1.4 + DINOv2 auto-download on first run).
    print("[MoCapAnything Install] Downloading V2 weights ...")
    r = _run(
        [str(VENV_PYTHON), "-m", "huggingface_hub.commands.huggingface_cli", "download",
         "kehong/MoCapAnythingV2-weights", "--local-dir", str(CHECKOUT / "checkpoints")],
        timeout=3600,
    )
    if r.returncode != 0:
        print(f"[MoCapAnything Install] WARNING: weight download failed (will retry on first run):\n{r.stderr}", file=sys.stderr)
        # Not fatal — RMBG/DINOv2 auto-download on first inference.

    print("[MoCapAnything Install] MoCapAnything installed successfully.")
    print(f"[MoCapAnything Install] Checkout: {CHECKOUT}")
    print(f"[MoCapAnything Install] Venv Python: {VENV_PYTHON}")
    print("[MoCapAnything Install] Set BLENDER_BIN to a Blender 4.x/5.x binary for the optional 3D mesh render.")


if __name__ == "__main__":
    main()
