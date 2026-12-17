# Debug Bridge

The debug bridge is a **legacy** mechanism for inspecting running tool processes.

## Status: Deprecated

This approach has been **superseded by JSON-RPC 2.0**.
All new tools should implement JSON-RPC method discovery (`rpc.discover`) and
expose their functionality through standard JSON-RPC methods instead of raw
TCP code injection.

## What Replaced It

- **JSON-RPC Manager** (`jsonRpcManager.js`) — Generic client for connecting to
  any JSON-RPC 2.0 endpoint
- **Native Embedding** (`nativeEmbedding.js`) — Window control via JSON-RPC
  methods (`window.embed`, `window.set_position`, etc.)
- **Reference Server** (`reference-server.js`) — Drop-in JSON-RPC server for
  tools that don't have one

## Migration Path

If you have a tool using the debug bridge:

1. Add a JSON-RPC server (see `reference-server.js`)
2. Register your tool's functions as JSON-RPC methods
3. Remove the debug bridge TCP listener
4. Update your tool manifest to declare the JSON-RPC endpoint URL

## Why JSON-RPC Is Better

| Aspect | Debug Bridge | JSON-RPC 2.0 |
|--------|-------------|--------------|
| Protocol | Raw TCP + JSON | Standard HTTP/WebSocket |
| Discovery | None | `rpc.discover` |
| Auth | None | Bearer tokens, custom headers |
| Error handling | Ad-hoc | Structured error codes |
| Tool switching | Manual | Automatic via endpoint registry |
| Window control | Code injection | `window.*` methods |

## Files in This Directory

- `README.md` — This file
- `debug_bridge.py` — Python debug bridge (legacy)
- `debug_bridge.js` — Node.js debug bridge (legacy)
- `debug_bridge.cs` — C# debug bridge (legacy)
- `debug_bridge.cpp` — C++ debug bridge (legacy)

These files are preserved for reference but are **not actively maintained**.
