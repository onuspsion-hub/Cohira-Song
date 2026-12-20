# DocSmith — SONG Tool

A structured document architect for SONG. It turns a plain-language request
into a finished, correctly formatted document — `.docx`, `.html`, or `.md` —
across 32 canonical business, operational, technical, governance,
correspondence and education templates.

The point is not that a language model *can* write a business plan. It is that
a small, quantized, local model will usually write a business plan with no
financial table, a cover letter with `[Company Name]` left in it, and a
postmortem with no timeline. DocSmith makes that outcome impossible: the
structure is defined in a schema, checked before anything is written, and every
rejection says exactly how to fix it.

---

## What it is for

**Use it when you want a document with a shape** — something a reader will
recognise as a real deliverable rather than a wall of generated prose.

| You need | Template |
|---|---|
| A business plan with a financial table | `business_plan` |
| An investor-facing offering document | `investment_prospectus` |
| A one-page decision brief | `executive_summary` |
| A plan with owners, dates and milestones | `action_plan` |
| A contractual scope of work | `statement_of_work` |
| A competitor comparison | `competitive_analysis` |
| A procedure someone can follow | `sop` |
| An inspection record with findings and disposition | `quality_inspection_report` |
| An incident write-up with a timeline and root cause | `incident_postmortem` |
| An audit with findings and remediation | `compliance_audit` |
| A policy with rules and enforcement | `policy_document` |
| A product requirements document | `prd` |
| An architecture decision record | `rfc_adr` |
| A technical specification | `technical_spec` |
| An operations runbook with rollback | `runbook` |
| Release notes with breaking changes | `release_notes` |
| A request for proposal | `rfp` |
| A grant application with a budget | `grant_application` |
| A feasibility study with options and costs | `feasibility_study` |
| A board or investor update | `board_update` |
| A customer case study | `case_study` |
| **A reply to a complaint or dispute** | `formal_response_rebuttal` |
| **A demand letter with a cure deadline** | `demand_notice_letter` |
| **A cover letter** | `cover_letter` |
| **A BLUF memo or stakeholder email** | `executive_memo_email` |
| **An offer acceptance or resignation** | `offer_resignation_letter` |
| **A thesis-driven essay or position paper** | `structured_essay_brief` |
| A school lab write-up | `lab_report` |
| A book report | `book_report` |
| A research paper with sources | `research_paper` |
| A presentation outline | `presentation_outline` |
| One question answered with working | `short_answer` |

The six comms ones are the everyday ones — a landlord dispute, a job
application, a message to your team. They are short by design: a cover letter
with a word floor is a bad cover letter, so their minimums are sentence-level.

The five education ones are lighter still. A good short answer is 45 words, not
300 — the floors are set at "one good sentence" so the validator catches an
empty section without pushing a student into padding. The honesty rule matters
most here: an invented measurement, quotation or source is worse than no
report at all, and every education blueprint has a *forbidden* column saying so.

**Don't use it** when the user wants a chat answer, a code file, or anything
that is not a document. It writes documents; it does not converse.

---

## How it behaves

### It refuses to invent facts

Every template carries **mandatory intake questions**. Before drafting, the
model is instructed to check what the user actually said. If a critical fact is
missing — a name, a recipient, a date, an amount, a metric, a scope boundary —
it asks, and stops.

This is the single most important behaviour in the tool. A document with one
honest gap is useful. A document with an invented budget is worse than no
document, because someone will act on it.

### It validates before it writes

`render_document` runs the validator first and **writes nothing if the draft
fails**. The checks, in order:

1. Every required section key is present and non-empty.
2. No unknown section keys.
3. Table-mandatory sections contain a real pipe table, with the exact required
   column headers, and at least one data row.
4. No placeholder text (`[TBD]`, `[INSERT`, `TODO`, `XXX`, `Lorem ipsum`…).
5. No section below its word floor; the whole document within its limits.

**One error at a time, most fundamental first.** A small model handed five
problems fixes none of them, so the validator returns the first failure with a
`hint` that names the fix:

```json
{
  "valid": false,
  "error": "Section 'timeline' must contain a Markdown pipe table with columns: Time | Event | Source",
  "hint": "Rewrite 'timeline' as a pipe table. Line 1: | Time | Event | Source |  Line 2: | --- | --- | --- |  Then one row per item...",
  "expected_columns": ["Time", "Event", "Source"]
}
```

The model is told to read `hint` and retry. `force: true` overrides the
validator for a human-directed case, and is documented so the model knows
revision is possible without treating it as a normal path.

### It degrades instead of dying

The only third-party dependency is `python-docx` (which pulls `lxml`). If it
cannot be installed, DocSmith still starts and `html` and `md` still work;
`format="docx"` returns a structured error naming `html` as the alternative.
Nothing raises a traceback at the user.

---

## The DocSmith panel

DocSmith is a **webview tool**: activating it shows a panel, and the JSON-RPC
endpoint runs on the same port. The panel and the model work on the same
document library.

```
┌─ Documents ──────┬─ Preview / Edit ─────────────────────────┐
│ Support backlog… │  <the rendered document, live>           │
│   html · docx    │                                          │
│ Incident 2026-…  │  [Preview] [Edit]      [HTML ▾]  [Save]  │
│   html           │                                          │
└──────────────────┴──────────────────────────────────────────┘
```

**What you can do in it**

- **See the library.** Every document in `~/Documents/DocSmith/`, newest first,
  with its formats. It refreshes every 1.5 s, so a document the model renders
  appears on its own — and **takes focus**: a new document opens in the pane
  automatically, so you can watch it being created. (Not while you have unsaved
  edits — a new arrival never steals focus mid-edit.)
- **Preview.** The rendered HTML in a frame — exactly what the model produced.
- **Edit.** The markdown source, one textarea per section, in schema order.
  Table sections show the required columns in the header so you know what
  shape is expected.
- **Save** (or Ctrl-S). Re-validates and re-renders. **If your edit breaks the
  schema you get the same `hint` the model would get, and nothing is written** —
  the guardrail applies to humans too.
- **Change the output format** before saving: HTML, DOCX, or Markdown.

**Why markdown, not WYSIWYG.** The schema is the contract. A rich-text editor
could produce markup the validator rejects, and a `.docx` cannot be reliably
round-tripped back to sections. Editing the markdown keeps the contract intact,
and the preview shows you what your edit produced.

**The source sidecar.** A render writes a sibling file:

```
2026-12-15_executive_memo_email_support-backlog.html
2026-12-15_executive_memo_email_support-backlog.source.json   ← the editable source
```

The sidecar holds the `template_id`, title, metadata and the section markdown
that produced the render. It is what makes a `.docx` editable later. Documents
rendered before the panel existed have no sidecar — they show as **read-only**,
and the panel says so rather than silently disabling Edit.

**Editing alongside the model.** The model is told the panel exists and that
you may edit a document after it renders one — so before revising, it calls
`open_document(stem)` to read your current source rather than assuming it
still matches what it wrote. If you are mid-edit, the panel's polling backs
off rather than clobbering your unsaved changes.

---

## Using it

Activate the tool in SONG and just ask. The model follows a four-step loop:

```
1. MATCH   → list_templates, pick a template_id
2. LOAD    → get_template_info(template_id) + read the blueprint in CodeView
3. INTAKE  → ask for any missing critical fact
4. RENDER  → render_document; fix what the hint says; repeat until ok
```

Or drive it directly over JSON-RPC:

```json
{"action": "list_templates", "params": {}}

{"action": "get_template_info", "params": {"template_id": "incident_postmortem"}}

{"action": "validate_draft", "params": {"template_id": "incident_postmortem", "sections": {…}}}

{"action": "render_document", "params": {
  "template_id": "incident_postmortem",
  "title": "Checkout API outage 2026-02-11",
  "metadata": {"author": "R. Okafor", "date": "2026-02-12", "status": "Final"},
  "sections": {"incident_summary": "…", "timeline": "| Time | Event | Source |\n| --- | --- | --- |\n…"},
  "format": "docx"
}}
```

`render_document` returns:

```json
{"ok": true, "path": "C:\\Users\\you\\Documents\\DocSmith\\2026-02-12_incident_postmortem_checkout-api-outage.docx",
 "format": "docx", "word_count": 461, "sections_rendered": 8}
```

### The formats

| Format | Use it when |
|---|---|
| `docx` (default) | The user will edit it in Word, or send it to someone who will. Real heading styles, a shaded-header table, a metadata grid, page numbers in the footer. |
| `html` | The user wants to see it **now**, or wants a PDF (browser → Print → Save as PDF). Self-contained: inline CSS, no external assets, print-ready. |
| `md` | A diffable, plain-text artifact, or something to paste into another tool. |

There is no PDF output and no PDF library. `html` + the browser's own print
covers that without shipping a C-compiled dependency that breaks on Windows
paths.

### Where files go

`~/Documents/DocSmith/` by default — resolved through a candidate chain, so a
redirected Documents folder (OneDrive) still works:

1. `DOCSMITH_OUTPUT_DIR` if set
2. `~/Documents/DocSmith`
3. `~/DocSmith`
4. `<tool>/out`

Filenames are `YYYY-MM-DD_<template_id>_<slug>.<ext>`, sanitised for the
platform (Windows reserved device names, trailing dots, control characters).
Collisions get `-2`, `-3`. Pass `output_dir` or `filename` to override.

**The model is told to always show the user the saved path.**

---

## Setup

Nothing to install beyond SONG itself.

1. Install `tools/docsmith.songtool` (drag onto the SONG window, or via the
   External Tools tab).
2. Activate **DocSmith Document Architect** — the panel opens docked.
3. `python-docx` is installed into SONG's shared venv on first install.

**Requirements:** Python 3.9+. One pip dependency, and it is optional.

| Env var | Default | Purpose |
|---|---|---|
| `DOCSMITH_OUTPUT_DIR` | *(unset)* | Override the output directory |
| `DOCSMITH_LOG_LEVEL` | `INFO` | `DEBUG` \| `INFO` \| `WARNING` \| `ERROR` |
| `Cohira_BRIDGE_PORT` | `7350` | Port to listen on (SONG sets this) |

The panel is at `http://127.0.0.1:7350/` — the same port as the JSON-RPC
endpoint. Open it in a browser if you'd rather work on a second screen.

---

## Files

| File | Lines | Purpose |
|---|---|---|
| `app.py` | 364 | JSON-RPC 2.0 + the `/api/*` library endpoints + static serving of `web/`. |
| `docsmith.py` | 461 | The action table and `execute()` dispatch. |
| `library.py` | 182 | The document library: scans the output dir, reads/writes the source sidecar. |
| `web/index.html` | 69 | The panel markup. |
| `web/app.js` | 308 | Panel logic: list, preview, edit, save, poll. |
| `web/styles.css` | 192 | Panel styling (dark, matching AIMail). |
| `templates.py` | 263 | Loads `schemas.json`; scans `tooldocs/` for blueprint headings and computes line ranges at runtime. |
| `validate.py` | 385 | The guardrails — keys, tables, placeholders, length. |
| `render_docx.py` | 318 | python-docx renderer (soft import). |
| `render_html.py` | 232 | Self-contained print-CSS HTML. |
| `render_md.py` | 89 | Markdown assembly. |
| `paths.py` | 153 | Output-directory resolution, filename sanitisation. |
| `schemas.json` | 2611 | 32 templates: sections, required tables, intake questions, limits. |
| `bridge_context.json` | 61 | SONG manifest, including the `systemPrompt`. |
| `requirements.txt` | 17 | `python-docx>=1.1.0` — and nothing else. |
| `test_rpc.py` | 583 | End-to-end smoke test (80 checks). Not shipped in the package. |
| `plan.md` | 588 | The original build plan, with implementation notes. |
| `devdoc.md` | 682 | For anyone extending this tool. |
| `tooldocs/` | 102 KB | 8 files, 32 blueprints — auto-loaded into CodeView. |

---

## Architecture

```
SONG (Electron)
  ├─→ jsonRpcManager  (HTTP POST to 127.0.0.1:7350)      the model
  └─→ webview         (GET  http://127.0.0.1:7350/)      the human
        └─→ app.py          one port: JSON-RPC + /api/* + static web/
              └─→ docsmith.py   action table + execute()
                    ├─→ templates.py   schemas.json + tooldocs/ scan
                    ├─→ validate.py    keys → tables → placeholders → length
                    ├─→ library.py     output dir scan + source sidecars
                    └─→ render_docx / render_html / render_md
                          └─→ paths.py   destination + filename
```

**One port, two front doors.** The model POSTs JSON-RPC; the panel GETs
`/api/*` and the static UI. Both land in the same `docsmith.execute` functions
— the panel has no second implementation of anything.

| Route | Serves |
|---|---|
| `POST /` | JSON-RPC 2.0 (the model) |
| `GET /` | the panel (`web/index.html`) |
| `GET /api/documents` | the document library |
| `GET /api/document/<stem>` | one document's editable source + section meta |
| `POST /api/save` | save an edit and re-render |
| `GET /doc/<stem>` | a rendered HTML document (the preview iframe) |
| `GET /health` | liveness probe |

**No WebSocket, no job queue.** Rendering takes milliseconds, well inside
SONG's 30-second HTTP timeout, so the async-job pattern used by blender and
comfyui would be complexity for nothing. The panel polls `/api/documents` every
1.5 s rather than holding a socket open. `rpc.discover` advertises
`transport: ["http"]`.

### The two things the model sees

1. **`systemPrompt`** (3632 chars) — injected into context while the tool is
   active. It teaches the 4-step loop, the calling convention, the Markdown
   subset accepted inside a section, six hard rules, five named errors with
   their fixes, and — new with the panel — that the human may edit a document
   after it renders one, so it should call `open_document` before revising.
2. **`tooldocs/`** — 7 files auto-loaded into CodeView as
   `tool-docsmith-<filename>`. The model reads them on demand with
   `cv_get_content` / `cv_get_lines`. `00-router-index.md` maps plain-English
   intent to a `template_id`; `05-writing-style-rules.md` governs all 32.

The blueprint line ranges reported by `list_templates` and
`get_template_info` are **computed at startup** by scanning `tooldocs/` for
`## <template_id>` headings. They are never hardcoded, so they cannot drift
when a blueprint is edited.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Unknown template_id 'prd_doc'` | The error lists all 32 valid ids. Call `list_templates`. |
| `Unknown section key(s)` | The error lists that template's valid keys. `get_template_info` returns a fill-ready skeleton. |
| `Section 'x' must contain a Markdown pipe table` | Needs a header row, a `\|---\|` separator row, and ≥ 1 data row. The hint gives the exact header. |
| `table headers do not match the required columns` | Copy the header row from the hint verbatim. |
| `contains the placeholder text '[TBD]'` | Put the real fact in, or ask the user for it. |
| `Section 'x' is too short` | Add concrete detail. If you cannot without inventing, ask the user. |
| `Cannot render .docx: python-docx is not installed` | Use `format="html"` — self-contained, prints to PDF. |
| `Cannot use output directory` | Omit `output_dir` to use the default, or pass a writable one. |
| Document renders but looks wrong | `docsmith.execute(action="self_check")` — verifies `schemas.json` and `tooldocs/` agree. |
| Panel shows a document as **read-only** | It was rendered before source sidecars existed. Ask the model to re-render it — the new copy is editable. |
| Save in the panel is rejected | Your edit broke the schema. The banner gives the same `hint` the model would get — fix it and save again. |
| Panel shows no documents | Nothing has been rendered yet, or `DOCSMITH_OUTPUT_DIR` points somewhere else. Check `self_check` → `output_dir`. |
| Panel is blank / won't load | The tool isn't running. Activate it, or check `http://127.0.0.1:7350/health`. |

---

## Platform notes

Verified on **Windows**. The code is pure `pathlib` and has no subprocess
probes, no `which`/`where`, and no PATH walking — so the failure class that
affects other tools in this repo (see `tools_windows_compat.md`) does not apply
here.

**macOS / Linux:** expected to work unchanged (same stdlib + python-docx).

**Android:** not supported in this build. The blocker is `lxml`, which
`python-docx` requires and which has no Android wheel — it would have to build
from source. `html` and `md` output work fine there. A custom Android build
(a pure-stdlib OOXML writer is feasible — a `.docx` is a zip of XML) is a
possible later project, not a current commitment.

---

## Manual test

```bash
python test_rpc.py          # 53 checks, boots a real server on a free port
python app.py --port 7350   # then POST JSON-RPC to http://127.0.0.1:7350/
```

Repackage after any change:

```bash
node scripts/package-tool.mjs docsmith
```

## Extending it

See **`devdoc.md`** — adding a template, changing the validator, writing a new
renderer, and the invariants that will bite you if you break them.
