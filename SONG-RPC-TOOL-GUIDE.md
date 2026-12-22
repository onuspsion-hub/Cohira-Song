# SONG RPC Tool Building Guide

How to build an external tool that integrates with SONG, from a model's perspective.

---

## 1. Architecture Overview

SONG connects to external tools over **JSON-RPC 2.0 over HTTP**. A tool is an
independent process (Python script, Node server, compiled binary, etc.) that:

1. Exposes an HTTP JSON-RPC endpoint on a TCP port.
2. Ships a **`bridge_context.json`** manifest describing itself and how the model should use it.
3. Optionally ships a **`tooldocs/`** folder of Markdown reference docs.

When a tool is installed and launched, SONG:

1. Copies the tool into the user plugins directory.
2. Installs `requirements.txt` into a shared venv.
3. Launches the entry file with `--port <port>` (and `Cohira_BRIDGE_PORT` env var).
4. Registers a JSON-RPC endpoint pointing at `http://127.0.0.1:<port>`.
5. Calls `rpc.discover` to learn the tool's methods.
6. Presents those methods to the model as callable tools.
7. Injects the manifest's `systemPrompt` into the model's context while the tool is active.
8. Auto-loads `tooldocs/*.md` into CodeView for on-demand reading.

The model then drives the tool through two built-in functions:

- `jsonrpc_discover(endpoint_id)` — list available methods.
- `jsonrpc_execute(endpoint_id, method, args)` — call a method.

---

## 2. The Manifest: `bridge_context.json`

This is the **single source of truth** for a tool. It lives in the tool's root
directory. (An older `manifest.json` format existed; `bridge_context.json` is
the canonical file SONG reads today.)

### Complete field reference

| Field | Required | Type | Purpose |
|-------|----------|------|---------|
| `id` | **Yes** | string | Unique tool identifier (also used as the endpoint id if `endpointId` is absent). |
| `name` | Yes | string | Human-readable display name. |
| `version` | No | string | Semantic version. |
| `description` | No | string | One-paragraph summary shown to the model. |
| `author` | No | string | Attribution. |
| `entry` | No | string | Entry **file name** (default `app.py`). SONG runs `<venv-python> <entry> --port <port>`. |
| `env` | No | object | Environment variables injected into the tool process. Values must be strings, and keys must be valid environment-variable names. |
| `installHook` | No | string | Python script run during install and update. Alias: `install_hook`. |
| `install_hook` | No | string | Alias for `installHook`. |
| `installHookArgs` | No | string[] | Additional arguments appended after the tool directory argument. |
| `type` | No | string | `"bridge"` (RPC tool), `"webview"` (serves a UI), or `"tool"` (default). |
| `port` | No | number | Preferred port. SONG auto-assigns a free port if missing or taken. |
| `endpointId` | No | string | JSON-RPC endpoint id (defaults to `id`). |
| `windowType` | No | string | `"native"` (GUI window to embed), `"webview"`, or `"none"`. |
| `dockedByDefault` | No | boolean | Whether the native window docks on launch (default `true`). |
| `uiUrl` | No | string | URL for webview tools (auto-derived as `http://127.0.0.1:<port>` if omitted). |
| `mirrorUrl` | No | string | Optional mirror URL. |
| `capabilities` | No | string[] | Array of capability tags (e.g. `["3d_modeling", "animation"]`). |
| `systemPrompt` | **Yes** | string | Instructions injected into the model's context while the tool is active. |
| `quick_start` | No | string | One-line "how to verify it works" shown when the tool primes. |
| `pre_check` | No | string | Method SONG calls to verify liveness (e.g. `"rpc.ping"`). |
| `methods` | No | object | Fallback method definitions used if `rpc.discover` fails. |
| `mcpServers` | No | array | MCP servers this tool exposes (see [Declaring MCP servers](#declaring-mcp-servers)). |
| `dependencies` | No | array | Declared dependencies (informational). |
| `install_notes` | No | string | Notes shown during install. |

### Example

```json
{
  "id": "my-tool",
  "name": "My Tool",
  "version": "1.0.0",
  "description": "Does something useful.",
  "author": "You",
  "entry": "app.py",
  "env": {
    "MY_TOOL_MODE": "production"
  },
  "installHook": "install.py",
  "installHookArgs": ["--quiet"],
  "type": "bridge",
  "port": 7333,
  "endpointId": "my-tool",
  "windowType": "none",
  "capabilities": ["text_processing"],
  "systemPrompt": "You control My Tool via mytool.execute(action, params).\n\nCall mytool.list_actions to see what is available.",
  "quick_start": "Use mytool.execute(action=\"ping\") to verify.",
  "pre_check": "rpc.ping",
  "methods": {
    "mytool.execute": {
      "desc": "Unified entry point",
      "params": { "action": "string", "params": "object" }
    }
  },
  "dependencies": [],
  "install_notes": "Requires Python 3.9+."
}
```

### Install Hooks and Resolved Environment

Use an install hook for values that should be detected or resolved once, such as
an installed host application's executable path. SONG runs the hook with its
shared-venv Python and no shell interpolation:

```text
<venv-python> <installHook> <installed-tool-directory> [...installHookArgs]
```

The hook runs after dependency installation during directory installs, package
installs, and updates. Skipping dependency installation does not skip the hook.
The hook has a 30-minute timeout, and a non-zero exit fails the install or update.
Use the passed tool directory as the source of truth rather than assuming the
process working directory.

A hook can return resolved launch values by writing `song-env.json` in the
installed tool directory. The file must contain one JSON object whose values are
strings:

```json
{
  "HOST_APP_PATH": "C:\\Program Files\\Example\\Example.exe",
  "TOOL_CACHE_DIR": "C:\\Users\\user\\AppData\\Local\\ExampleTool"
}
```

SONG clears any previous generated file before invoking the hook, reads it on a
successful install or update, and persists the result in the service record.
Precedence is: manifest `env` values first, then hook-resolved `song-env.json`
values. Arrays, nested objects, numbers, and invalid or protected variable names
fail installation with an error. `Cohira_BRIDGE_PORT` is always reserved and is
injected by SONG after all tool-provided values, so it cannot be overwritten.

Environment values are configuration, not a secret store. Credentials and
bearer tokens must continue to use SONG's existing secret/token mechanisms.

### Port and Process Ownership

Tools accept SONG's assigned port through `--port <port>` and/or
`Cohira_BRIDGE_PORT`. Tools must not assign their own ports, scan for listeners,
kill stale processes, or launch a second instance themselves. Launch is
idempotent from SONG's perspective: SONG connects to a tracked live process or
a listener already present on the assigned port instead of spawning another
process.

Stopping is also SONG-owned. SONG sends termination to the process it tracks and
uses a forced termination fallback when needed. Tool code should shut down
cleanly when requested; external host applications may require their own bridge
cleanup, but port and PID ownership still belongs to SONG.

---

## 3. The `systemPrompt` Field (most important)

`systemPrompt` is the single most important field. While your tool is the active
tool, SONG **replaces** the model's system prompt with this text (it does not
append it). Write it as a self-contained instruction block.

A good `systemPrompt` teaches the model:

1. **The calling convention** — how to invoke your tool (e.g. a unified `execute` entry point).
2. **Domain rules** — coordinate systems, units, modes, constraints specific to your tool.
3. **How to learn more** — point at `list_actions` and the `tooldocs/` files.
4. **Golden rules** — inspect-before-mutate, name things, verify after.
5. **Error recovery** — what common errors mean and how to fix them.

Keep it compact (a few hundred to ~3 KB). Bulky reference material belongs in
`tooldocs/`, not in the prompt.

---

## 4. The `tooldocs/` Folder

Place Markdown (or any text) reference files in a `tooldocs/` subdirectory.
When the tool primes, SONG:

1. Scans `tooldocs/` for text files (extension whitelist: `.md`, `.txt`, `.json`, `.py`, etc.).
2. Opens each in a CodeView workspace named `tool-{toolId}-{filename}`.
3. Tells the model these docs are available, with line counts.

The model reads them on demand via `cv_get_content("tool-my-tool-reference.md")`
or `cv_get_lines(...)` for specific sections.

**Convention:** reference the docs from your `systemPrompt` so the model knows
they exist and how to read them.

```
## How to Learn What You Can Do
1. Call mytool.list_actions to enumerate every action.
2. Read the bundled docs (auto-loaded into CodeView):
   - tool-my-tool-reference.md   (full API reference)
   - tool-my-tool-examples.md    (worked examples)
   Use cv_get_content("tool-my-tool-reference.md") to read them on demand.
```

---

## 5. The JSON-RPC Server

Your tool must speak **JSON-RPC 2.0 over HTTP**. SONG POSTs JSON to
`http://127.0.0.1:<port>` and expects JSON responses.

### Request

```json
{ "jsonrpc": "2.0", "id": 1, "method": "mytool.execute", "params": { "action": "add" } }
```

### Response (success)

```json
{ "jsonrpc": "2.0", "id": 1, "result": { "ok": true } }
```

### Response (error)

```json
{ "jsonrpc": "2.0", "id": 1, "error": { "code": -32602, "message": "Invalid params" } }
```

### Notifications (no `id`, no response)

```json
{ "jsonrpc": "2.0", "method": "progress.update", "params": { "percent": 50 } }
```

### Minimal Python server

```python
from http.server import HTTPServer, BaseHTTPRequestHandler
import json

class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get('Content-Length', 0))
        req = json.loads(self.rfile.read(n))
        method = req.get('method')
        params = req.get('params', {})
        rid = req.get('id')

        if method == 'rpc.discover':
            result = {
                "methods": [
                    {
                        "name": "mytool.execute",
                        "description": "Unified entry point",
                        "params": {
                            "type": "object",
                            "properties": {
                                "action": {"type": "string", "description": "Operation name"},
                                "params": {"type": "object", "description": "Arguments"}
                            },
                            "required": ["action"]
                        }
                    }
                ],
                "transport": ["http"]
            }
        elif method == 'rpc.ping':
            result = {"pong": True}
        elif method == 'mytool.execute':
            result = {"echo": params.get("action")}
        else:
            self._reply(rid, error={"code": -32601, "message": f"Method not found: {method}"})
            return

        self._reply(rid, result=result)

    def _reply(self, rid, result=None, error=None):
        resp = {"jsonrpc": "2.0", "id": rid}
        if error is not None:
            resp["error"] = error
        else:
            resp["result"] = result
        body = json.dumps(resp).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.end_headers()

    def log_message(self, *a):
        pass

if __name__ == '__main__':
    import sys
    port = 7333
    if '--port' in sys.argv:
        port = int(sys.argv[sys.argv.index('--port') + 1])
    HTTPServer(('127.0.0.1', port), Handler).serve_forever()
```

**Important:** your entry file must accept `--port <port>` (and/or read the
`Cohira_BRIDGE_PORT` environment variable), because SONG injects the assigned
port at launch.

---

## 6. Method Discovery: `rpc.discover`

SONG calls `rpc.discover` immediately after connecting. Return a list of method
descriptors.

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "methods": [
      {
        "name": "mytool.execute",
        "description": "What this method does (shown to the model)",
        "params": {
          "type": "object",
          "properties": {
            "action": { "type": "string", "description": "Operation name" }
          },
          "required": ["action"]
        }
      }
    ],
    "transport": ["http"]
  }
}
```

### Method descriptor fields

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Method name (dots allowed: `mytool.execute`). |
| `description` | Yes | Shown to the model — be specific and actionable. |
| `params` | Yes | JSON Schema for the parameters object. |

SONG also accepts a **string array** of method names (each becomes a method with
an empty schema). If `rpc.discover` fails, SONG falls back to the `methods`
field in `bridge_context.json`.

### The unified entry-point pattern (recommended)

Instead of exposing dozens of individual methods, expose **one** `execute`
method plus a `list_actions` helper. This keeps the model's tool list clean and
gives you a single authoritative dispatch point.

```python
def execute(action, params=None):
    fn = ACTIONS.get(action)
    if fn is None:
        return {"error": f"Unknown action: {action}", "hint": "Call list_actions"}
    return fn(**(params or {}))

def list_actions():
    return sorted(ACTIONS.keys())
```

The model sees one tool (`mytool.execute`) instead of 200, and discovers the
full surface via `list_actions` and your `tooldocs/`.

---

## 6b. Declaring MCP servers

If the application you're wrapping already ships a **built-in MCP server**
(e.g. Unreal Engine's `ModelContextProtocol` plugin, Blender's `blender-mcp`
add-on), do **not** re-implement an MCP client inside your tool. Instead,
declare the server in your manifest's `mcpServers` array and let SONG connect
to it directly with its native MCP client.

```json
{
  "mcpServers": [
    {
      "id": "unreal-mcp",
      "name": "Unreal Engine MCP",
      "transport": "streamable-http",
      "url": "http://127.0.0.1:8000/mcp",
      "autoConnect": false
    }
  ]
}
```

Each entry uses the same shape as a user-configured MCP server:

| Field | Required | Description |
|-------|----------|-------------|
| `id` | **Yes** | Unique server id. Its tools surface as `mcp_{id}_{toolName}`. |
| `name` | No | Display name (defaults to `id`). |
| `transport` | No | `"stdio"`, `"sse"`, or `"streamable-http"` (default `"streamable-http"`). |
| `command` | stdio | Command to spawn (e.g. `"uvx"`). |
| `args` | No | Arguments for the command (e.g. `["blender-mcp"]`). |
| `env` | No | Extra environment variables for the spawned process. |
| `url` | sse/http | Endpoint URL (e.g. `http://127.0.0.1:8000/mcp`). |
| `token` | No | Optional bearer token. |
| `autoConnect` | No | Defaults to `false` for tool-declared servers. |

For stdio servers, `command` may be a bare executable name such as `uvx`.
SONG resolves it against common user-level install locations plus the current
process `PATH` (`where.exe` on Windows, `which` elsewhere). Explicit commands
that contain an absolute path or path separator are used unchanged.

**How it works:**

1. On install, SONG registers each declared server with its MCP manager
   (tagged with the owning `toolId`).
2. `autoConnect` defaults to `false` — the server's process isn't running yet,
   so SONG connects **lazily when the tool is launched** (and disconnects on
   stop), exactly like JSON-RPC endpoints.
3. The server's tools are discovered via the standard MCP handshake and exposed
   to the model as `mcp_{serverId}_{toolName}` — the same path as any
   user-configured MCP server.
4. On uninstall (or update), SONG removes only the servers owned by that tool,
   never a user-configured server that happens to share an id.

**When to use this vs. JSON-RPC:** keep your JSON-RPC `execute` entry point for
the operations you own. Use `mcpServers` to *also* surface a rich, typed tool
surface that the host application already provides — without duplicating it in
Python.

---

## 7. How the Model Calls Your Tool

The model uses two built-in functions (not your methods directly):

1. `jsonrpc_discover(endpoint_id)` — returns the method list from `rpc.discover`.
2. `jsonrpc_execute(endpoint_id, method, args)` — calls a method with args.

The `endpoint_id` is your `endpointId` (or `id`). The model is instructed to
always discover first and never guess method names.

---

## 8. Return Values

Return plain JSON-serializable data. SONG stringifies it for the model.

| Return type | Behavior |
|-------------|----------|
| String | Passed through as-is. |
| Object/Array | JSON-stringified with indentation. |
| `null`/`undefined` | "Success (no result)". |

**Structured errors are encouraged.** Return `{"error": "...", "hint": "..."}`
from your methods so the model can self-correct. Teach the model to read the
`hint` field in your `systemPrompt`.

---

## 9. Error Handling

Use standard JSON-RPC error codes:

| Code | Meaning |
|------|---------|
| `-32700` | Parse error |
| `-32600` | Invalid request |
| `-32601` | Method not found |
| `-32602` | Invalid params |
| `-32603` | Internal error |

---

## 10. Native Window Control (for GUI tools)

If `windowType: "native"`, SONG embeds your window into its panel by calling
these methods (implement them if your tool has a GUI):

| Method | Purpose | Params |
|--------|---------|--------|
| `window.set_position` | Move/resize | `{x, y, width, height}` |
| `window.set_decorations` | Hide/show title bar | `{hidden: bool}` |
| `window.set_always_on_top` | Keep on top | `{enabled: bool}` |
| `window.embed` | Full embed setup | `{x, y, width, height, frameless, alwaysOnTop}` |
| `window.release` | Restore normal window | `{}` |

Set `dockedByDefault: false` if you want the tool to launch undocked and wait
for the user to press the Dock button.

---

## 11. WebSocket Support (optional)

Advertise `"transport": ["http", "websocket"]` in `rpc.discover` to enable
real-time push. SONG derives the WS URL (`http://` → `ws://`) and forwards
server-pushed notifications (messages without an `id`) to the model.

```json
{ "jsonrpc": "2.0", "method": "progress.update", "params": { "percent": 50 } }
```

### How SONG consumes pushes

1. On `rpc.discover`, SONG checks `result.transport` for `"websocket"` (or `"ws"`).
2. If present, it opens a WebSocket to the derived URL (`http://` → `ws://`,
   `https://` → `wss://`) on the **same port** as the HTTP endpoint.
3. Any WS message **without an `id`** is treated as a server push and forwarded
   to the model via the event bus as a `push-event` with `{source, endpointId,
   method, params}`.

### Two consumers of a push

- **While the model is mid-turn**, the agentic loop buffers the push and injects
  it into the next model call as a user message.
- **When no turn is running**, SONG's auto-resume logic injects the push as a
  user message and starts a fresh agentic loop — so a long-running tool can
  "wake up" the model when it finishes. This is the foundation of the async job
  pattern in the next section.

---

## 12. Async Jobs & Completion Notification (recommended for long-running work)

If your tool does slow work (rendering, training, large downloads, etc.), do
**not** block the HTTP request until it finishes — SONG's HTTP client has a
30-second timeout, and a blocking call forces the model to sleep-poll. Instead,
use the **async job + WebSocket push** pattern:

1. **Submit** returns a `job_id` immediately (fast HTTP response).
2. A **background worker** runs the job (optionally serialized through a queue
   so only one runs at a time).
3. On completion/failure, the worker **pushes** a `comfyui.job_completed`-style
   event over the WebSocket.
4. SONG auto-resumes the model with the result (see §11).

### The submit response

```json
{ "jsonrpc": "2.0", "id": 1, "result": { "job_id": "…", "status": "queued", "position": 0 } }
```

### The completion push

```json
{ "jsonrpc": "2.0", "method": "mytool.job_completed", "params": { "job_id": "…", "status": "completed", "result": { "…": "…" } } }
```

`status` is `"completed"` or `"failed"`; `result` holds the finished payload
(or an `{"error": "…"}` dict on failure).

### Supporting actions

Expose these so the model can inspect/manage jobs without relying solely on the
push:

- `get_job_status(job_id)` → `{job_id, status, action, result}` with `status`
  one of `"queued"`, `"running"`, `"completed"`, `"failed"`, `"cancelled"`.
- `list_jobs()` → all jobs with their status.
- `cancel_job(job_id)` → cancel a queued (not yet running) job.

> **Naming tip:** if your tool already has a `get_queue` action that returns the
> *underlying engine's* queue, name the job-queue listing something distinct
> (e.g. `list_jobs`) to avoid a collision.

### Python skeleton (single worker + queue)

```python
import queue, threading, uuid

_job_queue = queue.Queue()
_jobs = {}                       # job_id -> {"status", "action", "result"}
_jobs_lock = threading.Lock()
_completion_callbacks = []       # callables(job_id, status, result)

def _register_completion_callback(cb):
    _completion_callbacks.append(cb)

def _notify_completion(job_id, status, result):
    for cb in list(_completion_callbacks):
        try: cb(job_id, status, result)
        except Exception: pass

def _run_job(job_id, workflow, timeout):
    # … do the slow work here; return the result dict (or {"error": …}) …
    return {"output": "…"}

def _worker():
    while True:
        item = _job_queue.get()
        if item is None:
            break
        job_id, workflow, timeout = item
        with _jobs_lock:
            if _jobs.get(job_id, {}).get("status") == "cancelled":
                _job_queue.task_done(); continue
            _jobs[job_id]["status"] = "running"
        result = _run_job(job_id, workflow, timeout)
        status = "failed" if isinstance(result, dict) and "error" in result else "completed"
        with _jobs_lock:
            _jobs[job_id]["status"] = status
            _jobs[job_id]["result"] = result
        _notify_completion(job_id, status, result)
        _job_queue.task_done()

threading.Thread(target=_worker, daemon=True).start()

def _enqueue_job(action, workflow, timeout=300):
    job_id = str(uuid.uuid4())
    with _jobs_lock:
        _jobs[job_id] = {"status": "queued", "action": action, "result": None}
        position = _job_queue.qsize()
    _job_queue.put((job_id, workflow, timeout))
    return {"job_id": job_id, "status": "queued", "position": position}
```

Wire the WebSocket server to `_register_completion_callback` so each completion
broadcasts the `mytool.job_completed` push. Because the worker runs on a
separate thread, marshal the broadcast onto the event loop (e.g.
`loop.call_soon_threadsafe(...)`).

### Why this matters

- **No sleep-polling** — the model waits for the push instead of hammering
  `get_job_status`.
- **No concurrent runs** — a single worker serializes jobs, so two heavy
  operations never fight over the same GPU/CPU.
- **Fast HTTP responses** — submit/status calls return well under the 30s
  timeout.

---

## 13. Authentication (optional)

Accept a Bearer token in the `Authorization` header and return `-32001` on
mismatch. Configure the token in SONG's endpoint configuration.

---

## 14. Packaging: `.songtool`

A `.songtool` package is a **gzipped tar archive** whose root contains the tool
files plus `bridge_context.json`. This is the canonical, painless install path.

Build it with the script in the tools folder:

```bash
node tools/package-tool.mjs <tool-name> [--out <dir>]
# e.g. node tools/package-tool.mjs blender
```

The script excludes `__pycache__`, `.git`, `node_modules`, `build`/`dist`,
`*.egg-info`, and `.zip`/`.songtool`/`.pyc`/`.log` files. It refuses to package a
directory with no `bridge_context.json`, strips ownership (`uid`/`gid` 0) and
normalises mtimes, so rebuilding an unchanged tool produces a byte-identical
package. Entries are listed explicitly — a directory entry and its files — so
the archive has no duplicated members.

Users install a `.songtool` by dragging it onto the SONG window (or via the
External Tools tab). SONG extracts → validates → auto-assigns a free port →
copies → installs deps → registers the service and endpoint in one atomic step.

---

## 15. Directory Layout

```
tools/my-tool/
├── bridge_context.json   # REQUIRED — the manifest
├── app.py                # entry file (name from `entry`)
├── requirements.txt      # optional — pip deps installed into shared venv
├── tooldocs/             # optional — auto-loaded reference docs
│   ├── reference.md
│   └── examples.md
└── ...                   # any other source files
```

---

## 16. Checklist

Before declaring your tool ready:

- [ ] `bridge_context.json` has `id`, `name`, `entry`, and a complete `systemPrompt`.
- [ ] Entry file accepts `--port <port>` (or reads `Cohira_BRIDGE_PORT`).
- [ ] Any manifest `env` values are strings, and the reserved bridge-port variable is not declared.
- [ ] Any install hook uses the passed tool-directory argument and writes valid `song-env.json` values when needed.
- [ ] The launcher does not assign ports, scan listeners, or kill stale processes.
- [ ] `rpc.discover` returns valid method descriptors with JSON schemas.
- [ ] `rpc.ping` (or your `pre_check` method) responds correctly.
- [ ] All advertised methods are implemented and callable.
- [ ] CORS headers allow `*`.
- [ ] Errors return proper JSON-RPC error objects (or structured `{"error","hint"}` results).
- [ ] `systemPrompt` references the `tooldocs/` files and teaches error recovery.
- [ ] `tooldocs/` files are present and named as referenced.
- [ ] Native tools implement `window.*` methods if they have a GUI.
- [ ] Long-running work uses the async job + WebSocket push pattern (§12), not a blocking HTTP call.
- [ ] `get_job_status` / `list_jobs` / `cancel_job` are exposed for async jobs.
- [ ] Tool shuts down cleanly on SIGTERM.

---

## 17. Anti-Patterns

| Don't | Why |
|-------|-----|
| Expose 200 individual methods | Clutters the model's tool list; use a unified `execute` entry point. |
| Omit `systemPrompt` | The model won't know how to use your tool. |
| Put the full API reference in `systemPrompt` | Bloats every request's context; put it in `tooldocs/`. |
| Use vague parameter schemas | The model needs descriptions to call correctly. |
| Return HTML/markdown in results | SONG stringifies everything; plain data is best. |
| Block the HTTP server on long operations | Use async/WebSocket for long-running tasks (§12). |
| Sleep-poll a job status in a tight loop | Submit, then wait for the completion push; check status only on demand. |
| Run two heavy jobs concurrently | Serialize through a single worker/queue so they don't fight over the same resources. |
| Change method names after discovery | SONG caches the method list; restart to refresh. |
| Require auth but not document it | The model can't guess your token. |
| Put lifecycle process/port logic in a launcher | SONG owns assignment, idempotent launch, and tracked-process shutdown. |
| Put credentials in manifest `env` or `song-env.json` | Use SONG's existing secret/token mechanisms. |
| Return nested errors inside `result` | Use the JSON-RPC `error` field (or a top-level `{"error","hint"}` result). |

---

*Last updated: 2026-12-19*
