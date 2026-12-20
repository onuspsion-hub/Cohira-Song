"""
events.py — push-event registry for AIMail.

A tiny, dependency-free module so both the action layer (``mail_methods``) and
the background sync engine (``sync``) can emit push events without importing each
other. The WebSocket server registers a callback here and broadcasts to clients.

Audience routing
----------------
Each event carries an ``audience``:

* ``"all"`` — every connected client (Song's model channel *and* the web UI).
* ``"ai"``  — only Song's channel (wakes the model via auto-resume).
* ``"ui"``  — only the web UI (live refresh, never wakes the model).

This lets the tool push frequent UI updates (sync progress, new mail for
accounts the user did not opt into AI notifications for) without spuriously
waking the model.
"""

from __future__ import annotations

import logging
import threading
from typing import Any, Callable, Dict, List

logger = logging.getLogger("aimail.events")

_push_callbacks: List[Callable[[str, Dict[str, Any], str], None]] = []
_push_lock = threading.Lock()


def register_push_callback(cb: Callable[[str, Dict[str, Any], str], None]) -> None:
    """Register ``cb(method, params, audience)`` for every push event."""
    with _push_lock:
        _push_callbacks.append(cb)


def push_event(method: str, params: Dict[str, Any], audience: str = "all") -> None:
    """Emit a push event to all registered callbacks (never raises)."""
    with _push_lock:
        callbacks = list(_push_callbacks)
    for cb in callbacks:
        try:
            cb(method, params, audience)
        except Exception as e:  # pragma: no cover - defensive
            logger.warning("push callback failed: %s", e)
