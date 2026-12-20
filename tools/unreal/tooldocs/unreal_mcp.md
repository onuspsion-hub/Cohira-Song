# Unreal Engine — Native MCP Tools (READ THIS FIRST)

This document explains how to use Unreal's **native MCP server** — the hundreds
of typed tools that let you inspect and mutate a live editor without writing
Python by hand. If you are doing anything beyond a one-off `run_command`, this
is the path you want.

## The one thing you must understand

Unreal's MCP server runs in **"tool search" mode**. That means it does **not**
advertise its real tools (like `BlueprintTools.create` or
`SequencerTools.create_level_sequence`) in the normal tool list. Instead it
exposes exactly **three meta-tools**, and you use those three to discover and
call everything else:

| Meta-tool | What it does |
|-----------|--------------|
| `mcp_unreal-mcp_list_toolsets` | List every toolset (name + description). |
| `mcp_unreal-mcp_describe_toolset` | Return the full schema (tool names + input parameters) for ONE toolset. |
| `mcp_unreal-mcp_call_tool` | Actually run a tool by name. |

**Do not look for tools like `BlueprintTools.create` in the tool list.** They
are not there. They are dispatched server-side through `call_tool`. This is
deliberate — it keeps your context window small.

## The exact workflow (follow this every time)

### Step 1 — Find the toolset

Call `mcp_unreal-mcp_list_toolsets` to see what is registered. Each entry has a
name and a short description.

- If you already know which toolset you need (the user said "make a Blueprint"
  → the Blueprint toolset), **skip the listing** and go straight to Step 2.
- If you are unsure, list first, then pick the toolset whose description matches
  the task.

### Step 2 — Read the toolset's schema

Call `mcp_unreal-mcp_describe_toolset` with the toolset name. This returns the
tool names and their **exact input parameters**. Read this before calling
anything — do not guess parameter names.

### Step 3 — Call the tool

Call `mcp_unreal-mcp_call_tool` with:

- `toolset_name` — the toolset (e.g. `EditorToolset.SceneTools`).
- `tool_name` — the tool (e.g. `get_actors`).
- `arguments` — an object matching the schema you just read.

The result comes back on the same turn. No extra round-trip needed.

### Top-level tools (no toolset)

A small number of tools are registered directly on the MCP server (not inside a
toolset). For those, call `mcp_unreal-mcp_call_tool` with `tool_name` and
`arguments` but **omit** `toolset_name`. If you omit `toolset_name` for a tool
that actually lives in a toolset, the call is rejected — add the toolset name
and retry.

## Worked example

User: "Spawn a cube at the origin."

1. `mcp_unreal-mcp_list_toolsets` → find `EditorToolset.SceneTools`.
2. `mcp_unreal-mcp_describe_toolset("EditorToolset.SceneTools")` → see a tool
   like `spawn_actor` with params `{actor_class, location, rotation, name}`.
3. `mcp_unreal-mcp_call_tool(toolset_name="EditorToolset.SceneTools",
   tool_name="spawn_actor", arguments={"actor_class": "StaticMeshActor",
   "location": [0,0,0]})`.

## Safety rules (protect the live editor)

- **Save first, then save again.** Tell the user to save the project before any
  bulk change, and again after. MCP edits are not always undoable, especially
  across compilation boundaries. Treat anything that touches multiple assets as
  destructive.
- **Wait for compilation.** If C++ or shader compilation is in flight, tool
  calls will hang or fail confusingly. To rebuild C++ from the running editor,
  drive `LiveCodingToolset.CompileLiveCoding` and wait on its result instead of
  asking the user to switch to the IDE.
- **Control concurrent calls.** MCP accepts concurrent requests, but request
  order does not guarantee execution order. Serialize dependent calls and
  mutations that touch the same asset or editor state. Use parallel calls only
  for independent work.
- **Always check the result.** Many tools return a status that flips between
  success and failure with no exception thrown. Read the response before moving
  on. Treat anything that is not an explicit success as a stop.
- **Mind Play-in-Editor (PIE).** Editor-only tools (asset creation especially)
  behave differently while PIE is active. If a result looks wrong, check whether
  PIE is running and stop it if so.

## Project skills (Agent Skills)

A project or plugin can register **Agent Skills** — named bundles of
instructions that capture workflow knowledge you would not otherwise have
(naming conventions, folder layout, required setup, canonical multi-step
sequences). They are reached through the `AgentSkillToolset`, not through
`list_toolsets`.

Check for them whenever you start unfamiliar work in a project:

1. Call `mcp_unreal-mcp_call_tool(toolset_name="AgentSkillToolset",
   tool_name="ListSkills")` to see what skills the project registers.
2. If a skill's description looks relevant, call
   `mcp_unreal-mcp_call_tool(toolset_name="AgentSkillToolset",
   tool_name="GetSkills", arguments={"skill_name": "..."})` to load its full
   instructions, then follow them.
3. If nothing matches, fall back to the tool-discovery flow above.

A relevant project skill's instructions take precedence over your generic
defaults — it exists precisely because the project's way of doing something
differs from the obvious one.

## Troubleshooting

| Symptom | Likely cause / fix |
|---------|--------------------|
| `list_toolsets` returns nothing or errors | The editor's MCP server is not running. Enable the `ModelContextProtocol` + `AllToolsets` plugins and set `bAutoStartServer=True` (see `unreal_install.md`). |
| A tool name you expected is missing | Tool search mode hides real tools. Use `describe_toolset` to find the correct name, then `call_tool`. |
| `call_tool` rejects a toolset tool | You omitted `toolset_name`. Add it and retry. |
| A call hangs or fails oddly | C++/shader compilation may be in flight, or PIE is active. Wait for compilation / stop PIE. |
| Result looks wrong but no error | Check whether PIE is running; editor-only tools behave differently under PIE. |

## Relationship to `unreal.execute`

The JSON-RPC `unreal.execute` entry point (with its `mcp_*` actions:
`mcp_check`, `mcp_list_toolsets`, `mcp_describe_toolset`, `mcp_call_tool`) is
**equivalent** to the `mcp_unreal-mcp_*` tools above. Use whichever is more
convenient — they hit the same server. Prefer the `mcp_unreal-mcp_*` tools for
discovery-heavy work (they are first-class tools with schemas), and
`unreal.execute(action="run_command", ...)` when you need to run arbitrary
Python directly.
