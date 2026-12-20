"""
unreal_mcp.py — minimal MCP (Model Context Protocol) client for the Unreal
Editor's native ModelContextProtocol server.

Unreal Engine ships a native MCP server (Engine/Plugins/Experimental/
ModelContextProtocol) that exposes hundreds of typed tools across 50+ toolsets
(actors, blueprints, materials, Niagara, Sequencer, Control Rigs, GAS,
automation tests, Live Coding, and more). This module is a thin, stdlib-only
client that talks to it over HTTP.

Protocol notes (reverse-engineered from the live server):
  * The server speaks JSON-RPC 2.0 over HTTP POST to /mcp (default port 8000).
  * `initialize` returns an `Mcp-Session-Id` response header that MUST be
    echoed back on every subsequent request.
  * Tool search is on by default, so `tools/list` returns only three meta-tools:
    `list_toolsets`, `describe_toolset`, `call_tool`. Real tools are dispatched
    server-side through `call_tool` and never registered as native MCP tools.

Environment variables:
  UE_MCP_URL — base URL of the MCP server (default http://127.0.0.1:8000/mcp)
"""

import json
import os
import urllib.request
import urllib.error

MCP_URL = os.environ.get("UE_MCP_URL", "http://127.0.0.1:8000/mcp")

_PROTOCOL_VERSION = "2024-11-05"


class McpError(Exception):
    """Raised when the MCP server is unreachable or returns an error."""

    def __init__(self, message, hint=None):
        super().__init__(message)
        self.hint = hint


class UnrealMcpClient:
    """A synchronous MCP client with session management.

    Usage:
        client = UnrealMcpClient()
        client.initialize()
        toolsets = client.list_toolsets()
        schema = client.describe_toolset("EditorToolset.SceneTools")
        result = client.call_tool("EditorToolset.SceneTools", "get_actors", {})
    """

    def __init__(self, url=None):
        self.url = url or MCP_URL
        self.session_id = None
        self._next_id = 1

    # -- low-level transport ----------------------------------------------

    def _request(self, method, params=None, expect_session=True):
        """Send a JSON-RPC request and return the decoded result dict."""
        rid = self._next_id
        self._next_id += 1

        payload = {"jsonrpc": "2.0", "id": rid, "method": method, "params": params or {}}
        body = json.dumps(payload).encode("utf-8")

        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
        }
        if expect_session and self.session_id:
            headers["Mcp-Session-Id"] = self.session_id

        req = urllib.request.Request(self.url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                # Capture the session id from the initialize response.
                sid = resp.headers.get("Mcp-Session-Id")
                if sid:
                    self.session_id = sid
                raw = resp.read().decode("utf-8")
        except urllib.error.URLError as e:
            raise McpError(
                f"MCP server unreachable at {self.url}: {e}",
                hint=(
                    "Make sure the editor is running with the ModelContextProtocol "
                    "and AllToolsets plugins enabled, and the MCP server started "
                    "(bAutoStartServer=True, or run ModelContextProtocol.StartServer)."
                ),
            )

        try:
            data = json.loads(raw)
        except json.JSONDecodeError:
            raise McpError(f"MCP server returned non-JSON: {raw[:200]}")

        if "error" in data:
            err = data["error"]
            raise McpError(f"MCP error {err.get('code')}: {err.get('message')}")

        return data.get("result")

    # -- MCP lifecycle -----------------------------------------------------

    def initialize(self):
        """Perform the MCP handshake and capture the session id."""
        result = self._request(
            "initialize",
            {
                "protocolVersion": _PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "song-unreal", "version": "1.0.0"},
            },
            expect_session=False,
        )
        return result

    def _ensure_session(self):
        if not self.session_id:
            self.initialize()

    # -- tool discovery ----------------------------------------------------

    def list_toolsets(self):
        """Return the list of available toolsets (name + description)."""
        self._ensure_session()
        result = self._request("tools/call", {"name": "list_toolsets", "arguments": {}})
        return _extract_text(result)

    def describe_toolset(self, toolset_name):
        """Return the full schema (tools, descriptions, input schemas) for a toolset."""
        self._ensure_session()
        result = self._request(
            "tools/call",
            {"name": "describe_toolset", "arguments": {"toolset_name": toolset_name}},
        )
        return _extract_text(result)

    def call_tool(self, tool_name, arguments=None, toolset_name=None):
        """Call a tool. `toolset_name` is required for toolset tools, omitted
        for top-level MCP tools."""
        self._ensure_session()
        call_args = {"tool_name": tool_name, "arguments": arguments or {}}
        if toolset_name:
            call_args["toolset_name"] = toolset_name
        result = self._request("tools/call", {"name": "call_tool", "arguments": call_args})
        return _extract_text(result)


def _extract_text(result):
    """MCP tool results come back as {content: [{type: 'text', text: ...}]}.
    Return the concatenated text, or the raw result if the shape differs."""
    if isinstance(result, dict) and "content" in result:
        parts = []
        for item in result["content"]:
            if isinstance(item, dict) and item.get("type") == "text":
                parts.append(item.get("text", ""))
        if parts:
            return "\n".join(parts)
    return result


# Module-level singleton, lazily connected.
_client = UnrealMcpClient()


def get_client():
    return _client
