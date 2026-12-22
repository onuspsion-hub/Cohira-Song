# Spyder Reference — SONG Bridge Actions

This is the authoritative reference for the `spyder.execute(action, params)`
entry point. Every action below is reachable through the unified dispatcher.

## Editor

| Action | Params | Returns |
|--------|--------|---------|
| `open_file` | `filename`, `line?` | `{success, filename}` |
| `get_text` | `filename?` | `{filename, text}` |
| `set_text` | `text`, `filename?` | `{success, filename}` |
| `save` | `filename?`, `path?` | `{success, filename}` |
| `get_cursor` | — | `{line, column, position}` |
| `set_cursor` | `line`, `column?` | `{success, line, column}` |
| `go_to_line` | `line` | `{success, line}` |
| `get_selection` | — | `{selection}` |
| `get_filenames` | — | `{filenames}` |
| `new_file` | `filename?` | `{success, filename}` |

### Saving an untitled buffer

`save` will **never** open Spyder's "Save file" dialog: it is modal on the Qt
main thread, and every bridge call is marshalled onto that same thread, so a
dialog left waiting freezes the whole bridge until someone clicks it. If the
current buffer has never been written to disk, `save` returns

```json
{"error": "... would open Spyder's modal Save-As dialog ...", "untitled": true}
```

Instead of retrying, call `save` with a target path:

```
new_file() -> set_text(text="...") -> save(path="/tmp/my_script.py")
```

That writes the file and re-points the editor at it, so later `save()` calls
write in place.

## IPython Console

| Action | Params | Returns |
|--------|--------|---------|
| `execute` | `code`, `silent?`, `timeout?` | `{text, result, data, error}` |
| `get_value` | `name` | `{name, repr}` |
| `restart_kernel` | — | `{success}` |
| `run_file` | `filename`, `wdir?`, `args?`, `post_mortem?` | `{success, filename, wdir}` |
| `run_cell` | — | `{success, filename, code}` |
| `run_selection` | — | `{success, code}` |

`execute` runs on the Qt main thread through a nested event loop, so the UI
stays responsive and other bridge calls keep working while a slow cell runs.
If the kernel does not report idle before `timeout`, the result carries
`timed_out: true` and a `hint` — call `restart_kernel` if it is stuck.

`run_cell` runs the cell under the cursor as extracted from the editor, so it
works for unsaved buffers too. `run_selection` needs a non-empty selection.

## Variable Explorer

| Action | Params | Returns |
|--------|--------|---------|
| `list_variables` | — | `{variables: {name: type}}` |
| `get_variable` | `name` | `{name, repr}` |
| `set_variable` | `name`, `value` | `{text, error}` |
| `refresh_variables` | — | `{success}` |

## Debugger

| Action | Params | Returns |
|--------|--------|---------|
| `debug_file` | `filename?` | `{success, filename}` |
| `debug_command` | `command` | `{success, command}` |
| `debug_state` | — | `{state}` |
| `list_breakpoints` | — | `{breakpoints}` |
| `set_breakpoint` | `line?`, `filename?`, `condition?` | `{success, breakpoints}` |
| `clear_breakpoints` | — | `{success}` |

`debug_command` accepts the standard pdb commands: `continue`, `next`, `step`,
`return`, `quit`, `where`, `up`, `down`, `print <expr>`, etc.

## Profiler

| Action | Params | Returns |
|--------|--------|---------|
| `profile_file` | `filename?`, `wdir?` | `{success, filename}` |

`debug_file` and `profile_file` start a debug/profile run of the file in the
console (via `run_script(method='debugfile'|'profilefile')`). Follow with
`debug_command` / `debug_state` for a debug session.

## File Explorer

| Action | Params | Returns |
|--------|--------|---------|
| `get_current_dir` | — | `{folder}` |
| `refresh_files` | — | `{success}` |

## Window control (SONG panel embedding)

SONG embeds the Spyder window into its panel by calling these JSON-RPC methods
on the endpoint directly (not through `spyder.execute`). The same handlers are
also reachable as `window_*` actions via `spyder.execute`.

| Method | Params | Returns |
|--------|--------|---------|
| `window.embed` | `x`, `y`, `width`, `height`, `frameless?`, `alwaysOnTop?` | `{success, embed_config, frame_margins}` |
| `window.set_position` | `x`, `y`, `width`, `height` | `{success, x, y, width, height}` |
| `window.set_decorations` | `hidden` | `{success, decorations_hidden}` |
| `window.set_always_on_top` | `enabled` | `{success, always_on_top, via}` |
| `window.release` | — | `{success, released}` |

`window.embed` strips the titlebar, places the window at the given bounds and
keeps it on top. The geometry is re-applied after the frame is removed and
converges on the measured outer rect, because the frame margins are stale for
a moment after a flag change.

`window.set_always_on_top` toggles in place via Qt's own
`QWindow.setFlags(WindowStaysOnTopHint)` on the window handle. That changes
the flag on the **existing** native window, so it works the same on X11,
Windows and macOS, and it does not recreate the window or steal focus —
cheap enough for SONG to call on every focus change. (`QWidget.setWindowFlags()`
would destroy and recreate the native window, which is what made an earlier
attempt flicker.) `via` is always `"qt"`.

`window_get_geometry` (via `spyder.execute`) returns the current outer rect.

## Workflows

### Edit a file
```
open_file(filename) -> get_text() -> set_text(text) -> save()
```

### Create a new file (never call save() on an untitled buffer)
```
new_file() -> set_text(text="...") -> save(path="/tmp/new_script.py")
```

### Run code and read output
```
execute(code="import pandas as pd; df = pd.DataFrame({'a':[1,2,3]}); print(df)")
```

### Inspect a variable
```
list_variables() -> get_variable(name="df")
```

### Debug a script
```
open_file(filename) -> set_breakpoint(line=10) -> debug_file(filename)
-> debug_command(command="continue") -> debug_state()
```

### Profile a script
```
open_file(filename) -> profile_file(filename)
```
