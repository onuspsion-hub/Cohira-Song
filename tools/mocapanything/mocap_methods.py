"""
mocap_methods.py — the unified action table for the MoCapAnything bridge.

Follows the SONG RPC tool convention: one `execute(action, params)` entry point
plus `list_actions()`. MoCapAnything inference/preprocessing are long-running
subprocesses, so they run through an async job queue (mirroring the ComfyUI
tool): submit → get job_id → poll get_job_status or rely on completion.

Environment:
  MOCAP_DIR  — MoCapAnything checkout (default ~/.song_mocapanything/MoCapAnything)
  MOCAP_VENV — venv Python (default <MOCAP_DIR>/venv/bin/python)
  BLENDER_BIN — Blender binary (for the optional 3D mesh render)
"""

import os
import queue
import subprocess
import threading
import uuid
from pathlib import Path

MOCAP_DIR = os.environ.get("MOCAP_DIR", os.path.expanduser("~/.song_mocapanything/MoCapAnything"))
MOCAP_VENV = os.environ.get("MOCAP_VENV", "")
BLENDER_BIN = os.environ.get("BLENDER_BIN", "")


def _venv_python():
    """Resolve the MoCapAnything venv Python, or None if not set up."""
    if MOCAP_VENV and Path(MOCAP_VENV).exists():
        return MOCAP_VENV
    base = Path(MOCAP_DIR)
    for cand in ("venv/Scripts/python.exe", "venv/bin/python", ".venv/bin/python", "venv/bin/python3"):
        p = base / cand
        if p.exists():
            return str(p)
    return None


def _checkout_exists():
    return (Path(MOCAP_DIR) / "inference" / "video2pose2rot.py").exists()


# ── async job queue ──────────────────────────────────────────────────────
# extract() and preprocess_rig() are long-running subprocesses. They enqueue a
# job and return a job_id immediately; a single background worker runs them
# one-at-a-time (MoCapAnything is GPU-heavy and must not run concurrently).

_job_queue = queue.Queue()
_jobs = {}
_jobs_lock = threading.Lock()
_completion_callbacks = []


def _register_completion_callback(cb):
    _completion_callbacks.append(cb)


def _notify_completion(job_id, status, result):
    for cb in list(_completion_callbacks):
        try:
            cb(job_id, status, result)
        except Exception:
            pass


def _run_subprocess(cmd, cwd, timeout):
    """Run a subprocess, capturing output. Returns (returncode, stdout, stderr)."""
    try:
        proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, timeout=timeout)
        return proc.returncode, proc.stdout, proc.stderr
    except subprocess.TimeoutExpired:
        return -1, "", f"Timed out after {timeout}s"
    except FileNotFoundError as e:
        return -1, "", str(e)


def _worker():
    while True:
        item = _job_queue.get()
        if item is None:
            break
        job_id, fn, args, kwargs = item
        with _jobs_lock:
            _jobs[job_id]["status"] = "running"
        try:
            result = fn(*args, **kwargs)
        except Exception as e:
            result = {"error": f"{type(e).__name__}: {e}"}
        is_err = isinstance(result, dict) and "error" in result
        final_status = "failed" if is_err else "completed"
        with _jobs_lock:
            _jobs[job_id]["status"] = final_status
            _jobs[job_id]["result"] = result
        _notify_completion(job_id, final_status, result)
        _job_queue.task_done()


_worker_thread = threading.Thread(target=_worker, daemon=True)
_worker_thread.start()


def _enqueue(action, fn, *args, **kwargs):
    job_id = str(uuid.uuid4())
    with _jobs_lock:
        position = _job_queue.qsize()
        _jobs[job_id] = {"status": "queued", "action": action, "result": None}
    _job_queue.put((job_id, fn, args, kwargs))
    return {"job_id": job_id, "status": "queued", "position": position}


def _err(message, **extra):
    return {"error": message, **extra}


# ── diagnostics ──────────────────────────────────────────────────────────

def check_install():
    """Verify the MoCapAnything checkout + venv are present. Call this first."""
    checkout = _checkout_exists()
    python = _venv_python()
    return {
        "checkout": checkout,
        "mocap_dir": MOCAP_DIR,
        "venv_python": python,
        "blender_bin": BLENDER_BIN or None,
        "ready": bool(checkout and python),
        "hint": (
            "MoCapAnything is ready." if (checkout and python)
            else "MoCapAnything is not installed. Run the install hook (or see "
                 "tooldocs/mocapanything_install.md) to clone the repo, create "
                 "the venv, and download weights."
        ),
    }


def list_rigs():
    """List prepared rigs (custom-rig preprocessing output)."""
    zoo_root = Path(MOCAP_DIR) / "zoo"
    if not zoo_root.exists():
        return {"rigs": [], "hint": "No rigs prepared yet. Use preprocess_rig(fbx) first."}
    rigs = []
    for d in sorted(zoo_root.iterdir()):
        if d.is_dir():
            rigs.append(d.name)
    return {"rigs": rigs}


# ── preprocessing ─────────────────────────────────────────────────────────

def preprocess_rig(fbx_path, rig_name=None):
    """Prepare a rigged FBX for MoCapAnything inference (custom-rig workflow).

    Runs `bash examples/custom_rig/run.sh <RigName>` which produces the skeleton
    topology, joint-name embeddings, and reference poses inference needs.

    Args:
        fbx_path: path to the rigged FBX (mesh + skeleton).
        rig_name: optional rig name (defaults to the FBX basename).

    Returns a job_id immediately; poll get_job_status for the result.
    """
    if not _checkout_exists():
        return _err("MoCapAnything checkout not found.", hint="Run check_install() and follow the install steps.")
    python = _venv_python()
    if not python:
        return _err("MoCapAnything venv not found.", hint="Run the install hook to create the venv.")

    fbx = Path(fbx_path)
    if not fbx.exists():
        return _err(f"FBX not found: {fbx_path}")

    name = rig_name or fbx.stem

    def _run():
        # The custom-rig workflow expects a specific layout. We create it:
        #   Truebone_Z-OO/<RigName>/<RigName>.fbx
        zoo_root = Path(MOCAP_DIR) / "Truebone_Z-OO" / name
        zoo_root.mkdir(parents=True, exist_ok=True)
        import shutil
        dest = zoo_root / f"{name}.fbx"
        shutil.copy2(fbx, dest)

        env = dict(os.environ)
        env["BLENDER"] = BLENDER_BIN or "blender"
        env["PYTHON"] = python
        cmd = ["bash", "examples/custom_rig/run.sh", name]
        code, out, err = _run_subprocess(cmd, cwd=MOCAP_DIR, timeout=3600)
        if code != 0:
            return _err(f"preprocess_rig failed (exit {code}): {err or out}")
        return {"rig": name, "fbx": str(dest), "output": (out or "")[-2000:]}

    return _enqueue("preprocess_rig", _run)


# ── inference ────────────────────────────────────────────────────────────

def extract(video_path, rig_name=None, config=None):
    """Extract motion from a video → BVH rotations (video2pose2rot inference).

    Args:
        video_path: path to the input video.
        rig_name: optional rig name (the reference skeleton). If omitted, uses
                  the demo zoo config (self-driven).
        config: optional path to a custom inference YAML config.

    Returns a job_id immediately; poll get_job_status for the result (BVH path).
    """
    if not _checkout_exists():
        return _err("MoCapAnything checkout not found.", hint="Run check_install() and follow the install steps.")
    python = _venv_python()
    if not python:
        return _err("MoCapAnything venv not found.", hint="Run the install hook to create the venv.")

    video = Path(video_path)
    if not video.exists():
        return _err(f"Video not found: {video_path}")

    def _run():
        env = dict(os.environ)
        env["PYTHONPATH"] = f"{MOCAP_DIR}:{MOCAP_DIR}/TripoSG"
        if BLENDER_BIN:
            env["BLENDER_BIN"] = BLENDER_BIN

        if config:
            cfg = config
        elif rig_name:
            cfg = "examples/custom_rig/inference.yaml"
        else:
            cfg = "demo/configs/demo_zoo.yaml"

        cmd = [python, "-m", "inference.video2pose2rot", "--config", cfg]
        code, out, err = _run_subprocess(cmd, cwd=MOCAP_DIR, timeout=3600)
        if code != 0:
            return _err(f"extract failed (exit {code}): {err or out}")

        # Locate the BVH output.
        bvh_files = list(Path(MOCAP_DIR).rglob("*.bvh"))
        bvh_files = [str(p) for p in bvh_files if "output" in str(p).lower() or "demo_outputs" in str(p).lower()]
        return {
            "video": str(video),
            "rig": rig_name,
            "bvh": bvh_files,
            "output": (out or "")[-2000:],
        }

    return _enqueue("extract", _run)


# ── job management ────────────────────────────────────────────────────────

def get_job_status(job_id):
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
    with _jobs_lock:
        return [
            {"job_id": jid, "status": j["status"], "action": j.get("action")}
            for jid, j in _jobs.items()
        ]


def cancel_job(job_id):
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return _err(f"Unknown job_id '{job_id}'.")
        if job["status"] == "queued":
            job["status"] = "cancelled"
            return {"job_id": job_id, "status": "cancelled"}
        return _err(f"Job '{job_id}' is '{job['status']}' and cannot be cancelled.")


# ── dispatch table ────────────────────────────────────────────────────────

ACTIONS = {
    "check_install": check_install,
    "list_rigs": list_rigs,
    "preprocess_rig": preprocess_rig,
    "extract": extract,
    "get_job_status": get_job_status,
    "list_jobs": list_jobs,
    "cancel_job": cancel_job,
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
