"""
jupyter_client.py — Jupyter REST + kernel-WebSocket client.

Jupyter (Server/Lab/Notebook) exposes a REST API (base /api/) plus a WebSocket
per kernel for code execution. This module provides:

  * a REST client (requests) with token auth,
  * a kernel WebSocket client (websockets) that sends execute_request and
    collects stream / execute_result / display_data / error messages into a
    normalized dict.

Connection settings come from env: JUPYTER_URL (default http://127.0.0.1:8888)
and JUPYTER_TOKEN (the server token).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import uuid
from typing import Any, Dict, List, Optional

logger = logging.getLogger("jupyter.client")


# ── errors ──────────────────────────────────────────────────────────────────

class JupyterError(Exception):
    """Base class for Jupyter client errors."""


class JupyterConnectionError(JupyterError):
    """Could not reach the Jupyter server."""


class JupyterAuthError(JupyterError):
    """Authentication failed (wrong token)."""


class JupyterKernelError(JupyterError):
    """A kernel returned an error, or the kernel is missing/busy."""


# ── REST client ──────────────────────────────────────────────────────────────

class JupyterRestClient:
    """Thin wrapper over the Jupyter REST API."""

    def __init__(self, base_url: str = "", token: str = ""):
        self.base_url = (base_url or os.environ.get("JUPYTER_URL", "http://127.0.0.1:8888")).rstrip("/")
        self.token = token or os.environ.get("JUPYTER_TOKEN", "")

    def _headers(self) -> Dict[str, str]:
        h = {"Content-Type": "application/json"}
        if self.token:
            h["Authorization"] = f"token {self.token}"
        return h

    def request(self, method: str, path: str, **kwargs: Any) -> Any:
        """Send a REST request and return the parsed JSON (or None for 204)."""
        import requests

        url = f"{self.base_url}{path}"
        try:
            resp = requests.request(method, url, headers=self._headers(), timeout=30, **kwargs)
        except requests.exceptions.ConnectionError as e:
            raise JupyterConnectionError(
                f"Cannot reach Jupyter at {self.base_url}. Is it running?"
            ) from e

        if resp.status_code in (401, 403):
            raise JupyterAuthError("Jupyter auth failed — check JUPYTER_TOKEN.")
        if resp.status_code >= 400:
            raise JupyterError(f"Jupyter {method} {path} failed: HTTP {resp.status_code}: {resp.text[:200]}")
        if resp.status_code == 204:
            return None
        return resp.json()

    def get(self, path: str, **params: Any) -> Any:
        return self.request("GET", path, params=params)

    def post(self, path: str, json_body: Any = None) -> Any:
        return self.request("POST", path, json=json_body)

    def put(self, path: str, json_body: Any = None) -> Any:
        return self.request("PUT", path, json=json_body)

    def patch(self, path: str, json_body: Any = None) -> Any:
        return self.request("PATCH", path, json=json_body)

    def delete(self, path: str) -> Any:
        return self.request("DELETE", path)


# ── kernel WebSocket client ─────────────────────────────────────────────────

class KernelClient:
    """Executes code in a Jupyter kernel over its WebSocket channel."""

    def __init__(self, base_url: str = "", token: str = "", kernel_id: str = ""):
        self.base_url = (base_url or os.environ.get("JUPYTER_URL", "http://127.0.0.1:8888")).rstrip("/")
        self.token = token or os.environ.get("JUPYTER_TOKEN", "")
        self.kernel_id = kernel_id

    def _ws_url(self) -> str:
        # http://host:port → ws://host:port/api/kernels/{id}/channels
        ws = self.base_url.replace("https://", "wss://").replace("http://", "ws://")
        token_q = f"?token={self.token}" if self.token else ""
        return f"{ws}/api/kernels/{self.kernel_id}/channels{token_q}"

    def execute(self, code: str, timeout: float = 60.0) -> Dict[str, Any]:
        """Run code in the kernel and return a normalized output dict.

        Returns:
            {"text": str, "result": dict|None, "data": dict|None, "error": str|None}
        """
        if not self.kernel_id:
            raise JupyterKernelError("No kernel id — start a kernel first.")
        return asyncio.run(self._async_execute(code, timeout))

    async def _async_execute(self, code: str, timeout: float) -> Dict[str, Any]:
        import websockets

        msg_id = uuid.uuid4().hex
        execute_request = {
            "header": {"msg_id": msg_id, "msg_type": "execute_request", "username": "song", "session": msg_id, "version": "5.3"},
            "parent_header": {},
            "metadata": {},
            "content": {"code": code, "silent": False, "store_history": True, "user_expressions": {}, "allow_stdin": False},
            "channel": "shell",
        }

        out: Dict[str, Any] = {"text": "", "result": None, "data": None, "error": None}
        text_parts: List[str] = []

        try:
            async with websockets.connect(self._ws_url(), open_timeout=10) as ws:
                await ws.send(json.dumps(execute_request))
                while True:
                    raw = await asyncio.wait_for(ws.recv(), timeout=timeout)
                    msg = json.loads(raw)
                    msg_type = msg.get("msg_type")
                    content = msg.get("content", {})
                    parent = msg.get("parent_header", {})

                    # Only collect messages for OUR request.
                    if parent.get("msg_id") != msg_id:
                        continue

                    if msg_type == "stream":
                        text_parts.append(content.get("text", ""))
                    elif msg_type == "execute_result":
                        out["result"] = content.get("data", {})
                    elif msg_type == "display_data":
                        out["data"] = content.get("data", {})
                    elif msg_type == "error":
                        out["error"] = "\n".join(content.get("traceback", [])) or content.get("ename", "error")
                    elif msg_type == "execute_reply":
                        status = content.get("status")
                        if status == "error" and not out["error"]:
                            out["error"] = content.get("ename", "error")
                        break
        except asyncio.TimeoutError:
            raise JupyterKernelError("Kernel execution timed out.")
        except Exception as e:
            raise JupyterConnectionError(f"Kernel WebSocket failed: {e}")

        out["text"] = "".join(text_parts)
        return out
