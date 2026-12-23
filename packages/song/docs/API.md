# Song API Reference

This document describes the interfaces Song exposes:

- the Orchestrator local HTTP API (port 9000)
- the tool contract (JSON-RPC 2.0 over HTTP)
- the IPC interface between renderer and main
- the model-facing tool surface

## Table of Contents

- [Orchestrator HTTP API](#orchestrator-http-api)
- [Tool Contract](#tool-contract)
- [IPC Interface](#ipc-interface)
- [Tool Execution API](#tool-execution-api)

---

## Orchestrator HTTP API

`src/main/orchestrator.js` runs a plain Node `http` server bound to `127.0.0.1:9000`.
It is **not** Express, and it is not reachable from other machines.

Mutating routes (`POST /services`, `POST /start`, `POST /stop`) require a bearer token
equal to the process secret. The secret is generated at startup as
`crypto.randomBytes(32).toString('hex')`, or taken from the
`Cohira_ORCHESTRATOR_SECRET` environment variable. Read routes are open on loopback.

### Base URL

```
http://127.0.0.1:9000
```

### GET /services

Lists every registered tool with its current status.

**Response:**

```json
[
  {
    "toolId": "blender",
    "port": 7332,
    "status": "running",
    "manifest": { "id": "blender", "name": "Blender 3D", "…": "…" },
    "pid": 41233
  }
]
```

`status` is derived from the live process registry: a tracked child process reports
`"running"`, a recorded `"stopped"` is reported as `"idle"`.

### POST /services

Registers or updates a service record. **Requires auth.**

**Request:**

```json
{
  "id": "my-tool",
  "type": "bridge",
  "port": 7331,
  "status": "idle",
  "manifest": { "…": "…" }
}
```

`id` and `type` are required; anything else is optional. Returns
`{ "success": true, "toolId": "my-tool", "message": "…" }`, or HTTP 400 with
`{ "error": "…", "code": "VALIDATION_ERROR" }`.

### GET /health

```json
{ "status": "ok", "uptime": 128.44 }
```

### GET /codeview/workspaces

Returns the CodeView workspace info (`codeview.cv_info()`), read-only.

### GET /codeview/content?name=…

Returns the content of one CodeView workspace. `name` is required; a missing
parameter yields HTTP 400.

### POST /start?id=…

Launches the tool with the given id. **Requires auth.**

The launch command comes from the service record (`launchCommand` / `workingDir`),
falling back to the manifest's legacy `command` / `args` / `cwd` fields. The child
process is tracked in the process registry, its stdout/stderr are logged, and its
exit clears the active tool if it was the active one.

**Responses:**

| Status | Body |
|--------|------|
| 200 | `{ "success": true, "toolId": "…", "status": "running", "pid": 1234 }` |
| 400 | `{ "error": "Missing toolId query parameter" }` |
| 404 | `{ "error": "Tool not registered", "code": "TOOL_NOT_FOUND", "toolId": "…" }` |
| 409 | `{ "error": "Tool already running", "toolId": "…", "pid": 1234 }` |
| 500 | `{ "error": "…" }` |

### POST /stop?id=…

Stops the running tool. **Requires auth.** Sends `SIGTERM`, then `SIGKILL` after 5
seconds if the process has not exited.

| Status | Body |
|--------|------|
| 200 | `{ "success": true, "toolId": "…", "status": "idle", "pid": 1234 }` |
| 400 | `{ "error": "Missing toolId query parameter" }` |
| 404 | `{ "error": "Tool not running: my-tool" }` |

### WebSocket `/codeview/ws`

A WebSocket upgrade on the same port. Clients receive `{ "type": "codeview-changed" }`
whenever a CodeView workspace changes. Any other upgrade path is destroyed.

---

## Tool Contract

An external tool is a **separate process** that speaks JSON-RPC 2.0 over HTTP and ships
a `bridge_context.json` manifest. Song owns the process and the port; the tool never
assigns its own port.

### Lifecycle

1. Song installs the `.songtool` package into `<userData>/plugins/<toolId>/`
2. Song installs `requirements.txt` into a shared Python venv
3. Song runs the install hook (if the manifest declares one)
4. Song launches `<venv-python> <entry> --port <port>` with `Cohira_BRIDGE_PORT` set
5. Song POSTs `rpc.discover` to `http://127.0.0.1:<port>`
6. Discovered methods become callable tools for the model
7. On stop, Song terminates the process it tracks

### JSON-RPC requests

```json
{ "jsonrpc": "2.0", "id": 1, "method": "blender.execute", "params": { "action": "get_objects" } }
```

Success:

```json
{ "jsonrpc": "2.0", "id": 1, "result": { "objects": ["Cube"] } }
```

Error:

```json
{ "jsonrpc": "2.0", "id": 1, "error": { "code": -32602, "message": "Invalid params" } }
```

Standard error codes: `-32700` parse, `-32600` invalid request, `-32601` method not
found, `-32602` invalid params, `-32603` internal.

### rpc.discover

Returns the method descriptors the model will see:

```json
{
  "methods": [
    {
      "name": "blender.execute",
      "description": "Execute a Blender operation (unified entry point)",
      "params": {
        "type": "object",
        "properties": {
          "action": { "type": "string", "description": "Operation name" },
          "params": { "type": "object", "description": "Arguments" }
        },
        "required": ["action"]
      }
    }
  ],
  "transport": ["http"]
}
```

A plain string array of method names is also accepted. If `rpc.discover` fails, Song
falls back to the manifest's `methods` field.

### WebSocket push

Advertise `"transport": ["http", "websocket"]` and Song opens a WebSocket to the same
port (`http` → `ws`). Messages without an `id` are treated as server pushes and
forwarded to the model:

```json
{ "jsonrpc": "2.0", "method": "blender.job_completed", "params": { "job_id": "…", "status": "completed", "result": { "…": "…" } } }
```

While a turn is in flight the push is injected into the next model call; with no turn
running, Song auto-resumes the model with the push as a user message.

### Window control methods

For `windowType: "native"` tools, Song calls these to embed the application window:

| Method | Params |
|--------|--------|
| `window.set_position` | `{x, y, width, height}` |
| `window.set_decorations` | `{hidden: bool}` |
| `window.set_always_on_top` | `{enabled: bool}` |
| `window.embed` | `{x, y, width, height, frameless, alwaysOnTop}` |
| `window.release` | `{}` |

These are reserved for Song's docking bridge — the model must not call them.

### Manifest fields

See [SONG-RPC-TOOL-GUIDE.md](../../../SONG-RPC-TOOL-GUIDE.md) for the complete
`bridge_context.json` reference, the async-job pattern, and MCP server declaration.

---

## IPC Interface

The renderer talks to the main process only through `window.songApi`, exposed by
`src/main/preload.js` with `contextBridge` (context isolation on, node integration off).
About 148 methods are exposed, mapping onto roughly 140 distinct `ipcMain.handle`
channels (some channels are registered from more than one module).

### Representative renderer → main channels

| Channel | Purpose |
|---------|---------|
| `workspace:list` / `:get` / `:create` / `:update` / `:delete` | Workspace CRUD |
| `workspace:chat` | Send a message and run a turn |
| `workspace:history` | Load conversation history |
| `workspace:abort` | Cancel the in-flight turn |
| `document:upload` / `:list` / `:search` / `:stats` | Document library |
| `tool:list-installed` | List installed tools |
| `tool:install-package` / `:install-package-with-progress` | Install a `.songtool` |
| `tool:launch` / `:stop` | Tool process lifecycle |
| `provider:list` / `:update` / `:list-models` | Provider configuration |
| `jsonrpc:list-endpoints` / `:execute-tool` | JSON-RPC endpoints |
| `mcp:list-servers` / `:connect-server` | MCP servers |
| `internal-tools:get-all` / `:set-enabled` | Built-in tool toggles |
| `theme:get` / `:save` | Theme settings |
| `config:open` | Open the configuration window on a tab |

### Representative main → renderer channels

| Channel | Purpose |
|---------|---------|
| `workspace:chat-stream` | New or updated message |
| `workspace:assistant-stream-started` / `-ended` | Turn boundaries |
| `workspace:tool-call-started` / `-completed` | Tool-call bubbles |
| `active-tool-changed` | Active tool changed |
| `tool-primed` | Tool activated; its docs are loaded in CodeView |
| `tool-status-updated` | Tool process status changed |
| `services-updated` | Installed-tool list changed |
| `tool:package-install-result` | `.songtool` install outcome |
| `config:init` / `config:switch-tab` | Configuration window handshake |
| `jsonrpc:event` / `workspace:push-event` | Async push from a tool |

### Sender checks

Privileged handlers call `assertSenderRole(event, 'configuration', …)` from
`src/main/ipcAuth.js`, which resolves the sender window from its `file://` URL
(`configuration.html` → `configuration`, `index.html` → `main`). A call from the wrong
window is rejected.

---

## Tool Execution API

### The model's tool surface

The model sees one flat list of function definitions, assembled per request from:

- **35 built-in tools** — `shell`, `read_file`, `write_file`, `list_dir`, `grep`,
  `image_open`, `web_search`, `web_query`, `web_research`, `current_time`,
  `turn_index`, `turn_lookup`, `install_songtool`, `update_songtool`, `activate_tool`,
  and 20 `cv_*` CodeView tools
- **MCP tools** — `mcp_{serverId}_{toolName}`
- **JSON-RPC tools** — `{endpointId}_{methodName}`

Each built-in can be disabled by the user in the **Internal Tools** tab; disabled tools
are omitted from the request.

### Dispatch

`executeTool(name, args, toolContext)` in `src/main/tools/executor.js` routes by prefix:

```javascript
if (name.startsWith('mcp_'))     return await executeMcpTool(name, args);
if (name.startsWith('jsonrpc_')) return await executeJsonRpcTool(name, args);
switch (name) { case 'shell': … case 'cv_open': … }
```

Results are stringified and appended as a `tool` message. Large results are truncated
(`truncateContent`, 50 000 chars) or, for JSON-RPC, stashed into a CodeView workspace
once they exceed 8 000 chars.

### The agentic loop

`tools/agenticLoop.js` runs up to **200 rounds**:

1. Call the model with the enabled tool definitions
2. Collect `tool_calls` for the round
3. Execute each call, appending the result as a `tool` message
4. Repeat until the model returns a response with no tool calls

Cancellation is checked between rounds via `AbortSignal`; tool calls already in flight
when the user stops are not started.

### Error results

Tools return structured errors rather than throwing:

```json
{ "error": "Unknown action: frobnicate", "hint": "Call list_actions" }
```

The model is instructed to read the `hint` field. Built-in tool failures come back as
the string `Error executing tool '<name>': <message>`.

---

## See also

- [ARCHITECTURE.md](ARCHITECTURE.md) — process model and data flows
- [MODULES.md](MODULES.md) — module-by-module exports
- [CONFIGURATION.md](CONFIGURATION.md) — files and settings
- [SONG-RPC-TOOL-GUIDE.md](../../../SONG-RPC-TOOL-GUIDE.md) — building a tool
