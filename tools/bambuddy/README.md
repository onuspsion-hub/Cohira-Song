# Bambuddy — SONG Tool

Self-hosted command center for Bambu Lab 3D printers, embedded in SONG.

Bambuddy (https://github.com/maziggy/bambuddy) is a separate, self-hosted web
app that talks to Bambu Lab printers over your local network — no cloud
dependency. This SONG tool launches Bambuddy and embeds its dashboard in the
tool panel, and also teaches the model Bambuddy's REST API so it can monitor
and control the printer programmatically.

---

## Requirements

### 1. A Bambu Lab printer (with Developer Mode)

Bambuddy controls printers over the local network. You need:

- A supported printer: **X1 / X1 Carbon / X1E**, **X2D**, **H2D / H2D Pro / H2C / H2S**, **P1P / P1S**, **P2S**, **A1 / A1 Mini**, or **A2L**.
- The printer **on the same network** as the machine running SONG.
- **Developer Mode** enabled on the printer:
  1. On the printer: **Settings → Network → LAN Only Mode → Enable**.
  2. **Developer Mode** appears after LAN Only Mode is enabled — enable it.
  3. Note the **Access Code** it displays.
  4. Find the printer's **IP address** (Network settings) and **Serial Number** (Device info).

> Note: Developer Mode disables Bambu's cloud features but gives full local
> control. Standard LAN Mode (without Developer Mode) is read-only.

### 2. A Bambuddy checkout (cloned locally)

Bambuddy is not bundled with this tool — it must be cloned and prepared once.
If it isn't present, the tool will guide you (or the model) through setup.

```bash
git clone https://github.com/maziggy/bambuddy.git ~/bambuddy
cd ~/bambuddy && python3 -m venv venv
source venv/bin/activate && pip install -r requirements.txt
```

The launcher auto-detects `~/bambuddy`. To use a checkout elsewhere, set the
`BAMBUDDY_DIR` environment variable to its path.

### 3. Python 3.10+

Bambuddy requires Python 3.10+ (3.11/3.12 recommended). The launcher uses the
checkout's own `venv` if present, otherwise falls back to system `python3`.

---

## What it does

- **Printer monitoring** — live status, temperatures, progress, HMS errors.
- **Print queue** — queue, reorder, and dispatch prints.
- **Archives** — browse print history, search, download 3MFs.
- **Spool inventory** — track filament spools.
- **Camera** — snapshots and MJPEG streams.
- **Statistics** — print success rates, filament usage, cost.

---

## First-time setup (if Bambuddy isn't installed)

1. Start the tool. If no checkout is found, the launcher prints setup
   instructions and the model will offer to set it up for you.
2. Either let the model run the clone/prep commands, or run them yourself
   (see Requirements above).
3. Restart the tool. The launcher now finds `~/bambuddy`, starts the server,
   and SONG embeds the dashboard.
4. In the dashboard, add your printer using its IP address, access code, and
   serial number.

---

## Architecture

```
app.py                    — launcher; finds the checkout, starts uvicorn, waits for /health
bridge_context.json       — SONG manifest (type: webview, systemPrompt with REST API)
tooldocs/                 — auto-loaded reference docs
```

## How it works

1. SONG launches `app.py --port <port>`.
2. The launcher finds the Bambuddy checkout and starts its uvicorn server.
3. SONG embeds the dashboard (http://127.0.0.1:<port>) in the tool panel.
4. The model can also drive Bambuddy programmatically via its REST API
   (`/api/v1/...`), guided by the `systemPrompt` and the bundled docs.

---

## Manual test

```bash
# Start the launcher
python3 app.py --port 8000

# Check health
curl -s http://127.0.0.1:8000/health
```

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| "checkout not found" | Clone and prepare Bambuddy (see Requirements), or set `BAMBUDDY_DIR`. |
| Dashboard is empty | Add your printer in the dashboard (IP, access code, serial). |
| Printer shows "not connected" | Verify Developer Mode is enabled and the printer is on the same network. |
| `401`/`403` from the API | Create an API key in Settings → API Keys and pass it as `X-API-Key`. |
