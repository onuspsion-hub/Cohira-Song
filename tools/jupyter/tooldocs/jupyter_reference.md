# Jupyter Tool Reference

## Contents

1. [Overview](#overview)
2. [Quick Start](#quick-start)
3. [Actions: Connection & Diagnostics](#actions-connection--diagnostics)
4. [Actions: Kernels](#actions-kernels)
5. [Actions: Code Execution](#actions-code-execution)
6. [Actions: Notebooks & Files](#actions-notebooks--files)
7. [Actions: Sessions](#actions-sessions)
8. [Guidelines](#guidelines)
9. [Troubleshooting](#troubleshooting)

> **Installing/launching Jupyter?** See the companion doc `jupyter_install.md`.

## Overview

Jupyter is driven over its **REST API** + **kernel WebSockets**. Every action is
invoked the same way:

```
jupyter.execute(action="<name>", params={...})
```

All actions return a plain dict. Failures return `{"error": "...", "hint": "..."}`
instead of raising — always check for an `"error"` key.

## Quick Start

```
jupyter.execute(action="get_version")
jupyter.execute(action="list_kernelspecs")
jupyter.execute(action="start_kernel", params={"name": "python3"})
jupyter.execute(action="execute", params={"code": "1 + 1"})
```

## Actions: Connection & Diagnostics

- `get_version()` → `GET /api/`
- `get_status()` → `GET /api/status`
- `list_kernelspecs()` → `GET /api/kernelspecs`

## Actions: Kernels

- `list_kernels()` → `GET /api/kernels`
- `start_kernel(name="python3", path="")` → `POST /api/kernels` → returns the
  kernel id (use it with `execute`).
- `kill_kernel(kernel_id)` → `DELETE /api/kernels/{id}`
- `interrupt_kernel(kernel_id)` → `POST /api/kernels/{id}/interrupt`
- `restart_kernel(kernel_id)` → `POST /api/kernels/{id}/restart`

## Actions: Code Execution

### `execute(code, kernel_id=None, timeout=60.0)`
Run code in a kernel and return the collected output:

```json
{
  "text": "2\n",
  "result": {"text/plain": "2"},
  "data": null,
  "error": null
}
```

- `text` — stdout/stderr stream output.
- `result` — the last expression's `execute_result` data.
- `data` — `display_data` (rich output: image/png, text/html, application/json,
  application/vnd.plotly.v1+json) as JSON.
- `error` — traceback text if the code raised.

If `kernel_id` is omitted, the most recently started kernel is used. Kernels are
**stateful** — variables persist across calls.

## Actions: Notebooks & Files

- `list_contents(path="")` → `GET /api/contents/{path}`
- `read_notebook(path)` → `GET /api/contents/{path}?content=1` (parsed JSON)
- `create_notebook(path)` → `POST /api/contents/{path}` (type=notebook)
- `save_notebook(path, content)` → `PUT /api/contents/{path}`
- `delete_file(path)` → `DELETE /api/contents/{path}`

## Actions: Sessions

- `list_sessions()` → `GET /api/sessions`
- `create_session(path, kernel_name="python3")` → `POST /api/sessions`

## Raw Escape Hatch

### `api_request(method, path, **json)`
Send any Jupyter REST request verbatim, e.g.
`api_request("GET", "/api/kernels")`.

## Guidelines

- Always `get_version()` at the start of a session.
- `list_kernelspecs()` before `start_kernel()`.
- Read the `error` field after every `execute()`.
- Kernels are stateful — reuse them; restart only when stuck.
- Save notebooks with `save_notebook` after editing.

## Troubleshooting

- **"Cannot reach Jupyter"** — Jupyter isn't running. Start it
  (`jupyter lab` / `jupyter notebook`).
- **"auth failed"** — wrong token; check `JUPYTER_TOKEN`.
- **"kernel busy" / "timed out"** — interrupt or restart the kernel.
- **"No kernel available"** — call `start_kernel` first.
