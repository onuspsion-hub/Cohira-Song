#!/usr/bin/env python3
"""ckp_decoder.py - read-only decoder for AutomationDirect CLICK .ckp files.

The .ckp format is a proprietary binary container. We reverse-engineered its
*structure* from the real example files in the AutomationDirect corpus (not
from any published spec). This module is READ-ONLY: it extracts the useful,
human-auditable content so a CLICK project can be reviewed, documented, or
transcribed. It deliberately does NOT attempt to write .ckp files.

Structure (as decoded):
  magic "%24" + a 32-bit offset table in the first 52 bytes
  sections delimited by 8-byte ASCII markers + a 16-byte fixed header:
    SC-PRJ   project header (name + a project GUID/hash we do not interpret)
    SC-NICK  project nickname (UTF-16LE)
    SC-DVIEW view metadata (opaque)
    SC-SCR   the ladder program:
               - rung comments embedded as RTF (Rich Text) blobs
               - instruction mnemonics (ContactNO, Out, Tmr, Cnt, ...) as
                 UTF-16LE length-prefixed strings
               - operands as UTF-16LE (X001, Y001, C1, T1, DS1, TD1, ...)
    SC-CMORE tag/comment list as plain ASCII CSV:  name,TYPE,address

Because the ladder-instruction encoding is only partially understood (the
operand-to-mnemonic binding and grid positions are not fully decoded), the
decoder reports three things with full confidence:
  1. project name + section layout
  2. the tag list (name / type / address) from SC-CMORE
  3. rung comments (RTF -> plain text) and the instruction mnemonic +
     operand vocabulary actually used in the program

Everything else is surfaced as "opaque" rather than guessed.
"""
import re
import struct

SECTIONS = [b"SC-PRJ", b"SC-NICK", b"SC-DVIEW", b"SC-SCR", b"SC-CMORE", b"SC-PLC"]

# Known CLICK ladder instruction mnemonics (from the AutomationDirect corpus).
# Anything not in this set is reported separately as noise/constants.
KNOWN_INSTRUCTIONS = {
    "ContactNO", "ContactNC", "Out", "Set", "Rst", "Tmr", "Cnt", "Compare",
    "Copy", "Math", "Edge", "For", "Next", "Call", "Return", "End",
    "RD", "SD", "SubCalc", "SubConvertAll", "SubStaticText",
}


# ── low-level helpers ──────────────────────────────────────────────────────
def _sections(data):
    """Return an ordered list of (name, offset) for each section marker."""
    out = []
    for m in SECTIONS:
        i = data.find(m)
        if i >= 0:
            out.append((m.decode("latin1"), i))
    out.sort(key=lambda t: t[1])
    return out


def _utf16le(buf):
    """Decode a buffer as UTF-16LE, dropping the odd leading byte if present."""
    if not buf:
        return ""
    if len(buf) % 2 == 1:
        buf = buf[1:]
    return buf.decode("utf-16-le", "replace")


def _length_prefixed_strings(buf):
    """Scan for [len byte][UTF-16LE bytes] strings; return (offset, text)."""
    out = []
    n = len(buf)
    i = 0
    while i < n:
        L = buf[i]
        if 3 <= L <= 200 and i + 1 + L <= n:
            # The length byte counts the UTF-16LE payload PLUS a null
            # terminator byte, so the payload is always L-1 bytes (even).
            raw = buf[i + 1:i + 1 + L]  # L counts payload + null terminator
            raw = raw[:len(raw) - 1]  # drop the null terminator
            try:
                s = raw.decode("utf-16-le")
                # require >= 2 printable chars to skip single-char/null noise
                printable = [c for c in s if 32 <= ord(c) < 127]
                if len(printable) >= 2 and all(
                        c in "\x00" or 32 <= ord(c) < 127 for c in s):
                    out.append((i, s.rstrip("\x00")))
                    i += 1 + L
                    continue
            except UnicodeDecodeError:
                pass
        i += 1
    return out


def rtf_to_text(raw):
    """Strip RTF control words to plain text (best-effort)."""
    s = raw.decode("latin1", "replace")
    s = re.sub(r"\\par[d]?\s?", "\n", s)
    s = re.sub(r"\\'[0-9a-fA-F]{2}", " ", s)  # hex escapes -> space
    s = re.sub(r"\\[a-zA-Z]+[0-9]*\s?", "", s)  # control words
    s = s.replace("{", "").replace("}", "").replace("\\", "")
    # collapse the font-table prefix ("Arial;" etc.)
    s = re.sub(r"^\s*[A-Za-z]+;", "", s)
    return s.strip()


# ── public API ─────────────────────────────────────────────────────────────
def decode(data):
    """Decode a .ckp byte string into a structured dict."""
    if not isinstance(data, (bytes, bytearray)):
        return {"error": "expected bytes"}

    result = {
        "format": "CLICK .ckp (proprietary binary, reverse-engineered)",
        "size": len(data),
        "magic": data[:4].hex(" "),
        "sections": [],
        "project_name": None,
        "tags": [],
        "rung_comments": [],
        "instructions": [],
        "operand_vocabulary": [],
    }

    secs = _sections(data)
    result["sections"] = [{"name": n, "offset": o} for n, o in secs]

    # compute section bounds for slicing
    bounds = {}
    for i, (n, o) in enumerate(secs):
        end = secs[i + 1][1] if i + 1 < len(secs) else len(data)
        bounds[n] = (o, end)

    # project name: the title is the \\cf1-highlighted line in the first
    # RTF comment (e.g. "Two Button Latch Example Program"). Fall back to the
    # filename if no title is found.
    if "SC-SCR" in bounds:
        o, e = bounds["SC-SCR"]
        seg = data[o + 24:e]
        m = re.search(rb"\\cf1\s*([A-Za-z0-9 _\-\.]{2,80})\\cf0", seg)
        if m:
            result["project_name"] = m.group(1).decode("latin1").strip()

    # tag list from SC-CMORE (plain ASCII CSV). The CSV starts after a
    # variable-length header; locate it by the first well-formed tag line.
    if "SC-CMORE" in bounds:
        o, e = bounds["SC-CMORE"]
        seg = data[o + 8:e]  # skip the 8-byte marker, scan for CSV start
        txt = seg.decode("latin1", "replace")
        for line in txt.splitlines():
            line = line.strip()
            if not line or "," not in line:
                continue
            parts = [p.strip() for p in line.split(",")]
            if len(parts) >= 3 and parts[1] and parts[2]:
                # skip header residue: a real tag name has no leading NULs
                name = parts[0].replace("\x00", "").strip()
                name = re.sub(r"[^\x20-\x7e]", "", name)
                if not name:
                    continue
                result["tags"].append({
                    "name": name,
                    "type": parts[1],
                    "address": parts[2],
                })

    # ladder program from SC-SCR
    if "SC-SCR" in bounds:
        o, e = bounds["SC-SCR"]
        seg = data[o + 24:e]

        # RTF rung comments
        for r in re.findall(rb"\{.*?\\viewkind4.*?\}", seg, re.S):
            t = rtf_to_text(r)
            if t:
                result["rung_comments"].append(t)

        # instruction mnemonics + operands (UTF-16LE)
        mnemonics = set()
        operands = set()
        for _, s in _length_prefixed_strings(seg):
            if re.fullmatch(r"[A-Z][A-Za-z]{1,20}", s):
                mnemonics.add(s)
            elif re.fullmatch(r"(?:X|Y|C|T|CT|SC|DS|DD|DF|DH|SD|TD|TXT)\d{1,4}", s):
                operands.add(s)
        result["instructions"] = sorted(m for m in mnemonics if m in KNOWN_INSTRUCTIONS)
        result["unknown_mnemonics"] = sorted(m for m in mnemonics if m not in KNOWN_INSTRUCTIONS)
        result["operand_vocabulary"] = sorted(operands)

    return result


def decode_file(path):
    """Convenience wrapper: decode a .ckp file on disk."""
    import os
    with open(path, "rb") as fh:
        data = fh.read()
    r = decode(data)
    if not r.get("project_name"):
        base = os.path.splitext(os.path.basename(path))[0]
        r["project_name"] = base or None
        r["project_name_source"] = "filename"
    else:
        r["project_name_source"] = "rtf_title"
    return r


if __name__ == "__main__":
    import sys
    import json
    for p in sys.argv[1:]:
        r = decode_file(p)
        print(json.dumps(r, indent=2))
