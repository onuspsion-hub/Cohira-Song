#!/usr/bin/env python3
"""
test_mocapanything.py — Smoke test for the SONG MoCapAnything bridge.

Runs WITHOUT a live MoCapAnything install. Verifies the pure-Python pieces:

  1. The action table has the expected actions.
  2. check_install() returns a structured dict (not a crash).
  3. list_rigs() returns a structured dict.
  4. The JSON-RPC dispatch logic (ping, list_actions, unknown action).

Usage:
    python test_mocapanything.py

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
    from mocap_methods import list_actions, execute

    actions = list_actions()
    check("7 actions present", len(actions) == 7)
    for expected in ("check_install", "list_rigs", "preprocess_rig", "extract", "get_job_status", "list_jobs", "cancel_job"):
        check(f"action '{expected}' present", expected in actions)

    # check_install returns a structured dict (no crash even without install)
    result = execute("check_install")
    check("check_install returns dict", isinstance(result, dict))
    check("check_install has 'ready' key", "ready" in result)

    # list_rigs returns a structured dict
    rigs = execute("list_rigs")
    check("list_rigs returns dict", isinstance(rigs, dict))
    check("list_rigs has 'rigs' key", "rigs" in rigs)

    # unknown action returns structured error
    unknown = execute("nope")
    check("unknown action returns error", isinstance(unknown, dict) and "error" in unknown)

    # JSON-RPC dispatch
    from app import _handle_jsonrpc
    ping = _handle_jsonrpc(b'{"jsonrpc":"2.0","id":1,"method":"rpc.ping"}')
    import json
    ping_resp = json.loads(ping)
    check("rpc.ping returns pong", ping_resp.get("result", {}).get("pong") is True)

    la = _handle_jsonrpc(b'{"jsonrpc":"2.0","id":2,"method":"mocap.list_actions"}')
    la_resp = json.loads(la)
    check("mocap.list_actions returns list", isinstance(la_resp.get("result"), list))

    print()
    if FAILURES:
        print(f"{len(FAILURES)} check(s) FAILED: {FAILURES}")
        sys.exit(1)
    print("All checks passed.")


if __name__ == "__main__":
    main()
