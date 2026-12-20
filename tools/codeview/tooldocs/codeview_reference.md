# CodeView Viewer

A read-only viewer for Song's CodeView workspaces. It shows every file the AI
has open (via the `cv_*` tools) in a vertical bar, and opens them in tabs when
clicked.

## How it works

Song's main process holds the CodeView workspaces in memory. This tool is a
**webview** that:

1. Fetches the workspace list + file content from Song's **orchestrator** HTTP
   server (port 9000) via read-only endpoints:
   - `GET /codeview/workspaces` → `{workspaces: [{name, path, lineCount, modified}]}`
   - `GET /codeview/content?name=...` → `{content: "..."}`
2. Live-refreshes via a WebSocket push (`/codeview/ws`) that Song emits whenever
   the AI opens, closes, or edits a workspace.

The tool's `app.py` proxies those endpoints (so the webview only talks to its
own origin) and bridges the WebSocket push.

## Features

- **Vertical bar** — every open workspace, with a "modified" dot.
- **Tabs** — click a bar item to open/activate a tab; close tabs with ×.
- **Read-only** — you can view, but not edit (the AI edits via `cv_*` tools).
- **Live** — updates the instant the AI changes a file.

## Configuration

| Env var | Default | Purpose |
|---------|---------|---------|
| `SONG_ORCHESTRATOR_URL` | `http://127.0.0.1:9000` | Song's orchestrator base URL |

No user configuration is required in normal use.
