# Reference JSON-RPC 2.0 Tool Server

A minimal, self-contained example of a JSON-RPC 2.0 server that Song can connect to.

## Features

- **HTTP endpoint** for JSON-RPC request/response
- **WebSocket endpoint** for push events/subscriptions
- **Bearer token authentication**
- **`rpc.discover`** for method advertisement
- **`window.*` methods** for native embedding
- **`execute_code`** as an optional capability

## Quick Start

```bash
cd packages/song/tool-server-reference
npm install ws
node server.js --port 9001 --token my-secret-token
```

## Configuration

| Flag | Environment Variable | Default | Description |
|------|---------------------|---------|-------------|
| `--port` | `TOOL_PORT` | `9001` | HTTP/WebSocket port |
| `--token` | `TOOL_TOKEN` | *(none)* | Bearer token for auth |

## Endpoints

- **JSON-RPC HTTP**: `POST http://localhost:PORT/`
- **WebSocket**: `ws://localhost:PORT/ws`

## Authentication

All requests must include the Bearer token in the `Authorization` header:

```
Authorization: Bearer my-secret-token
```

For WebSocket, pass the token as a query parameter:

```
ws://localhost:9001/ws?token=my-secret-token
```

## Methods

### Core

- `rpc.discover` — Discover all available methods

### Optional Capabilities

- `execute_code` — Execute arbitrary code (sandbox in production!)

### Window Control (for Native Embedding)

- `window.set_position` — Set window position and size
- `window.set_decorations` — Show/hide window decorations
- `window.set_always_on_top` — Set always-on-top flag
- `window.embed` — Embed window into Song panel
- `window.release` — Release window from Song panel

### Events

- `events.subscribe` — Subscribe to push events
- `events.unsubscribe` — Unsubscribe from push events

### Utility

- `ping` — Health check
- `echo` — Echo back a message
- `get_status` — Server status and metrics

## Example Request

```bash
curl -X POST http://localhost:9001/ \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer my-secret-token" \
  -d '{
    "jsonrpc": "2.0",
    "method": "ping",
    "params": {},
    "id": 1
  }'
```

## Integration with Song

1. Open Song's tool configuration
2. Add a new JSON-RPC endpoint:
   - **Name**: My Tool
   - **URL**: `http://localhost:9001`
   - **Token**: `my-secret-token`
3. Song will call `rpc.discover` and advertise the available methods as tools

## Security Notes

- `execute_code` uses `eval()` in this reference. **Never use this in production.**
- Use `vm2`, `isolated-vm`, or a separate process for code execution.
- Always use HTTPS/WSS in production.
- Rotate tokens regularly.
