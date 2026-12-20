#!/usr/bin/env python3
"""
test_sync.py — tests for the AIMail background sync engine.

Uses a fake IMAP client (monkeypatched into ``connections.imap_for``) so no
network is required. Verifies:

  * sync_folder caches headers and reports counts.
  * The engine detects newly-arrived UIDs and pushes aimail.new_message.
  * Audience routing: new mail goes to the UI always, and to the AI only when
    the account has notify_ai enabled.
  * The first pass seeds state without announcing the whole existing inbox.

Usage:
    python3 test_sync.py
"""

import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

_TMP = tempfile.mkdtemp(prefix="aimail-sync-test-")
os.environ["AIMAIL_DATA_DIR"] = _TMP

import store  # noqa: E402
import connections  # noqa: E402
import events  # noqa: E402
import sync as sync_mod  # noqa: E402

PASS = 0
FAIL = 0


def check(label, cond):
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f"  ok   {label}")
    else:
        FAIL += 1
        print(f"  FAIL {label}")


# ── fake IMAP ────────────────────────────────────────────────────────────────

class FakeImap:
    """Minimal stand-in for ImapClient backed by an in-memory mailbox.

    Mailboxes are keyed by account id so accounts don't share state.
    """

    # {account_id: {folder: [header dicts]}}
    mailboxes = {}

    def __init__(self, account_id):
        self.account_id = account_id
        self.mailbox = FakeImap.mailboxes.setdefault(account_id, {"INBOX": []})

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def select(self, folder, readonly=True):
        return {"folder": folder, "total": len(self.mailbox.get(folder, [])),
                "uidvalidity": 1, "uidnext": 999}

    def list_folders(self):
        from mail_client import FolderInfo
        return [FolderInfo(name=f, delimiter="/") for f in self.mailbox]

    def fetch_headers(self, folder, limit=25, offset=0, unread_only=False):
        return list(reversed(self.mailbox.get(folder, [])))[offset:offset + limit]


def install_fake_imap():
    # sync.py imports imap_for by name, so patch it there (and in connections
    # for any other caller).
    connections.imap_for = lambda acct: FakeImap(acct["id"])
    sync_mod.imap_for = lambda acct: FakeImap(acct["id"])


def mailbox(account_id):
    """Return the fake INBOX list for an account."""
    return FakeImap.mailboxes.setdefault(account_id, {"INBOX": []})["INBOX"]


def make_header(uid, subject, from_addr="a@b.com", seen=False):
    return {
        "uid": uid, "message_id": f"<{uid}@x>", "thread_id": f"<{uid}@x>",
        "subject": subject, "from_addr": from_addr, "from_name": "Sender",
        "to_addrs": [{"name": "Me", "email": "me@example.com"}], "cc_addrs": [],
        "date_utc": 1_700_000_000.0 + uid, "internal_date": None, "size": 100,
        "flags": ["\\Seen"] if seen else [],
    }


def main():
    store.init_db()
    install_fake_imap()

    # Capture push events.
    captured = []
    events.register_push_callback(lambda m, p, a: captured.append((m, p, a)))

    # Two accounts: one with AI notifications, one without.
    ai_acct = store.add_account(
        name="AI", email="ai@example.com", imap_host="h", smtp_host="h",
        username="ai@example.com", credential_key="k1", notify_ai=True)
    quiet_acct = store.add_account(
        name="Quiet", email="q@example.com", imap_host="h", smtp_host="h",
        username="q@example.com", credential_key="k2", notify_ai=False)

    print("sync_folder:")
    mailbox(ai_acct).extend([make_header(1, "Welcome"), make_header(2, "Hello")])
    summary = sync_mod.sync_folder(ai_acct, "INBOX", push=False)
    check("sync caches headers", summary["synced"] == 2)
    check("folder counts", summary["total"] == 2)
    check("messages in store", len(store.list_messages(ai_acct, "INBOX")) == 2)

    print("engine first pass (seeds, no announce):")
    captured.clear()
    engine = sync_mod.SyncEngine(interval=999)
    engine.sync_account(ai_acct)
    new_events = [c for c in captured if c[0] == "aimail.new_message"]
    check("first pass announces nothing", len(new_events) == 0)

    print("engine detects new mail (notify_ai=True -> audience all):")
    captured.clear()
    mailbox(ai_acct).append(make_header(3, "New invoice"))
    engine.sync_account(ai_acct)
    new_events = [c for c in captured if c[0] == "aimail.new_message"]
    check("one new_message pushed", len(new_events) == 1)
    if new_events:
        method, params, audience = new_events[0]
        check("new_message uid correct", params["uid"] == 3)
        check("new_message subject", params["subject"] == "New invoice")
        check("notify_ai account -> audience all", audience == "all")

    print("engine detects new mail (notify_ai=False -> audience ui):")
    captured.clear()
    mailbox(quiet_acct).append(make_header(10, "Seed"))
    engine.sync_account(quiet_acct)  # seed
    captured.clear()
    mailbox(quiet_acct).append(make_header(11, "Quiet news"))
    engine.sync_account(quiet_acct)
    new_events = [c for c in captured if c[0] == "aimail.new_message"]
    check("quiet account pushes new_message", len(new_events) == 1)
    if new_events:
        check("quiet account -> audience ui", new_events[0][2] == "ui")

    print("no duplicate announce on re-sync:")
    captured.clear()
    engine.sync_account(ai_acct)  # nothing new
    check("no new_message when nothing changed",
          len([c for c in captured if c[0] == "aimail.new_message"]) == 0)

    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
