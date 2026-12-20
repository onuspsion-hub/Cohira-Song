# MTC Bridge — Action & Method Reference

This tool drives MTC (the TradeWars 2002 helper) through its native JSON-RPC 2.0
server. It connects to MTC over HTTP POST (requests) and WebSocket (live event
subscription).

## Calling convention

Single entry point:

```
mtc.execute(action, params)
```

Plus `mtc.list_actions` to enumerate everything. All actions return plain
JSON-serializable data; errors return `{"error": "...", "hint": "..."}`.

## Actions

### Connection / diagnostics

| Action | Params | Notes |
|--------|--------|-------|
| `check_connection` | — | Verify the RPC link + auth. Call first. |
| `get_capabilities` | — | MTC's capabilities + method list. |

### Context / observation (read-only)

| Action | Params | Notes |
|--------|--------|-------|
| `get_context` | `recent_event_count` (default 80) | Full live snapshot: trader, sector, credits, fighters, shields, holds, bot, players, scripts, recent events, copilot rec. |
| `get_copilot_recommendation` | `recent_event_count` (default 80) | MTC's deterministic next-action suggestion. |
| `get_recent_events` | `limit` (default 120), `include_ansi` (default false) | Recent server lines, prompts, inputs. |
| `query_sector` | `sector` | Known DB details: warps, port, planets, mines, ships. |
| `list_scripts` | — | Running scripts. |

### Actions (approval-gated by MTC)

| Action | Params | Notes |
|--------|--------|-------|
| `propose_command` | `command` | Draft a command for review — does NOT send. |
| `send_command` | `command`, `append_enter` (default true) | Send raw terminal input to the game. |
| `run_mombot_command` | `command` | Native Mombot command (`t 1234` twarp, `m 1234` mow). |
| `run_script` | `script` | Load/run a script by name or path. |
| `stop_script` | `id` or `name` | Stop a running script. |

## Underlying MTC JSON-RPC methods

Each action maps to one MTC method (see `Source/MTC/Rpc/MtcJsonRpcServer.cs`):

| MTC method | Purpose |
|------------|---------|
| `rpc.discover` / `mtc.getCapabilities` | Capabilities + method list. |
| `mtc.getContext` | Full game context snapshot. |
| `mtc.getCopilotRecommendation` | Deterministic copilot recommendation. |
| `mtc.getRecentEvents` | Recent events (limit, includeAnsi). |
| `mtc.querySector` / `mtc.getSector` | Sector snapshot. |
| `mtc.listScripts` | Running scripts. |
| `mtc.subscribe` / `mtc.unsubscribe` | WebSocket-only event subscription. |
| `mtc.proposeCommand` | Draft a command (no send). |
| `mtc.sendCommand` | Send raw terminal input. |
| `mtc.runMombotCommand` | Native Mombot command. |
| `mtc.runScript` / `mtc.stopScript` | Script control. |

## Live events (WebSocket push)

MTC pushes `mtc.event` notifications over WebSocket. The bridge forwards them to
SONG as `mtc.event` pushes. Event kinds:

| Kind | Meaning |
|------|---------|
| `ServerLine` | A line of server output. |
| `ServerPrompt` | The server is waiting for input. |
| `ClientInput` | Input sent to the game. |
| `Connected` / `Disconnected` | Game connection state. |
| `CurrentSectorChanged` | The ship moved to a new sector. |
| `ShipStatus` | Ship status update (metadata attached). |
| `System` | System-level event. |

Each event carries: `Timestamp`, `GameName`, `Kind`, `PlainText`, `AnsiText`,
`CurrentSector`, `PromptSurface`, `Metadata`.

## Approval levels

MTC gates actions by an approval level (Preferences → RPC):

| Level | Behavior |
|-------|----------|
| `read-only` | All actions disabled. |
| `approve-actions` (default) | Actions require player approval. |
| `full-automation` | Actions run without approval. |

If an action returns an approval error, tell the user to raise the level in MTC.

## TradeWars domain notes

- Port codes are buy/sell patterns in Fuel Ore, Organics, Equipment order.
  `B` = port buys from you, `S` = port sells to you. Example: `SSB` = sells Fuel
  Ore, sells Organics, buys Equipment.
- Limpet mines are tracking mines (attach and report movement; no damage to the
  attached ship). Armid mines are explosive sector mines.
- A sector anomaly is a sensor/navigation signal, not random damage.
- Alignment does not increase warp cost or cause random-warp lockups.
- Blind TransWarp jumps are always declined with `N`.
- Mombot `t`/`twarp` and `m`/`mow` are bot commands, not server movement prompts.
