# MoCapAnything SONG Tool

Extract motion from video into BVH-ready joint rotations using MoCapAnything V2.

## Architecture

```
┌─────────┐  JSON-RPC 2.0   ┌──────────────────────────────┐
│  SONG   │ ───────────────→ │  mocap bridge (app.py)       │
│ (model) │   HTTP :7340     │  ┌────────────────────────┐  │
└─────────┘                  │  │  mocap_methods.py       │  │
                             │  │  (async job queue)      │  │
                             │  └───────────┬────────────┘  │
                             │              │ subprocess      │
                             │  ┌───────────▼────────────┐  │
                             │  │  MoCapAnything V2      │  │
                             │  │  (venv + torch + GPU)  │  │
                             │  └────────────────────────┘  │
                             └──────────────────────────────┘
```

## How it works

1. **`app.py`** — JSON-RPC 2.0 HTTP server on the SONG-assigned port.
2. **`mocap_methods.py`** — unified `mocap.execute(action, params)` dispatcher
   with an async job queue (preprocess/extract run as background subprocesses).
3. **`install_hook.py`** — install hook. SONG runs this during `.songtool`
   install; it clones the repo, creates a venv, installs torch + deps, and
   downloads weights.

## Install

Auto-installed via the install hook (clone + venv + torch + weights). Requires
an NVIDIA GPU.

## Actions

See `tooldocs/mocapanything_reference.md` for the full action reference.

## Files

| File | Purpose |
|------|---------|
| `app.py` | JSON-RPC server (entry point) |
| `mocap_methods.py` | Action dispatcher + async job queue |
| `install_hook.py` | Install hook (clone + venv + weights) |
| `bridge_context.json` | SONG manifest + system prompt |
| `manifest.json` | SONG tool manifest |
| `tooldocs/mocapanything_reference.md` | Action reference |
| `tooldocs/mocapanything_install.md` | Install playbook |
