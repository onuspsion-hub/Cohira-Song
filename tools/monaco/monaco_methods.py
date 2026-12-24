# -*- coding: utf-8 -*-
"""
monaco_methods.py — the model-facing action surface for the Monaco tool.

One unified entry point, `monaco.execute(action, params)`, dispatches to the
action wrappers below. Every wrapper returns plain JSON-serialisable data:

  * success → a dict with "ok": True plus the result fields
  * failure → {"error": "...", "hint": "..."} (never raises)

The actions operate on the shared DocumentStore (monaco_store.py), which is the
same store the human's Monaco editor is bound to. That is what makes this a
tag-team tool: the model writes through here, the human types in the panel, and
both see the same buffers.
"""

from __future__ import annotations

import os
import platform
from typing import Any, Dict, List, Optional

from monaco_store import (
    EXTENSION_LANGUAGES,
    KNOWN_LANGUAGES,
    DocumentStore,
    StoreError,
)

# ── the shared store (one per process) ──────────────────────────────────────

_store: Optional[DocumentStore] = None


def get_store() -> DocumentStore:
    """Return the process-wide DocumentStore, creating it on first use."""
    global _store
    if _store is None:
        _store = DocumentStore()
    return _store


def reset_store(store: DocumentStore) -> DocumentStore:
    """Point the module at a specific store (used by tests)."""
    global _store
    _store = store
    return store


# ── helpers ─────────────────────────────────────────────────────────────────

def _err(message: str, hint: str = "", **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"error": message}
    if hint:
        out["hint"] = hint
    out.update(extra)
    return out


def _doc_id(params: Dict[str, Any], store: DocumentStore) -> str:
    """Resolve the target document: explicit `doc_id`, or the active one."""
    doc_id = params.get("doc_id") or params.get("id")
    if doc_id:
        return str(doc_id)
    active = store.active_id()
    if active:
        return active
    raise StoreError(
        "No doc_id given and no document is active",
        hint="Pass doc_id, or create one with create_document / open_file.",
        code="bad_params",
    )


# ── actions ─────────────────────────────────────────────────────────────────

def list_documents(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """List every open document (summaries only — no content)."""
    store = get_store()
    docs = store.list_documents()
    return {
        "ok": True,
        "count": len(docs),
        "active_id": store.active_id(),
        "documents": docs,
    }


def get_content(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Read a document's full text plus its version."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    doc = store.get(doc_id)
    return {
        "ok": True,
        "doc_id": doc["id"],
        "title": doc["title"],
        "language": doc["language"],
        "version": doc["version"],
        "dirty": doc["dirty"],
        "file_path": doc["file_path"],
        "lines": doc["content"].count("\n") + 1,
        "chars": len(doc["content"]),
        "content": doc["content"],
    }


def get_lines(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Read a 1-based inclusive line range of a document."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    result = store.lines_of(
        doc_id,
        start=params.get("start_line", params.get("start")),
        end=params.get("end_line", params.get("end")),
    )
    result["ok"] = True
    return result


def create_document(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Create a new document (and make it active by default)."""
    params = params or {}
    store = get_store()
    doc = store.create(
        title=params.get("title"),
        language=params.get("language") or "plaintext",
        content=params.get("content") or "",
        doc_id=params.get("doc_id"),
        activate=bool(params.get("activate", True)),
        source="model",
    )
    return {
        "ok": True,
        "doc_id": doc["id"],
        "title": doc["title"],
        "language": doc["language"],
        "version": doc["version"],
        "lines": doc["content"].count("\n") + 1,
    }


def open_file(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Open a file from disk into the editor (reuses it if already open)."""
    params = params or {}
    store = get_store()
    path = params.get("path")
    if not path:
        return _err("`path` is required", hint="Pass an absolute path, e.g. /home/me/app.py")
    doc = store.open_file(
        path,
        language=params.get("language"),
        source="model",
        activate=bool(params.get("activate", True)),
    )
    return {
        "ok": True,
        "doc_id": doc["id"],
        "title": doc["title"],
        "language": doc["language"],
        "version": doc["version"],
        "file_path": doc["file_path"],
        "lines": doc["content"].count("\n") + 1,
        "chars": len(doc["content"]),
    }


def save_file(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Write a document back to its bound file (or to a new path)."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    result = store.save_file(doc_id, path=params.get("path"), source="model")
    result["ok"] = True
    return result


def write_content(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Replace a document's entire content (whole-file write)."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    content = params.get("content")
    if content is None:
        return _err(
            "`content` is required",
            hint="Use write_content for a whole-file replace, or apply_edit for a "
                 "targeted change.",
        )
    doc = store.update_content(
        doc_id,
        str(content),
        base_version=params.get("base_version"),
        source="model",
    )
    return {
        "ok": True,
        "doc_id": doc["id"],
        "version": doc["version"],
        "lines": doc["content"].count("\n") + 1,
        "chars": len(doc["content"]),
    }


def apply_edit(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Make a targeted edit: unique-text replace, or a 1-based line-range replace."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    doc = store.apply_edit(
        doc_id,
        old_text=params.get("old_text"),
        new_text=params.get("new_text"),
        start_line=params.get("start_line"),
        end_line=params.get("end_line"),
        base_version=params.get("base_version"),
        source="model",
    )
    return {
        "ok": True,
        "doc_id": doc["id"],
        "version": doc["version"],
        "matched_line": doc["matched_line"],
        "replaced_lines": doc["replaced_lines"],
        "lines": doc["content"].count("\n") + 1,
    }


def insert_text(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Insert text at a 1-based line/column — or at the human's cursor."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    text = params.get("text")
    if text is None:
        return _err("`text` is required", hint="Pass the text to insert.")
    doc = store.insert_at(
        doc_id,
        str(text),
        line=params.get("line"),
        column=params.get("column"),
        source="model",
    )
    return {
        "ok": True,
        "doc_id": doc["id"],
        "version": doc["version"],
        "inserted_at": doc["inserted_at"],
        "lines": doc["content"].count("\n") + 1,
    }


def search_document(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Find text or a regex in a document; returns 1-based line/column matches."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    query = params.get("query")
    if not query:
        return _err("`query` is required", hint="Pass the text or pattern to find.")
    result = store.search(
        doc_id,
        str(query),
        regex=bool(params.get("regex", False)),
        ignore_case=bool(params.get("ignore_case", False)),
    )
    result["ok"] = True
    return result


def set_language(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Change a document's syntax highlighting language."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    language = params.get("language")
    if not language:
        return _err("`language` is required", hint="Call list_languages for valid ids.")
    doc = store.set_language(doc_id, str(language), source="model")
    return {"ok": True, "doc_id": doc["id"], "language": doc["language"]}


def rename_document(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Rename a document's title (the id does not change)."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    title = params.get("title")
    if not title:
        return _err("`title` is required", hint="Pass the new title.")
    doc = store.rename(doc_id, str(title), source="model")
    return {"ok": True, "doc_id": doc["id"], "title": doc["title"]}


def delete_document(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Close a document (removes it from the workspace; never touches its file)."""
    params = params or {}
    store = get_store()
    doc_id = _doc_id(params, store)
    result = store.delete(doc_id, source="model")
    result["ok"] = True
    return result


def set_active_document(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Make a document the active one (the editor will switch to it)."""
    params = params or {}
    store = get_store()
    doc_id = params.get("doc_id") or params.get("id")
    if not doc_id:
        return _err("`doc_id` is required", hint="Call list_documents for the ids.")
    result = store.set_active(str(doc_id), source="model")
    result["ok"] = True
    return result


def get_cursor(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Where the human's cursor is right now (line/column, selection)."""
    store = get_store()
    live = store.get_live_state()
    out: Dict[str, Any] = {
        "ok": True,
        "active_id": live["active_id"],
        "ui_attached": live["ui_attached"],
    }
    if params and params.get("doc_id"):
        out["cursor"] = live["cursors"].get(str(params["doc_id"]))
    else:
        active = live["active_id"]
        out["cursor"] = live["cursors"].get(active) if active else None
    out["cursors"] = live["cursors"]
    return out


def set_notifications(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Turn human-edit pushes to the model on or off.

    Off by default: SONG auto-resumes the model on every push, so pushing on
    each keystroke would make the model interrupt the human while they type.
    Turn it on when you want to be told when the human stops editing.
    """
    params = params or {}
    store = get_store()
    result = store.set_notifications(bool(params.get("notify_on_human_edit", False)))
    result["ok"] = True
    return result


def list_languages(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """List Monaco language ids (for `language` params)."""
    return {
        "ok": True,
        "count": len(KNOWN_LANGUAGES),
        "languages": KNOWN_LANGUAGES,
        "extensions": EXTENSION_LANGUAGES,
    }


def get_status(params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Tool status: documents open, UI attached, notification policy."""
    store = get_store()
    docs = store.list_documents()
    return {
        "ok": True,
        "documents": len(docs),
        "active_id": store.active_id(),
        "ui_attached": store.has_ui(),
        "notify_on_human_edit": store.notify_on_human_edit,
        "data_dir": str(store.data_dir),
        "platform": platform.system(),
        "pid": os.getpid(),
    }


# ── the action table + unified dispatcher ───────────────────────────────────

ACTIONS = {
    "list_documents": list_documents,
    "get_content": get_content,
    "get_lines": get_lines,
    "create_document": create_document,
    "open_file": open_file,
    "save_file": save_file,
    "write_content": write_content,
    "apply_edit": apply_edit,
    "insert_text": insert_text,
    "search_document": search_document,
    "set_language": set_language,
    "rename_document": rename_document,
    "delete_document": delete_document,
    "set_active_document": set_active_document,
    "get_cursor": get_cursor,
    "set_notifications": set_notifications,
    "list_languages": list_languages,
    "get_status": get_status,
}

# One-line descriptions shown by list_actions (the full reference is in
# tooldocs/monaco_reference.md).
ACTION_DESCRIPTIONS = {
    "list_documents": "List every open document (id, title, language, version, dirty, file_path).",
    "get_content": "Read a document's full text and version.",
    "get_lines": "Read a 1-based inclusive line range of a document.",
    "create_document": "Create a new document (title, language, content).",
    "open_file": "Open a file from disk into the editor.",
    "save_file": "Write a document back to its bound file (or a new path).",
    "write_content": "Replace a document's entire content.",
    "apply_edit": "Targeted edit: unique old_text→new_text, or a 1-based line range.",
    "insert_text": "Insert text at a 1-based line/column, or at the human's cursor.",
    "search_document": "Find text or a regex; returns line/column matches.",
    "set_language": "Change a document's syntax highlighting language.",
    "rename_document": "Rename a document's title.",
    "delete_document": "Close a document (never touches its file).",
    "set_active_document": "Make a document the active one.",
    "get_cursor": "Where the human's cursor/selection is right now.",
    "set_notifications": "Turn human-edit pushes to the model on/off (default off).",
    "list_languages": "List valid Monaco language ids.",
    "get_status": "Tool status: documents open, UI attached, notification policy.",
}


def list_actions() -> List[Dict[str, str]]:
    """Return every action with its one-line description."""
    return [
        {"name": name, "description": ACTION_DESCRIPTIONS.get(name, "")}
        for name in sorted(ACTIONS)
    ]


def execute(action: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Unified entry point: dispatch `action` with `params`.

    Accepts an action name with or without the "monaco." prefix. Returns a
    structured error dict on any failure (never raises).
    """
    if not isinstance(action, str) or not action.strip():
        return _err(
            "Invalid action: must be a non-empty string",
            hint="Call monaco.list_actions to see every available action.",
        )

    name = action.strip()
    if name.startswith("monaco."):
        name = name[len("monaco."):]

    fn = ACTIONS.get(name)
    if fn is None:
        close = [a for a in ACTIONS if name in a or a in name][:5]
        hint = f"Unknown action '{name}'."
        if close:
            hint += f" Did you mean: {', '.join(sorted(close))}?"
        else:
            hint += " Call monaco.list_actions to see every available action."
        return _err(f"Unknown action: {name}", hint=hint, valid_actions=sorted(ACTIONS))

    if params is None:
        params = {}
    if not isinstance(params, dict):
        return _err(
            "`params` must be an object",
            hint="Pass params as a JSON object, e.g. {\"doc_id\": \"main\"}.",
        )

    try:
        return fn(params)
    except StoreError as exc:
        return _err(exc.message, hint=exc.hint, code=exc.code)
    except TypeError as exc:
        return _err(
            f"Invalid parameters for '{name}': {exc}",
            hint="Check parameter names in tooldocs/monaco_reference.md.",
        )
    except Exception as exc:  # defensive: never leak a traceback to the model
        return _err(f"{type(exc).__name__}: {exc}", hint="See monaco_reference.md.")
