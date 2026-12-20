# AIMail — Install & Account Setup

AIMail is a Song external tool. It runs as a local process that speaks JSON-RPC
2.0 over HTTP (plus a WebSocket for push) and serves its own web UI on the same
port.

---

## Requirements

- **Python 3.9+** (Song installs dependencies into its shared venv from
  `requirements.txt`).
- Network access to your mail provider's IMAP and SMTP servers.

Dependencies (installed automatically):

| Package | Purpose |
|---------|---------|
| `keyring` | Store passwords in the OS keychain (never in plaintext) |
| `bleach` | Sanitize HTML message bodies before rendering |
| `websockets` | Push events (new mail, pending sends, sync progress) |

---

## Installing the tool

Package it from the repo:

```bash
node scripts/package-tool.mjs aimail
# → tools/aimail.songtool
```

Then install it in Song (drag the `.songtool` onto the Song window, or use the
External Tools tab). Song extracts it, installs dependencies, assigns a free
port, and registers the service.

---

## Adding an account

Open the **AIMail** tool panel and click **＋ Account**. Fill in:

| Field | Example | Notes |
|-------|---------|-------|
| Name | `Personal` | Display label |
| Email | `me@example.com` | Your From address |
| Display name | `Jane Doe` | Optional |
| IMAP host | `imap.example.com` | Incoming mail |
| IMAP port | `993` | SSL by default |
| SMTP host | `smtp.example.com` | Outgoing mail |
| SMTP port | `587` | STARTTLS by default |
| Username | `me@example.com` | Usually the email |
| Password | *(app password)* | Stored in the OS keychain |
| Notify AI of new mail | ☐ | Opt-in: wake the AI when mail arrives |

Click **Add**. Use **⟳ Sync** to pull your inbox.

---

## Provider notes

### Gmail / Google Workspace
Google no longer allows plain password IMAP/SMTP. You must create an
**App Password**:

1. Enable 2-Step Verification on your Google account.
2. Go to **App passwords** (myaccount.google.com → Security).
3. Generate a password for "Mail".
4. Use that 16-character password in AIMail.

- IMAP: `imap.gmail.com:993` (SSL)
- SMTP: `smtp.gmail.com:587` (STARTTLS)

### Fastmail
- IMAP: `imap.fastmail.com:993` (SSL)
- SMTP: `smtp.fastmail.com:587` (STARTTLS)
- Use an **app password** (Settings → Privacy & Security → App passwords).

### Outlook / Microsoft 365
Microsoft has largely disabled basic-auth IMAP/SMTP. If your tenant still allows
it:
- IMAP: `outlook.office365.com:993`
- SMTP: `smtp.office365.com:587`

Otherwise, OAuth support is a future AIMail enhancement.

### Self-hosted (Dovecot, Postfix, etc.)
Use your server's hostname and ports. If your server uses a self-signed
certificate, AIMail's TLS verification will reject it — install a proper
certificate or use a trusted CA.

---

## Security

- **Passwords** live in the OS keychain (macOS Keychain, Windows Credential
  Locker, Secret Service on Linux). The SQLite database stores only a reference
  key, never the secret.
- **TLS** is enforced by default (IMAP SSL on 993, SMTP STARTTLS on 587).
- **HTML** message bodies are sanitized before rendering; remote images
  (tracking pixels) are blocked unless you tick **Load images**.
- **Sending** always requires your explicit approval in the UI — the AI can
  draft and request a send, but cannot send on its own.

---

## Data location

- Database: `~/.song_aimail/aimail.db` (override with `AIMAIL_DATA_DIR`).
- Sync interval: 60s (override with `AIMAIL_SYNC_INTERVAL`).

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---------|--------------|-----|
| "No stored credential" | Keychain entry missing | Re-add the account |
| IMAP login failed | Wrong password / app password needed | Generate an app password |
| Connection refused | Wrong host/port or firewall | Check the provider's settings |
| Empty inbox after sync | Not synced yet | Click **⟳ Sync** |
| Send stuck "pending" | Waiting for your approval | Click **Send** in the banner |
| HTML looks unstyled | Remote images/CSS blocked | Tick **Load images** (only for trusted senders) |
