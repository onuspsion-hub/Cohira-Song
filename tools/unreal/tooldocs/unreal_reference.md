# Unreal Engine Bridge — Action Reference

This tool drives Unreal Engine through SONG's JSON-RPC framework. It connects to
a **running editor** via the Python Editor Script Plugin's **Remote Execution**
(TCP 6776), and can also run **headless** `UnrealEditor-Cmd -ExecutePythonScript`
batch jobs.

## Calling convention

Single entry point:

```
unreal.execute(action, params)
```

Plus `unreal.list_actions` to enumerate everything. All actions return plain
JSON-serializable data; errors return `{"error": "...", "hint": "..."}`.

## Actions

### Connection / diagnostics

| Action | Params | Notes |
|--------|--------|-------|
| `check_connection` | — | Discover a running editor node + open a command connection. Call first. |

### Interactive (Remote Execution)

| Action | Params | Notes |
|--------|--------|-------|
| `run_command` | `command`, `unattended`, `exec_mode` | Run arbitrary Python in the editor. The universal escape hatch. |
| `run_file` | `path`, `unattended` | Run a local `.py` file in the editor. |
| `spawn_actor` | `actor_class`, `name`, `location`, `rotation` | Spawn an actor in the current level. |
| `import_asset` | `path`, `destination` | Import an asset file into the content browser. |
| `save_all` | — | Save all dirty packages. |

### Async jobs (WebSocket push on completion)

| Action | Params | Notes |
|--------|--------|-------|
| `build_lighting` | `timeout` | Build lighting for the current level. SLOW — async. |
| `run_headless` | `script_path`, `project`, `timeout` | Run a script via `UnrealEditor-Cmd -ExecutePythonScript`. Async. |

### Job management

| Action | Params | Notes |
|--------|--------|-------|
| `get_job_status` | `job_id` | `{job_id, status, action, result}`; status ∈ queued/running/completed/failed/cancelled. |
| `list_jobs` | — | List all async jobs. |
| `cancel_job` | `job_id` | Cancel a queued job. |

## The `unreal` Python API (cheat-sheet)

`run_command` gives you the full `unreal` module. Common entry points:

```python
import unreal

# Engine / system
unreal.SystemLibrary.get_engine_version()
unreal.SystemLibrary.get_project_directory()

# Level / actors
unreal.EditorLevelLibrary.get_all_level_actors()
unreal.EditorLevelLibrary.spawn_actor_from_class(cls, location, rotation)
unreal.EditorLevelLibrary.get_selected_level_actors()

# Assets
unreal.EditorAssetLibrary.list_assets("/Game")
unreal.EditorAssetLibrary.load_asset("/Game/MyAsset")
unreal.EditorAssetLibrary.rename_asset(old, new)
unreal.EditorAssetLibrary.delete_asset(path)

# Asset tools (import)
unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([...])

# Save
unreal.EditorLoadingAndSavingUtils.save_dirty_packages(save_map, save_content)

# Build lighting
unreal.EditorLevelLibrary.build_lighting()

# Editor utility
unreal.EditorUtilityLibrary.get_selected_assets()
```

## `exec_mode` values

The Remote Execution protocol supports three command modes:

- `ExecuteFile` (default) — run the command as a script file (multi-line, no return value).
- `ExecuteStatement` — run a single statement.
- `EvaluateStatement` — run a single expression and return its value.

## Environment variables

| Var | Default | Purpose |
|-----|---------|---------|
| `UE_EDITOR_CMD` | (see app.py) | Path to `UnrealEditor-Cmd` for headless runs. |
| `UE_MULTICAST_GROUP` | `239.0.0.1` | Remote Execution multicast group. |
| `UE_MULTICAST_BIND` | `0.0.0.0` | Multicast bind address. |
| `UE_COMMAND_ENDPOINT` | `127.0.0.1:6776` | Command endpoint. |
| `UE_NODE_ID` | — | Connect to a specific node id (skip discovery). |

## Native MCP tools (`mcp_unreal-mcp_*`)

When the editor's **ModelContextProtocol** plugin is enabled (see
`unreal_install.md`), SONG connects to it directly and surfaces its tools as
`mcp_unreal-mcp_*`. Because the server runs in "tool search" mode, the exposed
tools are the three meta-tools:

- `mcp_unreal-mcp_list_toolsets` — list every toolset (name + description).
- `mcp_unreal-mcp_describe_toolset` — full schema for one toolset.
- `mcp_unreal-mcp_call_tool` — dispatch a real tool by name (optionally scoped
  to a toolset, e.g. `EditorToolset.SceneTools`).

**The full workflow, safety rules, and worked examples are in
`unreal_mcp.md` — read that before using MCP tools.** The short version:

1. `list_toolsets` → find the toolset.
2. `describe_toolset` → read the exact tool names + parameters.
3. `call_tool` → run the tool with `toolset_name`, `tool_name`, `arguments`.

Real tools (e.g. `BlueprintTools.create`) are **not** in the tool list — they
are dispatched server-side through `call_tool`. Do not look for them directly.

The legacy `mcp_*` actions on `unreal.execute` (`mcp_check`, `mcp_list_toolsets`,
`mcp_describe_toolset`, `mcp_call_tool`) remain available and are equivalent to
these — use whichever is more convenient.
