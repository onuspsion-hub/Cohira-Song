"""
mtc_client.py — client for MTC's native JSON-RPC 2.0 server.

MTC (the TradeWars 2002 helper) exposes a JSON-RPC 2.0 server over HTTP POST
and WebSocket on the same endpoint (default http://127.0.0.1:7623/). Auth is a
Bearer token: `Authorization: Bearer <token>` for HTTP, `?token=<token>` query
param for WebSocket.

This module provides:

  * MtcRpcClient.call(method, params) — synchronous HTTP POST.
  * MtcEventClient — a background WebSocket that subscribes to `mtc.event`
    notifications and forwards them to registered callbacks.

Environment variables:
  MTC_RPC_URL   — base URL (default http://127.0.0.1:7623/)
  MTC_RPC_TOKEN — bearer token (required; see MTC Preferences → RPC)
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import urllib.error
import urllib.request
from typing import Any, Callable, Dict, List, Optional

logger = logging.getLogger("mtc.client")

DEFAULT_URL = os.environ.get("MTC_RPC_URL", "http://127.0.0.1:7623/")

# The MTC bearer token. Initialized from MTC_RPC_TOKEN, but overridden at
# runtime from the Authorization header SONG sends to the bridge (the user
# pastes the MTC token into SONG's JSON-RPC endpoint config).
_token = os.environ.get("MTC_RPC_TOKEN", "")


def set_token(token: str) -> None:
    """Override the MTC token (e.g. from SONG's Authorization header)."""
    global _token
    if token:
        _token = token


def get_token() -> str:
    """Return the current MTC token (env var or runtime override)."""
    return _token


# ── errors ──────────────────────────────────────────────────────────────────

class MtcRpcError(Exception):
    """Base class for MTC RPC errors."""


class MtcConnectionError(MtcRpcError):
    """Could not reach MTC's JSON-RPC server."""


class MtcAuthError(MtcRpcError):
    """Authentication failed (wrong or missing token)."""


# ── HTTP client ─────────────────────────────────────────────────────────────

class MtcRpcClient:
    """Synchronous HTTP JSON-RPC client for MTC."""

    def __init__(self, url: Optional[str] = None, token: Optional[str] = None):
        self.url = (url or DEFAULT_URL).rstrip("/") + "/"
        self.token = token or get_token()
        self._next_id = 1

    @property
    def configured(self) -> bool:
        return bool(self.token or get_token())

    def call(self, method: str, params: Optional[Dict[str, Any]] = None,
             timeout: float = 10.0) -> Any:
        token = self.token or get_token()
        if not token:
            raise MtcAuthError("MTC_RPC_TOKEN is not set.")

        request_id = self._next_id
        self._next_id += 1
        payload = json.dumps({
            "jsonrpc": "2.0",
            "id": request_id,
            "method": method,
            "params": params or {},
        }).encode("utf-8")

        request = urllib.request.Request(
            self.url,
            data=payload,
            headers={
                "Authorization": f"Bearer {token}",
                "Content-Type": "application/json",
            },
            method="POST",
        )

        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                data = json.loads(response.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            if e.code == 401:
                raise MtcAuthError("MTC rejected the token (401). Check MTC_RPC_TOKEN.")
            raise MtcConnectionError(f"MTC returned HTTP {e.code}.")
        except urllib.error.URLError as e:
            raise MtcConnectionError(f"MTC unreachable at {self.url}: {e.reason}")

        if data.get("error"):
            error = data["error"]
            raise MtcRpcError(f"MTC error {error.get('code')}: {error.get('message')}")
        return data.get("result")


# ── WebSocket event client ──────────────────────────────────────────────────

class MtcEventClient:
    """A background WebSocket client that subscribes to `mtc.event` pushes.

    Runs its own asyncio loop on a daemon thread (like the OBS tool's client).
    On connect it sends `mtc.subscribe`; every `mtc.event` notification is
    forwarded to registered callbacks.
    """

    def __init__(self, url: Optional[str] = None, token: Optional[str] = None):
        self.url = (url or DEFAULT_URL).rstrip("/")
        self.token = token or get_token()
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._thread: Optional[threading.Thread] = None
        self._ws = None
        self._callbacks: List[Callable[[Dict[str, Any]], None]] = []
        self._subscribed = False

    # -- lifecycle --

    def start(self) -> None:
        """Start the background thread (idempotent)."""
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._run_loop, name="mtc-ws", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Stop the background thread."""
        if self._loop and not self._loop.is_closed():
            self._loop.call_soon_threadsafe(self._loop.stop)
        if self._thread:
            self._thread.join(timeout=5)
        self._thread = None

    def register_callback(self, cb: Callable[[Dict[str, Any]], None]) -> None:
        self._callbacks.append(cb)

    @property
    def subscribed(self) -> bool:
        return self._subscribed

    # -- internals --

    def _run_loop(self) -> None:
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._connect_and_listen())
        except Exception as e:  # pragma: no cover - defensive
            logger.warning("mtc ws loop error: %s", e)
        finally:
            self._loop.close()
            self._loop = None

    async def _connect_and_listen(self) -> None:
        import websockets

        # Retry with backoff: the token may not be known yet at startup (it
        # arrives on the first HTTP request from SONG). Keep trying until we
        # have a token and a live connection.
        delay = 2.0
        while True:
            token = self.token or get_token()
            if not token:
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30.0)
                continue

            ws_url = self.url.replace("http://", "ws://").replace("https://", "wss://")
            sep = "&" if "?" in ws_url else "?"
            ws_url += f"{sep}token={token}"

            try:
                self._ws = await websockets.connect(ws_url, open_timeout=10.0)
                break
            except Exception as e:
                logger.warning("mtc ws connect failed: %s", e)
                await asyncio.sleep(delay)
                delay = min(delay * 2, 30.0)

        try:
            await self._ws.send(json.dumps({
                "jsonrpc": "2.0", "id": 1, "method": "mtc.subscribe", "params": {},
            }))
            self._subscribed = True
            logger.info("mtc ws subscribed to events")
        except Exception as e:
            logger.warning("mtc subscribe failed: %s", e)

        try:
            async for raw in self._ws:
                try:
                    msg = json.loads(raw)
                except Exception:
                    continue
                if msg.get("method") == "mtc.event":
                    for cb in list(self._callbacks):
                        try:
                            cb(msg.get("params", {}))
                        except Exception:  # pragma: no cover - defensive
                            pass
        except Exception as e:
            logger.warning("mtc ws listen ended: %s", e)
