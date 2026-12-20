"""
sync.py — background mail sync engine for AIMail.

Two responsibilities:

1. :func:`sync_folder` — the reusable "pull headers for one folder into the
   cache" routine, shared by the ``sync`` action and the background engine.
2. :class:`SyncEngine` — a daemon thread that periodically syncs every account's
   INBOX (and any other folders the user has synced), detects newly-arrived
   messages, and pushes ``aimail.new_message`` events.

New-mail push routing
---------------------
New mail is pushed to the **UI** always (so the inbox updates live). It is pushed
to the **AI** only when the account has ``notify_ai`` enabled — otherwise the
model would be woken by every newsletter. This keeps the auto-resume pipeline
useful instead of noisy.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any, Dict, List, Optional, Set, Tuple

import store
from connections import imap_for, require_account
from events import push_event
from mail_client import AuthError, ConnectionError_, MailError

logger = logging.getLogger("aimail.sync")

# Default folders to keep fresh per account.
DEFAULT_FOLDERS = ["INBOX"]

# How often the engine wakes to check for new mail (seconds).
DEFAULT_INTERVAL = 60

# How many headers to pull per folder per pass.
DEFAULT_LIMIT = 50


# ── core sync routine ────────────────────────────────────────────────────────

def sync_folder(account_id: str, folder: str = "INBOX", limit: int = 100,
                *, push: bool = True) -> Dict[str, Any]:
    """Sync message headers for one folder into the local cache.

    Returns a summary dict. Raises MailError/AuthError/ConnectionError_ on
    failure (callers decide whether to surface or swallow).
    """
    acct = require_account(account_id)
    with imap_for(acct) as imap:
        sel = imap.select(folder, readonly=True)
        store.upsert_folder(account_id, folder,
                            uidvalidity=sel.get("uidvalidity"), uidnext=sel.get("uidnext"))
        headers = imap.fetch_headers(folder, limit=limit)
        for h in headers:
            store.upsert_message(
                account_id, folder, h["uid"],
                message_id=h.get("message_id"), thread_id=h.get("thread_id"),
                subject=h.get("subject"), from_addr=h.get("from_addr"),
                from_name=h.get("from_name"), to_addrs=h.get("to_addrs"),
                cc_addrs=h.get("cc_addrs"), date_utc=h.get("date_utc"),
                internal_date=h.get("internal_date"), size=h.get("size"),
                flags=h.get("flags"),
                seen="\\Seen" in (h.get("flags") or []),
                flagged="\\Flagged" in (h.get("flags") or []),
                answered="\\Answered" in (h.get("flags") or []),
            )
    counts = store.folder_counts(account_id, folder)
    store.mark_folder_synced(account_id, folder, total=counts["total"], unread=counts["unread"])
    if push:
        push_event("aimail.sync_progress",
                   {"account_id": account_id, "folder": folder,
                    "done": len(headers), "total": counts["total"]},
                   audience="ui")
    return {"account_id": account_id, "folder": folder,
            "synced": len(headers), **counts}


# ── background engine ─────────────────────────────────────────────────────────

class SyncEngine:
    """Periodically syncs accounts and pushes new-mail events."""

    def __init__(self, interval: int = DEFAULT_INTERVAL, limit: int = DEFAULT_LIMIT):
        self.interval = interval
        self.limit = limit
        self._thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        # (account_id, folder) -> set of UIDs already seen, so we can detect new ones.
        self._seen: Dict[Tuple[str, str], Set[int]] = {}
        self._lock = threading.Lock()

    # -- lifecycle --

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="aimail-sync", daemon=True)
        self._thread.start()
        logger.info("sync engine started (interval=%ss)", self.interval)

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)
        logger.info("sync engine stopped")

    # -- main loop --

    def _run(self) -> None:
        # Small initial delay so the server is fully up before the first pass.
        if self._stop.wait(2):
            return
        while not self._stop.is_set():
            try:
                self.sync_all()
            except Exception as e:  # pragma: no cover - defensive
                logger.warning("sync pass failed: %s", e)
            self._stop.wait(self.interval)

    def sync_all(self) -> None:
        """One pass over every account's tracked folders."""
        for acct in store.list_accounts():
            if self._stop.is_set():
                return
            self.sync_account(acct["id"])

    def sync_account(self, account_id: str) -> None:
        """Sync one account's folders and push new-mail events."""
        acct = store.get_account(account_id)
        if not acct:
            return
        folders = self._folders_for(account_id)
        for folder in folders:
            if self._stop.is_set():
                return
            try:
                self._sync_and_detect(account_id, folder, bool(acct.get("notify_ai")))
            except (AuthError, ConnectionError_, MailError) as e:
                logger.info("sync %s/%s failed: %s", account_id, folder, e)
                store.update_account(account_id, status="error", last_error=str(e))
            except Exception as e:  # pragma: no cover - defensive
                logger.warning("sync %s/%s error: %s", account_id, folder, e)

    def _folders_for(self, account_id: str) -> List[str]:
        """Folders to keep fresh: INBOX plus any folder already synced once."""
        names = set(DEFAULT_FOLDERS)
        for f in store.list_folders(account_id):
            if f.get("last_synced"):
                names.add(f["name"])
        return sorted(names)

    def _sync_and_detect(self, account_id: str, folder: str, notify_ai: bool) -> None:
        """Sync a folder, then diff UIDs to find newly-arrived messages."""
        before = self._current_uids(account_id, folder)
        summary = sync_folder(account_id, folder, limit=self.limit, push=False)
        after = self._current_uids(account_id, folder)

        key = (account_id, folder)
        with self._lock:
            known = self._seen.get(key)
            first_pass = known is None
            if first_pass:
                # Seed on first pass: don't announce the whole existing inbox.
                self._seen[key] = set(after)
                new_uids = []
            else:
                new_uids = sorted(after - known)
                known.update(after)

        if new_uids:
            self._announce(account_id, folder, new_uids, notify_ai)

        store.update_account(account_id, status="ok", last_error=None)
        logger.debug("synced %s/%s: %s msgs, %s new",
                     account_id, folder, summary.get("total"), len(new_uids))

    def _current_uids(self, account_id: str, folder: str) -> Set[int]:
        return {m["uid"] for m in store.list_messages(account_id, folder, limit=1000)}

    def _announce(self, account_id: str, folder: str, uids: List[int],
                  notify_ai: bool) -> None:
        """Push a new_message event for each newly-arrived message."""
        for uid in uids:
            msg = store.get_message(account_id, folder, uid)
            if not msg:
                continue
            params = {
                "account_id": account_id,
                "folder": folder,
                "uid": uid,
                "from": msg.get("from_addr"),
                "from_name": msg.get("from_name"),
                "subject": msg.get("subject"),
                "date": msg.get("date_utc"),
            }
            # Always tell the UI; only wake the AI when the account opted in.
            push_event("aimail.new_message", params, audience="all" if notify_ai else "ui")


# ── module-level singleton ─────────────────────────────────────────────────────

_engine: Optional[SyncEngine] = None


def start_engine(interval: int = DEFAULT_INTERVAL, limit: int = DEFAULT_LIMIT) -> SyncEngine:
    """Start (or return) the process-wide sync engine."""
    global _engine
    if _engine is None:
        _engine = SyncEngine(interval=interval, limit=limit)
    _engine.start()
    return _engine


def stop_engine() -> None:
    """Stop the process-wide sync engine if running."""
    global _engine
    if _engine is not None:
        _engine.stop()
        _engine = None
