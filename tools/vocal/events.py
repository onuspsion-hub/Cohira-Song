"""
events.py — push-event registry for Vocal.

A tiny module so the action layer can emit push events without importing the
server. The WebSocket server registers a callback here and broadcasts to clients.

Audience routing:
  * "all" — every connected client (Song's model channel + the webview).
  * "ai"  — only Song's channel (wakes the model via auto-resume).
  * "ui"  — only the webview.
"""

from __future__ import annotations

import logging
import threading
from typing import Any, Callable, Dict, List

logger = logging.getLogger("vocal.events")

_callbacks: List[Callable[[str, Dict[str, Any], str], None]] = []
_lock = threading.Lock()


def register_push_callback(cb: Callable[[str, Dict[str, Any], str], None]) -> None:
    with _lock:
        _callbacks.append(cb)


def push_event(method: str, params: Dict[str, Any], audience: str = "all") -> None:
    with _lock:
        callbacks = list(_callbacks)
    for cb in callbacks:
        try:
            cb(method, params, audience)
        except Exception as e:  # pragma: no cover - defensive
            logger.warning("push callback failed: %s", e)
