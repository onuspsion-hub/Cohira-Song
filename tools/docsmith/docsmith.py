"""docsmith.py — the unified action table.

One entry point: docsmith.execute(action, params). Follows the SONG house
convention (same shape as aimail/mail_methods.py, blender, mtc).

Every recoverable failure returns {"error": ..., "hint": ...} so the model can
self-correct. JSON-RPC `error` is reserved for protocol faults, not for a
document that needs another pass.
"""

from __future__ import annotations

import logging
import re
from datetime import date

import library
import paths
import render_html
import render_md
import templates as T
import validate as V

logger = logging.getLogger("docsmith")

FORMATS = ("docx", "html", "md")


def _err(message: str, hint: str = "", **extra) -> dict:
    out = {"error": message}
    if hint:
        out["hint"] = hint
    out.update(extra)
    return out


# ── docx availability (probe-result discipline) ──────────────────────────────

_DOCX_STATE: dict | None = None


def docx_available() -> dict:
    """Probe python-docx, distinguishing 'absent' from 'could not check'.

    Per tools_windows_compat.md's central finding: a probe that cannot run must
    report its own inability, not a conclusion about the environment. So the
    three outcomes are kept distinct.
    """
    global _DOCX_STATE
    if _DOCX_STATE is not None:
        return _DOCX_STATE

    try:
        import docx  # noqa: F401
        version = getattr(docx, "__version__", "unknown")
        _DOCX_STATE = {"available": True, "version": version}
    except ImportError as exc:
        _DOCX_STATE = {
            "available": False,
            "reason": "python-docx is not installed",
            "detail": str(exc),
            "alternative": "html",
        }
    except Exception as exc:  # e.g. lxml present but fails to load
        _DOCX_STATE = {
            "available": False,
            "reason": "python-docx could not be loaded (its lxml dependency "
                      "may be missing or built for another platform)",
            "detail": str(exc),
            "alternative": "html",
            "could_not_check": True,
        }
    return _DOCX_STATE


# ── actions ──────────────────────────────────────────────────────────────────

def list_templates(category: str | None = None) -> dict:
    """List every template with its blueprint location."""
    payload = T.list_payload(category)
    if category and payload["count"] == 0:
        return _err(
            f"No templates in category '{category}'",
            hint="Omit category to list all 32 templates.",
            categories=sorted({t["category"] for t in T.TEMPLATES.values()}),
        )
    return payload


def get_template_info(template_id: str = "") -> dict:
    """Full structural requirements + a fill-ready sections skeleton."""
    if not template_id:
        return _err(
            "get_template_info requires a template_id",
            hint="Call list_templates first, then pass one of the ids it returns.",
            template_ids=T.template_ids(),
        )
    spec = T.get(template_id)
    if spec is None:
        return _err(
            f"Unknown template_id '{template_id}'",
            hint="Call list_templates for the full list of valid template ids.",
            template_ids=T.template_ids(),
        )
    payload = T.info_payload(template_id)
    payload["docx_available"] = docx_available()["available"]
    return payload


def validate_draft(template_id: str = "", sections: dict | None = None) -> dict:
    """Validate a draft without rendering it."""
    return V.validate(template_id, sections or {})


def _check_metadata(metadata: dict | None) -> dict:
    """Normalise metadata; warn (not fail) on a non-ISO date."""
    if metadata is None:
        return {}
    if not isinstance(metadata, dict):
        return {}
    out = dict(metadata)
    d = str(out.get("date", "") or "").strip()
    if d and not re.match(r"^\d{4}-\d{2}-\d{2}$", d):
        # Not fatal — the user may want "March 2026" — but flag it.
        out["_date_warning"] = (
            f"date '{d}' is not ISO YYYY-MM-DD; writing style rules ask for ISO"
        )
    return out


def render_document(template_id: str = "", title: str = "",
                    metadata: dict | None = None, sections: dict | None = None,
                    format: str = "docx", output_dir: str | None = None,
                    filename: str | None = None, force: bool = False) -> dict:
    """Validate, render, and write a document. Returns the saved path."""
    fmt = (format or "docx").lower().strip()
    if fmt not in FORMATS:
        return _err(
            f"Unknown format '{format}'",
            hint="Use one of: docx (default), html, md.",
            valid_formats=list(FORMATS),
        )

    if fmt == "docx":
        state = docx_available()
        if not state["available"]:
            return _err(
                f"Cannot render .docx: {state['reason']}",
                hint=(
                    "Use format=\"html\" instead - it is self-contained, previews "
                    "in any browser, and prints to PDF with Ctrl-P. "
                    "Or format=\"md\" for a plain Markdown file."
                ),
                format="docx",
                alternative="html",
                detail=state.get("detail", ""),
            )

    sections = sections if isinstance(sections, dict) else {}

    # The guardrail: no invalid document ever reaches disk.
    verdict = V.validate(template_id, sections)
    if not verdict.get("valid") and not force:
        return verdict

    spec = T.get(template_id)
    if spec is None:
        return _err(
            f"Unknown template_id '{template_id}'",
            hint="Call list_templates for the valid ids.",
            template_ids=T.template_ids(),
        )

    doc_title = (title or "").strip() or spec["name"]
    meta = _check_metadata(metadata)

    try:
        if fmt == "md":
            content = render_md.render(template_id, doc_title, meta, sections)
            data = content.encode("utf-8")
        elif fmt == "html":
            content = render_html.render(template_id, doc_title, meta, sections)
            data = content.encode("utf-8")
        else:
            import render_docx
            data = render_docx.render(template_id, doc_title, meta, sections)
    except Exception as exc:  # rendering itself failed — report, don't traceback
        logger.exception("render failed for %s", template_id)
        return _err(
            f"Rendering failed: {exc}",
            hint=(
                "The draft passed validation but could not be rendered. "
                "Try format=\"html\" or format=\"md\" to isolate whether the "
                "problem is in the .docx renderer."
            ),
            template_id=template_id,
            format=fmt,
        )

    # Destination.
    try:
        directory = paths.resolve_output_dir(output_dir)
    except Exception as exc:
        return _err(
            f"Cannot use output directory: {exc}",
            hint="Omit output_dir to use the default location, or pass a "
                 "directory that exists and is writable.",
        )

    if filename:
        safe_name = paths.sanitize_filename(filename)
        if not safe_name.lower().endswith(f".{fmt}"):
            safe_name = f"{safe_name}.{fmt}"
        target = directory / safe_name
    else:
        target = paths.unique_path(
            directory, paths.build_filename(template_id, doc_title, fmt)
        )

    try:
        target.write_bytes(data)
    except OSError as exc:
        return _err(
            f"Could not write {target}: {exc}",
            hint="The file may be open in another application, or the directory "
                 "may not be writable. Close the file and retry.",
        )

    # The sidecar is what makes the document editable later: it holds the
    # markdown that produced the file, so the UI can edit and re-render.
    # Best-effort — a document that renders is still a success even if the
    # sidecar cannot be written.
    source_written = ""
    try:
        src = library.write_source(target, {
            "template_id": template_id,
            "title": doc_title,
            "metadata": {k: v for k, v in meta.items() if not k.startswith("_")},
            "sections": sections,
            "format": fmt,
        })
        source_written = str(src)
    except OSError as exc:
        logger.warning("could not write source sidecar for %s: %s", target, exc)

    words = sum(V.word_count(str(sections.get(s["key"], "") or ""))
                for s in spec["sections"])
    result = {
        "ok": True,
        "path": str(target),
        "format": fmt,
        "word_count": words,
        "sections_rendered": sum(
            1 for s in spec["sections"]
            if str(sections.get(s["key"], "") or "").strip()
        ),
        "template_id": template_id,
        "title": doc_title,
        "bytes": len(data),
        "source": source_written,
    }
    if verdict.get("valid") is False and force:
        result["forced"] = True
        result["validation_bypassed"] = verdict.get("error", "")
    if meta.get("_date_warning"):
        result["warning"] = meta["_date_warning"]
    return result


def self_check() -> dict:
    """Dev-only: verify schemas.json and tooldocs/ agree."""
    result = T.self_check()
    result["docx"] = docx_available()
    result["output_dir"] = str(paths.default_output_dir())
    return result


# ── the document library (shared with the UI) ────────────────────────────────

def list_documents(output_dir: str | None = None) -> dict:
    """Every document in the output directory, newest first."""
    try:
        directory = paths.resolve_output_dir(output_dir)
    except Exception as exc:
        return _err(f"Cannot read the output directory: {exc}")
    docs = library.list_documents(directory)
    return {"documents": docs, "count": len(docs), "output_dir": str(directory)}


def open_document(stem: str = "", output_dir: str | None = None) -> dict:
    """The editable source of one document: title, metadata, sections."""
    if not stem:
        return _err("open_document requires a stem",
                    hint="Call list_documents to see the available stems.")
    try:
        directory = paths.resolve_output_dir(output_dir)
    except Exception as exc:
        return _err(f"Cannot read the output directory: {exc}")
    doc = library.find(directory, stem)
    if doc is None:
        return _err(f"No document with stem '{stem}'",
                    hint="Call list_documents to see the available stems.")
    if not doc["editable"]:
        return _err(
            f"'{stem}' was rendered before source sidecars existed, so it "
            "cannot be edited in place",
            hint="Re-render it with render_document to get an editable copy.",
            stem=stem, formats=doc["formats"],
        )

    # The UI needs the ordered section list with titles and table hints.
    spec = T.get(doc["template_id"]) or {}
    doc["section_meta"] = [
        {"key": s["key"], "title": s["title"], "table": s["table"],
         "columns": s["columns"], "min_words": s["min_words"]}
        for s in spec.get("sections", [])
    ]
    return doc


def save_document(stem: str = "", sections: dict | None = None,
                  title: str | None = None, metadata: dict | None = None,
                  format: str | None = None, output_dir: str | None = None,
                  force: bool = False) -> dict:
    """Save edits from the UI and re-render the same document.

    Validated exactly like a model draft: if the edit breaks a table you get
    the same hint the model would get, and nothing is written.
    """
    if not stem:
        return _err("save_document requires a stem")
    try:
        directory = paths.resolve_output_dir(output_dir)
    except Exception as exc:
        return _err(f"Cannot read the output directory: {exc}")

    doc = library.find(directory, stem)
    if doc is None:
        return _err(f"No document with stem '{stem}'",
                    hint="Call list_documents to see the available stems.")
    if not doc["editable"]:
        return _err(
            f"'{stem}' has no source sidecar and cannot be edited",
            hint="Re-render it with render_document to get an editable copy.",
        )

    template_id = doc["template_id"]
    new_sections = sections if isinstance(sections, dict) else doc["sections"]
    new_title = (title if title is not None else doc["title"]) or doc["title"]
    new_meta = metadata if isinstance(metadata, dict) else doc["metadata"]
    new_meta = {k: v for k, v in (new_meta or {}).items() if not k.startswith("_")}

    # Which format to render: the requested one, else the document's first.
    fmt = (format or "").lower().strip()
    if not fmt:
        fmt = (doc["formats"] or ["html"])[0]
    if fmt not in FORMATS:
        return _err(f"Unknown format '{format}'",
                    hint="Use one of: docx, html, md.",
                    valid_formats=list(FORMATS))

    # Same guardrail as the model's path.
    verdict = V.validate(template_id, new_sections)
    if not verdict.get("valid") and not force:
        return verdict

    spec = T.get(template_id)
    if spec is None:
        return _err(f"Template '{template_id}' is no longer available",
                    hint="Re-render the document from scratch.")

    try:
        if fmt == "md":
            data = render_md.render(template_id, new_title, new_meta,
                                    new_sections).encode("utf-8")
        elif fmt == "html":
            data = render_html.render(template_id, new_title, new_meta,
                                      new_sections).encode("utf-8")
        else:
            import render_docx
            data = render_docx.render(template_id, new_title, new_meta,
                                      new_sections)
    except Exception as exc:
        logger.exception("save_document render failed for %s", stem)
        return _err(f"Rendering failed: {exc}",
                    hint="Try saving as html to isolate the problem.")

    target = directory / f"{stem}.{fmt}"
    try:
        target.write_bytes(data)
        src = library.write_source(target, {
            "template_id": template_id,
            "title": new_title,
            "metadata": new_meta,
            "sections": new_sections,
            "format": fmt,
        })
    except OSError as exc:
        return _err(f"Could not write {target}: {exc}",
                    hint="The file may be open in another application. "
                         "Close it and save again.")

    words = sum(V.word_count(str(new_sections.get(s["key"], "") or ""))
                for s in spec["sections"])
    return {
        "ok": True,
        "stem": stem,
        "path": str(target),
        "source": str(src),
        "format": fmt,
        "word_count": words,
        "template_id": template_id,
        "title": new_title,
        "bytes": len(data),
        "formats": sorted(set(doc["formats"]) | {fmt}),
    }


# ── dispatch ─────────────────────────────────────────────────────────────────

ACTIONS = {
    "list_templates": list_templates,
    "get_template_info": get_template_info,
    "validate_draft": validate_draft,
    "render_document": render_document,
    "list_documents": list_documents,
    "open_document": open_document,
    "save_document": save_document,
    "self_check": self_check,
}


def list_actions() -> list[str]:
    return sorted(ACTIONS.keys())


def execute(action: str, params: dict | None = None) -> dict:
    """Dispatch an action by name. Returns a JSON-serializable result."""
    if not action:
        return _err("No action supplied",
                    hint="Call list_actions to see everything available.",
                    actions=list_actions())
    fn = ACTIONS.get(str(action).replace("docsmith.", ""))
    if fn is None:
        return _err(
            f"Unknown action '{action}'",
            hint="Call list_actions to see everything available.",
            actions=list_actions(),
        )
    try:
        return fn(**(params or {}))
    except TypeError as exc:
        return _err(
            f"Bad params for '{action}': {exc}",
            hint="Check the parameter names. get_template_info returns the "
                 "exact shape of what render_document expects.",
            action=action,
        )
    except Exception as exc:  # never let a traceback reach the model
        logger.exception("action %s failed", action)
        return _err(f"'{action}' failed: {exc}", action=action)
