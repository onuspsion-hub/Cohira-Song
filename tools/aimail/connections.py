"""
connections.py — IMAP/SMTP connection helpers for AIMail.

Resolves an account row from the store into a live client, pulling the password
from the OS keychain. Kept separate from ``mail_methods`` so the background sync
engine can reuse it without importing the action layer.
"""

from __future__ import annotations

from typing import Any, Dict, Optional

import credentials
import store
from mail_client import (
    AuthError,
    ImapClient,
    ImapConfig,
    MailError,
    SmtpClient,
    SmtpConfig,
)


def require_account(account_id: Optional[str]) -> Dict[str, Any]:
    """Return the account row or raise MailError with a helpful hint."""
    if not account_id:
        raise MailError("Missing 'account_id'. Call list_accounts to see accounts.")
    acct = store.get_account(account_id)
    if not acct:
        raise MailError(f"Unknown account '{account_id}'. Call list_accounts.")
    return acct


def _secret(acct: Dict[str, Any]) -> str:
    secret = credentials.get_secret(acct["credential_key"])
    if secret is None:
        raise AuthError(
            f"No stored credential for account '{acct['id']}'. "
            "Re-add the account in the AIMail UI."
        )
    return secret


def imap_for(acct: Dict[str, Any]) -> ImapClient:
    """Build an ImapClient for an account row."""
    cfg = ImapConfig(
        host=acct["imap_host"], port=acct["imap_port"],
        ssl=bool(acct["imap_ssl"]), username=acct["username"], password=_secret(acct),
    )
    return ImapClient(cfg)


def smtp_for(acct: Dict[str, Any]) -> SmtpClient:
    """Build an SmtpClient for an account row."""
    cfg = SmtpConfig(
        host=acct["smtp_host"], port=acct["smtp_port"],
        starttls=bool(acct["smtp_starttls"]), username=acct["username"],
        password=_secret(acct),
    )
    return SmtpClient(cfg)


def public_account(acct: Dict[str, Any]) -> Dict[str, Any]:
    """Strip internal fields before returning an account to callers."""
    return {
        "id": acct["id"],
        "name": acct["name"],
        "email": acct["email"],
        "display_name": acct.get("display_name"),
        "imap_host": acct["imap_host"],
        "imap_port": acct["imap_port"],
        "smtp_host": acct["smtp_host"],
        "smtp_port": acct["smtp_port"],
        "username": acct["username"],
        "notify_ai": bool(acct.get("notify_ai")),
        "status": acct.get("status", "idle"),
        "last_error": acct.get("last_error"),
    }
