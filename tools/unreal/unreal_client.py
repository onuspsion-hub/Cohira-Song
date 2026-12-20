"""
unreal_client.py — thin wrapper around Unreal Engine's own `remote_execution.py`.

Unreal's Python Editor Script Plugin ships a `remote_execution.py` helper that
implements the Remote Execution protocol (TCP, default port 6776): it discovers
running editor "nodes" via multicast, opens a command connection, and runs
Python code inside the editor. We vendor that file (stdlib-only) and wrap it
here so the rest of the tool talks to a clean, synchronous API.

The vendored module is imported lazily so the tool still starts (and can report
a clear error) if the file is missing.
"""

import os
import sys
from pathlib import Path

# The vendored remote_execution.py lives next to this file.
_VENDORED = Path(__file__).resolve().parent / "remote_execution.py"

# Remote Execution settings (mirror Unreal's Project Settings → Plugins → Python).
MULTICAST_GROUP_ENDPOINT = os.environ.get("UE_MULTICAST_GROUP", "239.0.0.1:6766")
MULTICAST_BIND_ADDRESS = os.environ.get("UE_MULTICAST_BIND", "0.0.0.0")
MULTICAST_INTERFACE = os.environ.get("UE_MULTICAST_INTERFACE", "127.0.0.1")
COMMAND_ENDPOINT = os.environ.get("UE_COMMAND_ENDPOINT", "127.0.0.1:6776")


def _parse_endpoint(value, default_port):
    """Parse 'ip[:port]' into an (ip, port) tuple, defaulting the port."""
    value = value.strip()
    if ":" in value:
        host, _, port = value.rpartition(":")
        return host, int(port)
    return value, default_port
# Optional: skip multicast discovery and connect straight to a known node id.
UE_NODE_ID = os.environ.get("UE_NODE_ID", "")


class UnrealClientError(Exception):
    """Raised when the editor is unreachable or a command fails."""

    def __init__(self, message, hint=None):
        super().__init__(message)
        self.hint = hint


class UnrealClient:
    """Synchronous client for Unreal's Remote Execution protocol.

    Usage:
        client = UnrealClient()
        client.connect()                 # discover a node + open command connection
        result = client.run_command("print('hello')")
        client.close()
    """

    def __init__(self):
        self._remote_execution = None
        self._remote_exec = None
        self._connection = None

    # -- module loading ---------------------------------------------------

    def _load_module(self):
        if self._remote_execution is not None:
            return self._remote_execution
        if not _VENDORED.exists():
            raise UnrealClientError(
                "remote_execution.py is not vendored. Copy it from the engine at "
                "Engine/Plugins/Experimental/PythonScriptPlugin/Content/Python/"
                "remote_execution.py into this tool's directory."
            )
        # Import the vendored file by path.
        import importlib.util
        spec = importlib.util.spec_from_file_location("remote_execution", str(_VENDORED))
        mod = importlib.util.module_from_spec(spec)
        sys.modules["remote_execution"] = mod
        spec.loader.exec_module(mod)
        self._remote_execution = mod
        return mod

    # -- connection lifecycle --------------------------------------------

    def connect(self):
        """Discover a running editor node and open a command connection to it.

        Returns a small dict describing the node, or raises UnrealClientError
        with a hint if no editor is reachable.
        """
        mod = self._load_module()
        try:
            config = mod.RemoteExecutionConfig()
            config.multicast_bind_address = MULTICAST_BIND_ADDRESS
            config.multicast_interface = MULTICAST_INTERFACE
            config.multicast_group_endpoint = _parse_endpoint(MULTICAST_GROUP_ENDPOINT, 6766)
            config.command_endpoint = _parse_endpoint(COMMAND_ENDPOINT, 6776)
            self._remote_exec = mod.RemoteExecution(config)
            self._remote_exec.start()
            # Discover nodes (multicast). The broadcast connection sends pings
            # asynchronously (first ping ~1s after start), so poll for a few
            # seconds for the editor to respond with a "pong".
            import time as _time
            remote_nodes = []
            for _ in range(30):
                remote_nodes = self._remote_exec.remote_nodes
                if remote_nodes:
                    break
                _time.sleep(0.2)
            if not remote_nodes:
                raise UnrealClientError(
                    "No Unreal Editor nodes found via multicast.",
                    hint=(
                        "Make sure the editor is running with the Python Editor Script "
                        "Plugin enabled and 'Enable Remote Execution?' checked "
                        "(Project Settings → Plugins → Python). On Linux, also run: "
                        "sudo ip route add 239.0.0.1 dev lo"
                    ),
                )
            # Pick the target node: honor UE_NODE_ID if it matches, else first.
            node_id = None
            if UE_NODE_ID:
                for node in remote_nodes:
                    if node.get("node_id") == UE_NODE_ID:
                        node_id = UE_NODE_ID
                        break
            if node_id is None:
                node_id = remote_nodes[0].get("node_id")
            # open_command_connection returns None; it sets internal state.
            self._remote_exec.open_command_connection(node_id)
            self._connection = node_id
            return {"node_id": node_id, "nodes": [n.get("node_id") for n in remote_nodes]}
        except UnrealClientError:
            raise
        except Exception as e:
            raise UnrealClientError(str(e))

    def is_connected(self):
        return self._connection is not None

    def close(self):
        if self._remote_exec is not None:
            try:
                self._remote_exec.stop()
            except Exception:
                pass
        self._connection = None
        self._remote_exec = None

    # -- command execution ------------------------------------------------

    def run_command(self, command, unattended=True, exec_mode="ExecuteFile"):
        """Run a Python command (string) inside the editor and return its result.

        `command` is Python source. `exec_mode` is one of the remote_execution
        ExecTypes: "ExecuteFile", "ExecuteStatement", or "EvaluateStatement".
        Returns a dict with the command result (stdout capture) and success flag.
        """
        if not self.is_connected():
            self.connect()
        try:
            # The vendored run_command returns the command_result data dict,
            # which already carries 'success' (bool) and 'result' (output).
            return self._remote_exec.run_command(
                command, unattended=unattended, exec_mode=exec_mode
            )
        except Exception as e:
            raise UnrealClientError(str(e))

    def run_file(self, path, unattended=True):
        """Run a Python file inside the editor. `path` is a local .py file whose
        contents are read and sent as a command."""
        p = Path(path)
        if not p.exists():
            raise UnrealClientError(f"File not found: {path}")
        return self.run_command(p.read_text(), unattended=unattended)


# A module-level singleton, lazily connected. The methods layer uses this.
_client = UnrealClient()


def get_client():
    return _client
