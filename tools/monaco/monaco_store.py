# -*- coding: utf-8 -*-
"""
monaco_store.py — the shared document store behind the Monaco tool.

Both sides of the partnership work on the SAME buffers:

  * the model, through `monaco.execute(...)` (JSON-RPC over HTTP), and
  * the human, through the Monaco editor in the SONG tool panel (a web UI).

This module is the single source of truth for those buffers. It owns:

  * the document records (id, title, language, content, version, file binding),
  * persistence on disk (one JSON file per document, atomic writes),
  * optimistic concurrency — every mutation bumps `version`, and a caller may
    pass `base_version` to prove it edited what it actually read,
  * the live editor state reported by the human's editor (cursor, selection,
    active document),
  * a change-listener list so the transport layer can push updates to the UI
    and (selectively) to the model.

Thread-safety: one re-entrant lock guards all state. The HTTP layer is
threaded, so every public method takes the lock.

Environment:
  MONACO_DATA_DIR — where documents are persisted
                    (default: ~/.song_monaco)
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

DEFAULT_DATA_DIR = "~/.song_monaco"

# Monaco language ids we accept. Anything else is allowed too — this list is
# only used to give a helpful hint when a caller passes a bogus id.
KNOWN_LANGUAGES = [
    "abap", "apex", "azcli", "bat", "bicep", "cameligo", "clojure", "coffee",
    "cpp", "csharp", "csp", "css", "cypher", "dart", "dockerfile", "ecl",
    "elixir", "flow9", "fsharp", "go", "graphql", "handlebars", "hcl", "html",
    "ini", "java", "javascript", "json", "julia", "kotlin", "less", "lexon",
    "liquid", "lua", "m3", "markdown", "mdx", "mips", "msdax", "mysql",
    "objective-c", "pascal", "pascaligo", "perl", "pgsql", "php", "pla",
    "postiats", "powerquery", "powershell", "protobuf", "pug", "python",
    "qsharp", "r", "razor", "redis", "redshift", "restructuredtext", "ruby",
    "rust", "sb", "scala", "scheme", "scss", "shell", "solidity", "sophia",
    "sparql", "sql", "st", "swift", "systemverilog", "tcl", "twig",
    "typescript", "typespec", "vb", "wgsl", "xml", "yaml",
]

# File-extension → Monaco language id (used by open_file when no language is
# given). Keep it small: the common cases only.
EXTENSION_LANGUAGES = {
    ".bat": "bat", ".c": "cpp", ".cc": "cpp", ".cfg": "ini", ".clj": "clojure",
    ".cpp": "cpp", ".cs": "csharp", ".css": "css", ".csv": "plaintext",
    ".dart": "dart", ".dockerfile": "dockerfile", ".fs": "fsharp",
    ".go": "go", ".gql": "graphql", ".graphql": "graphql", ".h": "cpp",
    ".hpp": "cpp", ".htm": "html", ".html": "html", ".ini": "ini",
    ".java": "java", ".jl": "julia", ".js": "javascript", ".json": "json",
    ".jsx": "javascript", ".kt": "kotlin", ".less": "less", ".lua": "lua",
    ".md": "markdown", ".mdx": "mdx", ".mjs": "javascript", ".php": "php",
    ".ps1": "powershell", ".py": "python", ".pyw": "python", ".r": "r",
    ".rb": "ruby", ".rs": "rust", ".scala": "scala", ".scss": "scss",
    ".sh": "shell", ".sql": "sql", ".swift": "swift", ".tex": "latex",
    ".toml": "ini", ".ts": "typescript", ".tsx": "typescript", ".txt": "plaintext",
    ".vb": "vb", ".vue": "html", ".xml": "xml", ".yaml": "yaml", ".yml": "yaml",
}


def _now() -> float:
    return time.time()


def _slug(text: str, fallback: str = "document") -> str:
    """Turn a title into a short, filesystem-safe id fragment."""
    s = re.sub(r"[^a-zA-Z0-9]+", "-", (text or "").strip().lower()).strip("-")
    return (s[:32] or fallback)


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class StoreError(Exception):
    """Raised for caller-fixable store errors (bad id, version clash, …)."""

    def __init__(self, message: str, hint: str = "", code: str = "error"):
        super().__init__(message)
        self.message = message
        self.hint = hint
        self.code = code


class DocumentStore:
    """Persistent, thread-safe store of editor documents + live editor state."""

    def __init__(self, data_dir: Optional[str] = None):
        raw = data_dir or os.environ.get("MONACO_DATA_DIR") or DEFAULT_DATA_DIR
        self.data_dir = Path(os.path.expanduser(raw)).resolve()
        self.docs_dir = self.data_dir / "docs"
        self.docs_dir.mkdir(parents=True, exist_ok=True)

        self._lock = threading.RLock()
        self._docs: Dict[str, Dict[str, Any]] = {}
        # Live editor state reported by the human's editor (not persisted).
        self._live: Dict[str, Dict[str, Any]] = {}
        self._active_id: Optional[str] = None
        self._listeners: List[Callable[[Dict[str, Any]], None]] = []

        # Notification policy. `notify_on_human_edit` defaults to False because
        # SONG auto-resumes the model on every push — pushing on each keystroke
        # would make the model chatter while the human types.
        self._notify_on_human_edit = False

        # Number of connected human editors (web UI WebSocket clients).
        self._ui_clients = 0

        self._load()

    # ── listeners ────────────────────────────────────────────────────────────

    def add_listener(self, fn: Callable[[Dict[str, Any]], None]) -> None:
        """Register a callback that receives every change event dict."""
        with self._lock:
            self._listeners.append(fn)

    def _emit(self, event: Dict[str, Any]) -> None:
        """Fire an event to all listeners. Never raises into the caller."""
        event.setdefault("ts", _now())
        for fn in list(self._listeners):
            try:
                fn(event)
            except Exception:
                pass

    # ── persistence ──────────────────────────────────────────────────────────

    def _doc_path(self, doc_id: str) -> Path:
        return self.docs_dir / f"{doc_id}.json"

    def _load(self) -> None:
        """Read every persisted document from disk."""
        with self._lock:
            for path in sorted(self.docs_dir.glob("*.json")):
                try:
                    data = json.loads(path.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                if not isinstance(data, dict) or not data.get("id"):
                    continue
                self._docs[data["id"]] = self._normalise(data)

            state_file = self.data_dir / "state.json"
            if state_file.is_file():
                try:
                    state = json.loads(state_file.read_text(encoding="utf-8"))
                    active = state.get("active_id")
                    if active in self._docs:
                        self._active_id = active
                except (OSError, ValueError):
                    pass
            if self._active_id is None and self._docs:
                # Most recently updated document becomes active.
                self._active_id = max(
                    self._docs.values(), key=lambda d: d.get("updated", 0)
                )["id"]

    @staticmethod
    def _normalise(data: Dict[str, Any]) -> Dict[str, Any]:
        """Fill in defaults so old/partial records stay usable."""
        return {
            "id": str(data["id"]),
            "title": str(data.get("title") or data["id"]),
            "language": str(data.get("language") or "plaintext"),
            "content": str(data.get("content") or ""),
            "version": int(data.get("version") or 1),
            "file_path": data.get("file_path") or None,
            "dirty": bool(data.get("dirty", False)),
            "created": float(data.get("created") or _now()),
            "updated": float(data.get("updated") or _now()),
        }

    def _write_doc(self, doc: Dict[str, Any]) -> None:
        """Atomically persist one document record."""
        path = self._doc_path(doc["id"])
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)

    def _write_state(self) -> None:
        path = self.data_dir / "state.json"
        tmp = path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps({"active_id": self._active_id}), encoding="utf-8")
        os.replace(tmp, path)

    # ── summaries / reads ────────────────────────────────────────────────────

    def _summary(self, doc: Dict[str, Any]) -> Dict[str, Any]:
        content = doc["content"]
        return {
            "id": doc["id"],
            "title": doc["title"],
            "language": doc["language"],
            "version": doc["version"],
            "dirty": doc["dirty"],
            "file_path": doc["file_path"],
            "lines": content.count("\n") + 1,
            "chars": len(content),
            "updated": doc["updated"],
            "active": doc["id"] == self._active_id,
        }

    def list_documents(self) -> List[Dict[str, Any]]:
        """Return every open document as a lightweight summary (no content)."""
        with self._lock:
            docs = sorted(self._docs.values(), key=lambda d: d["updated"], reverse=True)
            return [self._summary(d) for d in docs]

    def get(self, doc_id: str) -> Dict[str, Any]:
        """Return the full record for one document (raises StoreError)."""
        with self._lock:
            doc = self._docs.get(doc_id)
            if doc is None:
                raise StoreError(
                    f"No document with id '{doc_id}'",
                    hint="Call list_documents to see the open documents.",
                    code="not_found",
                )
            return dict(doc)

    def get_content(self, doc_id: str) -> str:
        return self.get(doc_id)["content"]

    def active_id(self) -> Optional[str]:
        with self._lock:
            return self._active_id

    # ── mutation ─────────────────────────────────────────────────────────────

    def create(
        self,
        title: Optional[str] = None,
        language: str = "plaintext",
        content: str = "",
        doc_id: Optional[str] = None,
        activate: bool = True,
        source: str = "model",
    ) -> Dict[str, Any]:
        """Create a new document and (by default) make it the active one."""
        with self._lock:
            if doc_id:
                doc_id = _slug(doc_id, "doc")
                if doc_id in self._docs:
                    doc_id = f"{doc_id}-{uuid.uuid4().hex[:4]}"
            else:
                doc_id = f"{_slug(title or 'untitled')}-{uuid.uuid4().hex[:4]}"

            title = (title or "Untitled").strip() or "Untitled"
            doc = {
                "id": doc_id,
                "title": title,
                "language": language or "plaintext",
                "content": content or "",
                "version": 1,
                "file_path": None,
                "dirty": bool(content),
                "created": _now(),
                "updated": _now(),
            }
            self._docs[doc_id] = doc
            self._write_doc(doc)
            if activate:
                self._active_id = doc_id
                self._write_state()
            self._emit({
                "type": "document_created",
                "doc_id": doc_id,
                "title": title,
                "language": doc["language"],
                "source": source,
            })
            return dict(doc)

    def update_content(
        self,
        doc_id: str,
        content: str,
        base_version: Optional[int] = None,
        source: str = "model",
    ) -> Dict[str, Any]:
        """Replace a document's content wholesale.

        `base_version` is optional optimistic concurrency: pass the version you
        read, and the edit is rejected if the other partner changed the
        document in the meantime.
        """
        with self._lock:
            doc = self._docs.get(doc_id)
            if doc is None:
                raise StoreError(
                    f"No document with id '{doc_id}'",
                    hint="Call list_documents to see the open documents.",
                    code="not_found",
                )
            if base_version is not None and int(base_version) != doc["version"]:
                raise StoreError(
                    f"Version conflict on '{doc_id}': you based this edit on "
                    f"version {base_version}, but the document is now at "
                    f"version {doc['version']} (someone else changed it).",
                    hint="Re-read the document with get_content, then re-apply "
                         "your edit against the current content.",
                    code="version_conflict",
                )
            if content == doc["content"]:
                return dict(doc)

            doc["content"] = content
            doc["version"] += 1
            doc["dirty"] = True
            doc["updated"] = _now()
            self._write_doc(doc)
            self._emit({
                "type": "document_changed",
                "doc_id": doc_id,
                "version": doc["version"],
                "source": source,
                "title": doc["title"],
                "chars": len(content),
            })
            return dict(doc)

    def apply_edit(
        self,
        doc_id: str,
        old_text: Optional[str] = None,
        new_text: Optional[str] = None,
        start_line: Optional[int] = None,
        end_line: Optional[int] = None,
        base_version: Optional[int] = None,
        source: str = "model",
    ) -> Dict[str, Any]:
        """Make a targeted edit without rewriting the whole document.

        Two modes:

          * text mode   — `old_text` must occur exactly once; replaced by
            `new_text`.
          * line mode   — `start_line`..`end_line` (1-based, inclusive) is
            replaced by `new_text` (empty string deletes the lines).

        Returns the updated record plus `{matched_line, replaced_lines}`.
        """
        with self._lock:
            doc = self._docs.get(doc_id)
            if doc is None:
                raise StoreError(
                    f"No document with id '{doc_id}'",
                    hint="Call list_documents to see the open documents.",
                    code="not_found",
                )
            if base_version is not None and int(base_version) != doc["version"]:
                raise StoreError(
                    f"Version conflict on '{doc_id}': edit based on version "
                    f"{base_version}, document is at version {doc['version']}.",
                    hint="Re-read with get_content, then re-apply the edit.",
                    code="version_conflict",
                )

            content = doc["content"]
            if old_text is not None:
                if old_text == "":
                    raise StoreError(
                        "old_text must not be empty",
                        hint="Use insert_text or write to add content.",
                        code="bad_params",
                    )
                occurrences = content.count(old_text)
                if occurrences == 0:
                    raise StoreError(
                        "old_text was not found in the document",
                        hint="Read the document with get_content or get_lines "
                             "and copy the exact text you want to replace.",
                        code="not_found",
                    )
                if occurrences > 1:
                    raise StoreError(
                        f"old_text occurs {occurrences} times — it must be unique",
                        hint="Include more surrounding context so the match is "
                             "unique, or use line-range mode (start_line/end_line).",
                        code="ambiguous",
                    )
                idx = content.index(old_text)
                updated = content[:idx] + (new_text or "") + content[idx + len(old_text):]
                matched_line = content.count("\n", 0, idx) + 1
                replaced_lines = old_text.count("\n") + 1
            else:
                if start_line is None:
                    raise StoreError(
                        "Provide either old_text (+ new_text) or start_line (+ end_line)",
                        hint="Text mode: old_text/new_text. Line mode: "
                             "start_line/end_line/new_text (1-based, inclusive).",
                        code="bad_params",
                    )
                lines = content.split("\n")
                start = max(1, int(start_line))
                end = int(end_line) if end_line is not None else start
                if start > len(lines) + 1:
                    raise StoreError(
                        f"start_line {start} is past the end of the document "
                        f"({len(lines)} lines)",
                        hint="Line numbers are 1-based. Read the document first.",
                        code="bad_params",
                    )
                end = min(max(end, start), len(lines))
                new_lines = [] if new_text is None else new_text.split("\n")
                lines[start - 1:end] = new_lines
                updated = "\n".join(lines)
                matched_line = start
                replaced_lines = end - start + 1

            doc["content"] = updated
            doc["version"] += 1
            doc["dirty"] = True
            doc["updated"] = _now()
            self._write_doc(doc)
            self._emit({
                "type": "document_changed",
                "doc_id": doc_id,
                "version": doc["version"],
                "source": source,
                "title": doc["title"],
                "chars": len(updated),
            })
            out = dict(doc)
            out["matched_line"] = matched_line
            out["replaced_lines"] = replaced_lines
            return out

    def insert_at(
        self,
        doc_id: str,
        text: str,
        line: Optional[int] = None,
        column: Optional[int] = None,
        source: str = "model",
    ) -> Dict[str, Any]:
        """Insert text at a line/column (1-based), or at the human's cursor.

        With no line/column, inserts at the position the human's cursor is
        currently at — the tag-team "type it where I am" move.
        """
        with self._lock:
            doc = self._docs.get(doc_id)
            if doc is None:
                raise StoreError(
                    f"No document with id '{doc_id}'",
                    hint="Call list_documents to see the open documents.",
                    code="not_found",
                )
            if line is None:
                live = self._live.get(doc_id) or {}
                line = int(live.get("line") or 1)
                column = int(live.get("column") or 1)
            column = int(column or 1)

            content = doc["content"]
            lines = content.split("\n")
            line = min(max(1, int(line)), len(lines))
            col = min(max(1, column), len(lines[line - 1]) + 1)
            offset = sum(len(l) + 1 for l in lines[:line - 1]) + (col - 1)
            updated = content[:offset] + text + content[offset:]

            doc["content"] = updated
            doc["version"] += 1
            doc["dirty"] = True
            doc["updated"] = _now()
            self._write_doc(doc)
            self._emit({
                "type": "document_changed",
                "doc_id": doc_id,
                "version": doc["version"],
                "source": source,
                "title": doc["title"],
                "chars": len(updated),
            })
            out = dict(doc)
            out["inserted_at"] = {"line": line, "column": col}
            return out

    def set_language(self, doc_id: str, language: str, source: str = "model") -> Dict[str, Any]:
        with self._lock:
            doc = self.get(doc_id)
            doc["language"] = language or "plaintext"
            doc["updated"] = _now()
            self._docs[doc_id] = doc
            self._write_doc(doc)
            self._emit({
                "type": "document_changed",
                "doc_id": doc_id,
                "version": doc["version"],
                "source": source,
                "title": doc["title"],
                "language": doc["language"],
            })
            return dict(doc)

    def rename(self, doc_id: str, title: str, source: str = "model") -> Dict[str, Any]:
        with self._lock:
            doc = self.get(doc_id)
            doc["title"] = (title or "").strip() or doc["title"]
            doc["updated"] = _now()
            self._docs[doc_id] = doc
            self._write_doc(doc)
            self._emit({
                "type": "document_renamed",
                "doc_id": doc_id,
                "title": doc["title"],
                "source": source,
            })
            return dict(doc)

    def delete(self, doc_id: str, source: str = "model") -> Dict[str, Any]:
        """Remove a document from the workspace (does not touch its bound file)."""
        with self._lock:
            doc = self._docs.pop(doc_id, None)
            if doc is None:
                raise StoreError(
                    f"No document with id '{doc_id}'",
                    hint="Call list_documents to see the open documents.",
                    code="not_found",
                )
            self._live.pop(doc_id, None)
            try:
                self._doc_path(doc_id).unlink()
            except OSError:
                pass
            if self._active_id == doc_id:
                self._active_id = None
                if self._docs:
                    self._active_id = max(
                        self._docs.values(), key=lambda d: d["updated"]
                    )["id"]
                self._write_state()
            self._emit({
                "type": "document_deleted",
                "doc_id": doc_id,
                "title": doc.get("title"),
                "source": source,
            })
            return {"deleted": doc_id, "active_id": self._active_id}

    # ── file binding ─────────────────────────────────────────────────────────

    def open_file(
        self,
        path: str,
        language: Optional[str] = None,
        source: str = "model",
        activate: bool = True,
    ) -> Dict[str, Any]:
        """Load a file from disk into the editor as a document."""
        p = Path(os.path.expanduser(path)).resolve()
        if not p.is_file():
            raise StoreError(
                f"File not found: {p}",
                hint="Pass an absolute path to an existing file.",
                code="not_found",
            )
        try:
            content = p.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            raise StoreError(
                f"{p} is not valid UTF-8 text",
                hint="This editor only opens text files.",
                code="bad_params",
            )
        except OSError as exc:
            raise StoreError(f"Could not read {p}: {exc}", code="io_error")

        # Reuse the existing document if this file is already open.
        with self._lock:
            for doc in self._docs.values():
                if doc.get("file_path") == str(p):
                    if activate:
                        self._active_id = doc["id"]
                        self._write_state()
                        self._emit({"type": "active_changed", "doc_id": doc["id"]})
                    return dict(doc)

        lang = language or EXTENSION_LANGUAGES.get(p.suffix.lower(), "plaintext")
        doc = self.create(
            title=p.name,
            language=lang,
            content=content,
            doc_id=p.stem,
            activate=activate,
            source=source,
        )
        with self._lock:
            doc["file_path"] = str(p)
            doc["dirty"] = False
            self._docs[doc["id"]] = doc
            self._write_doc(doc)
        return dict(doc)

    def save_file(self, doc_id: str, path: Optional[str] = None, source: str = "model") -> Dict[str, Any]:
        """Write a document's content back to its bound file (or a new path)."""
        with self._lock:
            doc = self.get(doc_id)
            target = path or doc.get("file_path")
            if not target:
                raise StoreError(
                    f"Document '{doc_id}' is not bound to a file",
                    hint="Pass a `path` to save it somewhere, or use create_document "
                         "to make a new document.",
                    code="bad_params",
                )
            p = Path(os.path.expanduser(target)).resolve()
            try:
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(doc["content"], encoding="utf-8")
            except OSError as exc:
                raise StoreError(f"Could not write {p}: {exc}", code="io_error")

            doc["file_path"] = str(p)
            doc["dirty"] = False
            doc["updated"] = _now()
            self._docs[doc_id] = doc
            self._write_doc(doc)
            self._emit({
                "type": "document_saved",
                "doc_id": doc_id,
                "path": str(p),
                "source": source,
            })
            return {"doc_id": doc_id, "path": str(p), "bytes": len(doc["content"].encode("utf-8"))}

    # ── live editor state (reported by the human's editor) ───────────────────

    def set_active(self, doc_id: str, source: str = "human") -> Dict[str, Any]:
        with self._lock:
            if doc_id not in self._docs:
                raise StoreError(f"No document with id '{doc_id}'", code="not_found")
            self._active_id = doc_id
            self._write_state()
            self._emit({"type": "active_changed", "doc_id": doc_id, "source": source})
            return {"active_id": doc_id}

    def set_cursor(
        self,
        doc_id: str,
        line: int,
        column: int = 1,
        selection_end: Optional[Dict[str, int]] = None,
        source: str = "human",
    ) -> Dict[str, Any]:
        """Record where the human's cursor is (and optionally a selection)."""
        with self._lock:
            if doc_id not in self._docs:
                raise StoreError(f"No document with id '{doc_id}'", code="not_found")
            live = {
                "line": int(line),
                "column": int(column),
                "selection_end": selection_end,
                "updated": _now(),
            }
            self._live[doc_id] = live
            self._emit({
                "type": "cursor_changed",
                "doc_id": doc_id,
                "cursor": live,
                "source": source,
            })
            return live

    def get_live_state(self) -> Dict[str, Any]:
        """What the human's editor is doing right now."""
        with self._lock:
            return {
                "active_id": self._active_id,
                "cursors": {k: dict(v) for k, v in self._live.items()},
                "ui_attached": self.has_ui(),
            }

    # ── UI presence (the transport layer registers connected web clients) ────

    def ui_attached(self, delta: int = 0) -> bool:
        """Report whether a human's editor is connected (delta +1/-1 on attach/detach)."""
        with self._lock:
            self._ui_clients = max(0, self._ui_clients + delta)
            return self._ui_clients > 0

    def has_ui(self) -> bool:
        with self._lock:
            return self._ui_clients > 0

    # ── notification policy ──────────────────────────────────────────────────

    def set_notifications(self, on_human_edit: bool) -> Dict[str, Any]:
        with self._lock:
            self._notify_on_human_edit = bool(on_human_edit)
            return {"notify_on_human_edit": self._notify_on_human_edit}

    @property
    def notify_on_human_edit(self) -> bool:
        return self._notify_on_human_edit

    # ── content helpers ──────────────────────────────────────────────────────

    def lines_of(self, doc_id: str, start: Optional[int] = None, end: Optional[int] = None) -> Dict[str, Any]:
        """Return a 1-based inclusive slice of a document's lines."""
        with self._lock:
            doc = self.get(doc_id)
            lines = doc["content"].split("\n")
            total = len(lines)
            s = max(1, int(start or 1))
            e = min(int(end) if end is not None else total, total)
            chunk = lines[s - 1:e] if s <= e else []
            return {
                "doc_id": doc_id,
                "version": doc["version"],
                "total_lines": total,
                "start_line": s,
                "end_line": e,
                "lines": chunk,
                "text": "\n".join(chunk),
            }

    def search(self, doc_id: str, query: str, regex: bool = False, ignore_case: bool = False) -> Dict[str, Any]:
        """Find a pattern in a document; returns 1-based line/column matches."""
        with self._lock:
            doc = self.get(doc_id)
            if not query:
                raise StoreError("query must not be empty", code="bad_params")
            flags = re.IGNORECASE if ignore_case else 0
            try:
                pattern = re.compile(query if regex else re.escape(query), flags)
            except re.error as exc:
                raise StoreError(f"Invalid regular expression: {exc}", code="bad_params")

            matches = []
            for lineno, line in enumerate(doc["content"].split("\n"), start=1):
                for m in pattern.finditer(line):
                    matches.append({
                        "line": lineno,
                        "column": m.start() + 1,
                        "text": m.group(0),
                        "line_text": line,
                    })
            return {"doc_id": doc_id, "query": query, "count": len(matches), "matches": matches}

    def snapshot(self) -> Dict[str, Any]:
        """Everything the UI needs to render from scratch."""
        with self._lock:
            docs = sorted(self._docs.values(), key=lambda d: d["updated"], reverse=True)
            return {
                "documents": [self._summary(d) for d in docs],
                "active_id": self._active_id,
                "live": {k: dict(v) for k, v in self._live.items()},
                "notify_on_human_edit": self._notify_on_human_edit,
            }
