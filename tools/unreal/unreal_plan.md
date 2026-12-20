# Plan: Unreal Engine tool for SONG

## Goal

Build a SONG external tool (`tools/unreal/`) that lets the AI (and the user)
drive **Unreal Engine** — the editor and its Python scripting layer — through
SONG's JSON-RPC tool framework.

The tool is a **thin bridge** between two protocols:

```
┌──────────┐  JSON-RPC 2.0 over HTTP   ┌──────────────────┐  Remote Execution (TCP)  ┌───────────────┐
│   SONG   │ ────────────────────────→ │   unreal bridge   │ ──────────────────────→ │ Unreal Editor │
│  (model) │ ←──────────────────────── │  (Python, our tool)│ ←────────────────────── │ (Python plugin)│
└──────────┘                           └───────��──────────┘                         └───────────────┘
```

- **SONG side:** standard JSON-RPC 2.0 HTTP server + WebSocket push (same as
  every other tool; the ComfyUI tool is the reference implementation).
- **Unreal side:** the **Remote Execution** feature of Unreal's *Python Editor
  Script Plugin* — a TCP server the editor runs (default port **6776**) that
  lets an external process execute arbitrary Python *inside* the editor.

This is the **OBS pattern**, not the Blender pattern: no in-app server to
install, no C++ to compile. Unreal already ships the server; we ship the client.

---

## Key facts (verified against Epic docs + community sources)

### 1. The Python Editor Script Plugin

Unreal embeds a Python interpreter in the editor via the **Python Editor Script
Plugin** (bundled with the engine, enabled per-project). Once enabled, the
editor exposes the full `unreal` module — `unreal.EditorAssetLibrary`,
`unreal.EditorLevelLibrary`, `unreal.EditorActorSubsystem`, etc. — the entire
Python API surface documented at the Python API reference.

### 2. Remote Execution (the bridge channel)

The plugin has a **Remote Execution** mode:

- **Enable:** Project Settings → Plugins → Python → tick **"Enable Remote
  Execution?"**. Default multicast group endpoint `239.0.0.1:6766`, command
  endpoint `127.0.0.1:6776`.
- **How it works:** the editor listens on a TCP command port and advertises
  itself via multicast. An external client discovers the node, opens a command
  connection, and sends `command` / `command_file` / `ping` / `get_name`
  messages. The editor executes the Python and returns output.
- **The client is already written for us:** Unreal ships
  `remote_execution.py` at
  `Engine/Plugins/Experimental/PythonScriptPlugin/Content/Python/remote_execution.py`.
  It exposes a `RemoteExecution` class with `start()`, `open_command_connection()`,
  `run_command()`, `run_file()`, `close()`, etc. **Decision: vendor this file**
  rather than reimplement the wire protocol.

### 3. Remote Control API does NOT run arbitrary Python

Unreal's Remote Control API (HTTP) can call exposed functions/objects but does
**not** support arbitrary Python script execution. Remote Execution is the
correct channel for "run this Python in the editor."

### 4. Headless / batch execution

The editor binary supports `-ExecutePythonScript=<path>` (and
`-ExecCmds="py <code>"`) to run a script on startup and exit. **Decision:
expose this** as a separate batch path for headless automation (asset
processing, builds) that doesn't require a live editor session.

---

## Locked-in decisions

| Question | Decision |
|----------|----------|
| Tool id | **`unreal`** |
| Client approach | **Vendor the engine's `remote_execution.py`** (no protocol reimplementation) |
| Async jobs | **Yes — WebSocket push** (bakes/lighting builds take forever) |
| Headless mode | **Expose `-ExecutePythonScript`** batch execution |

---

## Directory layout

```
tools/unreal/
├── bridge_context.json     # manifest (id, systemPrompt, methods, …)
├── app.py                  # entry: JSON-RPC HTTP+WS server + launcher
├── unreal_http_server.py   # asyncio JSON-RPC HTTP + WebSocket push (ComfyUI-style)
├── unreal_methods.py       # unified action dispatch (unreal.execute / list_actions)
├── unreal_client.py        # wraps vendored remote_execution.py (connect, run, batch)
├── remote_execution.py     # VENDORED from Unreal engine (RemoteExecution class)
├── requirements.txt        # websockets (for push) — remote_execution.py is stdlib-only
└── tooldocs/
    ├── unreal_reference.md # full action reference + Python API cheat-sheet
    ├── unreal_examples.md  # worked flows (spawn, import, build, batch)
    └── unreal_install.md   # enable plugin + remote execution, troubleshooting
```

---

## The manifest (`bridge_context.json`)

```json
{
  "id": "unreal",
  "name": "Unreal Engine",
  "version": "1.0.0",
  "description": "Drive Unreal Engine via its Python Editor Script Plugin. Run Python in the editor (Remote Execution), spawn/import assets, trigger lighting builds, and run headless -ExecutePythonScript batch jobs.",
  "author": "SONG Tools",
  "entry": "app.py",
  "type": "bridge",
  "port": 7336,
  "endpointId": "unreal",
  "windowType": "none",
  "capabilities": ["game_engine", "3d_editor", "python_scripting", "asset_pipeline", "build_automation"],
  "systemPrompt": "…(see §systemPrompt)…",
  "quick_start": "Call unreal.execute(action=\"check_connection\") to verify the editor is reachable, then unreal.execute(action=\"run_command\", params={\"command\": \"print('hello')\"}).",
  "pre_check": "rpc.ping",
  "methods": {
    "unreal.execute": { "desc": "Unified entry point", "params": { "action": "string", "params": "object" } }
  },
  "dependencies": ["websockets"],
  "install_notes": "Requires Unreal Engine with the Python Editor Script Plugin enabled and Remote Execution turned on. See tooldocs/unreal_install.md."
}
```

---

## Action surface (`unreal.execute(action, params)`)

Unified entry point + `unreal.list_actions`. Grouped:

### Connection / diagnostics
- `check_connection` — discover the node, open a command connection, return
  `get_name` + engine version. **Call this first, every session.**
- `set_endpoint(host, port)` — point at a specific editor (default
  `127.0.0.1:6776`).
- `get_editor_info` — node name, engine version, project path.

### The universal escape hatch (Python in the editor)
- `run_command(command, *, exec_mode="execute_file", timeout=…)` — run a Python
  string in the editor, return stdout/stderr + result. **This is the core
  primitive** — everything else is sugar on top.
- `run_file(path, *, timeout=…)` — run a local `.py` file in the editor.

### Typed conveniences (thin wrappers that build Python strings)
- `spawn_actor(asset_path, location=[x,y,z], rotation=[p,y,r], scale=[x,y,z])`
- `list_actors(class_name=None)` — enumerate actors in the current level.
- `get_selected_actors()` / `set_selected_actors(names)`
- `import_asset(filename, destination_path)` — import an FBX/OBJ/etc. into the
  content browser.
- `create_asset(asset_class, name, package_path)` — create a new asset.
- `save_asset(path)` / `save_all_dirty()`
- `set_level(name)` / `get_current_level()`

### Editor / build (async — these are slow)
- `build_lighting(quality="production")` — **async job**, returns `job_id`.
- `save_all()` — flush dirty packages.
- `execute_console_command(cmd)` — run an editor console command.

### Headless batch (no live editor required)
- `run_headless(script_path, project_path, *, args=…)` — invoke
  `UnrealEditor-Cmd -ExecutePythonScript=<script> <project>`. **Async job**
  (spawns a subprocess; can take minutes).

### Async job management (WebSocket push)
- `get_job_status(job_id)` / `list_jobs()` / `cancel_job(job_id)`

---

## The client (`unreal_client.py`)

Wraps the vendored `remote_execution.py`:

- **Import the vendored module** (stdlib-only — no pip install needed).
- `connect()` — `RemoteExecution.start()`, discover node, open command
  connection. Lazy: the tool starts even if no editor is running.
- `run_command(code)` / `run_file(path)` — delegate to
  `remote_exec.run_command` / `run_file`, capture output.
- `run_headless(script, project, args)` — build the `UnrealEditor-Cmd
  -ExecutePythonScript=…` subprocess command (async, via the job queue).
- Clear error mapping: "no node found" → "is the editor running with Remote
  Execution enabled?"; "connection refused" → "check the port / firewall".

---

## The JSON-RPC server (`unreal_http_server.py`)

**Copied/adapted from `comfyui_http_server.py`** — the proven pattern:

- Single asyncio loop hosts **both** HTTP JSON-RPC and WebSocket (sans-io
  `ServerProtocol` driven directly, since `websockets.serve()` rejects
  non-GET requests).
- `rpc.ping` / `rpc.discover` (advertises `transport: ["http", "websocket"]`) /
  `rpc.list_methods` / `rpc.get_method_info`.
- `unreal.execute` / `unreal.list_actions` dispatch.
- `_register_completion_callback` → `unreal.job_completed` push over WS.

---

## Async jobs (WebSocket push)

Long-running work — **lighting builds, headless batch scripts** — must not
block the HTTP request (SONG's 30s timeout). Same pattern as ComfyUI:

1. `build_lighting` / `run_headless` enqueue a job, return `{job_id, status:
   "queued", position}` immediately.
2. A single background worker runs jobs serially (one heavy op at a time).
3. On completion/failure, push `unreal.job_completed` over WebSocket.
4. SONG auto-resumes the model with the result.

Supporting actions: `get_job_status`, `list_jobs`, `cancel_job`.

---

## `systemPrompt` (replaces SONG's default prompt while active)

Teaches the model:

1. **Calling convention:** `unreal.execute(action, params)`; call
   `unreal.list_actions` first.
2. **The model:** Remote Execution runs Python *inside* the editor; the `unreal`
   module is the whole API surface. `run_command` is the universal escape hatch.
3. **Golden rules:** `check_connection` first; discover before you reference
   (list actors/assets before naming them); verify after mutating (save,
   re-query).
4. **Consequential actions:** lighting builds and headless runs are slow and
   real — confirm with the user, then submit and wait for the push (never
   sleep-poll).
5. **Error recovery:** "no node found" → enable Remote Execution; "connection
   refused" → check port; Python tracebacks → read the error, fix the code,
   retry.
6. **How to learn more:** point at `tooldocs/`.

---

## `tooldocs/`

- `unreal_reference.md` — every action + a Python API cheat-sheet (the most
  useful `unreal.*` classes: EditorAssetLibrary, EditorLevelLibrary,
  EditorActorSubsystem, EditorUtilityLibrary, AssetToolsHelpers, etc.).
- `unreal_examples.md` — worked flows: spawn an actor, import an FBX, create a
  material, run a lighting build, headless asset batch.
- `unreal_install.md` — enable the Python Editor Script Plugin, turn on Remote
  Execution, Linux multicast route note, troubleshooting.

---

## Implementation phases

1. **Vendor `remote_execution.py`** — copy from the engine (or a known-good
   mirror), confirm it's stdlib-only.
2. **`unreal_client.py`** �� wrap connect/run_command/run_file/run_headless.
   Test against a running editor.
3. **`unreal_methods.py`** — `ACTIONS` table + `execute`/`list_actions`; typed
   conveniences + async job queue (copy ComfyUI's queue/worker skeleton).
4. **`unreal_http_server.py`** — adapt ComfyUI's HTTP+WS server.
5. **`app.py`** — launcher (reads `--port`/`Cohira_BRIDGE_PORT`, env config,
   SIGTERM cleanup).
6. **`bridge_context.json`** + `requirements.txt`.
7. **`tooldocs/`** — reference, examples, install.
8. Package with `node scripts/package-tool.mjs unreal`.

---

## Verification

1. `rpc.ping` / `rpc.discover` respond; `unreal.list_actions` returns the surface.
2. With the editor running + Remote Execution on, `check_connection` returns the
   node name/version.
3. `run_command("print('hello')")` returns the output.
4. `run_file` on a local script works.
5. `spawn_actor` / `list_actors` / `import_asset` round-trip correctly.
6. `build_lighting` returns a `job_id`; the `unreal.job_completed` push fires on
   completion.
7. `run_headless` runs a script against a project with no editor open.
8. With the editor closed, `check_connection` returns a clear "no node found"
   error.
9. Clean SIGTERM shutdown.

---

## Open questions / risks

- **`remote_execution.py` source:** the canonical copy lives inside the engine
  install. We need to vendor a known-good copy (it's MIT/Epic-licensed, ships
  with the engine). Confirm the exact path/version to copy from.
- **Multicast on Linux:** Remote Execution discovery uses multicast; Linux may
  need `sudo ip route add 239.0.0.1 dev lo` (documented in install docs).
- **Multiple editors:** discovery returns the first node; `set_endpoint` lets
  the model pin a specific instance.
- **Headless binary name:** `UnrealEditor-Cmd` (Linux) vs
  `UnrealEditor-Cmd.exe` (Windows) vs `UnrealEditor` (macOS) — resolve per-OS.
