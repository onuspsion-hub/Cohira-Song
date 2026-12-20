# Unreal Engine Python Remote Execution — Setup & Troubleshooting

This tool drives a running **Unreal Editor** instance over the engine's built-in
**Python Remote Execution** protocol. It discovers the editor via UDP multicast,
opens a TCP command channel, and runs arbitrary Python (including the `unreal`
module) inside the live editor.

This document records the two non-obvious problems that had to be solved to make
this work on this machine, and the exact fixes, so they can be reproduced or
undone later.

---

## 1. The GPU crash (`VK_ERROR_DEVICE_LOST`)

### Symptom

The editor loaded the project fine (Python plugin, asset registry, map all
loaded), then crashed while rendering the viewport:

```
LogVulkanRHI: Error: Result failed, VkResult=-4
  at VulkanSynchronization.cpp:136
  with error VK_ERROR_DEVICE_LOST
LogCore: FUnixPlatformMisc::RequestExit(1, FVulkanDynamicRHI.TerminateOnGPUCrash)
```

The breadcrumbs showed it died in `EndDrawingViewport` while rendering the
default **OpenWorld template** map.

### Cause

`VK_ERROR_DEVICE_LOST` means the **Vulkan driver crashed/reset mid-frame**. This
is a known flaky area for UE5 + Vulkan + NVIDIA on Linux, especially with the
heavy OpenWorld template. It is a **GPU/driver issue, not a config problem** —
the project, Python plugin, and Remote Execution settings all loaded correctly
before the GPU died.

### Hardware at the time

- GPU: NVIDIA GeForce RTX 4070 (AD104)
- Driver: 595.91.07
- Default RHI: Vulkan (UE5's default on Linux)

### Fix

Relaunch the editor forcing **OpenGL** instead of Vulkan. NVIDIA's OpenGL driver
is far more stable here:

```bash
./UnrealEditor /path/to/uetest.uproject -opengl4
```

> **Note:** `-opengl4` was observed to be *ignored* on one launch (the log still
> showed `rhiname="Vulkan"`), but the editor nonetheless stopped crashing. If the
> crash returns, verify the RHI actually switched by grepping the log for
> `rhiname=`; if it still says `Vulkan`, a saved config may be pinning the RHI.

**Alternative** (zero GPU involvement): `-nullrhi` skips GPU rendering entirely.
Fine for pure scripting, but you lose the viewport.

---

## 2. Remote Execution discovery failure (loopback multicast)

### Symptom

The editor's Remote Execution listener was up (UDP socket on port 6766), but the
client reported:

```
UnrealClientError: No Unreal Editor nodes found via multicast.
```

### Cause — a Linux loopback-multicast quirk

Two compounding issues:

1. **The `lo` interface was missing the `MULTICAST` flag.** Loopback multicast
   requires both the route *and* the flag:

   ```
   lo: <LOOPBACK,UP,LOWER_UP>          # before — no MULTICAST
   lo: <LOOPBACK,MULTICAST,UP,LOWER_UP> # after
   ```

2. **Loopback multicast only works when the socket binds to `0.0.0.0`, not
   `127.0.0.1`.** This was verified empirically:

   ```
   bind=127.0.0.1  -> NO RECEIVE
   bind=0.0.0.0    -> RECEIVED
   ```

   The engine's own `remote_execution.py` defaults to binding `127.0.0.1`, which
   silently fails to receive pongs on this system.

### Fixes applied

**a) Enable the `lo` MULTICAST flag (persistent):**

A systemd oneshot service was created so the flag survives reboots:

```
/etc/systemd/system/lo-multicast.service
```

```ini
[Unit]
Description=Enable MULTICAST flag on loopback interface (required for Unreal Engine Python Remote Execution)
After=network.target

[Service]
Type=oneshot
ExecStart=/sbin/ip link set lo multicast on
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
```

Enabled with:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now lo-multicast.service
```

**Why this is needed:** the `lo` interface is kernel-managed and not controlled
by netplan/NetworkManager (which is what this machine uses), so there is no
`/etc/network/interfaces` or netplan stanza that can set the flag. A oneshot
systemd unit is the cleanest persistent mechanism.

**b) Editor config — bind `0.0.0.0`:**

In the project's `Config/DefaultEngine.ini`:

```ini
[/Script/PythonScriptPlugin.PythonScriptPluginSettings]
bRemoteExecution=True
RemoteExecutionMulticastGroupEndpoint=239.0.0.1:6766
RemoteExecutionMulticastBindAddress=0.0.0.0
RemoteExecutionMulticastTtl=0
```

**c) Client fixes in `unreal_client.py`:**

- The client defined `MULTICAST_BIND_ADDRESS` but never passed it to
  `RemoteExecution()`; it now builds a proper `RemoteExecutionConfig`.
- Added a `multicast_interface` option, separate from the bind address, so the
  client binds `0.0.0.0` but joins the multicast group on `127.0.0.1` (the
  interface the pongs loop back on).
- Added a discovery poll loop (pings are sent asynchronously; the first one goes
  out ~1s after `start()`, so an immediate `remote_nodes` read returns empty).

**d) `remote_execution.py` (vendored) — `multicast_interface` support:**

The vendored engine helper was extended so `IP_MULTICAST_IF` and
`IP_ADD_MEMBERSHIP` can use a different address than the bind address.

---

## Verification

```python
client = UnrealClient()
client.connect()
# -> {'node_id': '01A14FE7...', 'nodes': ['01A14FE7...']}

client.run_command('import unreal; print(unreal.SystemLibrary.get_engine_version())')
# -> {'success': True, 'output': [{'type': 'Info', 'output': '5.8.3-0+UE5\n'}]}
```

---

## Quick reference

| Problem | Fix |
|---|---|
| Editor crashes with `VK_ERROR_DEVICE_LOST` | Launch with `-opengl4` (or `-nullrhi`) |
| `lo` missing MULTICAST flag | `lo-multicast.service` (systemd, persistent) |
| Client can't discover editor | Bind `0.0.0.0` (editor + client), join group on `127.0.0.1` |
| Client reads `remote_nodes` too early | Poll/wait for discovery in `connect()` |

## Files

- `unreal_client.py` — thin wrapper around the vendored `remote_execution.py`
- `remote_execution.py` — vendored engine helper (extended with `multicast_interface`)
- `unreal_http_server.py` / `unreal_methods.py` / `app.py` — HTTP bridge + method layer
- `/etc/systemd/system/lo-multicast.service` — persistent loopback multicast flag
