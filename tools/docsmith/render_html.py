"""render_html.py — a self-contained, print-ready HTML document.

One file, no external assets: inline <style>, system font stack, @page margins,
repeating table headers. Open it in a browser to preview, Ctrl-P to get a PDF.
That is the "I need a PDF" path without shipping a PDF library.
"""

from __future__ import annotations

import html
import re

import render_md
import templates as T
import validate as V

_CSS = """
:root { --ink:#1a1a1a; --muted:#5b6470; --rule:#d7dce2; --head:#f2f5f8; --accent:#1f3a5f; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  margin: 0 auto; padding: 48px 56px 72px; max-width: 860px;
  font-family: "Segoe UI", Roboto, -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif;
  font-size: 15px; line-height: 1.55; color: var(--ink); background: #fff;
}
h1 {
  font-size: 26px; line-height: 1.2; margin: 0 0 4px; letter-spacing: -0.01em;
  padding-bottom: 12px; border-bottom: 3px solid var(--accent);
}
h2 { font-size: 18px; margin: 32px 0 10px; color: var(--accent); page-break-after: avoid; }
h3 { font-size: 15px; margin: 22px 0 8px; page-break-after: avoid; }
h4 { font-size: 14px; margin: 18px 0 6px; color: var(--muted); page-break-after: avoid; }
p { margin: 0 0 12px; }
ul, ol { margin: 0 0 14px; padding-left: 24px; }
li { margin-bottom: 5px; }
table.meta {
  width: 100%; border-collapse: collapse; margin: 18px 0 28px;
  font-size: 13px; border-top: 1px solid var(--rule); border-bottom: 1px solid var(--rule);
}
table.meta th {
  text-align: left; font-weight: 600; color: var(--muted); white-space: nowrap;
  padding: 7px 16px 7px 0; width: 1%; vertical-align: top;
}
table.meta td { padding: 7px 0; }
table.data {
  width: 100%; border-collapse: collapse; margin: 14px 0 22px; font-size: 13.5px;
}
table.data thead { display: table-header-group; }
table.data th {
  background: var(--head); text-align: left; font-weight: 600;
  padding: 9px 11px; border: 1px solid var(--rule); border-bottom: 2px solid var(--accent);
}
table.data td { padding: 8px 11px; border: 1px solid var(--rule); vertical-align: top; }
table.data tbody tr:nth-child(even) td { background: #fafbfc; }
code { font-family: "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace; font-size: 13px;
       background: #f3f5f8; padding: 1px 4px; border-radius: 3px; }
blockquote { margin: 14px 0; padding: 2px 0 2px 16px; border-left: 3px solid var(--rule); color: var(--muted); }
hr { border: 0; border-top: 1px solid var(--rule); margin: 26px 0; }
@page { size: A4; margin: 18mm 16mm; }
@media print {
  body { padding: 0; max-width: none; font-size: 11pt; }
  h2, h3, h4 { page-break-after: avoid; }
  table.data, table.meta { page-break-inside: auto; }
  table.data tr { page-break-inside: avoid; }
  a { color: inherit; text-decoration: none; }
}
"""

_INLINE = [
    (re.compile(r"\*\*(.+?)\*\*"), r"<strong>\1</strong>"),
    (re.compile(r"(?<!\*)\*(?!\s)(.+?)(?<!\s)\*(?!\*)"), r"<em>\1</em>"),
    (re.compile(r"`(.+?)`"), r"<code>\1</code>"),
]


def _inline(text: str) -> str:
    out = html.escape(text, quote=False)
    for pattern, repl in _INLINE:
        out = pattern.sub(repl, out)
    return out


def _table_html(table: dict) -> str:
    head = "".join(f"<th>{_inline(c)}</th>" for c in table["header"])
    body_rows = []
    for row in table["rows"]:
        cells = "".join(f"<td>{_inline(c)}</td>" for c in row)
        body_rows.append(f"<tr>{cells}</tr>")
    body = "\n".join(body_rows)
    return (
        f'<table class="data">\n<thead>\n<tr>{head}</tr>\n</thead>\n'
        f"<tbody>\n{body}\n</tbody>\n</table>"
    )


def _body_html(text: str) -> str:
    """Convert one section's markdown into HTML blocks."""
    lines = (text or "").splitlines()
    tables = V.find_tables(text)
    # Table start line -> table dict, so we can skip their raw lines.
    table_starts = {t["start"]: t for t in tables}
    skip_until = -1

    out: list[str] = []
    list_kind: str | None = None
    para: list[str] = []

    def flush_para():
        nonlocal para
        if para:
            out.append(f"<p>{_inline(' '.join(para).strip())}</p>")
            para = []

    def close_list():
        nonlocal list_kind
        if list_kind:
            out.append(f"</{list_kind}>")
            list_kind = None

    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if i <= skip_until:
            i += 1
            continue

        if i in table_starts:
            flush_para()
            close_list()
            tbl = table_starts[i]
            out.append(_table_html(tbl))
            skip_until = i + 1 + len(tbl["rows"])
            i += 1
            continue

        if not stripped:
            flush_para()
            close_list()
            i += 1
            continue

        m = re.match(r"^(#{1,6})\s+(.*)$", stripped)
        if m:
            flush_para()
            close_list()
            # The section title takes <h2>, so headings inside a section map
            # one level down: '##' -> <h3>, '###' -> <h4>.
            level = min(len(m.group(1)) + 1, 6)
            out.append(f"<h{level}>{_inline(m.group(2))}</h{level}>")
            i += 1
            continue

        if re.match(r"^[-*+]\s+", stripped):
            flush_para()
            if list_kind != "ul":
                close_list()
                out.append("<ul>")
                list_kind = "ul"
            item = re.sub(r"^[-*+]\s+", "", stripped)
            out.append(f"<li>{_inline(item)}</li>")
            i += 1
            continue

        if re.match(r"^\d+\.\s+", stripped):
            flush_para()
            if list_kind != "ol":
                close_list()
                out.append("<ol>")
                list_kind = "ol"
            item = re.sub(r"^\d+\.\s+", "", stripped)
            out.append(f"<li>{_inline(item)}</li>")
            i += 1
            continue

        if stripped in ("---", "***", "___"):
            flush_para()
            close_list()
            out.append("<hr>")
            i += 1
            continue

        para.append(stripped)
        i += 1

    flush_para()
    close_list()
    return "\n".join(out)


def render(template_id: str, title: str, metadata: dict | None,
           sections: dict) -> str:
    spec = T.get(template_id) or {}
    doc_title = title or spec.get("name", "Document")

    meta_html = ""
    rows = render_md.metadata_rows(metadata)
    if rows:
        trs = "".join(
            f"<tr><th>{_inline(label)}</th><td>{_inline(value)}</td></tr>"
            for label, value in rows
        )
        meta_html = f'<table class="meta">\n{trs}\n</table>'

    blocks: list[str] = []
    for s in spec.get("sections", []):
        key = s["key"]
        body = str(sections.get(key, "") or "").strip()
        if not body:
            continue
        first = body.splitlines()[0].strip()
        inner = _body_html(body)
        if first.startswith("#"):
            # The section supplies its own heading; don't duplicate it.
            blocks.append(inner)
        else:
            blocks.append(f"<h2>{_inline(s['title'])}</h2>\n{inner}")

    return (
        "<!DOCTYPE html>\n"
        '<html lang="en">\n<head>\n'
        '<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f"<title>{html.escape(doc_title)}</title>\n"
        f"<style>{_CSS}</style>\n"
        "</head>\n<body>\n"
        f"<h1>{html.escape(doc_title)}</h1>\n"
        f"{meta_html}\n"
        + "\n".join(blocks)
        + "\n</body>\n</html>\n"
    )
