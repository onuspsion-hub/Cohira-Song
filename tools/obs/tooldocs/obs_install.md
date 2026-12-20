# OBS Studio — Install & Setup

The OBS tool drives OBS over **obs-websocket**, a WebSocket server bundled with
OBS Studio 28+. The only Python dependency is `websockets` (installed from
`requirements.txt`).

---

## Requirements

- **OBS Studio 28+** (https://obsproject.com/download).
- **Python 3.9+** (Song's shared venv provides this).

---

## Enable obs-websocket (one-time)

1. Open OBS Studio.
2. Go to **Tools → WebSocket Server Settings**.
3. Check **Enable WebSocket server**.
4. Set a **Server Password** (required — obs-websocket refuses unauthenticated
   connections).
5. Note the **Server Port** (default **4455**).
6. Click **Apply** / **OK**.

---

## Configure the bridge

The bridge reads these environment variables:

| Variable | Default | Purpose |
|----------|---------|---------|
| `OBS_WS_HOST` | `127.0.0.1` | obs-websocket host |
| `OBS_WS_PORT` | `4455` | obs-websocket port |
| `OBS_WS_PASSWORD` | *(none)* | obs-websocket password (required) |

Set `OBS_WS_PASSWORD` to the password you chose in OBS. In Song, you can set
these in the tool's environment or launch configuration.

---

## Verify it works

In Song, call:

```
obs.execute(action="get_version")
```

If it returns the OBS version, the connection is working.

---

## Security note

obs-websocket is authenticated by the password, but it grants full control of
OBS — including starting streams/recordings and changing output settings. Keep
the password secret, and only run commands the user explicitly asked for.

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| "Not connected" / "connection refused" | obs-websocket not enabled, or OBS not running | Enable it + restart OBS |
| "auth failed" | Wrong password | Check `OBS_WS_PASSWORD` |
| "request failed" | Wrong request type/params | Check the protocol docs |
| Source not found | Source not in current scene | `list_sources()` |
| Port conflict | Non-default port | Set `OBS_WS_PORT` |
