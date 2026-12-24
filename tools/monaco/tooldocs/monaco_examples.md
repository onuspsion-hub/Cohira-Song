# Monaco Editor — Worked Examples

Every call below is `monaco.execute(action, params)`. The `monaco.` prefix on the
action name is optional.

---

## 1. Start a document from scratch

```
list_documents {}
  -> {ok: true, count: 0, active_id: null, documents: []}

create_document {"title": "notes.md", "language": "markdown", "content": "# Notes\n"}
  -> {ok: true, doc_id: "notes-md-7f3a", title: "notes.md", language: "markdown", version: 1, lines: 2}
```

The human's Monaco panel switches to `notes-md-7f3a` as soon as it is created.

---

## 2. The read → edit → verify loop

```
get_content {"doc_id": "notes-md-7f3a"}
  -> {ok: true, ..., version: 1, content: "# Notes\n"}

apply_edit {"doc_id": "notes-md-7f3a", "old_text": "# Notes", "new_text": "# Project Notes", "base_version": 1}
  -> {ok: true, doc_id: "notes-md-7f3a", version: 2, matched_line: 1, replaced_lines: 1, lines: 2}

get_lines {"doc_id": "notes-md-7f3a", "start_line": 1, "end_line": 2}
  -> {ok: true, total_lines: 2, start_line: 1, end_line: 2, lines: ["# Project Notes", ""], text: "# Project Notes\n"}
```

Passing `base_version` means a human edit that landed in between is reported as
`version_conflict` instead of being silently overwritten.

---

## 3. Handling a version conflict

You read the document at version 2, the human types while you think, and your
edit is refused:

```
apply_edit {"doc_id": "notes-md-7f3a", "old_text": "old line", "new_text": "new line", "base_version": 2}
  -> {error: "Version conflict ...", hint: "Re-read the document with get_content, then re-apply your edit against the current content.", code: "version_conflict"}

get_content {"doc_id": "notes-md-7f3a"}
  -> {ok: true, version: 3, content: "# Project Notes\nold line — plus the human's new text\n"}

apply_edit {"doc_id": "notes-md-7f3a", "old_text": "old line", "new_text": "new line", "base_version": 3}
  -> {ok: true, version: 4, matched_line: 2, replaced_lines: 1}
```

Never retry with a bumped `base_version` you did not read — re-read first.

---

## 4. Line-range editing (when the text is not unique)

`old_text` must match exactly once. When the same text appears several times,
switch to line mode:

```
get_lines {"doc_id": "app-py-9c1d", "start_line": 10, "end_line": 16}
  -> {ok: true, lines: ["def main():", "    run()", "    run()", ...]}

apply_edit {"doc_id": "app-py-9c1d", "start_line": 11, "end_line": 12, "new_text": "    run(verbose=True)"}
  -> {ok: true, version: 6, matched_line: 11, replaced_lines: 2}
```

Delete lines by passing `new_text: ""` (or omitting `new_text`):

```
apply_edit {"doc_id": "app-py-9c1d", "start_line": 4, "end_line": 4, "new_text": ""}
```

---

## 5. Type where the human's cursor is

```
get_cursor {}
  -> {ok: true, active_id: "app-py-9c1d", ui_attached: true,
      cursor: {line: 24, column: 5, selection_end: null}}

insert_text {"text": "    # TODO: handle the empty case\n"}
  -> {ok: true, version: 7, inserted_at: {line: 24, column: 5}, lines: 31}
```

With no `line`/`column`, `insert_text` uses the cursor position reported above.

---

## 6. Open a file, edit it, save it

```
open_file {"path": "/home/me/project/app.py"}
  -> {ok: true, doc_id: "app-py-9c1d", title: "app.py", language: "python",
      version: 1, file_path: "/home/me/project/app.py", lines: 42, chars: 1103}

search_document {"doc_id": "app-py-9c1d", "query": "def main", "regex": false}
  -> {ok: true, count: 1, matches: [{line: 38, column: 1, text: "def main", line_text: "def main():"}]}

apply_edit {"doc_id": "app-py-9c1d", "old_text": "def main():\n    run()", "new_text": "def main():\n    run(verbose=True)"}
  -> {ok: true, version: 2, matched_line: 38, replaced_lines: 2}

save_file {"doc_id": "app-py-9c1d"}
  -> {ok: true, doc_id: "app-py-9c1d", path: "/home/me/project/app.py", bytes: 1120}
```

If the file is already open, `open_file` returns the existing document instead
of creating a second one — so you never clobber the human's in-progress buffer.

---

## 7. Watch the human's edits (opt-in)

Human edits do **not** interrupt you by default. When the human wants you to
react to what they type:

```
set_notifications {"notify_on_human_edit": true}
  -> {ok: true, notify_on_human_edit: true}
```

You then receive a push like:

```
[Push Event from jsonrpc:monaco] monaco.document_changed:
{"doc_id": "app-py-9c1d", "title": "app.py", "version": 9, "chars": 1180}
```

A push carries metadata only — read the content with `get_content` before
acting on it. Turn it off when you are done:

```
set_notifications {"notify_on_human_edit": false}
```

---

## 8. Several documents at once

```
list_documents {}
  -> {ok: true, count: 3, active_id: "app-py-9c1d", documents: [
       {id: "app-py-9c1d", title: "app.py", language: "python", version: 9, dirty: true, active: true, ...},
       {id: "notes-md-7f3a", title: "notes.md", language: "markdown", version: 4, dirty: false, active: false, ...},
       {id: "config-json-2b7e", title: "config.json", language: "json", version: 1, dirty: false, active: false, ...}
     ]}

get_content {"doc_id": "config-json-2b7e"}     # read a non-active buffer
set_active_document {"doc_id": "notes-md-7f3a"} # bring one to the human's screen
delete_document {"doc_id": "config-json-2b7e"}  # close a buffer (file untouched)
```

`doc_id` is optional on most actions — omit it to work on whichever document is
active.

---

## 9. Whole-file rewrite

When the change is large, skip the surgical edit and replace the content:

```
get_content {"doc_id": "scratch-txt-5d10"}
  -> {ok: true, version: 2, content: "..."}

write_content {"doc_id": "scratch-txt-5d10", "content": "a fresh start\n", "base_version": 2}
  -> {ok: true, version: 3, lines: 2, chars: 14}
```

`write_content` with an unchanged string is a no-op and does not bump the version.

---

## 10. What the human sees

The Monaco panel lists every document (title, language, version, line count,
dirty dot) and shows the active one. When you change a document the editor
updates its text and keeps the human's cursor where it was. When the human
types, their edit lands in the same store you read from — the next `get_content`
shows it.
