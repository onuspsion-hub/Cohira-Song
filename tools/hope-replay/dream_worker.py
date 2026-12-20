#!/usr/bin/env python3
"""
HOPE Dream Training Worker — standalone GPU training process.

This script is spawned by app.py's dream() action as a SUBPROCESS using the
HOPE repo's venv Python (which has CUDA torch), because the plugin venv is
CPU-only. It:

  1. Loads the prepared dream dataset (dream_dataset.jsonl) — or builds it
     from the replay buffer if not present.
  2. Loads the HOPE model (Qwen3.5-2B + fast memory) on the GPU.
  3. Fine-tunes the fast memory (fast tier) AND a second, separate slow
     memory (slow tier) at two different update frequencies — the "second
     timescale" from the medium-term plan (Item 1, Option B). The base
     transformer stays frozen.
  4. Saves the adapted weights to the checkpoint.
  5. Writes a JSON result to stdout (the parent parses it).

Two-timescale update (Item 1, Option B):
  - FAST tier: the fast-memory projections/gates. LR 1e-4, updates every step.
  - SLOW tier: a SECOND, separate fast-weight memory (slow_memory). LR 1e-5,
    updates every `--slow-period` steps on gradients averaged across the
    period. This is the paper's "multi-frequency update" idea transplanted
    onto the graft: a slow, low-LR drift that consolidates without disturbing
    the frozen base's coherence.

Training format:
  Each Q&A pair is rendered with the base model's NATIVE chat template
  (tokenizer.apply_chat_template) as a full user -> assistant exchange, so the
  fast memory learns to produce answers in the same format the model uses at
  inference time. The old "Question:/Answer:" scaffolding is gone — it
  triggered the base model's Q&A-document chaining behavior.

Usage:
    <HOPE_VENV>/python dream_worker.py \
        --dataset /path/to/dream_dataset.jsonl \
        --checkpoint /path/to/hope_qwen35_2b.pth \
        --model-dir /path/to/models/Qwen3.5-2B \
        --hope-root /path/to/HOPE-nested-learning \
        --steps 10000 --lr 1e-4 --device cuda \
        --slow-lr 1e-5 --slow-period 8
"""
import argparse
import json
import os
import sys
import time


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dataset", required=True)
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--model-dir", required=True)
    parser.add_argument("--hope-root", required=True)
    parser.add_argument("--steps", type=int, default=10000)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--device", default="cuda")
    parser.add_argument("--max-length", type=int, default=1024)
    # Item 1: slow-tier (second timescale) knobs.
    parser.add_argument("--slow-lr", type=float, default=1e-5)
    parser.add_argument("--slow-period", type=int, default=8)
    args = parser.parse_args()

    # Make hope importable
    sys.path.insert(0, args.hope_root)

    # Reduce CUDA fragmentation (the fast-memory scan allocates many small
    # float32 intermediates; expandable segments lets the allocator reuse them).
    os.environ.setdefault("PYTORCH_CUDA_ALLOC_CONF", "expandable_segments:True")

    import torch
    import torch.nn.functional as F
    from transformers import AutoModelForCausalLM, AutoTokenizer

    device = args.device
    if device == "cuda" and not torch.cuda.is_available():
        device = "cpu"
        print("[dream-worker] CUDA not available, falling back to CPU", file=sys.stderr)

    # 1. Load the dataset as raw (question, answer) pairs.
    if not os.path.exists(args.dataset):
        emit({"status": "error", "error": f"Dataset not found: {args.dataset}"})
        return 1

    pairs = []
    with open(args.dataset, "r") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            try:
                rec = json.loads(line)
            except json.JSONDecodeError:
                continue
            q = rec.get("question", "")
            a = rec.get("answer", "")
            ctx = rec.get("context", [])
            if q and a:
                pairs.append((q, a, ctx))

    if not pairs:
        emit({"status": "error", "error": "Dataset contained no usable examples"})
        return 1

    print(f"[dream-worker] Loaded {len(pairs)} pairs", file=sys.stderr)

    # 2. Load the tokenizer + model on the target device.
    print(f"[dream-worker] Loading model on {device}...", file=sys.stderr)
    tokenizer = AutoTokenizer.from_pretrained(args.model_dir)
    smol = AutoModelForCausalLM.from_pretrained(
        args.model_dir, torch_dtype=torch.bfloat16).to(device)
    smol.eval()

    from hope import HOPE
    model = HOPE(smol).to(device)
    if os.path.exists(args.checkpoint):
        sd = torch.load(args.checkpoint, map_location=device)
        try:
            model.fast_memory.load_state_dict(sd["fast_memory"])
            print("[dream-worker] Loaded fast memory weights", file=sys.stderr)
        except RuntimeError as e:
            print(f"[dream-worker] Checkpoint mismatch — starting zero-init: {e}", file=sys.stderr)
        # Load the slow memory if a previous cycle saved it.
        if "slow_memory" in sd:
            try:
                model.slow_memory.load_state_dict(sd["slow_memory"])
                print("[dream-worker] Loaded slow-memory weights", file=sys.stderr)
            except RuntimeError as e:
                print(f"[dream-worker] Slow-memory mismatch — starting zero-init: {e}", file=sys.stderr)
        print("[dream-worker] Loaded adapted weights", file=sys.stderr)
    model.eval()

    # 2b. Format each pair with the model's NATIVE chat template as a full
    #     user -> assistant exchange. This is what the model sees at
    #     inference, so the fast memory learns the right format.
    examples = []
    for q, a, ctx in pairs:
        # Prepend the prior conversation turns (context) so a follow-up
        # question is trained with the earlier turns it refers to. Context is
        # a list of {"role", "content"} messages already normalized by
        # ReplayBuffer.get_conversation_history().
        msgs = list(ctx) if ctx else []
        msgs.append({"role": "user", "content": q})
        msgs.append({"role": "assistant", "content": a})
        text = tokenizer.apply_chat_template(
            msgs, tokenize=False, add_generation_prompt=False)
        examples.append({"text": text})

    print(f"[dream-worker] Formatted {len(examples)} examples (native chat template)",
          file=sys.stderr)

    # 3. Partition parameters into fast + slow tiers.
    #    Freeze everything first, then unfreeze the two tiers explicitly.
    for p in model.parameters():
        p.requires_grad = False

    # FAST tier: the fast-memory layer (projections + gates + output).
    for p in model.fast_memory.parameters():
        p.requires_grad = True
    fast_params = list(model.fast_memory.parameters())

    # SLOW tier: the SECOND, separate slow memory (not a base layer).
    for p in model.slow_memory.parameters():
        p.requires_grad = True
    slow_params = list(model.slow_memory.parameters())
    slow_names = [f"slow_memory.{n}" for n, _ in model.slow_memory.named_parameters()]

    if not fast_params:
        emit({"status": "error", "error": "No trainable fast-memory params"})
        return 1

    n_fast = sum(p.numel() for p in fast_params)
    n_slow = sum(p.numel() for p in slow_params)
    print(f"[dream-worker] FAST tier: {n_fast/1e6:.2f}M params (LR {args.lr}, period 1)",
          file=sys.stderr)
    print(f"[dream-worker] SLOW tier: {n_slow/1e6:.2f}M params (LR {args.slow_lr}, "
          f"period {args.slow_period})", file=sys.stderr)

    fast_opt = torch.optim.AdamW(fast_params, lr=args.lr, weight_decay=0.01)
    slow_opt = torch.optim.AdamW(slow_params, lr=args.slow_lr, weight_decay=0.01) \
        if slow_params else None

    # Slow-tier gradient accumulation buffers (mirror train_hope.py's nested
    # update: harvest every step, apply the averaged gradient every period).
    slow_grad_buffers = [torch.zeros_like(p) for p in slow_params]
    slow_counter = 0

    # Snapshot slow weights to report the total drift at the end.
    slow_start = {name: p.detach().clone() for name, p in zip(slow_names, slow_params)}

    model.train()

    # 4. Train
    total_loss = 0.0
    t0 = time.time()
    for step in range(args.steps):
        example = examples[step % len(examples)]
        text = example["text"]
        tokens = tokenizer.encode(
            text, return_tensors="pt", truncation=True,
            max_length=args.max_length).to(device)
        # If the example exceeds max_length, keep the END (the answer) rather
        # than the start (the context). Truncating from the left preserves the
        # assistant answer the model is meant to learn; truncating from the
        # right would drop it and train on context alone.
        if tokens.size(1) > args.max_length:
            tokens = tokens[:, -args.max_length:]
        inputs = tokens[:, :-1]
        targets = tokens[:, 1:]

        fast_opt.zero_grad(set_to_none=True)
        if slow_opt is not None:
            slow_opt.zero_grad(set_to_none=True)

        logits, _, _ = model(inputs)
        loss = F.cross_entropy(
            logits.reshape(-1, logits.size(-1)), targets.reshape(-1))
        loss.backward()

        # FAST tier: clip + step every step.
        torch.nn.utils.clip_grad_norm_(fast_params, 1.0)
        fast_opt.step()

        # SLOW tier: accumulate, then step every `slow_period` steps.
        if slow_opt is not None:
            for buf, p in zip(slow_grad_buffers, slow_params):
                if p.grad is not None:
                    buf.add_(p.grad)
            slow_counter += 1
            if slow_counter >= args.slow_period:
                for buf, p in zip(slow_grad_buffers, slow_params):
                    p.grad = buf.div_(args.slow_period)
                torch.nn.utils.clip_grad_norm_(slow_params, 1.0)
                slow_opt.step()
                slow_grad_buffers = [torch.zeros_like(p) for p in slow_params]
                slow_counter = 0

        total_loss += loss.item()
        if step % 10 == 0 or step == args.steps - 1:
            print(f"[dream-worker] step {step}/{args.steps}, loss {loss.item():.4f}",
                  file=sys.stderr)

    avg_loss = total_loss / args.steps
    elapsed = time.time() - t0

    # Report slow-tier drift (norm of weight delta) for validation.
    slow_drift = 0.0
    if slow_params:
        for name, p in zip(slow_names, slow_params):
            slow_drift += (p.detach() - slow_start[name]).float().norm().item() ** 2
        slow_drift = slow_drift ** 0.5

    # 5. Save checkpoint (fast memory + slow memory).
    ckpt = {
        "fast_memory": model.fast_memory.state_dict(),
        "slow_memory": model.slow_memory.state_dict(),
    }
    torch.save(ckpt, args.checkpoint)
    print(f"[dream-worker] Saved checkpoint to {args.checkpoint}", file=sys.stderr)

    emit({
        "status": "complete",
        "examples": len(examples),
        "steps": args.steps,
        "avg_loss": round(avg_loss, 4),
        "device": device,
        "elapsed_sec": round(elapsed, 2),
        "fast_params": n_fast,
        "slow_params": n_slow,
        "slow_drift": round(slow_drift, 6),
    })
    return 0


def emit(result):
    """Write the JSON result to stdout (single line, parent parses it)."""
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    sys.exit(main())
