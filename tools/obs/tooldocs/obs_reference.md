# OBS Studio Tool Reference

## Contents

1. [Overview](#overview)
2. [Quick Start](#quick-start)
3. [Actions: Connection & Diagnostics](#actions-connection--diagnostics)
4. [Actions: Scenes](#actions-scenes)
5. [Actions: Sources](#actions-sources)
6. [Actions: Recording / Streaming / Replay](#actions-recording--streaming--replay)
7. [Actions: Transitions](#actions-transitions)
8. [Request-Type Catalog](#request-type-catalog)
9. [Push Events](#push-events)
10. [Guidelines](#guidelines)
11. [Troubleshooting](#troubleshooting)

> **Enabling obs-websocket?** See the companion doc `obs_install.md`.

## Overview

OBS Studio is driven over **obs-websocket** (a WebSocket server bundled with OBS
28+). Every action is invoked the same way:

```
obs.execute(action="<name>", params={...})
```

All actions return a plain dict. Failures return `{"error": "...", "hint": "..."}`
instead of raising — always check for an `"error"` key.

## Quick Start

```
obs.execute(action="get_version")
obs.execute(action="list_scenes")
obs.execute(action="set_current_scene", params={"name": "Game"})
obs.execute(action="start_recording")
```

## Actions: Connection & Diagnostics

- `get_version()` → `GetVersion`
- `get_stats()` → `GetStats`
- `get_stream_status()` → `GetStreamStatus`
- `get_record_status()` → `GetRecordStatus`

## Actions: Scenes

- `list_scenes()` → `GetSceneList`
- `get_current_scene()` → `GetCurrentProgramScene`
- `set_current_scene(name)` → `SetCurrentProgramScene`

## Actions: Sources

- `list_sources()` → `GetInputList`
- `set_source_visible(name, visible)` → `SetSceneItemEnabled` (resolves the
  scene item id in the current scene)
- `set_source_muted(name, muted)` → `SetInputMute`
- `set_source_volume(name, volume)` → `SetInputVolume` (volume is a multiplier)

## Actions: Recording / Streaming / Replay

- `start_recording()` / `stop_recording()` / `toggle_recording()`
- `start_stream()` / `stop_stream()` / `toggle_stream()`
- `start_replay_buffer()` / `stop_replay_buffer()` / `save_replay_buffer()`

## Actions: Transitions

- `list_transitions()` → `GetSceneTransitionList`
- `set_transition(name)` → `SetCurrentSceneTransition`

## Request-Type Catalog

The full set of obs-websocket request types is documented at
https://github.com/obsproject/obs-websocket/blob/master/docs/generated/protocol.md.
The most useful ones:

| Request Type | Purpose |
|--------------|---------|
| `GetVersion` | OBS + obs-websocket version |
| `GetSceneList` | All scenes |
| `GetCurrentProgramScene` | Current scene |
| `SetCurrentProgramScene` | Switch scene |
| `GetInputList` | All inputs (sources) |
| `SetInputMute` | Mute/unmute an input |
| `SetInputVolume` | Set input volume |
| `SetSceneItemEnabled` | Show/hide a scene item |
| `StartRecord` / `StopRecord` / `ToggleRecord` | Recording |
| `StartStream` / `StopStream` / `ToggleStream` | Streaming |
| `StartReplayBuffer` / `StopReplayBuffer` / `SaveReplayBuffer` | Replay buffer |
| `GetSceneTransitionList` | Transitions |
| `SetCurrentSceneTransition` | Set transition |
| `GetStats` | Performance stats |

Use `send_request(request_type, **params)` to invoke any of these directly.

## Push Events

obs-websocket events are forwarded to Song as `obs.<EventType>` pushes. Common
ones:

- `obs.SceneChanged` — the active scene changed.
- `obs.RecordStateChanged` — recording started/stopped.
- `obs.StreamStateChanged` — streaming started/stopped.
- `obs.InputMuteStateChanged` — an input was muted/unmuted.

## Guidelines

- Always `get_version()` at the start of a session.
- List scenes/sources before referencing them by name.
- Verify after start/stop with `get_record_status()` / `get_stream_status()`.
- Confirm with the user before going live (streaming/recording is public).
- Prefer typed actions; use `send_request` only for what they don't cover.

## Troubleshooting

- **"Not connected" / "connection refused"** — obs-websocket isn't enabled, or
  OBS isn't running. Enable it (Tools → WebSocket Server Settings) and check
  `OBS_WS_PASSWORD`.
- **"request failed"** — wrong request type or params; check the protocol docs.
- **Source not found** — the source isn't in the current scene; call
  `list_sources()`.
