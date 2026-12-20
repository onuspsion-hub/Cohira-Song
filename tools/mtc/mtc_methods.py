"""
mtc_methods.py — the unified action table for the MTC bridge.

Follows the SONG RPC tool convention: one ``execute(action, params)`` entry point
plus ``list_actions()``. Each action maps to one MTC JSON-RPC method. See
tooldocs/mtc_reference.md for the full method catalog.
"""

from __future__ import annotations

import logging
from typing import Any, Callable, Dict, List, Optional

from mtc_client import MtcRpcClient, MtcRpcError, MtcAuthError, MtcConnectionError

logger = logging.getLogger("mtc.methods")

# ── shared client ────────────────────────────────────────────────────────────

_client: Optional[MtcRpcClient] = None


def _get_client() -> MtcRpcClient:
    global _client
    if _client is None:
        _client = MtcRpcClient()
    return _client


# ── errors ────────────────────────────────────────────────────────────────────

def _err(message: str, **extra: Any) -> Dict[str, Any]:
    out: Dict[str, Any] = {"error": message}
    out.update(extra)
    return out


def _call(method: str, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Call an MTC method and normalize the result/error."""
    try:
        result = _get_client().call(method, params)
        return {"result": result}
    except MtcAuthError as e:
        return _err(str(e), hint="Set MTC_RPC_TOKEN (MTC → Preferences → RPC → copy the token).")
    except MtcConnectionError as e:
        return _err(str(e), hint="Enable JSON-RPC in MTC (Preferences → RPC) and make sure MTC is running.")
    except MtcRpcError as e:
        return _err(str(e))


# ── connection / diagnostics ──────────────────────────────────────────────────

def check_connection() -> Dict[str, Any]:
    """Verify MTC's JSON-RPC server is reachable and authenticated."""
    try:
        caps = _get_client().call("mtc.getCapabilities")
        return {"connected": True, "capabilities": caps}
    except MtcRpcError as e:
        return _err(str(e), hint="Enable JSON-RPC in MTC (Preferences → RPC) and check MTC_RPC_TOKEN.")


def get_capabilities() -> Dict[str, Any]:
    return _call("mtc.getCapabilities")


# ── context / observation ─────────────────────────────────────────────────────

def get_context(recent_event_count: int = 80) -> Dict[str, Any]:
    """Full game context snapshot (trader, sector, credits, holds, bot, players,
    running scripts, recent events, copilot recommendation)."""
    return _call("mtc.getContext", {"recentEventCount": recent_event_count})


def get_copilot_recommendation(recent_event_count: int = 80) -> Dict[str, Any]:
    """The deterministic copilot's next-action recommendation (no action taken)."""
    return _call("mtc.getCopilotRecommendation", {"recentEventCount": recent_event_count})


def get_recent_events(limit: int = 120, include_ansi: bool = False) -> Dict[str, Any]:
    """Recent observed game events (server lines, prompts, inputs, status)."""
    return _call("mtc.getRecentEvents", {"limit": limit, "includeAnsi": include_ansi})


def query_sector(sector: int) -> Dict[str, Any]:
    """Known database details for a sector (warps, port, planets, mines, ships)."""
    return _call("mtc.querySector", {"sector": sector})


def list_scripts() -> Dict[str, Any]:
    """List running scripts."""
    return _call("mtc.listScripts")


# ── actions (approval-gated by MTC) ───────────────────────────────────────────

def propose_command(command: str) -> Dict[str, Any]:
    """Draft a command for review WITHOUT sending it."""
    if not command:
        return _err("propose_command requires 'command'.")
    return _call("mtc.proposeCommand", {"command": command})


def send_command(command: str, append_enter: bool = True) -> Dict[str, Any]:
    """Send raw terminal input to the game stream."""
    if not command:
        return _err("send_command requires 'command'.")
    return _call("mtc.sendCommand", {"command": command, "appendEnter": append_enter})


def run_mombot_command(command: str) -> Dict[str, Any]:
    """Run a native MTC Mombot command (e.g. 't 1234' twarp, 'm 1234' mow)."""
    if not command:
        return _err("run_mombot_command requires 'command'.")
    return _call("mtc.runMombotCommand", {"command": command})


def run_script(script: str) -> Dict[str, Any]:
    """Load/run a script by name or path."""
    if not script:
        return _err("run_script requires 'script'.")
    return _call("mtc.runScript", {"script": script})


def stop_script(id: Optional[int] = None, name: Optional[str] = None) -> Dict[str, Any]:
    """Stop a running script by id or name."""
    if id is None and not name:
        return _err("stop_script requires 'id' or 'name'.")
    params: Dict[str, Any] = {}
    if id is not None:
        params["id"] = id
    if name:
        params["name"] = name
    return _call("mtc.stopScript", params)


# ── dispatch table ────────────────────────────────────────────────────────────

ACTIONS: Dict[str, Callable[..., Any]] = {
    # connection / diagnostics
    "check_connection": check_connection,
    "get_capabilities": get_capabilities,
    # context / observation
    "get_context": get_context,
    "get_copilot_recommendation": get_copilot_recommendation,
    "get_recent_events": get_recent_events,
    "query_sector": query_sector,
    "list_scripts": list_scripts,
    # actions
    "propose_command": propose_command,
    "send_command": send_command,
    "run_mombot_command": run_mombot_command,
    "run_script": run_script,
    "stop_script": stop_script,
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
