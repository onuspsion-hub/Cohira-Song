"""
obs_client.py — obs-websocket client for OBS Studio.

OBS 28+ ships obs-websocket, a WebSocket server that speaks a JSON
request/response protocol. This module is a client that:

  * connects to ws://host:port,
  * authenticates with Identify (password + rpcVersion),
  * sends requests and matches responses by requestId,
  * forwards events (op 5) to registered callbacks.

The client runs in its own background thread with its own asyncio event loop and
exposes a synchronous ``request()`` so the action layer stays synchronous
(consistent with the other Song tools).
"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from typing import Any, Callable, Dict, List, Optional

logger = logging.getLogger("obs.client")


# ── errors ──────────────────────────────────────────────────────────────────

class ObsError(Exception):
    """Base class for obs-websocket errors."""


class ObsConnectionError(ObsError):
    """Could not connect to OBS (or the connection dropped)."""


class ObsAuthError(ObsError):
    """Authentication failed (wrong password)."""


class ObsRequestError(ObsError):
    """A request returned responseStatus.result == false."""


# ── client ──────────────────────────────────────────────────────────────────

class ObsClient:
    """A threaded obs-websocket client with a synchronous request() API."""

    def __init__(self, host: str = "127.0.0.1", port: int = 4455,
                 password: str = "", timeout: float = 10.0):
        self.host = host
        self.port = port
        self.password = password
        self.timeout = timeout
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._thread: Optional[threading.Thread] = None
        self._ws = None
        self._request_id = 0
        self._pending: Dict[str, asyncio.Future] = {}
        self._event_callbacks: List[Callable[[str, Dict[str, Any]], None]] = []
        self._connected = False

    # -- lifecycle --

    def start(self) -> None:
        """Start the background thread (idempotent)."""
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._run_loop, name="obs-ws", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        """Stop the background thread."""
        if self._loop and not self._loop.is_closed():
            self._loop.call_soon_threadsafe(self._loop.stop)
        if self._thread:
            self._thread.join(timeout=5)
        self._thread = None

    def _run_loop(self) -> None:
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)
        try:
            self._loop.run_until_complete(self._connect_and_listen())
        except Exception as e:  # pragma: no cover - defensive
            logger.warning("obs client loop error: %s", e)
        finally:
            self._loop.close()
            self._loop = None

    async def _connect_and_listen(self) -> None:
        import websockets

        url = f"ws://{self.host}:{self.port}"
        try:
            self._ws = await websockets.connect(url, open_timeout=self.timeout)
        except Exception as e:
            logger.warning("obs connect failed: %s", e)
            return

        # Identify (op 1) — authenticate and subscribe to events.
        identify = {
            "op": 1,
            "d": {
                "rpcVersion": 1,
                "authentication": self.password,
                "eventSubscriptions": 2047,  # All
            },
        }
        try:
            await self._ws.send(json.dumps(identify))
        except Exception as e:
            logger.warning("obs Identify failed: %s", e)
            return

        self._connected = True
        logger.info("obs-websocket connected to %s", url)

        try:
            async for raw in self._ws:
                self._handle_message(raw)
        except Exception as e:
            logger.warning("obs connection closed: %s", e)
        finally:
            self._connected = False
            self._ws = None

    def _handle_message(self, raw: str) -> None:
        try:
            msg = json.loads(raw)
        except json.JSONDecodeError:
            return
        op = msg.get("op")
        d = msg.get("d", {})

        if op == 7:  # RequestResponse
            rid = d.get("requestId")
            fut = self._pending.pop(rid, None)
            if fut and not fut.done():
                status = d.get("responseStatus", {})
                if status.get("result"):
                    fut.set_result(d.get("responseData", {}))
                else:
                    fut.set_exception(ObsRequestError(
                        f"{d.get('requestType')} failed: "
                        f"{status.get('comment') or status.get('code')}"
                    ))
        elif op == 5:  # Event
            event_type = d.get("eventType")
            event_data = d.get("eventData", {})
            for cb in list(self._event_callbacks):
                try:
                    cb(event_type, event_data)
                except Exception:  # pragma: no cover - defensive
                    pass

    # -- request --

    def request(self, request_type: str, **params: Any) -> Dict[str, Any]:
        """Send a request synchronously and return responseData."""
        if not self._loop or self._loop.is_closed():
            raise ObsConnectionError(
                "Not connected to OBS. Is obs-websocket enabled "
                "(Tools → WebSocket Server Settings)?"
            )
        if not self._connected:
            raise ObsConnectionError(
                "Not connected to OBS. Is obs-websocket enabled and the "
                "password correct?"
            )
        future = asyncio.run_coroutine_threadsafe(
            self._async_request(request_type, params), self._loop
        )
        try:
            return future.result(timeout=self.timeout)
        except ObsRequestError:
            raise
        except ObsConnectionError:
            raise
        except Exception as e:
            raise ObsConnectionError(f"Request failed: {e}")

    async def _async_request(self, request_type: str, params: Dict[str, Any]) -> Dict[str, Any]:
        self._request_id += 1
        rid = str(self._request_id)
        fut = self._loop.create_future()
        self._pending[rid] = fut
        msg = {
            "op": 6,
            "d": {
                "requestType": request_type,
                "requestId": rid,
                "requestData": params,
            },
        }
        try:
            await self._ws.send(json.dumps(msg))
        except Exception as e:
            self._pending.pop(rid, None)
            raise ObsConnectionError(f"Send failed: {e}")
        return await fut

    # -- events --

    def register_event_callback(self, cb: Callable[[str, Dict[str, Any]], None]) -> None:
        self._event_callbacks.append(cb)

    @property
    def is_connected(self) -> bool:
        return self._connected
