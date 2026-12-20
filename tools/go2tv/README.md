# Go2TV Cast — SONG Tool

Cast internet media (URLs) and local files to Smart TVs and Chromecast devices
on the local network, controlled by the SONG model through a unified
`go2tv.execute` entry point.

## What it does

- **Device discovery** — finds Smart TVs (DLNA/UPnP) and Chromecast devices.
- **URL casting** — plays an http/https media URL on a device.
- **File casting** — plays a local media file on a device.
- **Playback control** — stop playback and query status.

## Requirements

- The `go2tv` binary (https://github.com/alexballas/go2tv). Install it and
  ensure it's on `PATH`, or set the `GO2TV_PATH` environment variable.
- Optional: `ffmpeg` for transcoding incompatible formats.

## Architecture

```
app.py                    — launcher; starts the JSON-RPC server
go2tv_methods.py          — action wrappers + unified execute() dispatcher
go2tv_http_server.py      — HTTP JSON-RPC 2.0 server
bridge_context.json       — SONG manifest (systemPrompt, methods, capabilities)
tooldocs/                 — auto-loaded reference docs
```

## How it works

1. SONG launches `app.py --port <port>`.
2. `app.py` starts the HTTP JSON-RPC server and registers `go2tv.execute`
   and `go2tv.list_actions`.
3. The model calls `go2tv.execute(action="list_devices")` to discover devices,
   then `go2tv.execute(action="play_url", params={...})` to cast.
4. Playback runs as a tracked subprocess so it can be stopped on demand.

## Manual test

```bash
# Start the server
python3 app.py --port 7336

# In another terminal, ping it
curl -s -X POST http://127.0.0.1:7336 \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"rpc.ping"}'

# List devices
curl -s -X POST http://127.0.0.1:7336 \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"go2tv.execute","params":{"action":"list_devices"}}'
```
