"""
mail_client.py — IMAP/SMTP core for AIMail.

Wraps the Python standard library (``imaplib``, ``smtplib``, ``email``) behind a
small, testable surface:

* :class:`ImapClient`  — connect, list folders, select, fetch headers/bodies,
  search, and mutate flags.
* :class:`SmtpClient`  — send a MIME message built by :func:`build_message`.
* :func:`build_message` — construct a multipart/alternative message with an
  HTML body and a plain-text fallback.
* :func:`parse_message` — turn raw RFC 5322 bytes into a normalized dict
  (headers + text/html bodies + attachment metadata).

Nothing here touches the SQLite store or the keychain; callers pass in already
resolved credentials. That keeps this module unit-testable with fakes.
"""

from __future__ import annotations

import email
import email.utils
import imaplib
import logging
import re
import smtplib
import ssl
from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.header import decode_header, make_header
from email.message import EmailMessage
from email.utils import getaddresses, parsedate_to_datetime
from typing import Any, Dict, Iterable, List, Optional, Tuple

logger = logging.getLogger("aimail.client")


# ── errors ──────────────────────────────────────────────────────────────────

class MailError(Exception):
    """Base class for mail client errors."""


class AuthError(MailError):
    """Authentication failed (bad credentials or provider rejection)."""


class ConnectionError_(MailError):
    """Could not reach the server."""


# ── helpers ─────────────────────────────────────────────────────────────────

def _decode(value: Optional[str]) -> str:
    """Decode an RFC 2047 encoded header into a plain string."""
    if not value:
        return ""
    try:
        return str(make_header(decode_header(value)))
    except Exception:
        return value


def _addr_list(value: Optional[str]) -> List[Dict[str, str]]:
    """Parse an address header into ``[{name, email}]``."""
    if not value:
        return []
    out = []
    for name, addr in getaddresses([value]):
        out.append({"name": _decode(name), "email": addr})
    return out


def _to_epoch(dt: Optional[datetime]) -> Optional[float]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def normalize_thread_id(message_id: Optional[str], references: Optional[List[str]],
                        subject: Optional[str]) -> str:
    """Derive a stable thread key.

    Prefers the first Message-ID in the References chain (the thread root),
    falling back to the message's own id, then to a normalized subject.
    """
    if references:
        return references[0]
    if message_id:
        return message_id
    subj = (subject or "").strip().lower()
    subj = re.sub(r"^(re|fwd|fw)\s*:\s*", "", subj)
    return f"subj:{subj}" if subj else ""


# ── IMAP ────────────────────────────────────────────────────────────────────

@dataclass
class ImapConfig:
    host: str
    port: int = 993
    ssl: bool = True
    username: str = ""
    password: str = ""
    timeout: int = 30


@dataclass
class FolderInfo:
    name: str
    delimiter: Optional[str] = None
    special_use: Optional[str] = None
    uidvalidity: Optional[int] = None
    uidnext: Optional[int] = None


class ImapClient:
    """A thin, context-managed IMAP client.

    Usage::

        with ImapClient(cfg) as imap:
            folders = imap.list_folders()
            headers = imap.fetch_headers("INBOX", limit=25)
    """

    def __init__(self, config: ImapConfig):
        self.config = config
        self._conn: Optional[imaplib.IMAP4] = None
        self._selected: Optional[str] = None

    # -- lifecycle --

    def connect(self) -> "ImapClient":
        cfg = self.config
        try:
            if cfg.ssl:
                ctx = ssl.create_default_context()
                self._conn = imaplib.IMAP4_SSL(cfg.host, cfg.port, ssl_context=ctx,
                                               timeout=cfg.timeout)
            else:
                self._conn = imaplib.IMAP4(cfg.host, cfg.port, timeout=cfg.timeout)
        except (OSError, ssl.SSLError) as e:
            raise ConnectionError_(f"Cannot reach IMAP server {cfg.host}:{cfg.port}: {e}") from e

        try:
            self._conn.login(cfg.username, cfg.password)
        except imaplib.IMAP4.error as e:
            raise AuthError(f"IMAP login failed for {cfg.username}: {e}") from e
        return self

    def close(self) -> None:
        if self._conn is not None:
            try:
                if self._selected:
                    self._conn.close()
            except Exception:
                pass
            try:
                self._conn.logout()
            except Exception:
                pass
            self._conn = None
            self._selected = None

    def __enter__(self) -> "ImapClient":
        return self.connect()

    def __exit__(self, *exc) -> None:
        self.close()

    # -- folders --

    def list_folders(self) -> List[FolderInfo]:
        assert self._conn is not None
        typ, data = self._conn.list()
        if typ != "OK":
            raise MailError(f"LIST failed: {data}")
        folders: List[FolderInfo] = []
        for raw in data or []:
            if not raw:
                continue
            line = raw.decode("utf-8", "replace") if isinstance(raw, bytes) else str(raw)
            info = self._parse_list_line(line)
            if info:
                folders.append(info)
        return folders

    @staticmethod
    def _parse_list_line(line: str) -> Optional[FolderInfo]:
        # Example: (\HasNoChildren \Sent) "/" "Sent"
        m = re.match(r"\((?P<flags>[^)]*)\)\s+(?P<delim>\"[^\"]*\"|NIL)\s+(?P<name>.+)", line)
        if not m:
            return None
        flags = m.group("flags")
        delim = m.group("delim")
        name = m.group("name").strip()
        if name.startswith('"') and name.endswith('"'):
            name = name[1:-1]
        delimiter = None if delim == "NIL" else delim.strip('"')
        special = None
        for token in flags.split():
            if token.startswith("\\") and token.lower() in (
                "\\inbox", "\\sent", "\\drafts", "\\trash", "\\archive",
                "\\junk", "\\all", "\\flagged",
            ):
                special = token
                break
        return FolderInfo(name=name, delimiter=delimiter, special_use=special)

    def select(self, folder: str, readonly: bool = True) -> Dict[str, Any]:
        assert self._conn is not None
        typ, data = self._conn.select(self._quote(folder), readonly=readonly)
        if typ != "OK":
            raise MailError(f"SELECT {folder} failed: {data}")
        self._selected = folder
        result: Dict[str, Any] = {"folder": folder}
        # data[0] is the message count
        try:
            result["total"] = int(data[0])
        except (ValueError, TypeError, IndexError):
            result["total"] = None
        # UIDVALIDITY / UIDNEXT come back as untagged responses.
        for key in ("UIDVALIDITY", "UIDNEXT"):
            try:
                typ2, d2 = self._conn.response(key)
                if typ2 == "OK" and d2 and d2[0]:
                    result[key.lower()] = int(d2[0])
            except Exception:
                pass
        return result

    @staticmethod
    def _quote(folder: str) -> str:
        if folder.startswith('"') and folder.endswith('"'):
            return folder
        if re.search(r"[\s\"\\]", folder):
            escaped = folder.replace("\\", "\\\\").replace('"', '\\"')
            return f'"{escaped}"'
        return folder

    # -- fetch --

    def fetch_headers(self, folder: str, *, limit: int = 25, offset: int = 0,
                      unread_only: bool = False) -> List[Dict[str, Any]]:
        """Fetch message headers, newest first."""
        assert self._conn is not None
        self.select(folder, readonly=True)
        criteria = "(UNSEEN)" if unread_only else "ALL"
        typ, data = self._conn.uid("SEARCH", None, criteria)
        if typ != "OK":
            raise MailError(f"SEARCH failed: {data}")
        uids = (data[0].split() if data and data[0] else [])
        # Newest first, then page.
        uids = list(reversed(uids))
        page = uids[offset: offset + limit]
        if not page:
            return []
        return self._fetch_headers_by_uid(folder, page)

    def _fetch_headers_by_uid(self, folder: str, uids: List[bytes]) -> List[Dict[str, Any]]:
        assert self._conn is not None
        uid_set = b",".join(uids)
        typ, data = self._conn.uid(
            "FETCH", uid_set,
            "(UID FLAGS INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER])",
        )
        if typ != "OK":
            raise MailError(f"FETCH headers failed: {data}")
        out: List[Dict[str, Any]] = []
        for item in data or []:
            if not isinstance(item, tuple) or len(item) < 2:
                continue
            meta = item[0].decode("utf-8", "replace") if isinstance(item[0], bytes) else str(item[0])
            raw = item[1]
            parsed = parse_headers(raw)
            parsed["uid"] = _extract_uid(meta)
            parsed["flags"] = _extract_flags(meta)
            parsed["size"] = _extract_size(meta)
            parsed["internal_date"] = _extract_internaldate(meta)
            out.append(parsed)
        return out

    def fetch_message(self, folder: str, uid: int) -> Dict[str, Any]:
        """Fetch a full message (headers + bodies + attachment metadata)."""
        assert self._conn is not None
        self.select(folder, readonly=True)
        typ, data = self._conn.uid("FETCH", str(uid), "(RFC822)")
        if typ != "OK":
            raise MailError(f"FETCH message {uid} failed: {data}")
        for item in data or []:
            if isinstance(item, tuple) and len(item) >= 2:
                return parse_message(item[1])
        raise MailError(f"Message {uid} not found in {folder}")

    def search(self, folder: str, criteria: str) -> List[int]:
        """Run an IMAP SEARCH and return matching UIDs (newest first)."""
        assert self._conn is not None
        self.select(folder, readonly=True)
        typ, data = self._conn.uid("SEARCH", None, criteria)
        if typ != "OK":
            raise MailError(f"SEARCH failed: {data}")
        uids = data[0].split() if data and data[0] else []
        return [int(u) for u in reversed(uids)]

    # -- mutations --

    def set_flags(self, folder: str, uid: int, flags: Iterable[str],
                  add: bool = True) -> None:
        assert self._conn is not None
        self.select(folder, readonly=False)
        op = "+FLAGS" if add else "-FLAGS"
        flag_str = "(" + " ".join(flags) + ")"
        typ, data = self._conn.uid("STORE", str(uid), op, flag_str)
        if typ != "OK":
            raise MailError(f"STORE flags failed: {data}")

    def move(self, folder: str, uid: int, target: str) -> None:
        assert self._conn is not None
        self.select(folder, readonly=False)
        typ, data = self._conn.uid("MOVE", str(uid), self._quote(target))
        if typ != "OK":
            # Fall back to COPY + delete for servers without MOVE.
            typ2, data2 = self._conn.uid("COPY", str(uid), self._quote(target))
            if typ2 != "OK":
                raise MailError(f"MOVE/COPY failed: {data} / {data2}")
            self._conn.uid("STORE", str(uid), "+FLAGS", "(\\Deleted)")
            self._conn.expunge()

    def delete(self, folder: str, uid: int) -> None:
        assert self._conn is not None
        self.select(folder, readonly=False)
        self._conn.uid("STORE", str(uid), "+FLAGS", "(\\Deleted)")
        self._conn.expunge()

    def append(self, folder: str, raw_message: bytes, flags: str = "(\\Seen)") -> None:
        """Append a raw message to a folder (e.g. save to Sent)."""
        assert self._conn is not None
        typ, data = self._conn.append(self._quote(folder), flags,
                                      imaplib.Time2Internaldate(datetime.now().timestamp()),
                                      raw_message)
        if typ != "OK":
            raise MailError(f"APPEND to {folder} failed: {data}")


# ── header/message parsing ─────────────────────────────────────────────────

def _extract_uid(meta: str) -> Optional[int]:
    m = re.search(r"UID (\d+)", meta)
    return int(m.group(1)) if m else None


def _extract_flags(meta: str) -> List[str]:
    m = re.search(r"FLAGS \(([^)]*)\)", meta)
    return m.group(1).split() if m else []


def _extract_size(meta: str) -> Optional[int]:
    m = re.search(r"RFC822\.SIZE (\d+)", meta)
    return int(m.group(1)) if m else None


def _extract_internaldate(meta: str) -> Optional[float]:
    m = re.search(r'INTERNALDATE "([^"]+)"', meta)
    if not m:
        return None
    try:
        dt = parsedate_to_datetime(m.group(1))
        return _to_epoch(dt)
    except Exception:
        return None


def parse_headers(raw: bytes) -> Dict[str, Any]:
    """Parse a header block into a normalized dict."""
    msg = email.message_from_bytes(raw)
    subject = _decode(msg.get("Subject"))
    from_list = _addr_list(msg.get("From"))
    to_list = _addr_list(msg.get("To"))
    cc_list = _addr_list(msg.get("Cc"))
    message_id = (msg.get("Message-ID") or "").strip()
    references = _split_references(msg.get("References"))
    date_utc = None
    try:
        date_utc = _to_epoch(parsedate_to_datetime(msg.get("Date")))
    except Exception:
        date_utc = None
    return {
        "message_id": message_id,
        "thread_id": normalize_thread_id(message_id, references, subject),
        "subject": subject,
        "from_addr": from_list[0]["email"] if from_list else "",
        "from_name": from_list[0]["name"] if from_list else "",
        "to_addrs": to_list,
        "cc_addrs": cc_list,
        "date_utc": date_utc,
        "references": references,
    }


def _split_references(value: Optional[str]) -> List[str]:
    if not value:
        return []
    return re.findall(r"<[^>]+>", value)


def parse_message(raw: bytes) -> Dict[str, Any]:
    """Parse a full RFC 5322 message into headers + bodies + attachments."""
    msg = email.message_from_bytes(raw)
    result = parse_headers(raw)
    result["raw_headers"] = raw.split(b"\r\n\r\n", 1)[0].decode("utf-8", "replace")

    body_text_parts: List[str] = []
    body_html_parts: List[str] = []
    attachments: List[Dict[str, Any]] = []

    if msg.is_multipart():
        for part in msg.walk():
            ctype = part.get_content_type()
            disp = (part.get("Content-Disposition") or "").lower()
            if "attachment" in disp:
                attachments.append({
                    "filename": _decode(part.get_filename()),
                    "content_type": ctype,
                    "size": len(part.get_payload(decode=True) or b""),
                })
                continue
            if ctype == "text/plain":
                body_text_parts.append(_decode_part(part))
            elif ctype == "text/html":
                body_html_parts.append(_decode_part(part))
    else:
        ctype = msg.get_content_type()
        if ctype == "text/html":
            body_html_parts.append(_decode_part(msg))
        else:
            body_text_parts.append(_decode_part(msg))

    result["body_text"] = "\n".join(p for p in body_text_parts if p)
    result["body_html"] = "\n".join(p for p in body_html_parts if p)
    result["has_attachments"] = bool(attachments)
    result["attachments"] = attachments
    return result


def _decode_part(part) -> str:
    try:
        payload = part.get_payload(decode=True)
        if payload is None:
            return ""
        charset = part.get_content_charset() or "utf-8"
        return payload.decode(charset, "replace")
    except Exception:
        return ""


# ── SMTP ────────────────────────────────────────────────────────────────────

@dataclass
class SmtpConfig:
    host: str
    port: int = 587
    starttls: bool = True
    username: str = ""
    password: str = ""
    timeout: int = 30


def build_message(
    *,
    from_addr: str,
    from_name: str = "",
    to_addrs: Iterable[str],
    subject: str,
    body_html: str = "",
    body_text: str = "",
    cc_addrs: Optional[Iterable[str]] = None,
    bcc_addrs: Optional[Iterable[str]] = None,
    in_reply_to: Optional[str] = None,
    references: Optional[Iterable[str]] = None,
) -> EmailMessage:
    """Build a multipart/alternative message with HTML + plain-text fallback."""
    msg = EmailMessage()
    msg["From"] = email.utils.formataddr((from_name, from_addr)) if from_name else from_addr
    msg["To"] = ", ".join(to_addrs)
    if cc_addrs:
        msg["Cc"] = ", ".join(cc_addrs)
    msg["Subject"] = subject
    msg["Date"] = email.utils.formatdate(localtime=True)
    msg["Message-ID"] = email.utils.make_msgid(domain=from_addr.split("@")[-1] or None)
    if in_reply_to:
        msg["In-Reply-To"] = in_reply_to
    if references:
        msg["References"] = " ".join(references)

    text = body_text or _html_to_text(body_html)
    msg.set_content(text or "")
    if body_html:
        msg.add_alternative(body_html, subtype="html")
    return msg


def _html_to_text(html: str) -> str:
    """Very small HTML→text fallback for the plain-text part."""
    if not html:
        return ""
    text = re.sub(r"<(script|style)[^>]*>.*?</\1>", "", html, flags=re.S | re.I)
    text = re.sub(r"<br\s*/?>", "\n", text, flags=re.I)
    text = re.sub(r"</p>", "\n\n", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"&nbsp;", " ", text)
    text = re.sub(r"&amp;", "&", text)
    text = re.sub(r"&lt;", "<", text)
    text = re.sub(r"&gt;", ">", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


class SmtpClient:
    """A small SMTP sender supporting implicit TLS or STARTTLS."""

    def __init__(self, config: SmtpConfig):
        self.config = config

    def send(self, message: EmailMessage) -> str:
        """Send a message. Returns the Message-ID on success."""
        cfg = self.config
        recipients = _all_recipients(message)
        try:
            if cfg.port == 465:
                ctx = ssl.create_default_context()
                server = smtplib.SMTP_SSL(cfg.host, cfg.port, timeout=cfg.timeout,
                                         context=ctx)
            else:
                server = smtplib.SMTP(cfg.host, cfg.port, timeout=cfg.timeout)
                if cfg.starttls:
                    server.ehlo()
                    server.starttls(context=ssl.create_default_context())
                    server.ehlo()
        except (OSError, ssl.SSLError) as e:
            raise ConnectionError_(f"Cannot reach SMTP server {cfg.host}:{cfg.port}: {e}") from e

        try:
            if cfg.username:
                server.login(cfg.username, cfg.password)
            server.send_message(message, from_addr=message["From"], to_addrs=recipients)
        except smtplib.SMTPAuthenticationError as e:
            raise AuthError(f"SMTP auth failed for {cfg.username}: {e}") from e
        except smtplib.SMTPException as e:
            raise MailError(f"SMTP send failed: {e}") from e
        finally:
            try:
                server.quit()
            except Exception:
                pass
        return message.get("Message-ID", "")


def _all_recipients(message: EmailMessage) -> List[str]:
    out: List[str] = []
    for header in ("To", "Cc", "Bcc"):
        for _, addr in getaddresses([message.get(header, "")]):
            if addr:
                out.append(addr)
    return out
