#!/usr/bin/env python3
"""
test_spyder.py — Smoke test for the SONG Spyder JSON-RPC bridge.

Runs WITHOUT a live Spyder instance. It verifies the pure-Python pieces that
don't require the Qt main loop:

  1. The plugin package imports and exposes SongBridge (SpyderPluginV2).
  2. The action table has the expected 35 actions (incl. the window.* embed actions).
  3. The JSON-RPC dispatch logic (thread-safe metadata + spyder.execute).
  4. The install hook's Spyder-Python detection resolves a candidate.

Usage:
    python test_spyder.py

Exit code 0 = all checks passed, non-zero = failure.
"""

import os
import sys
from pathlib import Path

_here = Path(__file__).resolve().parent
if str(_here) not in sys.path:
    sys.path.insert(0, str(_here))

FAILURES = []


def check(name, cond):
    status = "PASS" if cond else "FAIL"
    print(f"[{status}] {name}")
    if not cond:
        FAILURES.append(name)


def main():
    # 1. Plugin imports + class shape
    from spyder_song_bridge import SongBridge
    check("SongBridge imports", SongBridge is not None)
    check("SongBridge.NAME == 'song_bridge'", SongBridge.NAME == "song_bridge")
    check("SongBridge has on_initialize", hasattr(SongBridge, "on_initialize"))
    check("SongBridge has on_close", hasattr(SongBridge, "on_close"))

    # 2. Action table
    from spyder_song_bridge import methods
    actions = methods.list_actions()
    check("35 actions present", len(actions) == 35)
    for expected in ("open_file", "execute", "get_variable", "debug_file", "profile_file", "get_current_dir"):
        check(f"action '{expected}' present", expected in actions)
    for expected in ("window_embed", "window_set_position", "window_get_geometry",
                     "window_set_decorations", "window_set_always_on_top", "window_release"):
        check(f"window action '{expected}' present", expected in actions)

    # 3. JSON-RPC dispatch (no Qt main loop needed for thread-safe + list_actions)
    from spyder_song_bridge.http_server import SpyderHTTPJSONRPCServer

    class FakeBridge:
        def run(self, fn, args, kwargs):
            return fn(*args, **kwargs)

    class FakePlugin:
        def get_plugin(self, name, error=False):
            return None

    srv = SpyderHTTPJSONRPCServer("127.0.0.1", 0, FakeBridge(), FakePlugin())
    table = methods.build_method_table(FakePlugin())
    for n in ("rpc.ping", "rpc.discover", "rpc.list_methods"):
        srv.register_thread_safe(n, table.pop(n))
    srv.register_many(table)

    ping = srv._dispatch({"jsonrpc": "2.0", "id": 1, "method": "rpc.ping"})
    check("rpc.ping returns pong", ping.get("result", {}).get("pong") is True)

    la = srv._dispatch({"jsonrpc": "2.0", "id": 2, "method": "spyder.list_actions"})
    check("spyder.list_actions returns list", isinstance(la.get("result"), list))

    unknown = srv._dispatch({"jsonrpc": "2.0", "id": 3, "method": "spyder.execute", "params": {"action": "nope"}})
    check("unknown action returns structured error", "error" in unknown.get("result", {}))

    noeditor = srv._dispatch({"jsonrpc": "2.0", "id": 4, "method": "spyder.execute", "params": {"action": "get_filenames"}})
    check("get_filenames without editor returns error", "error" in noeditor.get("result", {}))

    # 4. Install hook detection
    import importlib.util
    spec = importlib.util.spec_from_file_location("install_plugin", str(_here / "install_plugin.py"))
    install_plugin = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(install_plugin)
    cand = install_plugin.find_spyder_python()
    check("install hook finds a Spyder Python candidate", cand is not None)

    print()
    if FAILURES:
        print(f"{len(FAILURES)} check(s) FAILED: {FAILURES}")
        sys.exit(1)
    print("All checks passed.")


if __name__ == "__main__":
    main()
