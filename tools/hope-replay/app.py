#!/usr/bin/env python3
"""
HOPE Replay Buffer — SONG RPC Tool

Logs SONG conversation turns with semantic correction deltas for HOPE's
nested learning system. Uses Ollama's qwen3-embedding model for semantic
similarity computation.

Architecture:
- JSON-RPC 2.0 over HTTP
- Unified execute(action, params) entry point
- Append-only JSONL replay buffer with conversation index
- Automatic log tiering (verbatim vs summarized)
- Webview dashboard served at / (dashboard.html)

Dream training pipeline (sidecar theory):
    SONG session -> log_turn() -> replay buffer (JSONL)
                                      |
                              prepare()  (inversion + grounding mix, no training)
                                      |
                              dream()    (fine-tune fast memory, deferred)
"""
import json
import os
import sys
import time
import uuid
import gzip
import argparse
import threading
import subprocess
import signal
import urllib.request
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler

import torch
import torch.nn.functional as F
from transformers import AutoModelForCausalLM, AutoTokenizer

# ---------------------------------------------------------------------------
# HOPE model paths — HARDCODED for prototyping.
# TODO: make these install-time configurable (env vars / manifest fields).
# ---------------------------------------------------------------------------
HOPE_ROOT = "/media/psion/0c896b52-667c-47a4-9230-c0939cf03a04/Promise/HOPE-nested-learning"
HOPE_MODEL_DIR = os.path.join(HOPE_ROOT, "models", "Qwen3.5-2B")
HOPE_CHECKPOINT = os.path.join(HOPE_ROOT, "hope_qwen35_2b.pth")
WIKI_GROUNDING_PATH = os.path.join(HOPE_ROOT, "data", "wikipedia_hubs_clean.jsonl.gz")
HOPE_DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
# The plugin venv is CPU-only; dream training runs in a subprocess using the
# HOPE repo venv (which has CUDA torch). Resolve that interpreter here.
HOPE_VENV_PYTHON = os.path.join(HOPE_ROOT, "venv", "bin", "python")

# Make hope importable (lives in HOPE_ROOT, not the plugin dir)
sys.path.insert(0, HOPE_ROOT)

# Import the replay buffer + inversion modules (same directory)
_PLUGIN_DIR = os.path.dirname(os.path.abspath(__file__))
DREAM_WORKER_PATH = os.path.join(_PLUGIN_DIR, "dream_worker.py")
CHAT_WORKER_PATH = os.path.join(_PLUGIN_DIR, "chat_worker.py")
sys.path.insert(0, _PLUGIN_DIR)
from replay_buffer import ReplayBuffer, compute_correction_delta
from dream_inversion import invert_turns, create_training_mixture, format_for_training
from dream_generator import DreamGenerator, DEFAULT_CONFIG as GENERATOR_DEFAULTS

# Global replay buffer instance
buffer = ReplayBuffer(os.path.join(_PLUGIN_DIR, "replay_data"))

# Dream dataset + history + config paths
DREAM_DATASET_PATH = os.path.join(_PLUGIN_DIR, "dream_dataset.jsonl")
DREAM_HISTORY_PATH = os.path.join(_PLUGIN_DIR, "dream_history.jsonl")
DREAM_CONFIG_PATH = os.path.join(_PLUGIN_DIR, "dream_config.json")
SETTINGS_PATH = os.path.join(_PLUGIN_DIR, "settings.json")

# Lazy-load the model
hope_model = None
hope_tokenizer = None
hope_lock = threading.Lock()

# Dream training state (shared with the dashboard)
dream_state = {
    "running": False,
    "progress": 0,
    "message": "",
    "result": None,
}
dream_state_lock = threading.Lock()

# Persistent chat worker (GPU subprocess)
chat_proc = None
chat_lock = threading.Lock()

# Dream training worker (GPU subprocess) — tracked so it can be killed on shutdown
dream_proc = None
dream_proc_lock = threading.Lock()

# Ollama embedding model name (unloaded on shutdown to free VRAM)
OLLAMA_EMBED_MODEL = "qwen3-embedding:latest"
OLLAMA_HOST = os.environ.get("OLLAMA_HOST", "http://127.0.0.1:11434")

# Default dream configuration
DREAM_DEFAULTS = {
    "threshold": 0.3,
    "max_turns": 100,
    "training_steps": 10000,
    "grounding_ratio": 0.25,
    "min_turns": 20,
    "lr": 1e-4,
    "high_delta_threshold": 0.3,
    "high_replay": 5,
    # Item 1: slow-tier (second timescale) knobs.
    "slow_lr": 1e-5,
    "slow_period": 8,
}


def _load_dream_config():
    """Load dream config, falling back to defaults."""
    try:
        with open(DREAM_CONFIG_PATH, "r") as f:
            cfg = json.load(f)
        merged = dict(DREAM_DEFAULTS)
        merged.update(cfg)
        return merged
    except (FileNotFoundError, json.JSONDecodeError):
        return dict(DREAM_DEFAULTS)


def _save_dream_config(cfg):
    try:
        with open(DREAM_CONFIG_PATH, "w") as f:
            json.dump(cfg, f, indent=2)
    except Exception as e:
        print(f"[HOPE-REPLAY] Failed to save dream config: {e}", file=sys.stderr)


def _load_settings():
    """Load plugin settings (dream generator config + capture flag), falling back to defaults."""
    try:
        with open(SETTINGS_PATH, "r") as f:
            cfg = json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        cfg = {}
    merged = dict(GENERATOR_DEFAULTS)
    merged.update(cfg.get("generator", {}))
    return {
        "generator": merged,
        "capture_enabled": bool(cfg.get("capture_enabled", True)),
    }


def _save_settings(settings):
    try:
        with open(SETTINGS_PATH, "w") as f:
            json.dump(settings, f, indent=2)
    except Exception as e:
        print(f"[HOPE-REPLAY] Failed to save settings: {e}", file=sys.stderr)


def _append_dream_history(entry):
    try:
        with open(DREAM_HISTORY_PATH, "a") as f:
            f.write(json.dumps(entry) + "\n")
    except Exception as e:
        print(f"[HOPE-REPLAY] Failed to write dream history: {e}", file=sys.stderr)


def load_hope_model():
    """Lazy-load the HOPE model and tokenizer."""
    global hope_model, hope_tokenizer
    with hope_lock:
        if hope_model is None:
            print("[HOPE-REPLAY] Loading HOPE model...", flush=True)
            hope_tokenizer = AutoTokenizer.from_pretrained(HOPE_MODEL_DIR)
            smol = AutoModelForCausalLM.from_pretrained(HOPE_MODEL_DIR, torch_dtype=torch.bfloat16).to(HOPE_DEVICE)
            smol.eval()
            from hope import HOPE
            hope_model = HOPE(smol).to(HOPE_DEVICE)
            if os.path.exists(HOPE_CHECKPOINT):
                sd = torch.load(HOPE_CHECKPOINT, map_location=HOPE_DEVICE)
                try:
                    hope_model.fast_memory.load_state_dict(sd["fast_memory"])
                    print("[HOPE-REPLAY] Loaded fast memory weights", flush=True)
                except RuntimeError as e:
                    print(f"[HOPE-REPLAY] Checkpoint mismatch — starting zero-init: {e}", flush=True)
                if "slow_memory" in sd:
                    try:
                        hope_model.slow_memory.load_state_dict(sd["slow_memory"])
                    except RuntimeError as e:
                        print(f"[HOPE-REPLAY] Slow-memory mismatch — starting zero-init: {e}", flush=True)
                print("[HOPE-REPLAY] Loaded adapted weights", flush=True)
            hope_model.eval()
            print("[HOPE-REPLAY] HOPE model loaded", flush=True)
    return hope_model, hope_tokenizer


def _set_dream_state(**kwargs):
    with dream_state_lock:
        dream_state.update(kwargs)


def _unload_ollama_model():
    """Unload the Ollama embedding model to free VRAM.

    Uses the /api/generate endpoint with keep_alive=0, which unloads the model
    without stopping the Ollama service itself. Non-fatal on any error.
    """
    try:
        payload = json.dumps({"model": OLLAMA_EMBED_MODEL, "keep_alive": 0}).encode()
        req = urllib.request.Request(
            OLLAMA_HOST + "/api/generate",
            data=payload,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            resp.read()
        print(f"[HOPE-REPLAY] Unloaded Ollama model {OLLAMA_EMBED_MODEL}", file=sys.stderr)
    except Exception as e:
        print(f"[HOPE-REPLAY] Failed to unload Ollama model: {e}", file=sys.stderr)


def _terminate_proc(proc, name):
    """Terminate a subprocess gracefully, escalating to SIGKILL if needed."""
    if proc is None or proc.poll() is not None:
        return
    try:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=3)
        print(f"[HOPE-REPLAY] Terminated {name}", file=sys.stderr)
    except Exception as e:
        print(f"[HOPE-REPLAY] Failed to terminate {name}: {e}", file=sys.stderr)


def shutdown(params=None):
    """Stop all child workers, unload Ollama, and shut down the HTTP server.

    Called on SIGTERM/SIGINT (SONG's stop button sends SIGTERM) and via the
    'shutdown' JSON-RPC action. Idempotent.
    """
    global chat_proc, dream_proc
    print("[HOPE-REPLAY] Shutting down...", file=sys.stderr)

    with chat_lock:
        _terminate_proc(chat_proc, "chat worker")
        chat_proc = None

    with dream_proc_lock:
        _terminate_proc(dream_proc, "dream worker")
        dream_proc = None

    _unload_ollama_model()

    # Stop the HTTP server from a separate thread so we don't deadlock if
    # shutdown() is invoked from within a request handler.
    server = globals().get("_http_server")
    if server is not None:
        threading.Thread(target=server.shutdown, daemon=True).start()

    return {"ok": True, "message": "shutdown initiated"}


def _handle_signal(signum, frame):
    print(f"[HOPE-REPLAY] Received signal {signum}", file=sys.stderr)
    shutdown()
    # Give the server thread a moment to stop, then exit.
    sys.exit(0)


def build_dream_dataset(threshold=0.3, max_turns=100, grounding_ratio=0.25, generator=None, high_delta_threshold=0.3, high_replay=5):
    """
    Build the dream training dataset from the replay buffer.

    Retrieves high-signal turns, inverts them into Q&A pairs, and mixes in
    Wikipedia grounding to prevent catastrophic forgetting. Does NOT load the
    model or train — this is the "everything ready up to training" step.

    If `generator` is provided, it synthesizes varied questions (information
    inversion); otherwise the original user question is used verbatim.

    Returns (pairs, stats).
    """
    turns = buffer.get_high_signal_turns(threshold=threshold, limit=max_turns)
    if not turns:
        # Fall back to recent turns if no high-signal turns yet
        turns = buffer.get_recent(limit=max_turns)

    if not turns:
        return [], {"status": "no_turns", "reason": "Replay buffer is empty"}

    # Attach each turn's prior conversation history so follow-up questions
    # ("what about the second one?") are trained with the earlier turns they
    # refer to, instead of as orphaned Q&A pairs. The model has 256k context,
    # so carrying a bounded window of prior turns is cheap and correct.
    for t in turns:
        cid = t.get("conversation_id")
        ti = t.get("turn_index", 0)
        t["context"] = buffer.get_conversation_history(cid, up_to_turn_index=ti) if cid else []

    pairs = create_training_mixture(turns, WIKI_GROUNDING_PATH, grounding_ratio, generator=generator, high_delta_threshold=high_delta_threshold, high_replay=high_replay)
    if not pairs:
        return [], {"status": "no_pairs", "reason": "No invertible turns available"}

    stats = {
        "status": "ready",
        "experience_turns": len(turns),
        "experience_pairs": len([p for p in pairs if p["source"] != "wikipedia_grounding"]),
        "grounding_pairs": len([p for p in pairs if p["source"] == "wikipedia_grounding"]),
        "total_pairs": len(pairs),
        "avg_delta": round(sum(p["delta"] for p in pairs) / max(len(pairs), 1), 4),
    }
    return pairs, stats


def prepare(params):
    """
    Build the dream training dataset (inversion + grounding mix) and save it.

    This is the "ready up to actual training" step: it materializes the
    training pairs to disk so a later dream() cycle can consume them without
    re-deriving. Does NOT load the model or train.
    """
    cfg = _load_dream_config()
    threshold = params.get("threshold", cfg["threshold"])
    max_turns = params.get("max_turns", cfg["max_turns"])
    grounding_ratio = params.get("grounding_ratio", cfg["grounding_ratio"])
    min_turns = params.get("min_turns", cfg["min_turns"])
    high_delta_threshold = params.get("high_delta_threshold", cfg["high_delta_threshold"])
    high_replay = params.get("high_replay", cfg["high_replay"])

    generator = _build_generator_from_settings()
    pairs, stats = build_dream_dataset(threshold, max_turns, grounding_ratio, generator=generator, high_delta_threshold=high_delta_threshold, high_replay=high_replay)


    if stats.get("status") != "ready":
        return stats

    if len(pairs) < min_turns:
        return {
            **stats,
            "status": "insufficient_signal",
            "reason": f"Only {len(pairs)} training pairs available (need {min_turns})",
        }

    # Save the prepared dataset for later training
    try:
        with open(DREAM_DATASET_PATH, "w") as f:
            for p in pairs:
                f.write(json.dumps(p) + "\n")
    except Exception as e:
        return {"status": "error", "error": f"Failed to save dataset: {e}"}

    stats["dataset_path"] = DREAM_DATASET_PATH
    stats["saved_at"] = datetime.now(timezone.utc).isoformat()
    return stats


def dream(params):
    """Trigger dream training cycle (spawns a GPU worker subprocess).

    The worker runs under the HOPE repo venv (CUDA torch) so training hits
    the GPU. The parent (this CPU-only plugin process) just monitors it.
    """
    with dream_state_lock:
        if dream_state["running"]:
            return {"status": "already_running", "message": dream_state["message"]}
        dream_state["running"] = True
        dream_state["progress"] = 0
        dream_state["message"] = "starting"
        dream_state["result"] = None

    cfg = _load_dream_config()
    max_turns = params.get("max_turns", cfg["max_turns"])
    steps = params.get("training_steps", params.get("steps", cfg["training_steps"]))
    lr = params.get("lr", cfg["lr"])
    threshold = params.get("threshold", cfg["threshold"])
    grounding_ratio = params.get("grounding_ratio", cfg["grounding_ratio"])
    device = params.get("device", "cuda")
    slow_lr = params.get("slow_lr", cfg["slow_lr"])
    slow_period = params.get("slow_period", cfg["slow_period"])

    # Ensure a prepared dataset exists (build it if missing).
    if not os.path.exists(DREAM_DATASET_PATH):
        prep = prepare({
            "threshold": threshold,
            "max_turns": max_turns,
            "grounding_ratio": grounding_ratio,
            "min_turns": 1,
        })
        if prep.get("status") not in ("ready",):
            _set_dream_state(running=False, message="no data", result=prep)
            return prep

    cmd = [
        HOPE_VENV_PYTHON, DREAM_WORKER_PATH,
        "--dataset", DREAM_DATASET_PATH,
        "--checkpoint", HOPE_CHECKPOINT,
        "--model-dir", HOPE_MODEL_DIR,
        "--hope-root", HOPE_ROOT,
        "--steps", str(steps),
        "--lr", str(lr),
        "--device", device,
        "--slow-lr", str(slow_lr),
        "--slow-period", str(slow_period),
    ]

    def _run():
        global dream_proc
        try:
            _set_dream_state(message="launching GPU worker")
            proc = subprocess.Popen(
                cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            with dream_proc_lock:
                dream_proc = proc
            out, err = proc.communicate()
            with dream_proc_lock:
                if dream_proc is proc:
                    dream_proc = None
            out = out.strip()
            if out:
                try:
                    result = json.loads(out)
                except json.JSONDecodeError:
                    result = {"status": "error", "error": "unparseable worker output", "raw": out[:500]}
            else:
                result = {"status": "error", "error": "worker produced no output", "stderr": err[-500:]}

            if proc.returncode != 0 and result.get("status") != "complete":
                result.setdefault("status", "error")
                result.setdefault("stderr", err[-500:])

            if result.get("status") == "complete":
                _append_dream_history({
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                    **result,
                })
            _set_dream_state(running=False, progress=100, message=result.get("status", "done"), result=result)
        except Exception as e:
            print(f"[HOPE-REPLAY] Dream worker error: {e}", file=sys.stderr)
            _set_dream_state(running=False, message=f"error: {e}", result={"status": "error", "error": str(e)})

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return {"status": "started", "max_turns": max_turns, "steps": steps, "device": device}


def dream_status(params):
    """Return the current dream training state."""
    with dream_state_lock:
        return dict(dream_state)


def dream_history(params):
    """List past dream cycles with results."""
    limit = params.get("limit", 20)
    entries = []
    try:
        with open(DREAM_HISTORY_PATH, "r") as f:
            for line in f:
                try:
                    entries.append(json.loads(line.strip()))
                except json.JSONDecodeError:
                    continue
    except FileNotFoundError:
        pass
    return entries[-limit:]


def dream_configure(params):
    """Set dream defaults (threshold, max_turns, training_steps, etc.)."""
    cfg = _load_dream_config()
    for key in DREAM_DEFAULTS:
        if key in params:
            cfg[key] = params[key]
    _save_dream_config(cfg)
    return {"ok": True, "config": cfg}


def log_turn(params):
    """Log a conversation turn with correction delta computation.

    If capture is disabled, the turn is silently dropped (not written).
    """
    if not _load_settings().get("capture_enabled", True):
        return {"ok": True, "captured": False, "reason": "capture disabled"}

    conversation_id = params.get("conversation_id") or str(uuid.uuid4())
    session_id = params.get("session_id") or str(uuid.uuid4())
    turn = params.get("turn", {})
    response = params.get("response", {})

    # Compute correction delta if initial and final responses provided
    initial = response.get("initial_response", "")
    final = response.get("final_response", "")
    if initial and final:
        try:
            delta = compute_correction_delta(initial, final)
            response["correction_delta"] = delta
        except Exception as e:
            print(f"[HOPE-REPLAY] Delta computation failed: {e}", file=sys.stderr)
            response["correction_delta"] = 0.0
    elif "correction_delta" not in response:
        response["correction_delta"] = 0.0

    # Set defaults
    if "role" not in turn:
        turn["role"] = "user"
    if "role" not in response:
        response["role"] = "model"
    if "model" not in response:
        response["model"] = "hope"
    if "epistemic_state" not in response:
        response["epistemic_state"] = "confident"

    result = buffer.log_turn(conversation_id, session_id, turn, response)
    return result


def get_high_signal(params):
    """Retrieve high-signal turns for dream training."""
    since = params.get("since")
    threshold = params.get("threshold", 0.3)
    limit = params.get("limit", 50)
    return buffer.get_high_signal_turns(since=since, threshold=threshold, limit=limit)


def get_stats(params):
    """Get replay buffer statistics."""
    return buffer.get_stats()


def get_recent(params):
    """Get recent logged turns."""
    limit = params.get("limit", 10)
    return buffer.get_recent(limit)


def clear_buffer(params):
    """Clear the replay buffer (for testing)."""
    buffer.clear()
    return {"ok": True, "message": "Replay buffer cleared"}


def remove_turn(params):
    """Remove a single turn from the replay buffer by its id."""
    turn_id = params.get("id") or params.get("turn_id")
    if not turn_id:
        return {"error": "missing 'id' (turn id to remove)"}
    return buffer.remove_turn(turn_id)


def _build_generator_from_settings():
    """Build a DreamGenerator from the persisted settings."""
    settings = _load_settings()
    return DreamGenerator(settings.get("generator", {}))


def get_settings(params):
    """Return the current plugin settings (dream generator config + capture flag)."""
    return _load_settings()


def set_settings(params):
    """Update plugin settings (dream generator config + capture flag).

    Accepts a nested {"generator": {...}} dict, or flat keys merged into
    the generator config. Also accepts "capture_enabled" (bool) to toggle
    replay-buffer collection on/off.
    """
    current = _load_settings()
    gen = dict(current.get("generator", {}))

    if "generator" in params and isinstance(params["generator"], dict):
        gen.update(params["generator"])
    else:
        # Flat keys: accept any GENERATOR_DEFAULTS key.
        for key in GENERATOR_DEFAULTS:
            if key in params:
                gen[key] = params[key]

    # Coerce types
    if "num_questions" in gen:
        gen["num_questions"] = int(gen["num_questions"])
    if "max_tokens" in gen:
        gen["max_tokens"] = int(gen["max_tokens"])
    if "timeout_sec" in gen:
        gen["timeout_sec"] = float(gen["timeout_sec"])

    current["generator"] = gen

    # Capture toggle
    if "capture_enabled" in params:
        current["capture_enabled"] = bool(params["capture_enabled"])

    _save_settings(current)
    return current


def _ensure_chat_worker():
    """Spawn the persistent chat worker if not already running."""
    global chat_proc
    if chat_proc is not None and chat_proc.poll() is None:
        return chat_proc
    chat_proc = subprocess.Popen(
        [HOPE_VENV_PYTHON, CHAT_WORKER_PATH],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        text=True, bufsize=1,
    )
    # Wait for the ready signal
    ready_line = chat_proc.stdout.readline().strip()
    try:
        ready = json.loads(ready_line)
    except json.JSONDecodeError:
        ready = {}
    if not ready.get("ready"):
        err = chat_proc.stderr.read()
        chat_proc = None
        return None
    return chat_proc


def _generate_response(message, max_new=2048, temperature=0.8, top_k=50):
    """Generate a response from the HOPE model via the persistent GPU worker.

    Returns (text, error). One of them is always None.
    """
    with chat_lock:
        proc = _ensure_chat_worker()
        if proc is None:
            return None, "failed to start chat worker (GPU unavailable?)"

        req = {
            "message": message,
            "max_new_tokens": max_new,
            "temperature": temperature,
            "top_k": top_k,
        }
        proc.stdin.write(json.dumps(req) + "\n")
        proc.stdin.flush()

        line = proc.stdout.readline().strip()
        if not line:
            return None, "chat worker closed unexpectedly"

    try:
        resp = json.loads(line)
    except json.JSONDecodeError:
        return None, "unparseable chat worker output"

    if "error" in resp:
        return None, resp["error"]
    return resp.get("response", ""), None


def chat(params):
    """Generate a response from the HOPE model (persistent GPU worker)."""
    message = (params.get("message") or "").strip()
    if not message:
        return {"error": "empty message"}

    max_new = int(params.get("max_new_tokens", 2048))
    temperature = float(params.get("temperature", 0.8))
    top_k = int(params.get("top_k", 50))

    text, err = _generate_response(message, max_new, temperature, top_k)
    if err:
        return {"error": err}
    return {"response": text}


def shadow(params):
    """Shadow mode: generate HOPE's silent answer, compare to the expert's,
    and log the correction delta to the replay buffer.

    This is the sidecar's core loop. SONG fires HOPE silently alongside the
    expert model; the gap between HOPE's shadow answer and the expert's answer
    is the correction_delta signal that the dream tool later consolidates.

    If capture is disabled, the shadow answer is still generated and returned,
    but the turn is NOT logged to the replay buffer.

    Params:
        message          (str)  the user prompt
        expert_response  (str)  what the expert model actually answered
        conversation_id  (str)  optional; auto-generated if absent
        session_id       (str)  optional; auto-generated if absent
        max_new_tokens   (int)  generation length (default 2048)
        temperature      (float)
        top_k            (int)

    Returns:
        shadow_response, correction_delta, logged (buffer result)
    """
    message = (params.get("message") or "").strip()
    expert = (params.get("expert_response") or "").strip()
    if not message:
        return {"error": "empty message"}

    max_new = int(params.get("max_new_tokens", 2048))
    temperature = float(params.get("temperature", 0.8))
    top_k = int(params.get("top_k", 50))

    shadow_text, err = _generate_response(message, max_new, temperature, top_k)
    if err:
        return {"error": err}

    # Compute the correction delta between HOPE's shadow answer and the expert.
    delta = compute_correction_delta(shadow_text, expert) if expert else 0.0

    # If capture is disabled, return the shadow answer without logging.
    if not _load_settings().get("capture_enabled", True):
        return {
            "shadow_response": shadow_text,
            "correction_delta": delta,
            "logged": {"ok": True, "captured": False, "reason": "capture disabled"},
        }

    # Log the turn: initial_response = HOPE's shadow, final_response = expert.
    #
    # conversation_id is derived from session_id when not explicitly passed,
    # so turns in the same SONG workspace group into one conversation. This is
    # what makes multi-turn history reconstructable for dream training: a
    # follow-up ("what about the second one?") can be trained with the prior
    # turns it refers to, instead of as an orphaned Q&A pair. (The sidecar
    # only sends session_id, so a per-turn random conversation_id would
    # otherwise fragment every turn into its own one-turn conversation.)
    session_id = params.get("session_id") or str(uuid.uuid4())
    conversation_id = params.get("conversation_id") or f"conv-{session_id}"
    turn = {"role": "user", "content": message}
    response = {
        "role": "model",
        "model": "hope",
        "epistemic_state": "shadow",
        "initial_response": shadow_text,
        "final_response": expert,
        "correction_delta": delta,
    }
    log_result = buffer.log_turn(conversation_id, session_id, turn, response)

    return {
        "shadow_response": shadow_text,
        "correction_delta": delta,
        "logged": log_result,
    }


# Action dispatch table
ACTIONS = {
    "log_turn": log_turn,
    "get_high_signal": get_high_signal,
    "get_stats": get_stats,
    "get_recent": get_recent,
    "clear": clear_buffer,
    "remove_turn": remove_turn,
    "prepare": prepare,
    "dream": dream,
    "dream_status": dream_status,
    "dream_history": dream_history,
    "dream_configure": dream_configure,
    "get_settings": get_settings,
    "set_settings": set_settings,
    "chat": chat,
    "shadow": shadow,
    "shutdown": shutdown,
}


def execute(action, params=None):
    """Unified entry point for HOPE replay buffer operations."""
    fn = ACTIONS.get(action)
    if fn is None:
        return {"error": f"Unknown action: {action}", "hint": "Call list_actions to see available operations"}
    try:
        return fn(params or {})
    except Exception as e:
        return {"error": str(e), "hint": "Check the action parameters"}


def list_actions():
    """List all available actions."""
    return sorted(ACTIONS.keys())


DASHBOARD_PATH = os.path.join(_PLUGIN_DIR, "dashboard.html")


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        # Serve the dashboard for any GET request (the webview loads the root URL)
        try:
            with open(DASHBOARD_PATH, "rb") as f:
                body = f.read()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(body)
        except FileNotFoundError:
            self.send_response(404)
            self.send_header('Content-Type', 'text/plain')
            self.end_headers()
            self.wfile.write(b"dashboard.html not found")

    def do_HEAD(self):
        # HEAD is used by SONG's web-server readiness poll
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.end_headers()

    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0))
        req = json.loads(self.rfile.read(n))
        method = req.get('method')
        params = req.get('params', {})
        rid = req.get('id')

        if method == 'rpc.discover':
            result = {
                "methods": [
                    {
                        "name": "hope_replay.execute",
                        "description": "Unified entry point for HOPE replay buffer operations. Actions: log_turn, get_high_signal, get_stats, get_recent, clear, remove_turn, prepare, dream, dream_status, dream_history, dream_configure, get_settings, set_settings, chat, shadow, shutdown.",
                        "params": {
                            "type": "object",
                            "properties": {
                                "action": {"type": "string", "description": "Operation name"},
                                "params": {"type": "object", "description": "Action-specific parameters"}
                            },
                            "required": ["action"]
                        }
                    },
                    {
                        "name": "hope_replay.list_actions",
                        "description": "List all available actions",
                        "params": {"type": "object", "properties": {}}
                    }
                ],
                "transport": ["http"]
            }
        elif method == 'rpc.ping':
            result = {"pong": True, "timestamp": time.time()}
        elif method == 'hope_replay.execute':
            action = params.get("action")
            action_params = params.get("params", {})
            result = execute(action, action_params)
        elif method == 'hope_replay.list_actions':
            result = list_actions()
        else:
            self._reply(rid, error={"code": -32601, "message": f"Method not found: {method}"})
            return

        self._reply(rid, result=result)

    def _reply(self, rid, result=None, error=None):
        resp = {"jsonrpc": "2.0", "id": rid}
        if error is not None:
            resp["error"] = error
        else:
            resp["result"] = result
        body = json.dumps(resp).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.end_headers()

    def log_message(self, format, *args):
        print(f"[HOPE-REPLAY] {args[0]}", file=sys.stderr)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=7337)
    args = parser.parse_args()

    # Also check environment variable
    env_port = os.environ.get('Cohira_BRIDGE_PORT')
    if env_port:
        args.port = int(env_port)

    print(f"[HOPE-REPLAY] Starting on port {args.port}", file=sys.stderr)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    _http_server = server

    # Register signal handlers so SONG's stop button (SIGTERM) triggers a clean
    # shutdown: kill child workers, unload Ollama, and stop the server.
    # SIGTERM/SIGINT handlers: register only the signals this platform defines
    # (Windows has no SIGTERM; SONG terminates the process instead).
    if hasattr(signal, "SIGTERM"):
        signal.signal(signal.SIGTERM, _handle_signal)
    if hasattr(signal, "SIGINT"):
        signal.signal(signal.SIGINT, _handle_signal)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("[HOPE-REPLAY] Shutting down", file=sys.stderr)
        shutdown()
