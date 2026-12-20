"""render_docx.py — the python-docx renderer.

Parses the Markdown inside each section into real Word elements: heading
styles, bullet and numbered lists, inline bold/italic runs, and styled tables
with shaded header rows.

python-docx is imported lazily. It depends on lxml (a C extension), which has
no Android wheel — so the tool degrades to html/md there rather than failing
to start. See docsmith.py: docx_available().
"""

from __future__ import annotations

import re

import render_md
import templates as T
import validate as V

# Imported lazily by the caller and injected; see _docx().
docx = None


class DocxUnavailable(RuntimeError):
    """python-docx is not importable in this environment."""


def _docx():
    global docx
    if docx is None:
        try:
            import docx as _docx  # noqa: N813
        except Exception as exc:  # ImportError, or an lxml load failure
            raise DocxUnavailable(str(exc)) from exc
        docx = _docx
    return docx


# ── low-level XML helpers (python-docx has no public API for these) ──────────

def _shade_cell(cell, hex_fill: str):
    """Set a cell's background fill."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tc_pr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), hex_fill)
    tc_pr.append(shd)


def _set_cell_padding(cell, top=60, bottom=60, left=90, right=90):
    """Set cell margins in twips (1/20 of a point)."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tc_pr = cell._tc.get_or_add_tcPr()
    mar = OxmlElement("w:tcMar")
    for tag, val in (("top", top), ("bottom", bottom),
                     ("start", left), ("end", right)):
        node = OxmlElement(f"w:{tag}")
        node.set(qn("w:w"), str(val))
        node.set(qn("w:type"), "dxa")
        mar.append(node)
    tc_pr.append(mar)


def _set_repeat_header(row):
    """Mark a table row as a repeating header across pages."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tr_pr = row._tr.get_or_add_trPr()
    header = OxmlElement("w:tblHeader")
    header.set(qn("w:val"), "true")
    tr_pr.append(header)


def _add_page_number_footer(section):
    """Insert 'Page N' into the footer using a PAGE field."""
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    footer = section.footer
    paragraph = footer.paragraphs[0] if footer.paragraphs else footer.add_paragraph()
    paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER

    run = paragraph.add_run("Page ")
    run.font.size = _docx().shared.Pt(8.5)
    run.font.color.rgb = _docx().shared.RGBColor(0x5B, 0x64, 0x70)

    field = OxmlElement("w:fldSimple")
    field.set(qn("w:instr"), "PAGE")
    inner_run = OxmlElement("w:r")
    inner_text = OxmlElement("w:t")
    inner_text.text = "1"
    inner_run.append(inner_text)
    field.append(inner_run)
    paragraph._p.append(field)


def _set_table_borders(table, color="D7DCE2", size=4):
    """Give a table explicit single borders on every edge."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    tbl_pr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement(f"w:{edge}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), str(size))
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), color)
        borders.append(el)
    tbl_pr.append(borders)


# ── inline markdown → runs ───────────────────────────────────────────────────

_BOLD_ITALIC = re.compile(r"(\*\*\*.+?\*\*\*|\*\*.+?\*\*|(?<!\*)\*(?!\s).+?(?<!\s)\*(?!\*))")


def _add_runs(paragraph, text: str):
    """Add text to a paragraph, honouring **bold**, *italic*, and `code`."""
    # Split on bold/italic markers first; handle code spans inside each part.
    for chunk in _BOLD_ITALIC.split(text):
        if not chunk:
            continue
        bold = italic = False
        body = chunk
        if chunk.startswith("***") and chunk.endswith("***") and len(chunk) > 6:
            bold = italic = True
            body = chunk[3:-3]
        elif chunk.startswith("**") and chunk.endswith("**") and len(chunk) > 4:
            bold = True
            body = chunk[2:-2]
        elif chunk.startswith("*") and chunk.endswith("*") and len(chunk) > 2:
            italic = True
            body = chunk[1:-1]

        for part in re.split(r"(`[^`]+`)", body):
            if not part:
                continue
            if part.startswith("`") and part.endswith("`") and len(part) > 2:
                run = paragraph.add_run(part[1:-1])
                run.font.name = "Consolas"
                run.font.size = _docx().shared.Pt(9.5)
            else:
                run = paragraph.add_run(part)
            run.bold = bold or None
            run.italic = italic or None


# ── block level ──────────────────────────────────────────────────────────────

def _add_table(document, table_data: dict):
    header = table_data["header"]
    rows = table_data["rows"]
    table = document.add_table(rows=1, cols=len(header))
    table.style = "Table Grid"
    _set_table_borders(table)

    hdr = table.rows[0]
    _set_repeat_header(hdr)
    for i, text in enumerate(header):
        cell = hdr.cells[i]
        cell.text = ""
        para = cell.paragraphs[0]
        run = para.add_run(text)
        run.bold = True
        run.font.size = _docx().shared.Pt(9.5)
        _shade_cell(cell, "F2F5F8")
        _set_cell_padding(cell)

    for row in rows:
        cells = table.add_row().cells
        for i, text in enumerate(row[: len(header)]):
            cell = cells[i]
            cell.text = ""
            para = cell.paragraphs[0]
            _add_runs(para, text)
            for run in para.runs:
                run.font.size = _docx().shared.Pt(9.5)
            _set_cell_padding(cell)

    # A little air after the table.
    document.add_paragraph()
    return table


def _add_body(document, text: str):
    """Render one section's markdown body into the document."""
    lines = (text or "").splitlines()
    tables = V.find_tables(text)
    table_starts = {t["start"]: t for t in tables}
    skip_until = -1
    para_lines: list[str] = []

    def flush():
        nonlocal para_lines
        if para_lines:
            p = document.add_paragraph()
            _add_runs(p, " ".join(para_lines).strip())
            para_lines = []

    i = 0
    while i < len(lines):
        line = lines[i]
        stripped = line.strip()

        if i <= skip_until:
            i += 1
            continue

        if i in table_starts:
            flush()
            tbl = table_starts[i]
            _add_table(document, tbl)
            skip_until = i + 1 + len(tbl["rows"])
            i += 1
            continue

        if not stripped:
            flush()
            i += 1
            continue

        m = re.match(r"^(#{1,6})\s+(.*)$", stripped)
        if m:
            flush()
            # The section title takes Heading 1, so headings inside a section
            # map one level down: '##' -> Heading 2, '###' -> Heading 3.
            level = len(m.group(1))
            heading_level = min(level, 4)
            document.add_heading(m.group(2).strip(), level=heading_level)
            i += 1
            continue

        if re.match(r"^[-*+]\s+", stripped):
            flush()
            p = document.add_paragraph(style="List Bullet")
            _add_runs(p, re.sub(r"^[-*+]\s+", "", stripped))
            i += 1
            continue

        if re.match(r"^\d+\.\s+", stripped):
            flush()
            p = document.add_paragraph(style="List Number")
            _add_runs(p, re.sub(r"^\d+\.\s+", "", stripped))
            i += 1
            continue

        para_lines.append(stripped)
        i += 1

    flush()


# ── public ───────────────────────────────────────────────────────────────────

def render(template_id: str, title: str, metadata: dict | None,
           sections: dict) -> bytes:
    """Render to .docx and return the file bytes."""
    d = _docx()
    spec = T.get(template_id) or {}
    doc_title = title or spec.get("name", "Document")

    document = d.Document()

    # Base typography.
    normal = document.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = d.shared.Pt(10.5)

    # Title banner.
    heading = document.add_heading(doc_title, level=0)
    for run in heading.runs:
        run.font.size = d.shared.Pt(22)
        run.font.color.rgb = d.shared.RGBColor(0x1F, 0x3A, 0x5F)

    # Metadata grid — only non-empty fields.
    rows = render_md.metadata_rows(metadata)
    if rows:
        meta = document.add_table(rows=0, cols=2)
        for label, value in rows:
            cells = meta.add_row().cells
            cells[0].text = ""
            run = cells[0].paragraphs[0].add_run(label)
            run.bold = True
            run.font.size = d.shared.Pt(9)
            run.font.color.rgb = d.shared.RGBColor(0x5B, 0x64, 0x70)
            cells[1].text = ""
            vrun = cells[1].paragraphs[0].add_run(value)
            vrun.font.size = d.shared.Pt(9)
        document.add_paragraph()

    for s in spec.get("sections", []):
        key = s["key"]
        body = str(sections.get(key, "") or "").strip()
        if not body:
            continue
        first = body.splitlines()[0].strip()
        if first.startswith("#"):
            _add_body(document, body)
        else:
            document.add_heading(s["title"], level=1)
            _add_body(document, body)

    _add_page_number_footer(document.sections[0])

    import io
    buf = io.BytesIO()
    document.save(buf)
    return buf.getvalue()
