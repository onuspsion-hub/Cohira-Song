# Monaco Editor — SONG Tool

A shared code editor that the AI and the human drive together. Monaco (the VS
Code editor) is vendored locally, so it works offline with no CDN.

The point of the tool is **tag-team editing**: the model edits documents through
`monaco.execute(action, params)`, the human types in the Monaco panel, and both
are looking at the same buffers.

## What it does

- **Shared document store** — one store backs the model's RPC calls and the
  human's editor. An edit on either side is visible to the other.
- **Multi-document** — several buffers open at once; one is *active* (what the
  editor shows).
- **Targeted edits** — unique-text replace (`old_text`/`new_text`), line-range
  replace, whole-file write, and insert-at-cursor.
- **Optimistic concurrency** — every change bumps `version`; pass `base_version`
  and a concurrent human edit comes back as `version_conflict` instead of being
  silently overwritten.
- **Cursor awareness** — `get_cursor` reports where the human is; `insert_text`
  with no position types there.
- **Files** — `open_file` loads from disk (reusing an already-open buffer),
  `save_file` writes back. The panel's **Open** button browses the filesystem
  (via `/api/browse`) and calls the same `open_file`.
- **Opt-in live push** — `set_notifications(notify_on_human_edit=true)` makes
  the tool push `monaco.document_changed` to SONG when the human edits.

## Requirements

- Python 3.9+ and the `websockets` package (installed into SONG's shared venv
  from `requirements.txt`).
- No npm, no network: Monaco 0.52.2 is vendored in `vendor/vs` (MIT licence, see
  `vendor/MONACO-LICENSE.txt`).

## Architecture

```
app.py               — entry point; HTTP JSON-RPC + static UI + WebSocket hub
monaco_store.py      — the shared document store (documents, versions, cursors)
monaco_methods.py    — the action surface: monaco.execute(action, params)
web/                 — the Monaco panel (index.html, app.js, styles.css)
vendor/vs/           — the vendored Monaco min build (loader, editor, languages)
tooldocs/            — auto-loaded reference docs
bridge_context.json  — SONG manifest (systemPrompt, methods, capabilities)
test_monaco.py       — end-to-end smoke test (54 checks)
```

## How it works

1. SONG launches `app.py --port <port>`.
2. The server listens on that port for three things:
   - `POST /` — JSON-RPC 2.0 (`monaco.execute`, `monaco.list_actions`, …),
   - `GET /` — the Monaco panel (`web/` + `vendor/`),
   - WebSocket `/ws/ui` (the human's editor) and `/ws` (SONG's push listener).
3. Both sides read and write the same `DocumentStore`; the store emits change
   events, the hub forwards them to the editor (always) and to SONG (only when
   the human asked to be reported on).
4. Documents are persisted as JSON in `~/.song_monaco/docs` (override with
   `MONACO_DATA_DIR`), so buffers survive a restart.

## Manual test

```bash
# with SONG's venv python
python app.py --port 7351
# open http://127.0.0.1:7351/ in a browser, then:
curl -s -X POST http://127.0.0.1:7351/ -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"monaco.execute","params":{"action":"create_document","params":{"title":"demo.py","language":"python","content":"print(1)\n"}}}'
```

Or run the smoke test:

```bash
python test_monaco.py
```

## Environment

| Variable | Default | Purpose |
|----------|---------|---------|
| `Cohira_BRIDGE_PORT` | `7351` | Port to listen on (SONG-assigned). |
| `MONACO_DATA_DIR` | `~/.song_monaco` | Where documents are persisted. |
| `MONACO_LOG_LEVEL` | `INFO` | `DEBUG` / `INFO` / `WARNING` / `ERROR`. |
