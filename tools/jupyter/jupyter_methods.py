"""
jupyter_methods.py — the unified action table for the Jupyter bridge.

Follows the SONG RPC tool convention: one ``execute(action, params)`` entry point
plus ``list_actions()``. Each action maps to a Jupyter REST or kernel-WebSocket
operation. See tooldocs/jupyter_reference.md for the full reference.
"""

from __future__ import annotations

import logging
import os
import threading
from typing import Any, Callable, Dict, List, Optional

from jupyter_client import (
    JupyterAuthError,
    JupyterConnectionError,
    JupyterError,
    JupyterKernelError,
    JupyterRestClient,
    KernelClient,
)

logger = logging.getLogger("jupyter.methods")

# ── shared REST client ───────────────────────────────────────────────────────

_rest: Optional[JupyterRestClient] = None
_rest_lock = threading.Lock()


def _get_rest() -> JupyterRestClient:
    global _rest
    with _rest_lock:
        if _rest is None:
            _rest = JupyterRestClient()
        return _rest


# ── errors ────────────────────────────────────────────────────────────────────

def _err(message: str, **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"error": message}
    out.update(extra)
    return out


def _guard(fn: Callable[[], Any]) -> Dict[str, Any]:
    """Run a client call and normalize errors into structured dicts."""
    try:
        return fn()
    except JupyterConnectionError as e:
        return _err(str(e), hint="Start Jupyter (jupyter lab / jupyter notebook).")
    except JupyterAuthError as e:
        return _err(str(e), hint="Check JUPYTER_TOKEN.")
    except JupyterKernelError as e:
        return _err(str(e))
    except JupyterError as e:
        return _err(str(e))


# ── connection / diagnostics ──────────────────────────────────────────────────

def get_version() -> Dict[str, Any]:
    return _guard(lambda: _get_rest().get("/api/"))


def get_status() -> Dict[str, Any]:
    return _guard(lambda: _get_rest().get("/api/status"))


def list_kernelspecs() -> Dict[str, Any]:
    return _guard(lambda: _get_rest().get("/api/kernelspecs"))


# ── kernels ────────────────────────────────────────────────────────────────────

def list_kernels() -> Dict[str, Any]:
    return _guard(lambda: _get_rest().get("/api/kernels"))


def start_kernel(name: str = "python3", path: str = "") -> Dict[str, Any]:
    body = {"name": name}
    if path:
        body["path"] = path
    return _guard(lambda: _get_rest().post("/api/kernels", body))


def kill_kernel(kernel_id: str) -> Dict[str, Any]:
    if not kernel_id:
        return _err("kill_kernel requires 'kernel_id'.")
    return _guard(lambda: _get_rest().delete(f"/api/kernels/{kernel_id}"))


def interrupt_kernel(kernel_id: str) -> Dict[str, Any]:
    if not kernel_id:
        return _err("interrupt_kernel requires 'kernel_id'.")
    return _guard(lambda: _get_rest().post(f"/api/kernels/{kernel_id}/interrupt"))


def restart_kernel(kernel_id: str) -> Dict[str, Any]:
    if not kernel_id:
        return _err("restart_kernel requires 'kernel_id'.")
    return _guard(lambda: _get_rest().post(f"/api/kernels/{kernel_id}/restart"))


# ── code execution ────────────────────────────────────────────────────────────

def _execute_code(code: str, kernel_id: Optional[str] = None, timeout: float = 60.0) -> Dict[str, Any]:
    """Run code in a kernel and return the collected output.

    If kernel_id is omitted, the most recently started kernel is used (or a new
    one is started if none exists).
    """
    if not code:
        return _err("execute requires 'code'.")

    kid = kernel_id or _default_kernel_id()
    if not kid:
        return _err("No kernel available.", hint="Call start_kernel first.")

    def _run():
        client = KernelClient(kernel_id=kid)
        return client.execute(code, timeout=timeout)

    return _guard(_run)


def _default_kernel_id() -> Optional[str]:
    """Return the most recently started kernel id, or None."""
    try:
        kernels = _get_rest().get("/api/kernels")
    except JupyterError:
        return None
    if kernels:
        return kernels[-1].get("id")
    return None


# ── notebooks / files ─────────────────────────────────────────────────────────

def list_contents(path: str = "") -> Dict[str, Any]:
    return _guard(lambda: _get_rest().get(f"/api/contents/{path}", content=0))


def read_notebook(path: str) -> Dict[str, Any]:
    if not path:
        return _err("read_notebook requires 'path'.")
    return _guard(lambda: _get_rest().get(f"/api/contents/{path}", content=1, type="notebook"))


def create_notebook(path: str) -> Dict[str, Any]:
    if not path:
        return _err("create_notebook requires 'path'.")
    return _guard(lambda: _get_rest().post(f"/api/contents/{path}", {"type": "notebook"}))


def save_notebook(path: str, content: Any) -> Dict[str, Any]:
    if not path:
        return _err("save_notebook requires 'path'.")
    body = {"type": "notebook", "format": "json", "content": content}
    return _guard(lambda: _get_rest().put(f"/api/contents/{path}", body))


def delete_file(path: str) -> Dict[str, Any]:
    if not path:
        return _err("delete_file requires 'path'.")
    return _guard(lambda: _get_rest().delete(f"/api/contents/{path}"))


# ── sessions ───────────────────────────────────────────────────────────────────

def list_sessions() -> Dict[str, Any]:
    return _guard(lambda: _get_rest().get("/api/sessions"))


def create_session(path: str, kernel_name: str = "python3") -> Dict[str, Any]:
    if not path:
        return _err("create_session requires 'path'.")
    body = {"path": path, "type": "notebook", "kernel": {"name": kernel_name}}
    return _guard(lambda: _get_rest().post("/api/sessions", body))


# ── raw escape hatch ──────────────────────────────────────────────────────────

def api_request(method: str, path: str, **json_body: Any) -> Dict[str, Any]:
    """Send any Jupyter REST request verbatim."""
    if not method or not path:
        return _err("api_request requires 'method' and 'path'.")
    method = method.upper()
    return _guard(lambda: _get_rest().request(method, path, json=json_body or None))


# ── dispatch table ─────────────────────────────────────────────────────────────

ACTIONS: Dict[str, Callable[..., Any]] = {
    # connection / diagnostics
    "get_version": get_version,
    "get_status": get_status,
    "list_kernelspecs": list_kernelspecs,
    # kernels
    "list_kernels": list_kernels,
    "start_kernel": start_kernel,
    "kill_kernel": kill_kernel,
    "interrupt_kernel": interrupt_kernel,
    "restart_kernel": restart_kernel,
    # code execution
    "execute": _execute_code,
    # notebooks / files
    "list_contents": list_contents,
    "read_notebook": read_notebook,
    "create_notebook": create_notebook,
    "save_notebook": save_notebook,
    "delete_file": delete_file,
    # sessions
    "list_sessions": list_sessions,
    "create_session": create_session,
    # raw
    "api_request": api_request,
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
    except Exception as e:  # pragma: no cover - defensive
        logger.exception("action %s failed", action)
        return _err(f"'{action}' failed: {e}")


def list_actions() -> List[str]:
    """Return every available action name."""
    return sorted(ACTIONS.keys())
