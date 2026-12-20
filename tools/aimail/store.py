"""
store.py — SQLite persistence for AIMail.

This is the single source of truth shared by both actors (the AI over JSON-RPC
and the user through the web UI). Everything else in the tool reads and writes
through this module.

Design notes
------------
* Multi-account from the start: every account-scoped row carries an
  ``account_id``.
* Messages are cached by header first; bodies are fetched lazily and stored on
  demand (``body_loaded`` flag).
* Full-text search uses SQLite FTS5 over subject/from/to/body_text.
* Drafts and pending sends are first-class tables so the human-in-the-loop send
  flow survives restarts.
* The database lives under ``~/.song_aimail/aimail.db`` by default, overridable
  with the ``AIMAIL_DATA_DIR`` environment variable.

The module is intentionally dependency-free (stdlib ``sqlite3`` only) so it can
be imported and unit-tested without the rest of the tool's dependencies.
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from typing import Any, Dict, Iterable, List, Optional

# ── paths ──────────────────────────────────────────────────────────────────

DEFAULT_DATA_DIR = os.path.expanduser("~/.song_aimail")


def data_dir() -> str:
    """Return the AIMail data directory, creating it if needed."""
    path = os.environ.get("AIMAIL_DATA_DIR", DEFAULT_DATA_DIR)
    os.makedirs(path, exist_ok=True)
    return path


def db_path() -> str:
    """Return the absolute path to the SQLite database file."""
    return os.path.join(data_dir(), "aimail.db")


# ── schema ─────────────────────────────────────────────────────────────────

SCHEMA_VERSION = 1

_SCHEMA = """
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

-- Accounts -----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS accounts (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL,
    display_name  TEXT,
    imap_host     TEXT NOT NULL,
    imap_port     INTEGER NOT NULL DEFAULT 993,
    imap_ssl      INTEGER NOT NULL DEFAULT 1,
    smtp_host     TEXT NOT NULL,
    smtp_port     INTEGER NOT NULL DEFAULT 587,
    smtp_starttls INTEGER NOT NULL DEFAULT 1,
    username      TEXT NOT NULL,
    -- Credentials live in the OS keychain (credentials.py); only a reference
    -- key is stored here.
    credential_key TEXT NOT NULL,
    -- Opt-in: wake the AI when new mail arrives for this account.
    notify_ai     INTEGER NOT NULL DEFAULT 0,
    status        TEXT NOT NULL DEFAULT 'idle',
    last_error    TEXT,
    created_at    REAL NOT NULL,
    updated_at    REAL NOT NULL
);

-- Folders ------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS folders (
    account_id    TEXT NOT NULL,
    name          TEXT NOT NULL,
    delimiter     TEXT,
    special_use   TEXT,               -- \\Inbox, \\Sent, \\Drafts, \\Trash, \\Archive
    uidvalidity   INTEGER,
    uidnext       INTEGER,
    last_synced   REAL,
    total_messages INTEGER DEFAULT 0,
    unread_count  INTEGER DEFAULT 0,
    PRIMARY KEY (account_id, name),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

-- Messages (headers always; bodies lazily) ----------------------------------
CREATE TABLE IF NOT EXISTS messages (
    account_id    TEXT NOT NULL,
    folder        TEXT NOT NULL,
    uid           INTEGER NOT NULL,
    message_id    TEXT,               -- RFC 5322 Message-ID
    thread_id     TEXT,               -- normalized thread key
    subject       TEXT,
    from_addr     TEXT,
    from_name     TEXT,
    to_addrs      TEXT,               -- JSON array
    cc_addrs      TEXT,               -- JSON array
    date_utc      REAL,               -- epoch seconds
    internal_date REAL,
    size          INTEGER,
    flags         TEXT,               -- JSON array of IMAP flags
    seen          INTEGER NOT NULL DEFAULT 0,
    flagged       INTEGER NOT NULL DEFAULT 0,
    answered      INTEGER NOT NULL DEFAULT 0,
    has_attachments INTEGER NOT NULL DEFAULT 0,
    body_loaded   INTEGER NOT NULL DEFAULT 0,
    body_text     TEXT,
    body_html     TEXT,
    raw_headers   TEXT,
    PRIMARY KEY (account_id, folder, uid),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_folder_date
    ON messages (account_id, folder, date_utc DESC);
CREATE INDEX IF NOT EXISTS idx_messages_thread
    ON messages (account_id, thread_id);
CREATE INDEX IF NOT EXISTS idx_messages_message_id
    ON messages (account_id, message_id);

-- Drafts -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS drafts (
    id            TEXT PRIMARY KEY,
    account_id    TEXT NOT NULL,
    to_addrs      TEXT,               -- JSON array
    cc_addrs      TEXT,               -- JSON array
    bcc_addrs     TEXT,               -- JSON array
    subject       TEXT,
    body_html     TEXT,
    body_text     TEXT,
    in_reply_to   TEXT,
    refs          TEXT,               -- JSON array of Message-IDs
    created_by    TEXT NOT NULL DEFAULT 'user',   -- 'user' | 'ai'
    created_at    REAL NOT NULL,
    updated_at    REAL NOT NULL,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

-- Pending sends (human-in-the-loop confirmation) ---------------------------
CREATE TABLE IF NOT EXISTS pending_sends (
    id            TEXT PRIMARY KEY,
    draft_id      TEXT NOT NULL,
    account_id    TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending',  -- pending|sent|cancelled|failed
    requested_by  TEXT NOT NULL DEFAULT 'ai',
    preview       TEXT,               -- short human-readable summary
    error         TEXT,
    message_id    TEXT,               -- set on success
    created_at    REAL NOT NULL,
    resolved_at   REAL,
    FOREIGN KEY (draft_id) REFERENCES drafts(id) ON DELETE CASCADE,
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_pending_status
    ON pending_sends (status, created_at DESC);

-- Full-text search ----------------------------------------------------------
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    subject,
    from_addr,
    to_addrs,
    body_text,
    account_id UNINDEXED,
    folder UNINDEXED,
    uid UNINDEXED,
    tokenize = 'porter unicode61'
);

-- Key/value metadata (schema version, etc.) --------------------------------
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
);
"""


# ── connection management ──────────────────────────────────────────────────

_local = threading.local()


def _connect() -> sqlite3.Connection:
    """Open (or reuse) a per-thread SQLite connection."""
    conn = getattr(_local, "conn", None)
    if conn is None:
        conn = sqlite3.connect(db_path(), timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        _local.conn = conn
    return conn


@contextmanager
def transaction():
    """Context manager yielding a connection inside a transaction."""
    conn = _connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def init_db() -> None:
    """Create the schema if it does not exist and record the schema version."""
    conn = _connect()
    conn.executescript(_SCHEMA)
    conn.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)",
        (str(SCHEMA_VERSION),),
    )
    conn.commit()


def close() -> None:
    """Close the current thread's connection (used on shutdown)."""
    conn = getattr(_local, "conn", None)
    if conn is not None:
        conn.close()
        _local.conn = None


# ── helpers ─────────────────────────────────────────────────────────────────

def new_id(prefix: str = "") -> str:
    """Generate a short unique id, optionally prefixed."""
    token = uuid.uuid4().hex[:12]
    return f"{prefix}{token}" if prefix else token


def _json(value: Any) -> Optional[str]:
    """Serialize a value to JSON text (None stays None)."""
    if value is None:
        return None
    return json.dumps(value, ensure_ascii=False)


def _unjson(value: Optional[str], default: Any = None) -> Any:
    """Parse JSON text, returning ``default`` on empty/invalid input."""
    if not value:
        return default
    try:
        return json.loads(value)
    except (ValueError, TypeError):
        return default


def _row_to_dict(row: sqlite3.Row) -> Dict[str, Any]:
    return {k: row[k] for k in row.keys()}


# ── accounts ───────────────────────────────────────────────────────────────

def add_account(
    *,
    name: str,
    email: str,
    imap_host: str,
    smtp_host: str,
    username: str,
    credential_key: str,
    display_name: Optional[str] = None,
    imap_port: int = 993,
    imap_ssl: bool = True,
    smtp_port: int = 587,
    smtp_starttls: bool = True,
    notify_ai: bool = False,
    account_id: Optional[str] = None,
) -> str:
    """Insert a new account and return its id."""
    aid = account_id or new_id("acct_")
    now = time.time()
    with transaction() as conn:
        conn.execute(
            """
            INSERT INTO accounts (
                id, name, email, display_name, imap_host, imap_port, imap_ssl,
                smtp_host, smtp_port, smtp_starttls, username, credential_key,
                notify_ai, status, created_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                aid, name, email, display_name, imap_host, imap_port,
                1 if imap_ssl else 0, smtp_host, smtp_port,
                1 if smtp_starttls else 0, username, credential_key,
                1 if notify_ai else 0, "idle", now, now,
            ),
        )
    return aid


def get_account(account_id: str) -> Optional[Dict[str, Any]]:
    row = _connect().execute(
        "SELECT * FROM accounts WHERE id = ?", (account_id,)
    ).fetchone()
    return _row_to_dict(row) if row else None


def list_accounts() -> List[Dict[str, Any]]:
    rows = _connect().execute(
        "SELECT * FROM accounts ORDER BY created_at ASC"
    ).fetchall()
    return [_row_to_dict(r) for r in rows]


def update_account(account_id: str, **fields: Any) -> bool:
    """Update whitelisted account fields. Returns True if a row changed."""
    allowed = {
        "name", "email", "display_name", "imap_host", "imap_port", "imap_ssl",
        "smtp_host", "smtp_port", "smtp_starttls", "username", "credential_key",
        "notify_ai", "status", "last_error",
    }
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return False
    for bool_key in ("imap_ssl", "smtp_starttls", "notify_ai"):
        if bool_key in updates:
            updates[bool_key] = 1 if updates[bool_key] else 0
    updates["updated_at"] = time.time()
    cols = ", ".join(f"{k} = ?" for k in updates)
    values = list(updates.values()) + [account_id]
    with transaction() as conn:
        cur = conn.execute(f"UPDATE accounts SET {cols} WHERE id = ?", values)
    return cur.rowcount > 0


def remove_account(account_id: str) -> bool:
    with transaction() as conn:
        cur = conn.execute("DELETE FROM accounts WHERE id = ?", (account_id,))
    return cur.rowcount > 0


# ── folders ────────────────────────────────────────────────────────────────

def upsert_folder(
    account_id: str,
    name: str,
    *,
    delimiter: Optional[str] = None,
    special_use: Optional[str] = None,
    uidvalidity: Optional[int] = None,
    uidnext: Optional[int] = None,
) -> None:
    with transaction() as conn:
        conn.execute(
            """
            INSERT INTO folders (account_id, name, delimiter, special_use, uidvalidity, uidnext)
            VALUES (?,?,?,?,?,?)
            ON CONFLICT(account_id, name) DO UPDATE SET
                delimiter   = COALESCE(excluded.delimiter, folders.delimiter),
                special_use = COALESCE(excluded.special_use, folders.special_use),
                uidvalidity = COALESCE(excluded.uidvalidity, folders.uidvalidity),
                uidnext     = COALESCE(excluded.uidnext, folders.uidnext)
            """,
            (account_id, name, delimiter, special_use, uidvalidity, uidnext),
        )


def list_folders(account_id: str) -> List[Dict[str, Any]]:
    rows = _connect().execute(
        "SELECT * FROM folders WHERE account_id = ? ORDER BY name ASC",
        (account_id,),
    ).fetchall()
    return [_row_to_dict(r) for r in rows]


def mark_folder_synced(
    account_id: str,
    name: str,
    *,
    total: Optional[int] = None,
    unread: Optional[int] = None,
) -> None:
    with transaction() as conn:
        conn.execute(
            """
            UPDATE folders
               SET last_synced = ?,
                   total_messages = COALESCE(?, total_messages),
                   unread_count   = COALESCE(?, unread_count)
             WHERE account_id = ? AND name = ?
            """,
            (time.time(), total, unread, account_id, name),
        )


# ── messages ───────────────────────────────────────────────────────────────

def upsert_message(account_id: str, folder: str, uid: int, **fields: Any) -> None:
    """Insert or update a cached message header (and body if provided)."""
    allowed = {
        "message_id", "thread_id", "subject", "from_addr", "from_name",
        "to_addrs", "cc_addrs", "date_utc", "internal_date", "size", "flags",
        "seen", "flagged", "answered", "has_attachments", "body_loaded",
        "body_text", "body_html", "raw_headers",
    }
    data = {k: v for k, v in fields.items() if k in allowed}
    for list_key in ("to_addrs", "cc_addrs", "flags"):
        if list_key in data:
            data[list_key] = _json(data[list_key])
    for bool_key in ("seen", "flagged", "answered", "has_attachments", "body_loaded"):
        if bool_key in data:
            data[bool_key] = 1 if data[bool_key] else 0

    with transaction() as conn:
        existing = conn.execute(
            "SELECT 1 FROM messages WHERE account_id=? AND folder=? AND uid=?",
            (account_id, folder, uid),
        ).fetchone()
        if existing:
            if data:
                cols = ", ".join(f"{k} = ?" for k in data)
                conn.execute(
                    f"UPDATE messages SET {cols} WHERE account_id=? AND folder=? AND uid=?",
                    list(data.values()) + [account_id, folder, uid],
                )
        else:
            data.update(account_id=account_id, folder=folder, uid=uid)
            cols = ", ".join(data.keys())
            placeholders = ", ".join("?" for _ in data)
            conn.execute(
                f"INSERT INTO messages ({cols}) VALUES ({placeholders})",
                list(data.values()),
            )
        _reindex_message(conn, account_id, folder, uid)


def _reindex_message(conn: sqlite3.Connection, account_id: str, folder: str, uid: int) -> None:
    """Refresh the FTS row for a message."""
    row = conn.execute(
        "SELECT subject, from_addr, to_addrs, body_text FROM messages "
        "WHERE account_id=? AND folder=? AND uid=?",
        (account_id, folder, uid),
    ).fetchone()
    conn.execute(
        "DELETE FROM messages_fts WHERE account_id=? AND folder=? AND uid=?",
        (account_id, folder, uid),
    )
    if row:
        conn.execute(
            "INSERT INTO messages_fts (subject, from_addr, to_addrs, body_text, account_id, folder, uid) "
            "VALUES (?,?,?,?,?,?,?)",
            (row["subject"], row["from_addr"], row["to_addrs"], row["body_text"],
             account_id, folder, uid),
        )


def get_message(account_id: str, folder: str, uid: int) -> Optional[Dict[str, Any]]:
    row = _connect().execute(
        "SELECT * FROM messages WHERE account_id=? AND folder=? AND uid=?",
        (account_id, folder, uid),
    ).fetchone()
    if not row:
        return None
    msg = _row_to_dict(row)
    msg["to_addrs"] = _unjson(msg.get("to_addrs"), [])
    msg["cc_addrs"] = _unjson(msg.get("cc_addrs"), [])
    msg["flags"] = _unjson(msg.get("flags"), [])
    return msg


def list_messages(
    account_id: str,
    folder: str = "INBOX",
    *,
    limit: int = 25,
    offset: int = 0,
    unread_only: bool = False,
) -> List[Dict[str, Any]]:
    sql = (
        "SELECT account_id, folder, uid, message_id, thread_id, subject, "
        "from_addr, from_name, to_addrs, date_utc, size, seen, flagged, "
        "has_attachments, body_loaded "
        "FROM messages WHERE account_id=? AND folder=?"
    )
    params: List[Any] = [account_id, folder]
    if unread_only:
        sql += " AND seen = 0"
    sql += " ORDER BY date_utc DESC, uid DESC LIMIT ? OFFSET ?"
    params += [limit, offset]
    rows = _connect().execute(sql, params).fetchall()
    out = []
    for r in rows:
        d = _row_to_dict(r)
        d["to_addrs"] = _unjson(d.get("to_addrs"), [])
        out.append(d)
    return out


def get_thread(account_id: str, thread_id: str) -> List[Dict[str, Any]]:
    rows = _connect().execute(
        "SELECT * FROM messages WHERE account_id=? AND thread_id=? "
        "ORDER BY date_utc ASC, uid ASC",
        (account_id, thread_id),
    ).fetchall()
    out = []
    for r in rows:
        d = _row_to_dict(r)
        d["to_addrs"] = _unjson(d.get("to_addrs"), [])
        d["cc_addrs"] = _unjson(d.get("cc_addrs"), [])
        d["flags"] = _unjson(d.get("flags"), [])
        out.append(d)
    return out


def search_messages(
    account_id: str,
    query: str,
    *,
    folder: Optional[str] = None,
    limit: int = 25,
) -> List[Dict[str, Any]]:
    """Full-text search over cached messages (FTS5)."""
    sql = (
        "SELECT m.account_id, m.folder, m.uid, m.subject, m.from_addr, m.from_name, "
        "m.date_utc, m.seen, m.flagged, m.has_attachments "
        "FROM messages_fts f JOIN messages m "
        "  ON m.account_id=f.account_id AND m.folder=f.folder AND m.uid=f.uid "
        "WHERE messages_fts MATCH ? AND m.account_id=?"
    )
    params: List[Any] = [query, account_id]
    if folder:
        sql += " AND m.folder=?"
        params.append(folder)
    sql += " ORDER BY m.date_utc DESC LIMIT ?"
    params.append(limit)
    try:
        rows = _connect().execute(sql, params).fetchall()
    except sqlite3.OperationalError:
        # Malformed FTS query — fall back to a LIKE scan.
        like = f"%{query}%"
        rows = _connect().execute(
            "SELECT account_id, folder, uid, subject, from_addr, from_name, "
            "date_utc, seen, flagged, has_attachments FROM messages "
            "WHERE account_id=? AND (subject LIKE ? OR from_addr LIKE ? OR body_text LIKE ?) "
            "ORDER BY date_utc DESC LIMIT ?",
            (account_id, like, like, like, limit),
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def set_flags(account_id: str, folder: str, uid: int, **flags: Any) -> None:
    """Update seen/flagged/answered booleans for a message."""
    allowed = {"seen", "flagged", "answered"}
    updates = {k: (1 if v else 0) for k, v in flags.items() if k in allowed}
    if not updates:
        return
    cols = ", ".join(f"{k} = ?" for k in updates)
    with transaction() as conn:
        conn.execute(
            f"UPDATE messages SET {cols} WHERE account_id=? AND folder=? AND uid=?",
            list(updates.values()) + [account_id, folder, uid],
        )


def delete_message(account_id: str, folder: str, uid: int) -> None:
    with transaction() as conn:
        conn.execute(
            "DELETE FROM messages WHERE account_id=? AND folder=? AND uid=?",
            (account_id, folder, uid),
        )
        conn.execute(
            "DELETE FROM messages_fts WHERE account_id=? AND folder=? AND uid=?",
            (account_id, folder, uid),
        )


def folder_counts(account_id: str, folder: str) -> Dict[str, int]:
    row = _connect().execute(
        "SELECT COUNT(*) AS total, SUM(CASE WHEN seen=0 THEN 1 ELSE 0 END) AS unread "
        "FROM messages WHERE account_id=? AND folder=?",
        (account_id, folder),
    ).fetchone()
    return {"total": row["total"] or 0, "unread": row["unread"] or 0}


# ── drafts ─────────────────────────────────────────────────────────────────

def create_draft(
    *,
    account_id: str,
    to_addrs: Optional[Iterable[str]] = None,
    cc_addrs: Optional[Iterable[str]] = None,
    bcc_addrs: Optional[Iterable[str]] = None,
    subject: str = "",
    body_html: str = "",
    body_text: str = "",
    in_reply_to: Optional[str] = None,
    references: Optional[Iterable[str]] = None,
    created_by: str = "user",
    draft_id: Optional[str] = None,
) -> str:
    did = draft_id or new_id("draft_")
    now = time.time()
    with transaction() as conn:
        conn.execute(
            """
            INSERT INTO drafts (
                id, account_id, to_addrs, cc_addrs, bcc_addrs, subject,
                body_html, body_text, in_reply_to, refs, created_by,
                created_at, updated_at
            ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
            """,
            (
                did, account_id, _json(list(to_addrs or [])), _json(list(cc_addrs or [])),
                _json(list(bcc_addrs or [])), subject, body_html, body_text,
                in_reply_to, _json(list(references or [])), created_by, now, now,
            ),
        )
    return did


def get_draft(draft_id: str) -> Optional[Dict[str, Any]]:
    row = _connect().execute("SELECT * FROM drafts WHERE id=?", (draft_id,)).fetchone()
    if not row:
        return None
    d = _row_to_dict(row)
    for k in ("to_addrs", "cc_addrs", "bcc_addrs", "refs"):
        d[k] = _unjson(d.get(k), [])
    return d


def list_drafts(account_id: Optional[str] = None) -> List[Dict[str, Any]]:
    if account_id:
        rows = _connect().execute(
            "SELECT * FROM drafts WHERE account_id=? ORDER BY updated_at DESC",
            (account_id,),
        ).fetchall()
    else:
        rows = _connect().execute(
            "SELECT * FROM drafts ORDER BY updated_at DESC"
        ).fetchall()
    out = []
    for r in rows:
        d = _row_to_dict(r)
        for k in ("to_addrs", "cc_addrs", "bcc_addrs", "refs"):
            d[k] = _unjson(d.get(k), [])
        out.append(d)
    return out


def update_draft(draft_id: str, **fields: Any) -> bool:
    allowed = {
        "to_addrs", "cc_addrs", "bcc_addrs", "subject", "body_html",
        "body_text", "in_reply_to", "refs",
    }
    updates = {k: v for k, v in fields.items() if k in allowed}
    if not updates:
        return False
    for list_key in ("to_addrs", "cc_addrs", "bcc_addrs", "refs"):
        if list_key in updates:
            updates[list_key] = _json(list(updates[list_key] or []))
    updates["updated_at"] = time.time()
    cols = ", ".join(f"{k} = ?" for k in updates)
    with transaction() as conn:
        cur = conn.execute(
            f"UPDATE drafts SET {cols} WHERE id = ?",
            list(updates.values()) + [draft_id],
        )
    return cur.rowcount > 0


def delete_draft(draft_id: str) -> bool:
    with transaction() as conn:
        cur = conn.execute("DELETE FROM drafts WHERE id=?", (draft_id,))
    return cur.rowcount > 0


# ── pending sends ───────────────────────────────────────────────────────────

def create_pending_send(
    *,
    draft_id: str,
    account_id: str,
    preview: str,
    requested_by: str = "ai",
    pending_id: Optional[str] = None,
) -> str:
    pid = pending_id or new_id("send_")
    with transaction() as conn:
        conn.execute(
            """
            INSERT INTO pending_sends (id, draft_id, account_id, status, requested_by, preview, created_at)
            VALUES (?,?,?,?,?,?,?)
            """,
            (pid, draft_id, account_id, "pending", requested_by, preview, time.time()),
        )
    return pid


def get_pending_send(pending_id: str) -> Optional[Dict[str, Any]]:
    row = _connect().execute(
        "SELECT * FROM pending_sends WHERE id=?", (pending_id,)
    ).fetchone()
    return _row_to_dict(row) if row else None


def list_pending_sends(status: Optional[str] = "pending") -> List[Dict[str, Any]]:
    if status:
        rows = _connect().execute(
            "SELECT * FROM pending_sends WHERE status=? ORDER BY created_at DESC",
            (status,),
        ).fetchall()
    else:
        rows = _connect().execute(
            "SELECT * FROM pending_sends ORDER BY created_at DESC"
        ).fetchall()
    return [_row_to_dict(r) for r in rows]


def resolve_pending_send(
    pending_id: str,
    status: str,
    *,
    message_id: Optional[str] = None,
    error: Optional[str] = None,
) -> bool:
    with transaction() as conn:
        cur = conn.execute(
            "UPDATE pending_sends SET status=?, message_id=?, error=?, resolved_at=? WHERE id=?",
            (status, message_id, error, time.time(), pending_id),
        )
    return cur.rowcount > 0


# ── meta ────────────────────────────────────────────────────────────────────

def get_meta(key: str, default: Optional[str] = None) -> Optional[str]:
    row = _connect().execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return row["value"] if row else default


def set_meta(key: str, value: str) -> None:
    with transaction() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)", (key, value)
        )
