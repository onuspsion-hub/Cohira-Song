"""
mail_methods.py — the unified action table for AIMail.

Follows the SONG RPC tool convention: one ``execute(action, params)`` entry point
plus ``list_actions()``, instead of exposing dozens of individual JSON-RPC
methods. See tooldocs/aimail_reference.md for the full write-up.

Every account-scoped action takes an ``account_id`` (multi-account from the
start). Credentials are resolved from the OS keychain via ``credentials.py``;
the SQLite store (``store.py``) is the single source of truth shared by the AI
and the user.

Push events (new mail, pending sends, sync progress) are emitted through a
completion-callback list that the WebSocket server wires up — mirroring the
ComfyUI bridge's ``_register_completion_callback`` pattern.
"""

from __future__ import annotations

import logging
import threading
import time
from typing import Any, Callable, Dict, List, Optional

import credentials
import store
from connections import imap_for, public_account, require_account, smtp_for
from events import push_event
from mail_client import (
    AuthError,
    ConnectionError_,
    ImapClient,
    MailError,
    SmtpClient,
    build_message,
)

logger = logging.getLogger("aimail.methods")

# ── errors ──────────────────────────────────────────────────────────────────

def _err(message: str, **extra: Any) -> Dict[str, Any]:
    """Structured error result the model can self-correct from."""
    out: Dict[str, Any] = {"error": message}
    out.update(extra)
    return out


# ── connection helpers (thin aliases over connections.py) ────────────────────

def _require_account(account_id: Optional[str]) -> Dict[str, Any]:
    return require_account(account_id)


def _imap_for(acct: Dict[str, Any]) -> ImapClient:
    return imap_for(acct)


def _smtp_for(acct: Dict[str, Any]) -> SmtpClient:
    return smtp_for(acct)


def _public_account(acct: Dict[str, Any]) -> Dict[str, Any]:
    return public_account(acct)


# ── accounts ────────────────────────────────────────────────────────────────

def list_accounts() -> Dict[str, Any]:
    """List configured accounts (never returns secrets)."""
    accounts = [_public_account(a) for a in store.list_accounts()]
    return {"accounts": accounts, "count": len(accounts)}


def add_account(
    name: str,
    email: str,
    imap_host: str,
    smtp_host: str,
    username: str,
    password: str,
    display_name: Optional[str] = None,
    imap_port: int = 993,
    imap_ssl: bool = True,
    smtp_port: int = 587,
    smtp_starttls: bool = True,
    notify_ai: bool = False,
) -> Dict[str, Any]:
    """Add an account and store its password in the OS keychain."""
    if not (name and email and imap_host and smtp_host and username and password):
        return _err("add_account requires name, email, imap_host, smtp_host, username, password.")
    account_id = store.new_id("acct_")
    credential_key = credentials.credential_key_for(account_id)
    if not credentials.set_secret(credential_key, password):
        return _err("Failed to store the credential in the OS keychain.")
    store.add_account(
        account_id=account_id, name=name, email=email, display_name=display_name,
        imap_host=imap_host, imap_port=imap_port, imap_ssl=imap_ssl,
        smtp_host=smtp_host, smtp_port=smtp_port, smtp_starttls=smtp_starttls,
        username=username, credential_key=credential_key, notify_ai=notify_ai,
    )
    push_event("aimail.state_changed", {"reason": "account_added", "account_id": account_id},
               audience="ui")
    return {"account_id": account_id, "status": "added"}


def remove_account(account_id: str) -> Dict[str, Any]:
    """Remove an account, its cached mail, and its stored credential."""
    acct = _require_account(account_id)
    credentials.delete_secret(acct["credential_key"])
    store.remove_account(account_id)
    push_event("aimail.state_changed", {"reason": "account_removed", "account_id": account_id},
               audience="ui")
    return {"account_id": account_id, "status": "removed"}


def test_account(account_id: str) -> Dict[str, Any]:
    """Verify IMAP and SMTP connectivity for an account."""
    acct = _require_account(account_id)
    result: Dict[str, Any] = {"account_id": account_id, "imap": False, "smtp": False}
    try:
        with _imap_for(acct) as imap:
            imap.list_folders()
        result["imap"] = True
    except (AuthError, ConnectionError_, MailError) as e:
        result["imap_error"] = str(e)
    try:
        smtp = _smtp_for(acct)
        # A cheap connectivity probe: connect + EHLO, no send.
        import smtplib
        import ssl as _ssl
        if acct["smtp_port"] == 465:
            s = smtplib.SMTP_SSL(acct["smtp_host"], acct["smtp_port"], timeout=15,
                                 context=_ssl.create_default_context())
        else:
            s = smtplib.SMTP(acct["smtp_host"], acct["smtp_port"], timeout=15)
            if acct["smtp_starttls"]:
                s.ehlo()
                s.starttls(context=_ssl.create_default_context())
                s.ehlo()
        s.login(acct["username"], credentials.get_secret(acct["credential_key"]) or "")
        s.quit()
        result["smtp"] = True
    except Exception as e:
        result["smtp_error"] = str(e)
    result["ok"] = result["imap"] and result["smtp"]
    store.update_account(account_id, status="ok" if result["ok"] else "error",
                         last_error=None if result["ok"] else "connection test failed")
    return result


# ── folders & sync ────────────────────────────────────────────────────────────

def list_folders(account_id: str) -> Dict[str, Any]:
    """List folders for an account (from the local cache)."""
    _require_account(account_id)
    return {"account_id": account_id, "folders": store.list_folders(account_id)}


def refresh_folders(account_id: str) -> Dict[str, Any]:
    """Re-read the folder list from the IMAP server and cache it."""
    acct = _require_account(account_id)
    with _imap_for(acct) as imap:
        folders = imap.list_folders()
    for f in folders:
        store.upsert_folder(account_id, f.name, delimiter=f.delimiter,
                            special_use=f.special_use)
    push_event("aimail.state_changed", {"reason": "folders_refreshed", "account_id": account_id},
               audience="ui")
    return {"account_id": account_id, "folders": [f.name for f in folders]}


def sync(account_id: str, folder: str = "INBOX", limit: int = 100) -> Dict[str, Any]:
    """Sync message headers for a folder into the local cache."""
    _require_account(account_id)
    import sync as sync_engine
    return sync_engine.sync_folder(account_id, folder, limit=limit, push=True)


def get_sync_status(account_id: Optional[str] = None) -> Dict[str, Any]:
    """Report cached folder sync state."""
    accounts = [store.get_account(account_id)] if account_id else store.list_accounts()
    out = []
    for acct in accounts:
        if not acct:
            continue
        for f in store.list_folders(acct["id"]):
            counts = store.folder_counts(acct["id"], f["name"])
            out.append({
                "account_id": acct["id"], "folder": f["name"],
                "last_synced": f.get("last_synced"),
                "total": counts["total"], "unread": counts["unread"],
            })
    return {"folders": out}


# ── read ──────────────────────────────────────────────────────────────────────

def list_messages(account_id: str, folder: str = "INBOX", limit: int = 25,
                  offset: int = 0, unread_only: bool = False) -> Dict[str, Any]:
    """List cached message headers, newest first."""
    _require_account(account_id)
    msgs = store.list_messages(account_id, folder, limit=limit, offset=offset,
                               unread_only=unread_only)
    return {"account_id": account_id, "folder": folder, "messages": msgs,
            "count": len(msgs)}


def get_message(account_id: str, uid: int, folder: str = "INBOX",
                mark_seen: bool = False, sanitize: bool = False,
                allow_remote_images: bool = False) -> Dict[str, Any]:
    """Fetch a full message body (lazily, from the server if not cached).

    When ``sanitize`` is True, ``body_html`` is returned sanitized (safe to
    inject into the UI). The raw HTML is never returned in that case.
    """
    acct = _require_account(account_id)
    cached = store.get_message(account_id, folder, uid)
    if cached and cached.get("body_loaded"):
        return _message_result(account_id, folder, cached, sanitize, allow_remote_images)

    with _imap_for(acct) as imap:
        parsed = imap.fetch_message(folder, uid)
        if mark_seen:
            try:
                imap.set_flags(folder, uid, ["\\Seen"], add=True)
            except MailError:
                pass

    store.upsert_message(
        account_id, folder, uid,
        message_id=parsed.get("message_id"), thread_id=parsed.get("thread_id"),
        subject=parsed.get("subject"), from_addr=parsed.get("from_addr"),
        from_name=parsed.get("from_name"), to_addrs=parsed.get("to_addrs"),
        cc_addrs=parsed.get("cc_addrs"), date_utc=parsed.get("date_utc"),
        body_text=parsed.get("body_text"), body_html=parsed.get("body_html"),
        has_attachments=parsed.get("has_attachments"), body_loaded=True,
        raw_headers=parsed.get("raw_headers"),
        seen=True if mark_seen else None,
    )
    msg = store.get_message(account_id, folder, uid)
    result = _message_result(account_id, folder, msg, sanitize, allow_remote_images)
    result["attachments"] = parsed.get("attachments", [])
    return result


def _message_result(account_id: str, folder: str, msg: Dict[str, Any],
                    sanitize: bool, allow_remote_images: bool) -> Dict[str, Any]:
    """Shape a stored message for return, optionally sanitizing its HTML."""
    if sanitize and msg:
        import html_sanitize
        msg = dict(msg)
        msg["body_html"] = html_sanitize.sanitize_html(
            msg.get("body_html"), allow_remote_images=allow_remote_images)
    return {"account_id": account_id, "folder": folder, "message": msg}


def get_thread(account_id: str, thread_id: str) -> Dict[str, Any]:
    """Return all cached messages sharing a thread id."""
    _require_account(account_id)
    msgs = store.get_thread(account_id, thread_id)
    return {"account_id": account_id, "thread_id": thread_id, "messages": msgs,
            "count": len(msgs)}


def search(account_id: str, query: str, folder: Optional[str] = None,
           limit: int = 25, remote: bool = False) -> Dict[str, Any]:
    """Search mail. Local FTS by default; ``remote=True`` runs an IMAP SEARCH."""
    acct = _require_account(account_id)
    if remote:
        with _imap_for(acct) as imap:
            uids = imap.search(folder or "INBOX", query)
        return {"account_id": account_id, "query": query, "uids": uids[:limit],
                "count": len(uids), "source": "imap"}
    hits = store.search_messages(account_id, query, folder=folder, limit=limit)
    return {"account_id": account_id, "query": query, "messages": hits,
            "count": len(hits), "source": "local"}


# ── compose ───────────────────────────────────────────────────────────────────

def draft(account_id: str, to: Optional[List[str]] = None, subject: str = "",
          body_html: str = "", body_text: str = "", cc: Optional[List[str]] = None,
          bcc: Optional[List[str]] = None, in_reply_to: Optional[str] = None,
          references: Optional[List[str]] = None, created_by: str = "ai") -> Dict[str, Any]:
    """Create a draft (HTML body with optional plain-text fallback)."""
    _require_account(account_id)
    draft_id = store.create_draft(
        account_id=account_id, to_addrs=to or [], cc_addrs=cc or [], bcc_addrs=bcc or [],
        subject=subject, body_html=body_html, body_text=body_text,
        in_reply_to=in_reply_to, references=references or [], created_by=created_by,
    )
    push_event("aimail.state_changed", {"reason": "draft_created", "draft_id": draft_id},
               audience="ui")
    return {"draft_id": draft_id, "status": "draft"}


def update_draft(draft_id: str, **fields: Any) -> Dict[str, Any]:
    """Update fields on an existing draft."""
    if not store.get_draft(draft_id):
        return _err(f"Unknown draft '{draft_id}'.")
    # Accept both `to`/`cc`/`bcc` and the stored `to_addrs`/... names.
    alias = {"to": "to_addrs", "cc": "cc_addrs", "bcc": "bcc_addrs",
             "references": "refs"}
    normalized = {alias.get(k, k): v for k, v in fields.items()}
    ok = store.update_draft(draft_id, **normalized)
    push_event("aimail.state_changed", {"reason": "draft_updated", "draft_id": draft_id},
               audience="ui")
    return {"draft_id": draft_id, "updated": ok}


def list_drafts(account_id: Optional[str] = None) -> Dict[str, Any]:
    """List drafts, optionally scoped to one account."""
    drafts = store.list_drafts(account_id)
    return {"drafts": drafts, "count": len(drafts)}


def delete_draft(draft_id: str) -> Dict[str, Any]:
    """Delete a draft."""
    ok = store.delete_draft(draft_id)
    push_event("aimail.state_changed", {"reason": "draft_deleted", "draft_id": draft_id},
               audience="ui")
    return {"draft_id": draft_id, "deleted": ok}


# ── send (human-in-the-loop) ────────────────────────────────────────────────────

def _draft_preview(d: Dict[str, Any]) -> str:
    to = ", ".join(a.get("email", a) if isinstance(a, dict) else str(a)
                   for a in (d.get("to_addrs") or []))
    return f"To: {to or '(no recipients)'} — {d.get('subject') or '(no subject)'}"


def send(draft_id: str) -> Dict[str, Any]:
    """Request a send. Does NOT send — creates a pending confirmation for the UI."""
    d = store.get_draft(draft_id)
    if not d:
        return _err(f"Unknown draft '{draft_id}'.")
    if not d.get("to_addrs"):
        return _err("Draft has no recipients.", hint="Set 'to' with update_draft first.")
    pending_id = store.create_pending_send(
        draft_id=draft_id, account_id=d["account_id"],
        preview=_draft_preview(d), requested_by="ai",
    )
    push_event("aimail.send_pending", {
        "confirmation_id": pending_id, "draft_id": draft_id,
        "account_id": d["account_id"], "to": d.get("to_addrs"),
        "subject": d.get("subject"), "preview": _draft_preview(d),
    }, audience="all")
    return {
        "status": "pending_confirmation",
        "confirmation_id": pending_id,
        "message": "Awaiting user confirmation in the AIMail UI. "
                   "You will receive an aimail.sent event when it is sent.",
    }


def confirm_send(confirmation_id: str) -> Dict[str, Any]:
    """Actually send a pending message (called by the UI after user approval)."""
    pending = store.get_pending_send(confirmation_id)
    if not pending:
        return _err(f"Unknown confirmation '{confirmation_id}'.")
    if pending["status"] != "pending":
        return _err(f"Confirmation '{confirmation_id}' is already {pending['status']}.")

    d = store.get_draft(pending["draft_id"])
    if not d:
        store.resolve_pending_send(confirmation_id, "failed", error="draft missing")
        return _err("The draft no longer exists.")

    acct = store.get_account(pending["account_id"])
    if not acct:
        store.resolve_pending_send(confirmation_id, "failed", error="account missing")
        return _err("The account no longer exists.")

    try:
        msg = build_message(
            from_addr=acct["email"], from_name=acct.get("display_name") or acct["name"],
            to_addrs=[a.get("email", a) if isinstance(a, dict) else a for a in d["to_addrs"]],
            cc_addrs=[a.get("email", a) if isinstance(a, dict) else a for a in (d.get("cc_addrs") or [])],
            bcc_addrs=[a.get("email", a) if isinstance(a, dict) else a for a in (d.get("bcc_addrs") or [])],
            subject=d.get("subject") or "", body_html=d.get("body_html") or "",
            body_text=d.get("body_text") or "", in_reply_to=d.get("in_reply_to"),
            references=d.get("refs") or [],
        )
        message_id = _smtp_for(acct).send(msg)
    except (AuthError, ConnectionError_, MailError) as e:
        store.resolve_pending_send(confirmation_id, "failed", error=str(e))
        push_event("aimail.send_failed", {"confirmation_id": confirmation_id, "error": str(e)},
                   audience="all")
        return _err(f"Send failed: {e}")

    store.resolve_pending_send(confirmation_id, "sent", message_id=message_id)
    store.delete_draft(d["id"])
    push_event("aimail.sent", {"confirmation_id": confirmation_id, "message_id": message_id},
               audience="all")
    return {"status": "sent", "confirmation_id": confirmation_id, "message_id": message_id}


def cancel_send(confirmation_id: str) -> Dict[str, Any]:
    """Cancel a pending send (user declined)."""
    pending = store.get_pending_send(confirmation_id)
    if not pending:
        return _err(f"Unknown confirmation '{confirmation_id}'.")
    if pending["status"] != "pending":
        return _err(f"Confirmation '{confirmation_id}' is already {pending['status']}.")
    store.resolve_pending_send(confirmation_id, "cancelled")
    push_event("aimail.send_cancelled", {"confirmation_id": confirmation_id}, audience="all")
    return {"status": "cancelled", "confirmation_id": confirmation_id}


def list_pending_sends() -> Dict[str, Any]:
    """List sends awaiting user confirmation."""
    pending = store.list_pending_sends("pending")
    return {"pending": pending, "count": len(pending)}


# ── organize ────────────────────────────────────────────────────────────────────

def mark_read(account_id: str, uid: int, folder: str = "INBOX") -> Dict[str, Any]:
    return _set_flag(account_id, uid, folder, "\\Seen", True)


def mark_unread(account_id: str, uid: int, folder: str = "INBOX") -> Dict[str, Any]:
    return _set_flag(account_id, uid, folder, "\\Seen", False)


def flag(account_id: str, uid: int, folder: str = "INBOX") -> Dict[str, Any]:
    return _set_flag(account_id, uid, folder, "\\Flagged", True)


def unflag(account_id: str, uid: int, folder: str = "INBOX") -> Dict[str, Any]:
    return _set_flag(account_id, uid, folder, "\\Flagged", False)


def _set_flag(account_id: str, uid: int, folder: str, flag_name: str,
              value: bool) -> Dict[str, Any]:
    acct = _require_account(account_id)
    with _imap_for(acct) as imap:
        imap.set_flags(folder, uid, [flag_name], add=value)
    if flag_name == "\\Seen":
        store.set_flags(account_id, folder, uid, seen=value)
    elif flag_name == "\\Flagged":
        store.set_flags(account_id, folder, uid, flagged=value)
    push_event("aimail.state_changed",
               {"reason": "flags_changed", "account_id": account_id, "uid": uid},
               audience="ui")
    return {"account_id": account_id, "uid": uid, "flag": flag_name, "value": value}


def move(account_id: str, uid: int, folder: str, target: str) -> Dict[str, Any]:
    """Move a message to another folder."""
    acct = _require_account(account_id)
    with _imap_for(acct) as imap:
        imap.move(folder, uid, target)
    store.delete_message(account_id, folder, uid)
    push_event("aimail.state_changed",
               {"reason": "moved", "account_id": account_id, "uid": uid, "target": target},
               audience="ui")
    return {"account_id": account_id, "uid": uid, "from": folder, "to": target}


def archive(account_id: str, uid: int, folder: str = "INBOX") -> Dict[str, Any]:
    """Move a message to the account's Archive folder (falls back to 'Archive')."""
    target = _special_folder(account_id, "\\Archive") or "Archive"
    return move(account_id, uid, folder, target)


def delete(account_id: str, uid: int, folder: str = "INBOX") -> Dict[str, Any]:
    """Delete a message (moves to Trash if the server has one, else expunges)."""
    acct = _require_account(account_id)
    trash = _special_folder(account_id, "\\Trash")
    if trash and trash != folder:
        return move(account_id, uid, folder, trash)
    with _imap_for(acct) as imap:
        imap.delete(folder, uid)
    store.delete_message(account_id, folder, uid)
    push_event("aimail.state_changed",
               {"reason": "deleted", "account_id": account_id, "uid": uid},
               audience="ui")
    return {"account_id": account_id, "uid": uid, "deleted": True}


def _special_folder(account_id: str, special_use: str) -> Optional[str]:
    for f in store.list_folders(account_id):
        if (f.get("special_use") or "").lower() == special_use.lower():
            return f["name"]
    return None


# ── dispatch table ─────────────────────────────────────────────────────────────

ACTIONS: Dict[str, Callable[..., Any]] = {
    # accounts
    "list_accounts": list_accounts,
    "add_account": add_account,
    "remove_account": remove_account,
    "test_account": test_account,
    # folders & sync
    "list_folders": list_folders,
    "refresh_folders": refresh_folders,
    "sync": sync,
    "get_sync_status": get_sync_status,
    # read
    "list_messages": list_messages,
    "get_message": get_message,
    "get_thread": get_thread,
    "search": search,
    # compose
    "draft": draft,
    "update_draft": update_draft,
    "list_drafts": list_drafts,
    "delete_draft": delete_draft,
    # send
    "send": send,
    "confirm_send": confirm_send,
    "cancel_send": cancel_send,
    "list_pending_sends": list_pending_sends,
    # organize
    "mark_read": mark_read,
    "mark_unread": mark_unread,
    "flag": flag,
    "unflag": unflag,
    "move": move,
    "archive": archive,
    "delete": delete,
}


def execute(action: str, params: Optional[Dict[str, Any]] = None) -> Any:
    """Dispatch an action by name. Returns a JSON-serializable result."""
    fn = ACTIONS.get(action)
    if fn is None:
        return _err(
            f"Unknown action '{action}'.",
            hint="Call list_actions to see everything available.",
            available=sorted(ACTIONS.keys()),
        )
    try:
        return fn(**(params or {}))
    except TypeError as e:
        return _err(f"Bad params for '{action}': {e}",
                    hint="Check the parameter names against tooldocs.")
    except (AuthError, ConnectionError_, MailError) as e:
        return _err(f"'{action}' failed: {e}")
    except Exception as e:  # pragma: no cover - defensive
        logger.exception("action %s failed", action)
        return _err(f"'{action}' failed: {e}")


def list_actions() -> List[str]:
    """Return every available action name."""
    return sorted(ACTIONS.keys())
