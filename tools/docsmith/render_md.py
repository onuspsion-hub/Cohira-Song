"""render_md.py — assembles a flat Markdown document from sections.

The sections dict is already Markdown, so this is mostly assembly: title,
metadata block, then each section in schema order with consistent heading
levels.
"""

from __future__ import annotations

import templates as T

_META_LABELS = [
    ("author", "Author"),
    ("date", "Date"),
    ("document_id", "Document ID"),
    ("status", "Status"),
]


def metadata_rows(metadata: dict | None) -> list[tuple[str, str]]:
    """Non-empty metadata fields only, in a stable order.

    An empty field is omitted entirely rather than rendered as a blank row —
    a casual letter should not carry a bare 'Document ID:' line.
    """
    metadata = metadata or {}
    rows = []
    for key, label in _META_LABELS:
        value = str(metadata.get(key, "") or "").strip()
        if value:
            rows.append((label, value))
    # Any extra keys the caller supplied, sorted for determinism.
    known = {k for k, _ in _META_LABELS}
    for key in sorted(k for k in metadata if k not in known):
        value = str(metadata.get(key, "") or "").strip()
        if value:
            rows.append((key.replace("_", " ").title(), value))
    return rows


def _demote(text: str) -> str:
    """Push '## ' headings down one level for the markdown assembly.

    In the sections dict a '## ' heading is a subheading *within* a section.
    When assembling the whole document the section title takes the '## ' slot,
    so inner headings become '### '.
    """
    out = []
    for line in text.splitlines():
        if line.startswith("### "):
            out.append("#### " + line[4:])
        elif line.startswith("## "):
            out.append("### " + line[3:])
        else:
            out.append(line)
    return "\n".join(out)


def render(template_id: str, title: str, metadata: dict | None,
           sections: dict) -> str:
    spec = T.get(template_id) or {}
    parts: list[str] = []

    parts.append(f"# {title or spec.get('name', 'Document')}")
    parts.append("")

    rows = metadata_rows(metadata)
    if rows:
        for label, value in rows:
            parts.append(f"**{label}:** {value}  ")
        parts.append("")

    for s in spec.get("sections", []):
        key = s["key"]
        body = str(sections.get(key, "") or "").strip()
        if not body:
            continue
        # If the section body already opens with its own heading, keep it and
        # let it be the section title; otherwise add the schema title.
        first = body.splitlines()[0].strip()
        if first.startswith("#"):
            parts.append(_demote(body))
        else:
            parts.append(f"## {s['title']}")
            parts.append("")
            parts.append(_demote(body))
        parts.append("")

    return "\n".join(parts).rstrip() + "\n"
