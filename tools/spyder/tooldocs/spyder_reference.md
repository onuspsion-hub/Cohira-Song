# Spyder Reference — SONG Bridge Actions

This is the authoritative reference for the `spyder.execute(action, params)`
entry point. Every action below is reachable through the unified dispatcher.

## Editor

| Action | Params | Returns |
|--------|--------|---------|
| `open_file` | `filename` | `{success, filename}` |
| `get_text` | `filename?` | `{filename, text}` |
| `set_text` | `text`, `filename?` | `{success, filename}` |
| `save` | `filename?` | `{success, filename}` |
| `get_cursor` | — | `{line, position}` |
| `set_cursor` | `line`, `column?` | `{success, line, column}` |
| `go_to_line` | `line` | `{success, line}` |
| `get_selection` | — | `{selection}` |
| `get_filenames` | — | `{filenames}` |
| `new_file` | `filename?` | `{success, filename}` |

## IPython Console

| Action | Params | Returns |
|--------|--------|---------|
| `execute` | `code`, `silent?`, `timeout?` | `{text, result, data, error}` |
| `get_value` | `name` | `{name, repr}` |
| `restart_kernel` | — | `{success}` |
| `run_file` | `filename` | `{success, filename}` |
| `run_cell` | — | `{success}` |
| `run_selection` | — | `{success}` |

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
| `profile_file` | `filename?` | `{success, filename}` |

## File Explorer

| Action | Params | Returns |
|--------|--------|---------|
| `get_current_dir` | — | `{folder}` |
| `refresh_files` | — | `{success}` |

## Workflows

### Edit a file
```
open_file(filename) -> get_text() -> set_text(text) -> save()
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
