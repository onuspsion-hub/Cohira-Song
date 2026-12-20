#!/usr/bin/env python3
"""ladder_render.py - render a ladder program to SVG.

Draws classic two-rail ladder logic: left/right power rails, horizontal rungs,
series contacts, parallel OR branches, and output coils/blocks. Pure stdlib.
"""
import html

# ── geometry constants ──────────────────────────────────────────────────────
RAIL_L = 50.0          # left rail x
RAIL_R = 780.0         # right rail x
CONTACT_H = 18.0       # half-height of a contact symbol
RUNG_GAP = 64.0        # vertical gap between rung centerlines
RUNG_H = 42.0          # rung box height (for OR branches)
TOP = 40.0
BOTTOM = 40.0          # padding below last rung

COL = {
    "rail": "#1a1a2e",
    "wire": "#1a1a2e",
    "contact": "#0f4c81",
    "coil": "#c0392b",
    "block": "#2e7d32",
    "label": "#333333",
    "comment": "#888888",
}

_STYLE = (
    '<style>'
    '.ladder-rail{stroke:#1a1a2e;stroke-width:3}'
    '.ladder-wire{stroke:#1a1a2e;stroke-width:2}'
    '.ladder-contact{stroke:#0f4c81;stroke-width:2;fill:none}'
    '.ladder-coil{stroke:#c0392b;stroke-width:2;fill:none}'
    '.ladder-block{stroke:#2e7d32;stroke-width:2;fill:#f4fbf4}'
    '.ladder-tag{font:600 13px ui-monospace,monospace;fill:#333}'
    '.ladder-comment{font:italic 12px ui-sans-serif,sans-serif;fill:#888}'
    '.ladder-blocktext{font:600 12px ui-monospace,monospace;fill:#2e7d32}'
    '</style>'
)


def _esc(s):
    return html.escape(str(s))


def _wire(x1, y1, x2, y2):
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" class="ladder-wire"/>'


def _contact_no(x, y):
    # normally-open: two short parallel lines with a gap (open switch)
    g = CONTACT_H * 0.55
    return (f'<line x1="{x-g}" y1="{y-CONTACT_H}" x2="{x-g}" y2="{y+CONTACT_H}" class="ladder-contact"/>'
            f'<line x1="{x+g}" y1="{y-CONTACT_H}" x2="{x+g}" y2="{y+CONTACT_H}" class="ladder-contact"/>')


def _contact_nc(x, y):
    # normally-closed: diagonal slash across a closed line
    g = CONTACT_H * 0.55
    return (f'<line x1="{x-g}" y1="{y-CONTACT_H}" x2="{x-g}" y2="{y+CONTACT_H}" class="ladder-contact"/>'
            f'<line x1="{x+g}" y1="{y-CONTACT_H}" x2="{x+g}" y2="{y+CONTACT_H}" class="ladder-contact"/>'
            f'<line x1="{x-g}" y1="{y-CONTACT_H}" x2="{x+g}" y2="{y+CONTACT_H}" class="ladder-contact"/>')


def _contact_noe(x, y):
    # normally-open, edge (rising): add a small up-arrow
    g = CONTACT_H * 0.55
    base = _contact_no(x, y)
    return base + (f'<path d="M {x} {y+CONTACT_H} L {x-6} {y+CONTACT_H-8} L {x+6} {y+CONTACT_H-8} Z" '
                   f'fill="#0f4c81"/>')


def _contact_nce(x, y):
    g = CONTACT_H * 0.55
    base = _contact_nc(x, y)
    return base + (f'<path d="M {x} {y-CONTACT_H} L {x-6} {y-CONTACT_H+8} L {x+6} {y-CONTACT_H+8} Z" '
                   f'fill="#0f4c81"/>')


def _contact(kind, x, y):
    return {
        "NO": _contact_no, "NC": _contact_nc,
        "NOE": _contact_noe, "NCE": _contact_nce,
    }[kind](x, y)


def _tag(x, y, text, dy=CONTACT_H + 16):
    return f'<text x="{x}" y="{y+dy}" text-anchor="middle" class="ladder-tag">{_esc(text)}</text>'


def _coil(x, y, tag):
    # output coil: circle (two parens) with label
    r = CONTACT_H
    out = (f'<path d="M {x-4} {y} C {x-4} {y-r*0.9} {x+r*0.7} {y-r*0.9} {x+r*0.7} {y} '
           f'C {x+r*0.7} {y+r*0.9} {x-4} {y+r*0.9} {x-4} {y}" class="ladder-coil"/>')
    out += f'<text x="{x+r*0.7+2}" y="{y+4}" class="ladder-tag">({_esc(tag)})</text>'
    return out


def _block(x, y, kind, detail):
    # instruction block: rounded rect with mnemonic + detail
    w, h = 72.0, 40.0
    label = detail or kind
    text = kind if detail else kind
    out = (f'<rect x="{x}" y="{y-h/2}" width="{w}" height="{h}" rx="4" class="ladder-block"/>')
    out += f'<text x="{x+w/2}" y="{y-2}" text-anchor="middle" class="ladder-blocktext">{_esc(kind)}</text>'
    out += f'<text x="{x+w/2}" y="{y+14}" text-anchor="middle" class="ladder-tag">{_esc(label)}</text>'
    return out


def _block_wire(x, y):
    return _wire(x, y, x + 72.0, y)


def _render_logic(elem, x, y, parts):
    """Render one logic element at (x,y), advancing x."""
    if "or" in elem:
        return _render_or(elem["or"], x, y, parts)
    kind = elem.get("kind")
    if kind in CONTACT_KINDS:
        parts.append(_contact(kind, x, y))
        parts.append(_tag(x, y, elem.get("tag", "")))
        return x + CONTACT_H * 2.2
    return x  # blocks don't appear in logic path


def _render_or(branches, x0, y, parts):
    # Draw parallel branches between x0 and x1 (fixed width per branch).
    n = len(branches)
    per = 70.0
    x1 = x0 + per
    # vertical rails at start and end
    for i in range(n):
        yi = y - (n - 1) * RUNG_H * 0.5 + i * RUNG_H
        parts.append(_wire(x0, y, x0, yi))
        parts.append(_wire(x1, y, x1, yi))
        # contacts along this branch
        x = x0 + 12.0
        for sub in branches[i]:
            kind = sub.get("kind")
            if kind in CONTACT_KINDS:
                parts.append(_contact(kind, x, yi))
                parts.append(_tag(x, yi, sub.get("tag", ""), dy=14))
                x += CONTACT_H * 2.0
            else:
                x += 60.0
        parts.append(_wire(x0, yi, x1, yi))
    return x1


# import contact constants lazily to avoid circular import at module load
from ladder_model import CONTACT_KINDS


def render_program(prog, width=860):
    """Render a full program dict to an SVG string."""
    rungs = prog.get("rungs", [])
    title = prog.get("name", "program")
    ctrl = prog.get("controller", "?")

    parts = []
    # compute total height
    n = len(rungs)
    total_h = TOP + BOTTOM + max(n - 1, 0) * RUNG_GAP + RUNG_H

    parts.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" '
                 f'viewBox="0 0 {width} {total_h}" font-family="sans-serif">')
    parts.append(_STYLE)

    # header
    parts.append(f'<text x="{RAIL_L}" y="22" class="ladder-tag" style="font-size:16px">'
                 f'{_esc(title)} — {_esc(ctrl)}</text>')

    # rails
    parts.append(f'<line x1="{RAIL_L}" y1="{TOP}" x2="{RAIL_L}" y2="{total_h-BOTTOM}" class="ladder-rail"/>')
    parts.append(f'<line x1="{RAIL_R}" y1="{TOP}" x2="{RAIL_R}" y2="{total_h-BOTTOM}" class="ladder-rail"/>')

    for idx, rung in enumerate(rungs):
        y = TOP + RUNG_H * 0.5 + idx * RUNG_GAP
        # left lead-in
        parts.append(_wire(RAIL_L, y, RAIL_L + 24, y))

        x = RAIL_L + 24.0
        for elem in rung.get("logic", []):
            x = _render_logic(elem, x, y, parts)

        # connect to right rail via outputs
        out_start = RAIL_R - 120.0
        parts.append(_wire(x, y, out_start, y))
        ox = out_start
        for out in rung.get("outputs", []):
            kind = out.get("kind")
            if kind in ("OUT", "SET", "RST"):
                parts.append(_coil(ox, y, out.get("tag", "")))
                ox += 50.0
            else:
                detail = _block_detail(out)
                parts.append(_block(ox, y, kind, detail))
                ox += 80.0
        parts.append(_wire(ox, y, RAIL_R, y))

        # rung number + comment
        parts.append(f'<text x="10" y="{y+4}" class="ladder-tag" style="fill:#aaa">{idx+1}</text>')
        if rung.get("comment"):
            parts.append(f'<text x="{RAIL_L+24}" y="{y-CONTACT_H-6}" class="ladder-comment">'
                         f'// {_esc(rung["comment"])}</text>')

    parts.append('</svg>')
    return "".join(parts)


def _block_detail(out):
    kind = out.get("kind")
    if kind == "TMR":
        return f'{out.get("tag","")} {out.get("preset","")}'
    if kind == "CNT":
        return f'{out.get("tag","")} {out.get("preset","")}'
    if kind == "COMP":
        return f'{out.get("a","")}{out.get("op","")}{out.get("b","")}'
    if kind in ("ADD", "SUB", "MUL", "DIV"):
        return f'{out.get("a","")},{out.get("b","")}->{out.get("dest","")}'
    return ""
