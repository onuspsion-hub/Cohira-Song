# Audacity Tool Reference

## Contents

1. [Overview](#overview)
2. [Quick Start](#quick-start)
3. [Actions: Connection & Diagnostics](#actions-connection--diagnostics)
4. [Actions: Project & File](#actions-project--file)
5. [Actions: Selection & Navigation](#actions-selection--navigation)
6. [Actions: Effects](#actions-effects)
7. [Actions: Generators](#actions-generators)
8. [Actions: Labels](#actions-labels)
9. [Command Catalog](#command-catalog)
10. [Guidelines](#guidelines)
11. [Troubleshooting](#troubleshooting)

> **Installing Audacity or enabling scripting?** See the companion doc
> `audacity_install.md` (also auto-loaded into CodeView).

## Overview

Audacity is driven over its **named pipe** (`mod-script-pipe`), not HTTP. Every
action is invoked the same way:

```
audacity.execute(action="<name>", params={...})
```

All actions return a plain dict. Failures return `{"error": "...", "hint": "..."}`
instead of raising — always check for an `"error"` key. Successful pipe commands
return `{"ok": true, "raw": "..."}` where `raw` is Audacity's plain-text reply.

## Quick Start

```
audacity.execute(action="ping")
audacity.execute(action="import_audio", params={"path": "/home/user/audio/song.wav"})
audacity.execute(action="select_all")
audacity.execute(action="normalize", params={"peak_level": -1.0})
audacity.execute(action="export_audio", params={"path": "/home/user/audio/out.mp3"})
```

## Actions: Connection & Diagnostics

### `ping()`
Verify the pipe is live. Returns `{"ok": true, "pipe": "...", "raw": "..."}` or
an error with a hint to enable mod-script-pipe.

### `get_info()`
Return Audacity's `GetInfo:` response (raw text — parse it).

### `send_command(command)`
Send an arbitrary scripting command verbatim (escape hatch). Prefer typed actions.

## Actions: Project & File

### `import_audio(path)`
Import an audio file into the current project (`Import2:`).

### `export_audio(path, format="mp3", num_channels=2)`
Export the current project (`Export2:`). `format` is informational; the actual
format is inferred from the file extension.

### `new_project()` / `save_project(path)` / `open_project(path)`
Project lifecycle.

## Actions: Selection & Navigation

- `select_all()` / `select_none()`
- `select_time(start, end)` — select a time range in seconds.
- `zoom_in()` / `zoom_out()` / `zoom_to_selection()`

## Actions: Effects

Typed wrappers for the 10 most common effects:

| Action | Params |
|--------|--------|
| `normalize` | `peak_level=-1.0`, `remove_dc=true` |
| `amplify` | `ratio=1.0` |
| `noise_reduction` | `noise_reduction=12.0`, `sensitivity=6.0`, `frequency_smoothing=3.0` |
| `reverb` | `room_size=75.0`, `damping=50.0`, `wet_level=-1.0`, `dry_level=-1.0`, `stereo_width=100.0` |
| `echo` | `delay=1.0`, `decay=0.5` |
| `equalization` | `**params` (pass through) |
| `compressor` | `threshold=-12.0`, `ratio=2.0` |
| `fade_in` / `fade_out` | — |
| `change_speed` | `percentage=100.0` |

### `apply_effect(name, **params)`
Generic dispatcher to any effect command. `name` is the scripting command name
(e.g. `"Normalize"`, `"Amplify"`, `"Reverb"`); extra kwargs become parameters.

## Actions: Generators

- `tone(frequency=440.0, amplitude=0.8, duration=30.0)`
- `noise(amplitude=0.8, duration=30.0)`
- `silence(duration=30.0)`
- `generate(name, **params)` — generic dispatcher (Tone/Noise/Chirp/Silence).

## Actions: Labels

### `add_label(text, start=0.0, end=0.0)`
Add a label at a time position.

## Command Catalog

The full set of scripting commands is Audacity's **Scripting Reference**
(https://manual.audacityteam.org/man/scripting_reference.html). The most useful
ones, with their scripting ids:

| Scripting Id | Purpose |
|--------------|---------|
| `Import2:` | Import an audio file |
| `Export2:` | Export audio |
| `SelectAll:` / `SelectNone:` | Select everything / nothing |
| `SelectTime:` | Select a time range |
| `Normalize:` | Normalize peak level |
| `Amplify:` | Amplify by ratio |
| `NoiseReduction:` | Reduce noise |
| `Reverb:` | Add reverb |
| `Echo:` | Add echo |
| `Equalization:` | EQ |
| `Compressor:` | Dynamic range compression |
| `FadeIn:` / `FadeOut:` | Fade |
| `ChangeSpeed:` | Change speed |
| `Tone:` / `Noise:` / `Chirp:` / `Silence:` | Generate audio |
| `AddLabel:` / `SetLabel:` | Labels |
| `GetInfo:` | Project info |
| `Help:` | List commands |

Use `send_command` to invoke any of these directly, e.g.
`send_command("GetInfo:")`.

## Guidelines

- Always `ping()` at the start of a session.
- Import before editing; select before applying effects.
- Export to a real, absolute path.
- Check the `ok` flag and `raw` text in every response.
- Prefer typed actions; use `apply_effect` / `send_command` only for what they
  don't cover.
- One project at a time — don't assume multi-project state.

## Troubleshooting

- **"pipe not found"** — Audacity isn't running, or mod-script-pipe isn't
  enabled. Enable it (Edit → Preferences → Modules → mod-script-pipe → Enabled)
  and restart Audacity.
- **"Timed out"** — Audacity is busy or unresponsive; retry once, then report.
- **Non-OK response** — the command name or a parameter is wrong; check the
  Scripting Reference.
- **Effect did nothing** — you likely didn't select audio first; call
  `select_all()` or `select_time()` before the effect.
