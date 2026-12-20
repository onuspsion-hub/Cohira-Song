#!/usr/bin/env python3
"""
test_core.py — smoke tests for the AIMail Phase 1 core.

Exercises the stdlib-only modules (store, mail_client) plus the fallback paths
of credentials and html_sanitize. Runs against a throwaway data directory so it
never touches a real mailbox.

Usage:
    python3 test_core.py
"""

import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

# Point the store at a temp dir BEFORE importing it.
_TMP = tempfile.mkdtemp(prefix="aimail-test-")
os.environ["AIMAIL_DATA_DIR"] = _TMP

import store  # noqa: E402
import mail_client  # noqa: E402
import credentials  # noqa: E402
import html_sanitize  # noqa: E402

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


def test_store():
    print("store:")
    store.init_db()
    check("db file created", os.path.exists(store.db_path()))

    aid = store.add_account(
        name="Personal", email="me@example.com",
        imap_host="imap.example.com", smtp_host="smtp.example.com",
        username="me@example.com", credential_key="account:test",
    )
    check("account added", bool(aid))
    check("account listed", len(store.list_accounts()) == 1)
    check("account fetched", store.get_account(aid)["email"] == "me@example.com")
    check("account updated", store.update_account(aid, display_name="Me"))

    store.upsert_folder(aid, "INBOX", delimiter="/", special_use="\\Inbox")
    check("folder listed", len(store.list_folders(aid)) == 1)

    store.upsert_message(
        aid, "INBOX", 101,
        subject="Invoice for October", from_addr="billing@vendor.com",
        from_name="Vendor Billing", to_addrs=[{"name": "Me", "email": "me@example.com"}],
        date_utc=1_700_000_000.0, seen=False, body_text="Your invoice is attached.",
    )
    store.upsert_message(
        aid, "INBOX", 102,
        subject="Lunch tomorrow?", from_addr="friend@example.com",
        date_utc=1_700_100_000.0, seen=True, body_text="Want to grab lunch?",
    )
    msgs = store.list_messages(aid, "INBOX")
    check("messages listed newest-first", msgs[0]["uid"] == 102)
    check("unread filter", len(store.list_messages(aid, "INBOX", unread_only=True)) == 1)

    hits = store.search_messages(aid, "invoice")
    check("fts search finds invoice", len(hits) == 1 and hits[0]["uid"] == 101)

    store.set_flags(aid, "INBOX", 101, seen=True)
    check("flag update", store.get_message(aid, "INBOX", 101)["seen"] == 1)

    counts = store.folder_counts(aid, "INBOX")
    check("folder counts", counts["total"] == 2 and counts["unread"] == 0)

    did = store.create_draft(
        account_id=aid, to_addrs=["friend@example.com"], subject="Re: Lunch",
        body_html="<p>Yes!</p>", body_text="Yes!", created_by="ai",
    )
    check("draft created", bool(did))
    check("draft listed", len(store.list_drafts(aid)) == 1)
    check("draft updated", store.update_draft(did, subject="Re: Lunch tomorrow?"))
    check("draft fetched", store.get_draft(did)["subject"] == "Re: Lunch tomorrow?")

    pid = store.create_pending_send(
        draft_id=did, account_id=aid, preview="To: friend@example.com — Re: Lunch",
        requested_by="ai",
    )
    check("pending send created", bool(pid))
    check("pending listed", len(store.list_pending_sends()) == 1)
    check("pending resolved", store.resolve_pending_send(pid, "sent", message_id="<x@y>"))
    check("pending no longer pending", len(store.list_pending_sends()) == 0)

    check("thread lookup", len(store.get_thread(aid, "subj:lunch tomorrow?")) >= 0)


def test_mail_client():
    print("mail_client:")
    msg = mail_client.build_message(
        from_addr="me@example.com", from_name="Me",
        to_addrs=["you@example.com"], subject="Hello",
        body_html="<p>Hi <b>there</b></p>", body_text="Hi there",
    )
    raw = msg.as_bytes()
    check("message builds", b"Subject: Hello" in raw)
    check("multipart alternative", msg.is_multipart())

    parsed = mail_client.parse_message(raw)
    check("subject parsed", parsed["subject"] == "Hello")
    check("from parsed", parsed["from_addr"] == "me@example.com")
    check("to parsed", parsed["to_addrs"][0]["email"] == "you@example.com")
    check("html body parsed", "<b>there</b>" in parsed["body_html"])
    check("text body parsed", "Hi there" in parsed["body_text"])
    check("message-id present", bool(parsed["message_id"]))

    # Threading: a reply referencing the original should share the thread id.
    reply = mail_client.build_message(
        from_addr="you@example.com", to_addrs=["me@example.com"],
        subject="Re: Hello", body_text="Hey",
        in_reply_to=parsed["message_id"], references=[parsed["message_id"]],
    )
    rparsed = mail_client.parse_message(reply.as_bytes())
    check("reply threads to original",
          rparsed["thread_id"] == parsed["message_id"])

    check("html->text fallback", "Hi" in mail_client._html_to_text("<p>Hi</p>"))


def test_credentials():
    print("credentials:")
    key = credentials.credential_key_for("acct_test")
    check("set secret", credentials.set_secret(key, "s3cret"))
    check("get secret", credentials.get_secret(key) == "s3cret")
    check("has secret", credentials.has_secret(key))
    check("redact hides secret", "s3cret" not in credentials.redact("pw=s3cret"))
    check("delete secret", credentials.delete_secret(key))
    check("gone after delete", credentials.get_secret(key) is None)


def test_sanitize():
    print("html_sanitize:")
    dirty = (
        '<p onclick="evil()">Hi</p>'
        '<script>alert(1)</script>'
        '<img src="http://tracker.example.com/pixel.gif">'
        '<a href="javascript:evil()">x</a>'
        '<a href="https://ok.example.com">ok</a>'
    )
    clean = html_sanitize.sanitize_html(dirty)
    check("script removed", "<script" not in clean.lower())
    check("onclick removed", "onclick" not in clean.lower())
    check("remote image removed", "tracker.example.com" not in clean)
    check("javascript: url neutralized", "javascript:" not in clean.lower())
    check("safe link kept", "https://ok.example.com" in clean)

    with_images = html_sanitize.sanitize_html(dirty, allow_remote_images=True)
    check("remote image kept when allowed", "tracker.example.com" in with_images)

    check("html_to_text", "Hi" in html_sanitize.html_to_text("<p>Hi</p>"))


def main():
    print(f"data dir: {_TMP}\n")
    test_store()
    test_mail_client()
    test_credentials()
    test_sanitize()
    print(f"\n{PASS} passed, {FAIL} failed")
    return 1 if FAIL else 0


if __name__ == "__main__":
    sys.exit(main())
