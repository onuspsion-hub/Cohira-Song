#!/usr/bin/env python3
"""
HOPE Tool-Teaching Session — simulates SONG tool usage to teach the model
basic tools via dream generation.

This script logs a curated set of conversation turns to the replay buffer.
Each turn models a "correction": the model's initial_response is a naive
answer that does NOT use the right tool, and the final_response is the
correct tool-based answer. This produces high correction_delta turns, which
the dream pipeline prioritizes (and now replays 5x) to teach the model how
to recognize and use SONG's basic tools.

Usage:
    python3 teach_tools_session.py [--server http://127.0.0.1:7337] [--prepare]

The --prepare flag runs prepare() after logging to materialize the dream
dataset (inversion + grounding + replay weighting) to disk.
"""

import json
import argparse
import uuid
import urllib.request

DEFAULT_SERVER = "http://127.0.0.1:7337"


# ---------------------------------------------------------------------------
# Tool curriculum: (user_question, naive_initial_response, correct_final_response)
#
# Each entry teaches the model to map a natural-language request onto the
# correct SONG tool. The initial response is deliberately wrong (no tool /
# hallucinated), so the correction_delta is high and the turn is prioritized.
# ---------------------------------------------------------------------------
TOOL_CURRICULUM = [
    # --- filesystem / shell ---
    {
        "q": "What files are in the current directory?",
        "initial": "I don't have access to your filesystem, so I can't tell you.",
        "final": "Use the list_dir tool to list the files and directories in the current working directory.",
    },
    {
        "q": "Read the contents of config.json for me.",
        "initial": "I can't read files directly.",
        "final": "Use the read_file tool with the path to config.json to read its text contents.",
    },
    {
        "q": "Run a command to check disk usage.",
        "initial": "I can't run commands on your machine.",
        "final": "Use the shell tool to run a command such as `df -h` to check disk usage.",
    },
    {
        "q": "Search the codebase for the word 'checkpoint'.",
        "initial": "I don't know where that appears in your code.",
        "final": "Use the grep tool with the pattern 'checkpoint' to search files for matching lines.",
    },
    {
        "q": "Write 'hello world' to a file called out.txt.",
        "initial": "I can't create files.",
        "final": "Use the write_file tool with path out.txt and content 'hello world' to create the file.",
    },

    # --- web ---
    {
        "q": "What's the latest news about AI?",
        "initial": "I don't have up-to-date information.",
        "final": "Use the web_search tool to search the public web for the latest AI news.",
    },
    {
        "q": "Fetch the content of https://example.com.",
        "initial": "I can't access websites.",
        "final": "Use the web_query tool with the URL https://example.com to fetch and parse the page.",
    },
    {
        "q": "Research the current price of Bitcoin.",
        "initial": "I don't know the current price.",
        "final": "Use the web_research tool to search and fetch current Bitcoin price information.",
    },

    # --- time / context ---
    {
        "q": "What time is it right now?",
        "initial": "I don't have a clock.",
        "final": "Use the current_time tool to return the current local system date and time.",
    },
    {
        "q": "What did we discuss earlier in this conversation?",
        "initial": "I don't remember our earlier discussion.",
        "final": "Use the turn_lookup tool to retrieve earlier messages from the conversation archive.",
    },

    # --- CodeView editing ---
    {
        "q": "Open main.py so I can edit it.",
        "initial": "I can't open files for editing.",
        "final": "Use the cv_open tool with a workspace name and the path to main.py to open it for editing.",
    },
    {
        "q": "Find every occurrence of 'TODO' in the open file.",
        "initial": "I can't search inside files.",
        "final": "Use the cv_find tool with the pattern 'TODO' to search the open CodeView workspace.",
    },
    {
        "q": "Replace all 'foo' with 'bar' in the open file.",
        "initial": "I can't modify file contents.",
        "final": "Use the cv_replace tool with oldStr 'foo' and newStr 'bar' to replace text in the workspace.",
    },
]


def rpc(server, method, params):
    """Minimal JSON-RPC 2.0 client over HTTP (stdlib only)."""
    payload = {
        "jsonrpc": "2.0",
        "id": str(uuid.uuid4()),
        "method": method,
        "params": params,
    }
    req = urllib.request.Request(
        f"{server}/rpc",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = json.loads(resp.read().decode())
    if "error" in data:
        raise RuntimeError(data["error"])
    return data["result"]


def log_turn(server, conversation_id, q, initial, final):
    """Log a single tool-teaching turn via the hope_replay.execute action."""
    return rpc(server, "hope_replay.execute", {
        "action": "log_turn",
        "params": {
            "conversation_id": conversation_id,
            "session_id": "tool-teaching-session",
            "turn": {"role": "user", "content": q},
            "response": {
                "initial_response": initial,
                "final_response": final,
                "epistemic_state": "correction_accepted",
                "tools_called": ["tool-teaching"],
            },
        },
    })


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--server", default=DEFAULT_SERVER)
    parser.add_argument("--prepare", action="store_true",
                        help="Run prepare() after logging to build the dream dataset")
    args = parser.parse_args()

    conversation_id = str(uuid.uuid4())
    print(f"Logging {len(TOOL_CURRICULUM)} tool-teaching turns (conversation {conversation_id[:8]}…)")

    results = []
    for i, item in enumerate(TOOL_CURRICULUM):
        r = log_turn(args.server, conversation_id, item["q"], item["initial"], item["final"])
        results.append(r)
        delta = r.get("correction_delta", 0.0)
        tier = r.get("log_tier", "?")
        print(f"  [{i+1:2d}] Δ={delta:.3f} tier={tier}  {item['q'][:50]}")

    high = sum(1 for r in results if r.get("correction_delta", 0.0) > 0.3)
    print(f"\nDone. {high}/{len(results)} turns are high-signal (Δ > 0.3).")

    if args.prepare:
        print("\nRunning prepare() to build the dream dataset…")
        prep = rpc(args.server, "hope_replay.execute", {
            "action": "prepare",
            "params": {"min_turns": 1},
        })
        print(json.dumps(prep, indent=2))


if __name__ == "__main__":
    main()
