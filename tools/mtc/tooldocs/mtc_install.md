# MTC Bridge — Install & Setup

This tool drives **MTC** (twxproxy 3.0 beta5+, the TradeWars 2002 helper) through
its native JSON-RPC 2.0 server. No protocol translation is needed — MTC already
speaks JSON-RPC over HTTP + WebSocket.

## 1. Enable JSON-RPC in MTC

1. Open MTC.
2. Go to **Preferences → RPC** (the JSON-RPC section).
3. Tick **Enable JSON-RPC 2.0 server for this game**.
4. Note the **port** (default `7623`) and the **auth token**.
5. Choose an **approval level**:
   - `read-only` — no actions allowed.
   - `approve-actions` (default) — actions require your approval.
   - `full-automation` — actions run without approval.

> The JSON-RPC server only starts when a game is loaded and the option is
> enabled. If the bridge reports "unreachable", check that a game is open and
> the server is enabled.

## 2. Set the token

The bridge reads the token from **SONG's JSON-RPC endpoint config** — paste the
MTC token into the endpoint's **Token** field. SONG sends it to the bridge as an
`Authorization: Bearer <token>` header, and the bridge uses it to authenticate
with MTC.

Alternatively, you can set it via environment variables (the bridge falls back
to these if no header is present):

```bash
export MTC_RPC_TOKEN="<paste the token from MTC → Preferences → RPC>"
export MTC_RPC_URL="http://127.0.0.1:7623/"   # optional, this is the default
```

Launch the tool from SONG after setting the token.

## 3. Verify

1. `mtc.execute(action="check_connection")` → `{"connected": true, ...}`.
2. `mtc.execute(action="get_context")` → the current game snapshot.
3. `mtc.execute(action="query_sector", params={"sector": 1})` → sector 1 details.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| "MTC_RPC_TOKEN is not set" | Set the token (step 2). |
| "MTC unreachable" | Enable JSON-RPC in MTC and make sure a game is loaded. |
| "MTC rejected the token (401)" | The token is wrong — re-copy it from MTC → Preferences → RPC. |
| Action returns an approval error | Raise the approval level in MTC → Preferences → RPC. |
| No live events | The bridge's WebSocket subscribes on launch; confirm MTC's server is running and the token is correct. |
