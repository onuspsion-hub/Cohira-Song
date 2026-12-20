#!/usr/bin/env python3
"""Quick test for the AI Web Browser JSON-RPC server."""

import sys
import json
import urllib.request

RPC_URL = "http://127.0.0.1:9001"


def rpc_call(method: str, params: dict = None):
    """Make a JSON-RPC call."""
    req = {
        "jsonrpc": "2.0",
        "method": method,
        "params": params or {},
        "id": 1,
    }
    body = json.dumps(req).encode("utf-8")
    http_req = urllib.request.Request(
        RPC_URL,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(http_req, timeout=30) as resp:
        return json.loads(resp.read().decode("utf-8"))


def main():
    print("🧪 Testing AI Web Browser JSON-RPC server...")
    print(f"   Endpoint: {RPC_URL}")
    print()

    # Test 1: check_browser_ready
    print("1. browser.check_browser_ready")
    result = rpc_call("browser.check_browser_ready")
    print(f"   Result: {json.dumps(result, indent=2)}")
    print()

    # Test 2: get_app_info
    print("2. browser.get_app_info")
    result = rpc_call("browser.get_app_info")
    print(f"   Result: {json.dumps(result, indent=2)}")
    print()

    # Test 3: get_status
    print("3. browser.get_status")
    result = rpc_call("browser.get_status")
    print(f"   Result: {json.dumps(result, indent=2)}")
    print()

    # Test 4: help
    print("4. browser.help")
    result = rpc_call("browser.help")
    print(f"   Result: {result.get('result', 'N/A')[:500]}...")
    print()

    # Test 5: simple_browse (only if browser ready)
    ready = rpc_call("browser.check_browser_ready")
    if ready.get("result", {}).get("ready", False):
        print("5. browser.simple_browse")
        result = rpc_call("browser.simple_browse", {"url": "https://httpbin.org/user-agent"})
        print(f"   Result: {result.get('result', 'N/A')[:500]}...")
    else:
        print("5. Skipping simple_browse — browser not ready")
        print("   Run: playwright install chromium")
    print()

    print("✅ Tests complete")


if __name__ == "__main__":
    main()
