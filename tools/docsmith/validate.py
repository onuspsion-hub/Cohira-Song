"""validate.py — the guardrails.

Inspects a sections dict *before* anything is rendered or written. Every
rejection carries a `hint` that names the exact fix, because the model is
expected to self-correct from it without re-reading any documentation.

Ordering matters: one error at a time, most-fundamental first. A small model
handed five problems at once fixes none of them. So the checks run

    keys -> tables -> placeholders -> length

and the first failure is returned with as much specific detail as we have.
"""

from __future__ import annotations

import re

import templates as T

# A pipe table: a header row, a separator row, then data rows.
_TABLE_SEP = re.compile(r"^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$")

# Inline markdown that should not count toward a word total.
_MD_NOISE = re.compile(r"(\*\*|__|\*|_|`|#+|^\s*[-*+]\s+|^\s*\d+\.\s+|^\s*>\s*)", re.MULTILINE)

_WORD = re.compile(r"[A-Za-z0-9][A-Za-z0-9'\-]*")

# Whole-cell placeholder values that are never acceptable as a table cell.
_BARE_NA = {"n/a", "na", "tbd", "tbc", "xxx", "none", "todo", "-", "--"}


def _strip_markdown(text: str) -> str:
    text = _MD_NOISE.sub(" ", text or "")
    # Table pipes and separators are structure, not prose.
    text = text.replace("|", " ")
    text = re.sub(r"-{3,}", " ", text)
    return text


def word_count(text: str) -> int:
    """Prose word count: markdown syntax and table pipes excluded."""
    return len(_WORD.findall(_strip_markdown(text)))


def _fail(error: str, hint: str, **extra) -> dict:
    out = {"valid": False, "error": error, "hint": hint}
    out.update(extra)
    return out


# ── table parsing ────────────────────────────────────────────────────────────

def _split_row(line: str) -> list[str]:
    """Split a pipe-table row into cells."""
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return [c.strip() for c in stripped.split("|")]


def find_tables(text: str) -> list[dict]:
    """Locate pipe tables in a section body.

    Returns [{header: [...], rows: [[...]], start: int}]. A table needs a
    header row followed immediately by a separator row; without the separator
    it is just text that happens to contain pipes.
    """
    lines = (text or "").splitlines()
    tables: list[dict] = []
    i = 0
    while i < len(lines) - 1:
        if "|" in lines[i] and _TABLE_SEP.match(lines[i + 1]):
            header = _split_row(lines[i])
            rows: list[list[str]] = []
            j = i + 2
            while j < len(lines) and "|" in lines[j] and lines[j].strip():
                if _TABLE_SEP.match(lines[j]):
                    j += 1
                    continue
                rows.append(_split_row(lines[j]))
                j += 1
            tables.append({"header": header, "rows": rows, "start": i})
            i = j
        else:
            i += 1
    return tables


def _norm_col(name: str) -> str:
    """Normalise a column header for comparison."""
    return re.sub(r"[^a-z0-9]+", " ", str(name or "").lower()).strip()


# ── the checks ───────────────────────────────────────────────────────────────

def _check_keys(template_id: str, spec: dict, sections: dict) -> dict | None:
    allowed = {s["key"] for s in spec["sections"]}
    unknown = [k for k in sections if k not in allowed]
    if unknown:
        return _fail(
            f"Unknown section key(s) for template '{template_id}': "
            + ", ".join(sorted(unknown)),
            hint=(
                f"'{template_id}' accepts exactly these keys: "
                + ", ".join(sorted(allowed))
                + ". Rename or remove the unknown key(s). "
                f"Call get_template_info('{template_id}') for a fill-ready skeleton."
            ),
            template_id=template_id,
            unknown_keys=sorted(unknown),
            valid_keys=sorted(allowed),
        )

    missing = [
        s["key"] for s in spec["sections"]
        if s["required"] and not str(sections.get(s["key"], "") or "").strip()
    ]
    if missing:
        return _fail(
            f"Missing required section(s) for template '{template_id}': "
            + ", ".join(missing),
            hint=(
                "Every required key must be present and non-empty. "
                f"Call get_template_info('{template_id}') and fill the skeleton it "
                "returns — its keys are exactly the required ones. "
                "Do not invent numbers to fill a section: if a fact is missing, "
                "ask the user for it instead."
            ),
            template_id=template_id,
            missing_sections=missing,
        )
    return None


def _check_tables(template_id: str, spec: dict, sections: dict) -> dict | None:
    for s in spec["sections"]:
        if not s["table"]:
            continue
        key = s["key"]
        if not s["required"] and not str(sections.get(key, "") or "").strip():
            continue
        body = str(sections.get(key, "") or "")
        expected = s["columns"]

        tables = find_tables(body)
        if not tables:
            sep = " | ".join("---" for _ in expected)
            cols = " | ".join(expected)
            return _fail(
                f"Section '{key}' must contain a Markdown pipe table with "
                f"columns: {' | '.join(expected)}",
                hint=(
                    f"Rewrite '{key}' as a pipe table. Line 1: | {cols} |  "
                    f"Line 2: | {sep} |  Then one row per item. "
                    "A table needs all three parts: header row, separator row, "
                    "and at least one data row. Do not put '|' inside cell text — "
                    "use ' / ' instead."
                ),
                template_id=template_id,
                section=key,
                expected_columns=expected,
                found_tables=0,
            )

        table = tables[0]
        header = table["header"]

        # Column count is the primary signal: a model that writes 3 headers
        # where 4 were required has dropped a column.
        if len(header) != len(expected):
            return _fail(
                f"Section '{key}' table has {len(header)} column(s) but "
                f"{len(expected)} are required: {' | '.join(expected)}",
                hint=(
                    f"Use exactly these {len(expected)} column headers, in this "
                    f"order: | {' | '.join(expected)} |. "
                    f"You wrote: | {' | '.join(header)} |."
                ),
                template_id=template_id,
                section=key,
                expected_columns=expected,
                found_columns=header,
            )

        if [_norm_col(h) for h in header] != [_norm_col(c) for c in expected]:
            return _fail(
                f"Section '{key}' table headers do not match the required columns",
                hint=(
                    f"Change the header row to exactly: | {' | '.join(expected)} |. "
                    f"You wrote: | {' | '.join(header)} |. "
                    "Headers must match in order; capitalisation is not checked."
                ),
                template_id=template_id,
                section=key,
                expected_columns=expected,
                found_columns=header,
            )

        if not table["rows"]:
            return _fail(
                f"Section '{key}' table has a header but no data rows",
                hint=(
                    "Add at least one row below the | --- | separator line. "
                    f"Each row needs {len(expected)} cells: "
                    f"| {' | '.join('value' for _ in expected)} |"
                ),
                template_id=template_id,
                section=key,
                expected_columns=expected,
            )

        # Ragged rows render badly; catch them here where we can explain it.
        for n, row in enumerate(table["rows"], start=1):
            if len(row) != len(expected):
                return _fail(
                    f"Section '{key}' table row {n} has {len(row)} cell(s) but "
                    f"{len(expected)} are required",
                    hint=(
                        f"Every data row needs exactly {len(expected)} cells. "
                        f"Row {n} is: | {' | '.join(row)} |. "
                        "If a value contains a '|', replace it with ' / '."
                    ),
                    template_id=template_id,
                    section=key,
                    expected_columns=expected,
                    bad_row=row,
                )
    return None


def _check_placeholders(template_id: str, spec: dict, sections: dict) -> dict | None:
    lowered = {p.lower() for p in T.PLACEHOLDERS}
    for s in spec["sections"]:
        key = s["key"]
        body = str(sections.get(key, "") or "")
        if not body:
            continue

        low = body.lower()
        for marker in T.PLACEHOLDERS:
            if marker.lower() in low:
                return _fail(
                    f"Section '{key}' contains the placeholder text '{marker}'",
                    hint=(
                        f"Replace '{marker}' with real content. If you do not have "
                        "the fact, do not invent it and do not leave a placeholder: "
                        "ask the user for it, or remove the whole sentence and say "
                        "so. Placeholders are rejected because they ship to the "
                        "reader looking like an unfinished draft."
                    ),
                    template_id=template_id,
                    section=key,
                    placeholder=marker,
                )

        # A bare "N/A" as an entire table cell is the same problem in disguise.
        for table in find_tables(body):
            for row in table["rows"]:
                for cell in row:
                    if cell.strip().lower() in _BARE_NA:
                        return _fail(
                            f"Section '{key}' has a table cell that is just "
                            f"'{cell.strip()}'",
                            hint=(
                                "A cell containing only N/A or a dash reads as "
                                "unfinished work. Either put the real value in, "
                                "or write what is true (for example "
                                "'Not applicable - out of scope') so the reader "
                                "knows it was considered."
                            ),
                            template_id=template_id,
                            section=key,
                        )
    return None


def _check_length(template_id: str, spec: dict, sections: dict) -> dict | None:
    for s in spec["sections"]:
        key = s["key"]
        body = str(sections.get(key, "") or "")
        if not body.strip():
            continue
        count = word_count(body)
        floor = s["min_words"]
        if count < floor:
            return _fail(
                f"Section '{key}' is too short: {count} word(s), minimum {floor}",
                hint=(
                    f"Expand '{key}' to at least {floor} words. "
                    "Add concrete detail - names, dates, numbers, or the specific "
                    "action - rather than padding with generalities. "
                    "If you cannot reach the minimum without inventing facts, "
                    "ask the user for the missing detail."
                ),
                template_id=template_id,
                section=key,
                word_count=count,
                min_words=floor,
            )

    total = sum(word_count(str(sections.get(s["key"], "") or ""))
                for s in spec["sections"])
    lim = spec["limits"]
    if total < lim["min_total_words"]:
        return _fail(
            f"Document is too short overall: {total} words, minimum "
            f"{lim['min_total_words']}",
            hint=(
                f"This template needs at least {lim['min_total_words']} words to "
                "be useful. Add substance to the sections that are thinnest - "
                "specific detail, not filler sentences."
            ),
            template_id=template_id,
            word_count=total,
            min_words=lim["min_total_words"],
        )
    if total > lim["max_total_words"]:
        return _fail(
            f"Document is too long: {total} words, maximum "
            f"{lim['max_total_words']}",
            hint=(
                f"Cut this down to {lim['max_total_words']} words or fewer. "
                "Remove repetition and restatement; keep the facts and the "
                "numbers. If the user genuinely needs a longer document, split "
                "it into two documents."
            ),
            template_id=template_id,
            word_count=total,
            max_words=lim["max_total_words"],
        )
    return None


# ── public entry point ───────────────────────────────────────────────────────

def validate(template_id: str, sections: dict) -> dict:
    """Validate a sections dict against a template.

    Returns {"valid": True, ...} or {"valid": False, "error": ..., "hint": ...}.
    Never raises — a validation verdict is data, not an exception.
    """
    if not template_id:
        return _fail(
            "No template_id supplied",
            hint="Call list_templates to see all 32 template ids, then pass one "
                 "as template_id.",
        )

    spec = T.get(template_id)
    if spec is None:
        return _fail(
            f"Unknown template_id '{template_id}'",
            hint="Call list_templates for the full list of valid template ids.",
            valid_template_ids=T.template_ids(),
        )

    if sections is None or not isinstance(sections, dict):
        return _fail(
            "sections must be an object of {section_key: markdown_text}",
            hint=(
                f"Call get_template_info('{template_id}') - it returns a "
                "skeleton object with exactly the right keys. Fill in the values "
                "and pass it as sections."
            ),
            template_id=template_id,
        )

    # Coerce non-string values (a model may pass a list or number).
    sections = {k: ("" if v is None else v if isinstance(v, str) else str(v))
                for k, v in sections.items()}

    for check in (_check_keys, _check_tables, _check_placeholders, _check_length):
        result = check(template_id, spec, sections)
        if result is not None:
            return result

    return {
        "valid": True,
        "template_id": template_id,
        "sections": len(sections),
        "word_count": sum(word_count(v) for v in sections.values()),
    }
