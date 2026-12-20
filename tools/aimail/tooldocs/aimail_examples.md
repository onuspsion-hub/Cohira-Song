# AIMail — Worked Examples

Concrete flows for the AI. All calls go through
`aimail.execute(action, params)`.

---

## 1. Orient yourself

Always start here.

```
aimail.execute("list_accounts")
→ { "accounts": [ { "id": "acct_ab12", "name": "Personal", "email": "me@example.com" } ], "count": 1 }
```

If `count` is 0, tell the user to add an account in the AIMail UI.

---

## 2. Read the inbox

Sync first (pulls headers into the cache), then list.

```
aimail.execute("sync", { "account_id": "acct_ab12", "folder": "INBOX" })
→ { "synced": 42, "total": 42, "unread": 3 }

aimail.execute("list_messages", { "account_id": "acct_ab12", "folder": "INBOX", "limit": 10 })
→ { "messages": [ { "uid": 4211, "from_name": "Vendor Billing",
                    "subject": "Invoice for October", "seen": 0, "date_utc": 1728000000.0 }, … ] }
```

Open one (fetches the body on demand):

```
aimail.execute("get_message", { "account_id": "acct_ab12", "uid": 4211, "mark_seen": true })
→ { "message": { "subject": "Invoice for October", "body_html": "<p>…</p>", "body_text": "…" } }
```

---

## 3. Find something specific

Local full-text search (fast, over the cache):

```
aimail.execute("search", { "account_id": "acct_ab12", "query": "invoice" })
→ { "messages": [ { "uid": 4211, "subject": "Invoice for October" } ], "source": "local" }
```

Server-side IMAP SEARCH (when the message isn't cached yet):

```
aimail.execute("search", { "account_id": "acct_ab12", "query": "FROM \"billing@vendor.com\" SINCE 1-Oct-2026", "remote": true })
→ { "uids": [4211], "source": "imap" }
```

---

## 4. Reply to a thread

```
aimail.execute("get_thread", { "account_id": "acct_ab12", "thread_id": "<abc@vendor.com>" })
→ { "messages": [ …oldest first… ] }

aimail.execute("draft", {
  "account_id": "acct_ab12",
  "to": ["billing@vendor.com"],
  "subject": "Re: Invoice for October",
  "body_html": "<p>Thanks — paying this today.</p>",
  "in_reply_to": "<abc@vendor.com>",
  "references": ["<abc@vendor.com>"]
})
→ { "draft_id": "draft_9f3c", "status": "draft" }
```

---

## 5. Send with user confirmation (the important one)

You **cannot** send directly. Request a send; the user approves it in the UI.

```
aimail.execute("send", { "draft_id": "draft_9f3c" })
→ { "status": "pending_confirmation", "confirmation_id": "send_77aa",
    "message": "Awaiting user confirmation in the AIMail UI." }
```

Now tell the user: *"I've drafted a reply to Vendor Billing — approve it in the
AIMail panel to send."*

Then **wait**. You will receive a push event:

```
aimail.sent { "confirmation_id": "send_77aa", "message_id": "<xyz@example.com>" }
```

Only after `aimail.sent` may you say the message was sent. If instead you get
`aimail.send_cancelled`, the user declined — do not resend without asking.

---

## 6. Triage the inbox

```
# Mark a message read
aimail.execute("mark_read", { "account_id": "acct_ab12", "uid": 4211 })

# Flag it for follow-up
aimail.execute("flag", { "account_id": "acct_ab12", "uid": 4211 })

# Archive it
aimail.execute("archive", { "account_id": "acct_ab12", "uid": 4211 })

# Delete it (moves to Trash when the server has one)
aimail.execute("delete", { "account_id": "acct_ab12", "uid": 4211 })
```

---

## 7. React to new mail (async)

When the account has `notify_ai` enabled, new mail wakes you:

```
aimail.new_message { "account_id": "acct_ab12", "folder": "INBOX", "uid": 4300,
                     "from": "boss@example.com", "subject": "Quick question", "date": 1728100000.0 }
```

Read it, then act:

```
aimail.execute("get_message", { "account_id": "acct_ab12", "uid": 4300 })
```

---

## 8. Common mistakes

| Mistake | Fix |
|---------|-----|
| Claiming a send succeeded right after `send` | Wait for `aimail.sent` |
| Calling `list_messages` before `sync` | Sync first, or the cache is empty |
| Guessing an `account_id` | Call `list_accounts` |
| Using `to` on `update_draft` | `update_draft` accepts `to`/`cc`/`bcc` (aliased) |
| Passing a raw HTML body to the UI | The UI sanitizes server-side; just send `body_html` |
