# Monaco Editor — Reference

The Monaco tool is a **shared editor**: the AI (through `monaco.execute`) and the
human (in the Monaco panel) edit the same documents. One document store backs
both sides, so an edit on either side is visible to the other.

- Entry point: `monaco.execute(action, params)` — the `monaco.` prefix is optional.
- Discovery: `monaco.list_actions` — every action with a one-line description.
- Failure shape: `{"error": "...", "hint": "...", "code": "..."}` — always read `hint`.
- Success shape: `{"ok": true, ...}` plus the action's fields.

---

## Document model

Every open buffer is a **document**:

| Field | Meaning |
|-------|---------|
| `id` | Stable id, e.g. `main-py-1a2b`. Used by every action. |
| `title` | Display name (defaults to the file name for `open_file`). |
| `language` | Monaco language id, e.g. `python`, `typescript`, `markdown`. |
| `version` | Bumped on every change. Pass it back as `base_version`. |
| `dirty` | `true` when the buffer has unsaved changes. |
| `file_path` | Bound file on disk, or `null` for an unsaved buffer. |
| `lines` / `chars` | Size of the content. |
| `active` | `true` for the document the editor is showing. |

**The active document** is the one the human sees. Any action that takes
`doc_id` may omit it to target the active document.

---

## Actions

### Inspecting

#### `list_documents`
No parameters. Returns `{ok, count, active_id, documents: [summary...]}` — one
summary per open document (no content).

#### `get_content`
| Param | Type | Notes |
|-------|------|-------|
| `doc_id` | string | Optional — defaults to the active document. |

Returns `{ok, doc_id, title, language, version, dirty, file_path, lines, chars, content}`.

#### `get_lines`
| Param | Type | Notes |
|-------|------|-------|
| `doc_id` | string | Optional. |
| `start_line` | int | 1-based, inclusive. Default 1. |
| `end_line` | int | 1-based, inclusive. Default: last line. |

Returns `{ok, doc_id, version, total_lines, start_line, end_line, lines: [...], text}`.

#### `search_document`
| Param | Type | Notes |
|-------|------|-------|
| `doc_id` | string | Optional. |
| `query` | string | Text, or a regex when `regex: true`. |
| `regex` | bool | Default `false`. |
| `ignore_case` | bool | Default `false`. |

Returns `{ok, count, matches: [{line, column, text, line_text}...]}` — 1-based.

#### `get_cursor`
No required parameters. Returns where the human's cursor is:

```
{ok, active_id, ui_attached, cursor: {line, column, selection_end}, cursors: {doc_id: {...}}}
```

`ui_attached` is `false` when no editor panel is connected (headless use).

#### `get_status`
No parameters. Returns `{ok, documents, active_id, ui_attached, notify_on_human_edit, data_dir, platform, pid}`.

#### `list_languages`
No parameters. Returns `{ok, languages: [...], extensions: {...}}` — valid values
for the `language` parameter.

---

### Creating and opening

#### `create_document`
| Param | Type | Notes |
|-------|------|-------|
| `title` | string | Display name. Default `"Untitled"`. |
| `language` | string | Monaco language id. Default `"plaintext"`. |
| `content` | string | Initial text. Default `""`. |
| `doc_id` | string | Optional id hint (a suffix is added if taken). |
| `activate` | bool | Make it the active document. Default `true`. |

Returns `{ok, doc_id, title, language, version, lines}`.

#### `open_file`
| Param | Type | Notes |
|-------|------|-------|
| `path` | string | **Required.** Absolute path to a text file. |
| `language` | string | Optional — inferred from the extension otherwise. |
| `activate` | bool | Default `true`. |

If the file is already open, its existing document is returned (reused, not
duplicated). Returns `{ok, doc_id, title, language, version, file_path, lines, chars}`.

#### `save_file`
| Param | Type | Notes |
|-------|------|-------|
| `doc_id` | string | Optional. |
| `path` | string | Optional — defaults to the document's bound file. |

Returns `{ok, doc_id, path, bytes}`. Clears `dirty`.

---

### Editing

#### `apply_edit` — the main tool
Two modes. Pick one.

**Text mode** — replace a unique string:
| Param | Type | Notes |
|-------|------|-------|
| `doc_id` | string | Optional. |
| `old_text` | string | **Must occur exactly once.** |
| `new_text` | string | Replacement (may be `""` to delete). |
| `base_version` | int | Optional — see *Optimistic concurrency*. |

**Line mode** — replace a line range:
| Param | Type | Notes |
|-------|------|-------|
| `doc_id` | string | Optional. |
| `start_line` | int | 1-based, inclusive. |
| `end_line` | int | 1-based, inclusive. Defaults to `start_line`. |
| `new_text` | string | Replacement text. `""` deletes the lines. Omit to delete. |
| `base_version` | int | Optional. |

Returns `{ok, doc_id, version, matched_line, replaced_lines, lines}`.

Errors: `not_found` (old_text absent), `ambiguous` (old_text matched more than
once), `version_conflict` (see below), `bad_params`.

#### `write_content`
| Param | Type | Notes |
|-------|------|-------|
| `doc_id` | string | Optional. |
| `content` | string | **Required.** The complete new text. |
| `base_version` | int | Optional. |

Whole-file replace. Returns `{ok, doc_id, version, lines, chars}`.

#### `insert_text`
| Param | Type | Notes |
|-------|------|-------|
| `doc_id` | string | Optional. |
| `text` | string | **Required.** |
| `line` | int | 1-based. **Omit to insert at the human's cursor.** |
| `column` | int | 1-based. Default 1 (or the cursor's column). |

Returns `{ok, doc_id, version, inserted_at: {line, column}, lines}`.

---

### Managing

#### `set_language` — `{doc_id?, language}` → `{ok, doc_id, language}`
#### `rename_document` — `{doc_id?, title}` → `{ok, doc_id, title}`
#### `set_active_document` — `{doc_id}` → `{ok, active_id}` (the editor switches to it)
#### `delete_document` — `{doc_id?}` → `{ok, deleted, active_id}` — closes the buffer; **never deletes a file**.

#### `set_notifications`
| Param | Type | Notes |
|-------|------|-------|
| `notify_on_human_edit` | bool | Default `false`. |

Returns `{ok, notify_on_human_edit}`.

When `true`, the tool pushes a `monaco.document_changed` event after the human
edits, and SONG resumes you with it. When `false` (the default) human edits do
not interrupt you — you see them the next time you read the document.

---

## Optimistic concurrency (`base_version`)

Every change bumps the document's `version`. Pass the version you read as
`base_version`, and the store refuses the edit if someone else changed the
document in between:

```json
{"error": "Version conflict on 'main-py-1a2b': you based this edit on version 7, but the document is now at version 9 (someone else changed it).",
 "hint": "Re-read the document with get_content, then re-apply your edit against the current content.",
 "code": "version_conflict"}
```

The fix is always the same: `get_content`, re-apply against what you just read.
`base_version` is optional — omit it to write unconditionally (e.g. when you are
the only writer).

---

## Error codes

| `code` | Meaning | Fix |
|--------|---------|-----|
| `not_found` | No such document, or `old_text` not in the document | `list_documents` / `get_content` |
| `ambiguous` | `old_text` matched more than once | add context, or use line mode |
| `version_conflict` | `base_version` is stale | re-read, then re-apply |
| `bad_params` | Missing or malformed parameter | check this page |
| `io_error` | A file could not be read or written | check the path and permissions |

Any action can also fail with `{"error": "Unknown action: ...", "hint": "..."}` —
call `monaco.list_actions`.

---

## Transport

- **JSON-RPC 2.0 over HTTP** on `http://127.0.0.1:<port>` — the model's path.
- **WebSocket** on the same port — the human's editor at `/ws/ui`, and SONG's
  push listener at `/ws` (root). Pushes are JSON-RPC notifications with no `id`.
- **Web UI** at `http://127.0.0.1:<port>/` — the Monaco panel.
- **`GET /api/browse?path=<dir>`** — directory listing used by the panel's
  **Open** dialog (returns `{path, parent, entries: [{name, path, is_dir, size}]}`).

Persistence: documents are stored as JSON in `~/.song_monaco/docs` (override with
`MONACO_DATA_DIR`), so they survive a restart.

## The panel's Open dialog

The panel's **Open** button browses the filesystem through `/api/browse` and
calls `open_file` for the chosen path — the same action the model uses. You can
also type a path into the dialog and press Enter. So a file the human opens from
the panel shows up in `list_documents` for the model, and vice versa.
