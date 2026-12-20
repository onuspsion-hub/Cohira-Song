# Unreal Engine Bridge — Install & Setup


**Paths:** Examples use `<export_dir>/...` as a placeholder for a directory that exists on the
current machine (e.g. a workspace folder, or the user's Documents). Replace it with a real
absolute path appropriate for the OS — do not write to `/tmp`, which does not exist on Windows.

This tool requires a **built Unreal Engine (5.x)**. It does not build the engine
for you — that's a separate, multi-hour source build.

## 1. Build the engine (if not already done)

From the source tree (e.g. `UnrealEngine-release/`):

```bash
./Setup.sh --force          # downloads ~31 GB of binary deps + bundled clang
./GenerateProjectFiles.sh
make                        # builds the editor (hours on 8 cores)
```

Run the editor:

```bash
cd Engine/Binaries/Linux/
./UnrealEditor
```

## 2. Enable the Python Editor Script Plugin

1. In the editor: **Edit → Plugins**.
2. Search for **Python Editor Script Plugin**.
3. Tick **Enabled**.
4. Restart the editor if prompted.

## 3. Enable Remote Execution

1. **Edit → Project Settings → Plugins → Python**.
2. Tick **Enable Remote Execution?**.
3. Note the **Multicast Group Endpoint** (default `239.0.0.1`) and the
   **Command Endpoint** (default `127.0.0.1:6776`).

## 4. Linux multicast route (IMPORTANT)

Remote Execution discovers editor "nodes" via UDP multicast. On Linux you must
add a route for the multicast group, or discovery will fail:

```bash
sudo ip route add 239.0.0.1 dev lo
```

This route is **not persistent** — re-run it after each reboot. (Match the IP to
your configured Multicast Group Endpoint.)

## 5. Headless runs (optional)

For `run_headless`, set `UE_EDITOR_CMD` to your `UnrealEditor-Cmd` binary, e.g.:

```bash
export UE_EDITOR_CMD="/path/to/UnrealEngine-release/Engine/Binaries/Linux/UnrealEditor-Cmd"
```

## 6. Native MCP server (optional, recommended)

Unreal ships a native **ModelContextProtocol** plugin that exposes hundreds of
typed tools across 50+ toolsets (actors, blueprints, materials, Niagara,
Sequencer, Control Rigs, GAS, automation tests, Live Coding, and more).

SONG connects to this server **directly** — the tool's manifest declares it in
`mcpServers`, so SONG's native MCP client handles the handshake and surfaces the
tools as `mcp_unreal-mcp_*`. You do **not** need the Python-side MCP client
(`unreal_mcp.py`) for this path.

To enable it:

1. In the `.uproject`, enable the **ModelContextProtocol** and **AllToolsets**
   plugins.
2. Set `bAutoStartServer=True` (or run `ModelContextProtocol.StartServer` in the
   editor console). The server listens on `http://127.0.0.1:8000/mcp`.
3. Launch the tool from SONG. SONG connects to the MCP server lazily on launch.

> **Note:** the editor's MCP server uses "tool search" mode by default, so
> `tools/list` returns only three meta-tools (`list_toolsets`, `describe_toolset`,
> `call_tool`). Real tools are dispatched server-side through `call_tool`. The
> legacy `mcp_*` actions (`mcp_check`, `mcp_list_toolsets`, `mcp_describe_toolset`,
> `mcp_call_tool`) remain available via `unreal.execute` for direct control.

**How to actually use the MCP tools** (the full workflow, safety rules, worked
examples, and project-skill discovery) is documented in `unreal_mcp.md` — read
that before driving the editor through MCP. The short version:

1. `mcp_unreal-mcp_list_toolsets` → find the toolset.
2. `mcp_unreal-mcp_describe_toolset` → read the exact tool names + parameters.
3. `mcp_unreal-mcp_call_tool` → run the tool with `toolset_name`, `tool_name`,
   `arguments`.

## Verification

1. `unreal.execute(action="check_connection")` → `{"connected": true, ...}`.
2. `unreal.execute(action="run_command", params={"command": "import unreal; print(unreal.SystemLibrary.get_engine_version())"})` → prints the engine version.
3. `unreal.execute(action="run_headless", params={"script_path": "<export_dir>/test.py"})` → returns a `job_id`; wait for the `unreal.job_completed` push.
4. (MCP) `mcp_unreal-mcp_list_toolsets` → lists the available toolsets.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| "No Unreal Editor nodes found" | Editor not running, plugin not enabled, or Remote Execution off. Check steps 2–3. |
| Discovery fails on Linux | Run `sudo ip route add 239.0.0.1 dev lo`. |
| `remote_execution.py` missing | Copy it from `Engine/Plugins/Experimental/PythonScriptPlugin/Content/Python/remote_execution.py` into the tool directory. |
| `UnrealEditor-Cmd not found` | Set `UE_EDITOR_CMD` to the correct path. |
