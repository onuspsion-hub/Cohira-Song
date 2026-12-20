"""
credentials.py — credential storage for AIMail.

Passwords and OAuth tokens are stored in the OS keychain via the ``keyring``
package (macOS Keychain, Windows Credential Locker, Secret Service on Linux).
The SQLite store only ever holds a *reference key* (``credential_key``), never
the secret itself.

If ``keyring`` is unavailable (headless CI, minimal containers), we fall back to
an in-memory store so the tool still runs — but secrets are then lost on
restart, and a warning is logged. We never silently write plaintext secrets to
disk.
"""

from __future__ import annotations

import logging
import os
from typing import Optional

logger = logging.getLogger("aimail.credentials")

SERVICE_NAME = "song-aimail"

# ── backend selection ───────────────────────────────────────────────────────

try:
    import keyring  # type: ignore
    from keyring.errors import KeyringError  # type: ignore

    _HAVE_KEYRING = True
except Exception:  # pragma: no cover - import guard
    keyring = None  # type: ignore
    KeyringError = Exception  # type: ignore
    _HAVE_KEYRING = False

# In-memory fallback: {credential_key: secret}
_memory: dict[str, str] = {}

# Secrets we have seen this session, kept only so redact() can scrub them from
# log lines. Never written to disk.
_known_secrets: set[str] = set()


def _remember(secret: Optional[str]) -> None:
    if secret:
        _known_secrets.add(secret)


def backend_name() -> str:
    """Return a human-readable name for the active credential backend."""
    if not _HAVE_KEYRING:
        return "memory (keyring unavailable — secrets are not persisted)"
    try:
        return keyring.get_keyring().__class__.__name__
    except Exception:
        return "keyring"


def credential_key_for(account_id: str) -> str:
    """Return the keychain key used for an account's secret."""
    return f"account:{account_id}"


def set_secret(credential_key: str, secret: str) -> bool:
    """Store a secret. Returns True on success."""
    if not secret:
        return False
    _remember(secret)
    if _HAVE_KEYRING:
        try:
            keyring.set_password(SERVICE_NAME, credential_key, secret)
            return True
        except KeyringError as e:  # pragma: no cover - backend specific
            logger.warning("keyring set failed (%s); using in-memory fallback", e)
    _memory[credential_key] = secret
    return True


def get_secret(credential_key: str) -> Optional[str]:
    """Retrieve a secret, or None if not found."""
    if _HAVE_KEYRING:
        try:
            secret = keyring.get_password(SERVICE_NAME, credential_key)
            if secret is not None:
                _remember(secret)
                return secret
        except KeyringError as e:  # pragma: no cover - backend specific
            logger.warning("keyring get failed (%s); checking in-memory fallback", e)
    return _memory.get(credential_key)


def delete_secret(credential_key: str) -> bool:
    """Delete a secret. Returns True if something was removed."""
    removed = False
    if _HAVE_KEYRING:
        try:
            keyring.delete_password(SERVICE_NAME, credential_key)
            removed = True
        except KeyringError:
            pass
        except Exception:
            pass
    if credential_key in _memory:
        del _memory[credential_key]
        removed = True
    return removed


def has_secret(credential_key: str) -> bool:
    """Return True if a secret exists for the key."""
    return get_secret(credential_key) is not None


def redact(text: str) -> str:
    """Best-effort redaction of secrets from a string before logging.

    Replaces any secret seen this session (from either the keychain or the
    in-memory fallback) with ``***``.
    """
    if not text:
        return text
    for secret in _known_secrets:
        if secret and secret in text:
            text = text.replace(secret, "***")
    return text
