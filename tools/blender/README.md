# Blender 3D — SONG Tool

A JSON-RPC 2.0 bridge that lets AI models control Blender via the SONG desktop app.

## Architecture

```
SONG App (Electron)
  └─→ jsonRpcManager (HTTP POST fetch())
        └─→ Blender HTTP JSON-RPC Server (port 7332)
              └─→ blender.execute(action, params) → bpy API calls
```

## Unified Entry Point

The tool exposes a **single** `blender.execute` method (plus `blender.list_actions`).
The LLM is the authority: it reasons about what to do, then calls the right action.

```json
{"action": "create", "params": {"type": "cube", "name": "box", "size": 2, "location": [0, 0, 1]}}
```

This keeps SONG's tool selector clean (one entry, not 200+) and lets the model
work through a natural workflow: inspect → plan → execute → verify.

## Files

| File | Purpose |
|------|---------|
| `__init__.py` | Blender addon entry point — registers the HTTP server on load |
| `blender_methods.py` | Composable building blocks + `blender.execute` dispatcher |
| `blender_http_server.py` | HTTP JSON-RPC 2.0 server (CORS-enabled for SONG) |
| `app.py` | Launcher script — finds Blender, passes `--python __init__.py` |
| `blender_manifest.toml` | Blender 4.2+ extension manifest |
| `bridge_context.json` | SONG plugin manifest (with `systemPrompt` domain knowledge) |
| `manifest.json` | Tool metadata for SONG tool registration |
| `tooldocs/blender_operator_index.md` | Natural-language → action mapping + workflows |
| `tooldocs/blender_reference.md` | Full API reference for the AI model |
| `tooldocs/blender_examples.md` | Progressive examples (red cube → full scene) |

## Model Documentation

The `tooldocs/` folder is auto-loaded into CodeView when the tool is activated.
The model reads docs on demand via `cv_get_content("tool-blender-blender_operator_index.md")`.

- **operator_index.md** — maps user intent ("round the edges") to actions (`edit(name, 'bevel')`)
- **reference.md** — full API reference with parameters and mode requirements
- **examples.md** — 12 progressive examples

The `systemPrompt` field in `bridge_context.json` injects domain knowledge
(coordinate system, modes, error recovery) directly into the model's context.

## Installation

### Option 1: Install through SONG (Recommended)

1. Install the tool through SONG (drag `blender.songtool` onto the SONG window, or use the External Tools tab). SONG copies the tool into its plugins directory and runs `install_hook.py`, which resolves the Blender executable (Windows Program Files / registry, Linux paths, macOS app bundle, or PATH), writes `BLENDER_PATH` for launch, and installs `song_jsonrpc_bridge-*.zip` into Blender's `user_default` extension repository so the bridge starts automatically with Blender.
2. Click **Launch** in SONG. SONG runs `app.py`, which launches Blender with the extension loaded.
   (The extension auto-starts the JSON-RPC server on `Cohira_BRIDGE_PORT`, default 7332.)

**Note:** Blender is left **undocked** — its Python API cannot reliably move or restyle its own OS window, so SONG does not embed it.

### Option 2: Manual JSON-RPC Endpoint

1. Launch Blender with the addon:
   ```bash
   blender --python /path/to/tools/blender/__init__.py
   ```

2. In SONG, go to **Settings → JSON-RPC Endpoints** and add:
   - **ID**: `blender`
   - **Name**: `Blender 3D`
   - **URL**: `http://127.0.0.1:7332`
   - **Auto-connect**: ✅

3. Click **Connect**. SONG will discover the unified `blender.execute` method.

### Option 3: Environment Variable

Set `SONG_BLENDER_PATH` to your Blender executable:
```bash
export SONG_BLENDER_PATH=/media/psion/extent/blender-5.1.2-linux-x64/blender
python3 app.py
```

### Option 4: Blender 4.2+ Extension (Recommended)

For Blender 4.2 and later, install as a proper extension:

**Pre-built extension:**
The file `song_jsonrpc_bridge-3.0.0.zip` is already built and ready to install.

**Install in Blender:**
1. Open Blender
2. Go to **Edit → Preferences → Extensions → Install from Disk**
3. Select `song_jsonrpc_bridge-3.0.0.zip`
4. Enable the extension by checking **"SONG JSON-RPC Bridge"**

**Build from source (optional):**
```bash
cd tools/blender
blender --command extension build
```

**Using the extension:**
Once installed, you'll find the SONG panel in the 3D Viewport:
- Press **N** to open the sidebar
- Click the **SONG** tab
- Click **Start Server** to begin

The addon auto-starts the JSON-RPC server when enabled (if "Auto-start Server" is checked in Preferences).

## Port Configuration

SONG assigns ports dynamically via the `Cohira_BRIDGE_PORT` environment variable. The addon reads this automatically. If not set, it defaults to `7332`.

If port 7332 is in use, the launcher will detect and kill stale Blender processes automatically.

## Native MCP server (optional)

Blender ships an **official MCP server** from the Blender Foundation
([blender.org/lab/mcp-server](https://www.blender.org/lab/mcp-server/)). SONG
connects to it **directly** — the tool's manifest declares it in `mcpServers`,
so SONG's native MCP client handles the handshake and surfaces its tools as
`mcp_blender-mcp_*`. No Python-side MCP client is needed.

It has two components that talk over a TCP socket (`localhost:9876`):

- A **Blender add-on** that runs inside Blender and executes requests.
- An **MCP server** (stdio) that SONG launches and that relays requests to the
  add-on. It also bundles the full Blender Python API + user manual as MCP
  resources.

To use it:

1. Install `uv` (the `uvx` launcher runs the server).
2. Install and enable the add-on inside Blender:
   - Add the Blender Lab extensions repository: `https://lab.blender.org/`
   - **Edit → Preferences → Extensions** → install the **MCP** add-on and
     enable it. (Or drag-and-drop the `.zip` from the MCP Server page.)
3. Launch the tool from SONG. SONG connects to the MCP server lazily on launch.

> **Note:** SONG resolves `uvx` to its full path at launch, so it works even
> when SONG is started from the desktop (where the shell `PATH` isn't inherited).
> The server is run self-contained via
> `uvx --from "git+…/blender_mcp.git#subdirectory=mcp" blender-mcp`, so no
> separate pip install is needed.

The JSON-RPC `blender.execute` entry point remains the primary path for the
operations this tool owns; the MCP server is an *additional* typed surface.

## Method Naming

The tool exposes a **single** unified entry point plus a helper:

- `blender.execute` — Execute any operation via `{action, params}`
- `blender.list_actions` — Enumerate all available actions

All operations are reachable through `blender.execute` with an `action` name
(e.g. `create`, `set_transform`, `modifier_add`, `window.embed`). The action name
may omit the `blender.` prefix.

## Window Control (Panel Embedding)

Window control is available as actions through `blender.execute`:

| Action | Description |
|--------|-------------|
| `window.set_position` | Move/resize window |
| `window.set_decorations` | Show/hide title bar |
| `window.set_always_on_top` | Keep on top |
| `window.embed` | Full embed setup |
| `window.release` | Restore to normal |

**Note**: Blender's Python API has limited window control at runtime. For reliable embedding, use the `SONG_WINDOW_*` environment variables when launching:
- `SONG_WINDOW_X`, `SONG_WINDOW_Y` — Position
- `SONG_WINDOW_WIDTH`, `SONG_WINDOW_HEIGHT` — Size
- `SONG_WINDOW_STATE` — `normal`, `maximized`, `fullscreen`, `no-focus`

## Error Handling

Every action is wrapped with `_safe_wrap()`. Errors return a structured dict:
```json
{"error": "RuntimeError: poll() failed", "action": "edit", "hint": "..."}
```

Common fixes:
- **poll() error** → Wrong mode. Use `set_mode('EDIT')` first.
- **Object not found** → Use `get_objects` to list names.
- **Invalid params** → Check types: arrays for locations, radians for rotation.
- **Unknown action** → Call `blender.list_actions` to enumerate.

## Capabilities

- **3D Modeling**: Primitives, transforms, modifiers, booleans
- **Edit Mode**: Extrude, bevel, inset, subdivide, loop cut, merge, dissolve (via `edit`)
- **Selection**: Unified `select` block (loop, ring, random, non-manifold, etc.)
- **Sculpting**: Brush management, symmetry, dyntopo, masks, face sets, filters
- **Physics**: Rigid body world, constraints, baking
- **Animation**: Keyframes, playback, frame control
- **Rigging**: Armatures, bones, constraints, drivers
- **Curves**: Bezier, NURBS primitives and edit operations
- **Text**: 3D text with fonts, extrusion, bevel, alignment
- **Rendering**: Camera, lights, render to file
- **Materials**: Create, assign, delete with RGBA colors
- **Mesh Inspection**: Vertex/edge/face counts, normals, UV data, selection counts

## Testing

```bash
# Syntax check all Python files
python3 -m py_compile __init__.py blender_methods.py blender_http_server.py app.py

# Test the HTTP server standalone (without Blender — will fail on bpy calls)
# This just verifies the server starts and responds to rpc.ping
cd tools/blender
python3 -c "
from blender_http_server import BlenderHTTPJSONRPCServer
s = BlenderHTTPJSONRPCServer('127.0.0.1', 7332)
s.register('rpc.ping', lambda: {'pong': True})
s.start()
import time; time.sleep(1)
import urllib.request, json
req = urllib.request.Request('http://127.0.0.1:7332', data=json.dumps({'jsonrpc':'2.0','id':1,'method':'rpc.ping'}).encode(), headers={'Content-Type':'application/json'})
resp = urllib.request.urlopen(req)
print(resp.read().decode())
s.stop()
"
```
