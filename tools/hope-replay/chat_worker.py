#!/usr/bin/env python3
"""
Persistent chat worker for HOPE.

Loads the HOPE model (Qwen3.5-2B + fast memory) on the GPU once, then serves
generation requests over stdin/stdout as newline-delimited JSON.

Protocol (one JSON object per line):
    in:  {"message": "...", "max_new_tokens": 2048, "temperature": 0.8, "top_k": 50}
    out: {"response": "..."}  (or {"error": "..."})

The first line written to stdout is {"ready": true} once the model is loaded.
Runs under the HOPE repo venv (CUDA torch) so generation hits the GPU.
"""
import sys
import os
import json

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

HOPE_ROOT = "/media/psion/0c896b52-667c-47a4-9230-c0939cf03a04/Promise/HOPE-nested-learning"
MODEL_DIR = os.path.join(HOPE_ROOT, "models", "Qwen3.5-2B")
CHECKPOINT = os.path.join(HOPE_ROOT, "hope_qwen35_2b.pth")
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"

sys.path.insert(0, HOPE_ROOT)


def main():
    tok = AutoTokenizer.from_pretrained(MODEL_DIR)
    smol = AutoModelForCausalLM.from_pretrained(MODEL_DIR, torch_dtype=torch.bfloat16).to(DEVICE)
    smol.eval()

    from hope import HOPE
    model = HOPE(smol).to(DEVICE)
    if os.path.exists(CHECKPOINT):
        sd = torch.load(CHECKPOINT, map_location=DEVICE)
        try:
            model.fast_memory.load_state_dict(sd["fast_memory"])
            print("[chat-worker] Loaded fast memory weights", file=sys.stderr, flush=True)
        except RuntimeError as e:
            print(f"[chat-worker] Checkpoint mismatch — starting zero-init: {e}", file=sys.stderr, flush=True)
        if "slow_memory" in sd:
            try:
                model.slow_memory.load_state_dict(sd["slow_memory"])
            except RuntimeError as e:
                print(f"[chat-worker] Slow-memory mismatch — starting zero-init: {e}", file=sys.stderr, flush=True)
    model.eval()

    print(json.dumps({"ready": True, "device": DEVICE}), flush=True)

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            print(json.dumps({"error": "bad request"}), flush=True)
            continue

        message = (req.get("message") or "").strip()
        if not message:
            print(json.dumps({"error": "empty message"}), flush=True)
            continue

        max_new = int(req.get("max_new_tokens", 2048))
        temperature = float(req.get("temperature", 0.8))
        top_k = int(req.get("top_k", 50))

        # Use the model's native chat template. The old "Question:/Answer:"
        # scaffolding triggered the base model's Q&A-document chaining
        # behavior (it kept generating follow-up Q&A pairs).
        msgs = [{"role": "user", "content": message}]
        try:
            enc = tok.apply_chat_template(
                msgs, tokenize=True, add_generation_prompt=True,
                return_tensors="pt").to(DEVICE)
            ids = enc.input_ids if hasattr(enc, "input_ids") else enc
            out = model.generate(
                ids,
                max_new_tokens=max_new,
                temperature=temperature,
                top_k=top_k,
                eos_token_id=tok.eos_token_id,
            )
            new_ids = out[0][ids.shape[1]:]
            answer = tok.decode(new_ids, skip_special_tokens=True).strip()
            print(json.dumps({"response": answer}), flush=True)
        except Exception as e:
            print(json.dumps({"error": str(e)}), flush=True)


if __name__ == "__main__":
    main()
