"""templates.py — loads schemas.json and indexes the tooldocs/ blueprints.

The line ranges reported to the model are computed here at startup by scanning
tooldocs/ for '## <template_id>' headings. They are never hardcoded: a
hardcoded range drifts the first time anyone edits a blueprint, and the model
then reads the wrong section with total confidence.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

TOOL_DIR = Path(__file__).resolve().parent
SCHEMAS_PATH = TOOL_DIR / "schemas.json"
TOOLDOCS_DIR = TOOL_DIR / "tooldocs"

# '## incident_postmortem — Incident Postmortem (RCA)'
# The heading format is a contract between the blueprints and this parser:
# a blueprint section MUST start with '## ' followed by the template id.
_HEADING = re.compile(r"^##\s+([a-z0-9_]+)\b")


def _load_schemas() -> dict:
    with open(SCHEMAS_PATH, "r", encoding="utf-8") as fh:
        return json.load(fh)


_SCHEMAS = _load_schemas()
TEMPLATES: dict = _SCHEMAS["templates"]
PLACEHOLDERS: list = _SCHEMAS.get("placeholders", [])


def _scan_blueprints() -> dict:
    """Map template_id -> {doc, start, end, line_count} from tooldocs/.

    start/end are 0-based and end is exclusive, matching cv_get_lines(name,
    start, end) — which is what the model will call.
    """
    found: dict = {}
    if not TOOLDOCS_DIR.is_dir():
        return found

    for path in sorted(TOOLDOCS_DIR.glob("*.md")):
        doc_name = f"tool-docsmith-{path.name}"
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue

        headings: list[tuple[int, str]] = []
        for idx, line in enumerate(lines):
            m = _HEADING.match(line)
            if m:
                headings.append((idx, m.group(1)))

        for i, (start, tid) in enumerate(headings):
            if tid not in TEMPLATES:
                continue
            end = headings[i + 1][0] if i + 1 < len(headings) else len(lines)
            # Trim trailing blank lines so the range ends on content.
            while end > start + 1 and not lines[end - 1].strip():
                end -= 1
            found[tid] = {
                "doc": doc_name,
                "start": start,
                "end": end,
                "line_count": len(lines),
            }
    return found


_BLUEPRINTS = _scan_blueprints()


def blueprint_location(template_id: str) -> dict | None:
    """Where the blueprint for a template lives, or None if not written yet."""
    return _BLUEPRINTS.get(template_id)


def template_ids() -> list[str]:
    return sorted(TEMPLATES.keys())


def get(template_id: str) -> dict | None:
    return TEMPLATES.get(template_id)


def required_keys(template_id: str) -> list[str]:
    t = TEMPLATES.get(template_id)
    if not t:
        return []
    return [s["key"] for s in t["sections"] if s["required"]]


def all_keys(template_id: str) -> list[str]:
    t = TEMPLATES.get(template_id)
    if not t:
        return []
    return [s["key"] for s in t["sections"]]


def section(template_id: str, key: str) -> dict | None:
    t = TEMPLATES.get(template_id)
    if not t:
        return None
    for s in t["sections"]:
        if s["key"] == key:
            return s
    return None


def skeleton(template_id: str) -> dict:
    """A fill-ready sections dict: every required key, with a prompt value.

    This is the safety net for a model that never reads a tooldoc — it can
    still get the structure exactly right.
    """
    t = TEMPLATES.get(template_id)
    if not t:
        return {}
    out: dict = {}
    for s in t["sections"]:
        if not s["required"]:
            continue
        if s["table"]:
            cols = " | ".join(s["columns"])
            sep = " | ".join("---" for _ in s["columns"])
            out[s["key"]] = (
                f"## {s['title']}\n"
                f"| {cols} |\n"
                f"| {sep} |\n"
                + "| " + " | ".join("value" for _ in s["columns"]) + " |"
            )
        else:
            out[s["key"]] = f"## {s['title']}\nWrite {s['min_words']}+ words here."
    return out


def list_payload(category: str | None = None) -> dict:
    """The list_templates result.

    Deliberately slim: id, name, desc, doc, lines. Measured at ~7.4 KB for all
    32, comfortably under SONG's 8000-char inline limit — above that the result
    is stashed into a CodeView workspace and the model never sees the list.
    """
    rows = []
    for tid in template_ids():
        t = TEMPLATES[tid]
        if category and t.get("category") != category:
            continue
        bp = _BLUEPRINTS.get(tid)
        row = {
            "id": tid,
            "name": t["name"],
            "desc": t["description"],
            "doc": t["doc"],
        }
        if bp:
            row["lines"] = f"{bp['start']}-{bp['end']}"
        rows.append(row)
    return {"templates": rows, "count": len(rows)}


def info_payload(template_id: str) -> dict:
    """The get_template_info result — everything needed to draft correctly."""
    t = TEMPLATES.get(template_id)
    if not t:
        return {}
    bp = _BLUEPRINTS.get(template_id)
    required = [s["key"] for s in t["sections"] if s["required"]]
    optional = [s["key"] for s in t["sections"] if not s["required"]]
    tables = [
        {"section": s["key"], "columns": s["columns"]}
        for s in t["sections"] if s["table"]
    ]
    out = {
        "template_id": template_id,
        "name": t["name"],
        "category": t["category"],
        "description": t["description"],
        "blueprint_doc": t["doc"],
        "required_sections": required,
        "optional_sections": optional,
        "required_tables": tables,
        "section_order": [s["key"] for s in t["sections"] if s["required"]],
        "mandatory_intake_questions": t["mandatory_intake_questions"],
        "limits": t["limits"],
        "skeleton": skeleton(template_id),
    }
    if bp:
        out["blueprint_lines"] = f"{bp['start']}-{bp['end']}"
    return out


def self_check() -> dict:
    """Verify schemas.json and tooldocs/ agree. Dev-only action.

    Catches drift that would otherwise silently mislead a model: a template
    with no blueprint, a blueprint with no schema entry, a table section with
    no columns, a heading the parser cannot read.
    """
    problems: list[str] = []

    missing_blueprint = [tid for tid in template_ids() if tid not in _BLUEPRINTS]
    for tid in missing_blueprint:
        problems.append(f"template '{tid}' has no '## {tid}' heading in tooldocs/")

    orphan_headings = [
        tid for tid in _BLUEPRINTS if tid not in TEMPLATES
    ]
    # Not an error: 05-writing-style-rules.md and the router index may use
    # '## ' headings for their own structure. Only report ids that look like
    # template ids but are not in schemas.json.
    suspicious = [tid for tid in orphan_headings if "_" in tid]
    for tid in suspicious:
        problems.append(f"tooldocs heading '## {tid}' has no entry in schemas.json")

    for tid in template_ids():
        t = TEMPLATES[tid]
        keys = [s["key"] for s in t["sections"]]
        if len(keys) != len(set(keys)):
            problems.append(f"template '{tid}' has duplicate section keys")
        if not any(s["required"] for s in t["sections"]):
            problems.append(f"template '{tid}' has no required sections")
        for s in t["sections"]:
            if s["table"] and len(s["columns"]) < 2:
                problems.append(
                    f"template '{tid}' section '{s['key']}' is table-mandatory "
                    f"but has fewer than 2 columns"
                )
            if s["table"] and not s["columns"]:
                problems.append(
                    f"template '{tid}' section '{s['key']}' has table=true with no columns"
                )
            if s["min_words"] <= 0:
                problems.append(
                    f"template '{tid}' section '{s['key']}' has min_words <= 0"
                )
        lim = t["limits"]
        floor = sum(s["min_words"] for s in t["sections"] if s["required"])
        if floor > lim["min_total_words"]:
            problems.append(
                f"template '{tid}': section minimums sum to {floor}, above "
                f"min_total_words {lim['min_total_words']}"
            )
        if lim["min_total_words"] > lim["max_total_words"]:
            problems.append(f"template '{tid}': min_total_words > max_total_words")
        if not t["mandatory_intake_questions"]:
            problems.append(f"template '{tid}' has no mandatory_intake_questions")

    docs = sorted(p.name for p in TOOLDOCS_DIR.glob("*.md")) if TOOLDOCS_DIR.is_dir() else []

    return {
        "ok": not problems,
        "templates": len(TEMPLATES),
        "blueprints_found": len(_BLUEPRINTS),
        "missing_blueprint": missing_blueprint,
        "tooldocs": docs,
        "tooldocs_count": len(docs),
        "problems": problems,
    }
