# AIMail — API Reference

AIMail is a multi-account email client for Song. The AI drives it over JSON-RPC;
the user drives it through the web UI served on the same port. Both share one
mailbox (SQLite cache + IMAP/SMTP).

**Entry point:** `aimail.execute(action, params)` — plus `aimail.list_actions`.

Every account-scoped action takes an `account_id`. Call `list_accounts` first.

---

## Accounts

### `list_accounts`
List configured accounts. Never returns secrets.
```json
{ "accounts": [ { "id": "acct_…", "name": "Personal", "email": "me@example.com",
                  "imap_host": "imap.example.com", "smtp_host": "smtp.example.com",
                  "notify_ai": false, "status": "ok" } ], "count": 1 }
```

### `add_account`
Add an account and store its password in the OS keychain.
| Param | Required | Notes |
|-------|----------|-------|
| `name` | yes | Display name |
| `email` | yes | From address |
| `imap_host` | yes | e.g. `imap.example.com` |
| `smtp_host` | yes | e.g. `smtp.example.com` |
| `username` | yes | Usually the email |
| `password` | yes | Stored in the keychain, never in the DB |
| `display_name` | no | Friendly name in the From header |
| `imap_port` | no | Default `993` |
| `imap_ssl` | no | Default `true` |
| `smtp_port` | no | Default `587` |
| `smtp_starttls` | no | Default `true` |
| `notify_ai` | no | Wake the AI on new mail (default `false`) |

Returns `{ "account_id": "acct_…", "status": "added" }`.

### `remove_account`
Remove an account, its cached mail, and its stored credential.
Params: `account_id`.

### `test_account`
Verify IMAP and SMTP connectivity. Params: `account_id`.
Returns `{ "imap": true, "smtp": true, "ok": true }` (plus `imap_error`/`smtp_error` on failure).

---

## Folders & sync

### `list_folders`
List folders from the local cache. Params: `account_id`.

### `refresh_folders`
Re-read the folder list from the IMAP server and cache it. Params: `account_id`.

### `sync`
Pull message headers for a folder into the local cache.
| Param | Default | Notes |
|-------|---------|-------|
| `account_id` | — | Required |
| `folder` | `"INBOX"` | Folder to sync |
| `limit` | `100` | Max headers to pull |

Returns `{ "synced": 42, "total": 42, "unread": 3 }`.

### `get_sync_status`
Report cached folder sync state. Params: `account_id` (optional — all accounts if omitted).

---

## Read

### `list_messages`
List cached headers, newest first.
| Param | Default |
|-------|---------|
| `account_id` | — |
| `folder` | `"INBOX"` |
| `limit` | `25` |
| `offset` | `0` |
| `unread_only` | `false` |

### `get_message`
Fetch a full message body (lazily, from the server if not cached).
| Param | Default | Notes |
|-------|---------|-------|
| `account_id` | — | |
| `uid` | — | |
| `folder` | `"INBOX"` | |
| `mark_seen` | `false` | Set the `\Seen` flag |
| `sanitize` | `false` | Return sanitized `body_html` (safe for the UI) |
| `allow_remote_images` | `false` | Keep remote `<img>` when sanitizing |

Returns `{ "message": { …, "body_html": "…", "body_text": "…" }, "attachments": [...] }`.

### `get_thread`
Return all cached messages sharing a thread id. Params: `account_id`, `thread_id`.

### `search`
Search mail. Local full-text by default; `remote=true` runs an IMAP SEARCH.
| Param | Default | Notes |
|-------|---------|-------|
| `account_id` | — | |
| `query` | — | FTS query, or IMAP SEARCH criteria when `remote=true` |
| `folder` | — | Optional folder filter |
| `limit` | `25` | |
| `remote` | `false` | Use IMAP SEARCH instead of local FTS |

---

## Compose

### `draft`
Create a draft (HTML body with optional plain-text fallback).
| Param | Notes |
|-------|-------|
| `account_id` | Required |
| `to` | List of addresses |
| `cc`, `bcc` | Optional lists |
| `subject` | |
| `body_html` | HTML body |
| `body_text` | Optional plain-text fallback (auto-derived if omitted) |
| `in_reply_to` | Message-ID being replied to |
| `references` | List of Message-IDs |

Returns `{ "draft_id": "draft_…", "status": "draft" }`.

### `update_draft`
Update fields on a draft. Params: `draft_id` plus any of `to`, `cc`, `bcc`,
`subject`, `body_html`, `body_text`, `in_reply_to`, `references`.

### `list_drafts`
List drafts. Params: `account_id` (optional).

### `delete_draft`
Delete a draft. Params: `draft_id`.

---

## Send (human-in-the-loop)

### `send`
**Does NOT send.** Creates a pending confirmation for the user and returns
immediately.
```json
{ "status": "pending_confirmation", "confirmation_id": "send_…",
  "message": "Awaiting user confirmation in the AIMail UI." }
```
The user approves in the UI; you then receive an `aimail.sent` push event.

### `confirm_send`
Actually send a pending message. Called by the UI after user approval.
Params: `confirmation_id`. Returns `{ "status": "sent", "message_id": "…" }`.

### `cancel_send`
Cancel a pending send (user declined). Params: `confirmation_id`.

### `list_pending_sends`
List sends awaiting confirmation.

---

## Organize

All take `account_id`, `uid`, and `folder` (default `"INBOX"`).

| Action | Effect |
|--------|--------|
| `mark_read` | Set `\Seen` |
| `mark_unread` | Clear `\Seen` |
| `flag` | Set `\Flagged` |
| `unflag` | Clear `\Flagged` |
| `move` | Move to `target` folder (extra param) |
| `archive` | Move to the account's Archive folder |
| `delete` | Move to Trash (or expunge if no Trash) |

---

## Push events (WebSocket)

Advertised via `rpc.discover` → `transport: ["http", "websocket"]`.

| Event | Payload |
|-------|---------|
| `aimail.new_message` | `{account_id, folder, uid, from, from_name, subject, date}` |
| `aimail.send_pending` | `{confirmation_id, draft_id, account_id, to, subject, preview}` |
| `aimail.sent` | `{confirmation_id, message_id}` |
| `aimail.send_cancelled` | `{confirmation_id}` |
| `aimail.send_failed` | `{confirmation_id, error}` |
| `aimail.sync_progress` | `{account_id, folder, done, total}` |
| `aimail.state_changed` | `{reason, …}` |

**Audience routing:** `aimail.new_message` reaches the AI only when the account
has `notify_ai` enabled; otherwise it goes to the UI only. Send-related events
always reach both.

---

## Errors

Actions return a structured error the model can self-correct from:
```json
{ "error": "Unknown account 'acct_x'. Call list_accounts.", "hint": "…" }
```
JSON-RPC transport errors use standard codes (`-32601` method not found,
`-32602` invalid params, `-32603` internal error).
