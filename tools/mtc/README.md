# MTC — SONG Tool

A JSON-RPC 2.0 bridge that lets AI models observe and control **MTC** (the
TradeWars 2002 helper) through the SONG desktop app.

## Architecture

```
SONG App (Electron)
  └─→ jsonRpcManager (HTTP POST + WebSocket)
        └─→ MTC bridge (app.py, port 7335)
              ├─→ HTTP JSON-RPC → MTC's native JSON-RPC server (port 7623)
              └─→ WebSocket → MTC's mtc.event push stream
```

MTC already speaks JSON-RPC 2.0 over HTTP + WebSocket, so the bridge is a thin
relay: it exposes the unified `mtc.execute(action, params)` entry point and
forwards MTC's live `mtc.event` notifications to SONG as WebSocket pushes.

## Unified Entry Point

The tool exposes a **single** `mtc.execute` method (plus `mtc.list_actions`).
The LLM reasons about what to do, then calls the right action.

```json
{"action": "get_context", "params": {}}
{"action": "query_sector", "params": {"sector": 1}}
{"action": "send_command", "params": {"command": "D"}}
```

## Files

| File | Purpose |
|------|---------|
| `app.py` | Launcher — JSON-RPC HTTP server + WebSocket push server. |
| `mtc_client.py` | MTC HTTP client + WebSocket event client. |
| `mtc_methods.py` | Action table + `mtc.execute` dispatcher. |
| `bridge_context.json` | SONG plugin manifest (with `systemPrompt` domain knowledge). |
| `requirements.txt` | Python deps (`websockets`). |
| `tooldocs/mtc_reference.md` | Full action + method reference. |
| `tooldocs/mtc_install.md` | Setup: enable JSON-RPC, set the token. |

## Model Documentation

The `tooldocs/` folder is auto-loaded into CodeView when the tool is activated.
The model reads docs on demand via `cv_get_content("tool-mtc-mtc_reference.md")`.

The `systemPrompt` field in `bridge_context.json` injects TradeWars domain
knowledge (port codes, mine types, blind-jump rule, Mombot commands) directly
into the model's context.

## Installation

1. Enable JSON-RPC in MTC (Preferences → RPC).
2. Set `MTC_RPC_TOKEN` (and optionally `MTC_RPC_URL`).
3. Launch the tool from SONG.

See `tooldocs/mtc_install.md` for full steps.
