# DocSmith — Build Plan

**Status:** built and verified
**Target:** `tools/docsmith/` → `tools/docsmith.songtool`
**Spec source:** `pre_release/docsmith.txt`
**Written:** 2026-12-16

> **Implementation notes (added after the build).**
> The tool is complete: 19 files, 53/53 smoke tests passing, packaged as
> `tools/docsmith.songtool`. Where the build differed from the plan, the plan
> text below has been left as written and the difference is noted here:
>
> - **`systemPrompt` is 2773 chars**, not 2703 (the prompt gained two lines
>   during implementation). Still under the guide's 3 KB ceiling; accepted.
> - **`list_templates` measures 6256 chars**, not 5555 — the runtime `lines`
>   field is larger than estimated. Still comfortably under the 8000-char
>   stash threshold, and the test asserts `< 7500`.
> - **Two blueprint files grew past the estimate**: the corpus is 90 KB across
>   7 files (not 40–70 KB), because every blueprint carries a good-vs-bad pair.
> - **Correspondence minimums were lowered** after the validator rejected a
>   good 19-word call-to-action. The floors are now 6–35 words per section and
>   100–350 total — the "sentence-level" intent in §7.4, made concrete.
> - **`incident_postmortem` and `release_notes` total floors were raised**
>   (300→380, 200→240) because their per-section minimums summed above the
>   total. `self_check` now catches this class of inconsistency.
> - **Heading levels shift by one** inside a section: the section title takes
>   Heading 1, so `##` → Heading 2 and `###` → Heading 3 (HTML: `<h3>`/`<h4>`).
>   The plan said `##` → Heading 1, which would have collided with the section
>   title. This was a real bug found by reading the generated DOCX back.
> - **`plan.md` ships in the package** (open item #5 in §11, now resolved:
>   accepted — it is not in `tooldocs/`, so it is never auto-loaded).
> - **Verified on this box**: 53/53 smoke tests, DOCX inspected by unzipping and
>   re-reading (header shading, cell padding, repeating header, footer PAGE
>   field, metadata grid all present), HTML read for list-marker correctness,
>   and the entry point launched from a foreign cwd with `--port` the way SONG
>   does it.
> - **Not verified**: Android (no device), and whether a small model actually
>   obeys the 4-step loop. See §13.

DocSmith turns a user's intent into a finished, correctly structured document
(`.docx`, `.html`, `.md`) — business, operational, technical, governance, and
everyday correspondence — and is engineered so that **small or quantized local
models** produce structurally valid output instead of placeholder-filled mush.

The whole design follows from one idea: **the model is not trusted to remember
the structure.** Structure lives in `schemas.json`, is enforced by a validator
before a single byte is written, and every rejection carries a `hint` that says
exactly how to fix it.

---

## 1. What I verified in SONG first

Everything below is read from source on this box (Windows), not assumed. These
are the constraints that shape the design — several of them change it.

| # | Fact | Where | Consequence for DocSmith |
|---|------|-------|--------------------------|
| 1 | `tooldocs/` is scanned **recursively**, sorted alphabetically, and each text file is opened as CodeView workspace `tool-{toolId}-{relativePath with / → -}` | `packages/song/src/main/ipcSync.js:67-131` | `tooldocs/00-router-index.md` → `tool-docsmith-00-router-index.md`. **Keep `tooldocs/` flat** — a subdirectory would inject an extra dash into the workspace name and break every doc reference in the prompt. |
| 2 | The model is told the doc **names** every request, but **not their line counts** | `chatView.js:830-858` (`_formatToolDocs`) | SONG will not hand the model line numbers. "exact CodeView doc names + line ranges" must come from **our** `list_templates`, which is what the spec asks for. Confirmed necessary. |
| 3 | Tool results **> 8000 chars are stashed** into a CodeView workspace instead of being returned inline | `jsonRpcManager.js:17`, `:544-555` | `list_templates` must serialize to **under 8000 chars** or the model never sees the template list — it gets a stub telling it to `cv_find` instead. Measured below; this is a hard budget. |
| 4 | JSON-RPC HTTP calls time out at **30 s** | `jsonRpcManager.js:628` | Rendering is milliseconds. **No WebSocket, no async job queue needed** — this tool is deliberately simpler than blender/comfyui. |
| 5 | `manifest.systemPrompt` is one *section* of the assembled system prompt, not the whole thing | `renderer/tool/toolState.js:113-176`, `chatView.js:1490-1511` | SONG prepends a team preamble and wraps our text with Tool/ID/Description/Capabilities/Quick start/Pre-check. Our prompt should read as a section, and must stay self-contained. |
| 6 | Ports: base range **7331–7431**, reserved `{7330, 7333, 7334}`; manifest port is honoured if free, else auto-assigned | `globalStore.js:44-46`, `toolInstaller.js:39-62` | **7350** (from the spec) is free, inside the range, and not reserved. In use: 7331 aiweb, 7332 blender, 7333 freecad/spyder, 7335 comfyui/mtc, 7336 aimail/go2tv, 7337 audacity/hope-replay/libreoffice, 7338 obs, 7339 jupyter/unreal, 7340 mocapanything, 7341 vocal, 7342 codeview, 7371 adladder, 8000 bambuddy. |
| 7 | Plugins install to `%APPDATA%\Cohira Song\plugins` on Windows | `venvManager.js:22-29`; verified the directory exists on this box | Any doc or prompt that says `~/.config/song/plugins` is wrong on Windows (the same finding as `tools_windows_compat.md` §5). |
| 8 | `~/Documents` exists but can be redirected (OneDrive) | verified `C:\Users\scout\Documents` exists; `codexAdapter.js:78-96` resolves a candidate chain, not a single path | Output dir must be a **candidate chain**, not `Path.home()/'Documents'` hardcoded. |
| 9 | `python-docx` 1.2.0 requires `lxml>=3.1.0` + `typing_extensions>=4.9.0` | PyPI JSON API | **`python-docx` is not pure-Python** — lxml is a C extension. See §9.3; this is the one place the spec's own wording needs a decision. |
| 10 | The unified entry point + `list_actions` is the house convention | `aimail/mail_methods.py:ACTIONS`, `blender`, `mtc`, `go2tv`; guide §6 | Spec lists 4 actions. Add `list_actions` (method + action) — the ReAct prompt literally tells the model to call it (`tools/reactLoop.js:51-53`). |
| 11 | `package-tool.mjs` excludes `test_*.py`, `__pycache__`, `.zip/.songtool/.pyc` | `scripts/package-tool.mjs:40-64` | Tests stay out of the shipped package for free. But `plan.md` **would** be packaged — see §12.5. |

---

## 2. Architecture

```
tools/docsmith/
├── bridge_context.json      # SONG manifest (id, port 7350, systemPrompt, methods)
├── app.py                   # entry: --port, JSON-RPC 2.0 over HTTP, CORS, SIGTERM
├── docsmith.py              # action table: execute() / list_actions() dispatch
├── templates.py             # loads schemas.json + scans tooldocs/ → the live index
├── validate.py              # the guardrails: keys, lengths, tables, placeholders
├── render_docx.py           # python-docx renderer (soft import)
├── render_html.py           # self-contained print-CSS HTML
├── render_md.py             # markdown normalizer
├── paths.py                 # output dir resolution + filename sanitisation
├── schemas.json             # 27 templates: sections, tables, intake Qs, limits
├── requirements.txt         # python-docx>=1.1.0  (nothing else)
├── test_rpc.py              # smoke test, excluded from the package
├── plan.md                  # this file
└── tooldocs/                # 7 files, FLAT — auto-loaded into CodeView
    ├── 00-router-index.md
    ├── 01-business-finance.md
    ├── 02-ops-quality-compliance.md
    ├── 03-tech-engineering.md
    ├── 04-sales-grants-governance.md
    ├── 05-writing-style-rules.md
    └── 06-everyday-comms-letters.md
```

**Why a module per concern rather than one `app.py`:** the spec names `app.py` as
"server + validator + renderer", which is how blender and mtc are laid out
(`app.py` + `*_methods.py`). Splitting the renderers out keeps `app.py` to the
transport and makes each renderer testable without booting a server — which
matters because the DOCX renderer is the part most likely to break on a
platform, and I want to import it in isolation.

**No `websockets` dependency.** Every other heavy tool ships it; DocSmith does
not need push. `rpc.discover` returns `"transport": ["http"]` only. This keeps
the dependency list to exactly one line and removes an install failure mode.

---

## 3. The action surface

One JSON-RPC method — `docsmith.execute(action, params)` — plus `docsmith.list_actions`.

| Action | Params | Returns |
|--------|--------|---------|
| `list_templates` | `{}` or `{category?}` | 27 entries: `id`, `name`, `desc`, `doc`, `lines`, `keywords` |
| `get_template_info` | `{template_id}` | ordered `required_sections`, `optional_sections`, `required_tables` (with exact column headers), `mandatory_intake_questions`, `limits`, and a fill-ready `skeleton` |
| `validate_draft` | `{template_id, sections}` | `{valid: true}` or `{valid: false, error, hint, ...detail}` |
| `render_document` | `{template_id, title, metadata?, sections, format?, output_dir?, filename?, force?}` | `{ok, path, format, word_count, sections_rendered}` |
| `list_actions` | `{}` | sorted action names |

Every failure returns `{"error": ..., "hint": ...}` — never a bare exception,
never a JSON-RPC `error` for a *recoverable* problem. JSON-RPC `error` is
reserved for protocol faults (unknown method → `-32601`, bad params → `-32602`).

### 3.1 The `list_templates` payload is a budget, not a dump

Measured against SONG's 8000-char inline limit:

| Shape | Chars | Result |
|-------|-------|--------|
| id + name + category + desc + doc + keywords | 8408 | ❌ **stashed** — model sees a stub |
| id + name + desc + doc | 5555 | ✅ inlined |
| + `lines` (computed at runtime) | ~6100 | ✅ inlined |

**Decision:** `list_templates` returns the slim shape — `id`, `name`, `desc`,
`doc`, `lines`. Categories are implied by `doc` and the router index carries the
keyword map instead. The category filter stays available as a param for the
*user's* benefit, but is not repeated per-row.

### 3.2 `lines` is computed at runtime, never hardcoded

Hardcoded line numbers in `app.py` drift the first time anyone edits a
blueprint, and the model then reads the wrong section with total confidence.
Instead, `templates.py` parses its own `tooldocs/*.md` at startup, finds each
`## <template_id>` heading, and records `(doc_name, start_line, end_line)`.

- Self-healing: edit a blueprint, restart, ranges are right.
- The router index's table gets its line numbers from the same pass — one
  source, no manual sync.
- `docsmith.execute(action="self_check")` (dev-only, §10) verifies every
  `schemas.json` template has a blueprint section and vice versa.

---

## 4. The manifest

```jsonc
{
  "id": "docsmith",
  "name": "DocSmith Document Architect",
  "version": "1.0.0",
  "entry": "app.py",
  "type": "bridge",
  "port": 7350,
  "endpointId": "docsmith",
  "windowType": "none",
  "dockedByDefault": false,
  "capabilities": ["document_generation", "docx", "html", "markdown",
                   "template_validation", "structured_writing"],
  "pre_check": "rpc.ping",
  "quick_start": "docsmith.execute(action=\"list_templates\") — then get_template_info, then render_document.",
  "methods": { "docsmith.execute": {...}, "docsmith.list_actions": {...} },
  "dependencies": [],
  "install_notes": "Pure Python + python-docx. No external application required."
}
```

`windowType: "none"` + `dockedByDefault: false`: DocSmith has no UI. Documents
land in `~/Documents/DocSmith/` and the user opens them with whatever they
already use. (A webview preview is a possible later addition — §12.4 — but it is
not in scope for v1 and the HTML format already covers "I want to see it now".)

### 4.1 `systemPrompt` — measured at 2703 chars

The spec caps it at 2.5 KB; the drafted text is 2703 chars / 2729 bytes, and I
want to be honest that it is **~8 % over** the stated cap rather than silently
shipping it. Options: accept it (it is 2.7 KB against a 3 KB guide ceiling — the
guide itself says "a few hundred to ~3 KB"), or drop the "How to Learn More"
section. **Recommendation: accept 2703 chars**, because the 4-step loop and the
error-recovery block are the parts that make small models succeed, and both are
load-bearing. Trim only if a real model is observed truncating it.

The prompt teaches, in this order:

1. **The 4-step loop** — MATCH → LOAD → INTAKE GATE → RENDER. Numbered, imperative, in order, every time.
2. **Calling convention** — one worked call, and that the `docsmith.` prefix is optional.
3. **Section text is Markdown** — the exact syntax accepted, including a table example, plus the rule that cell text contains no pipes.
4. **Six hard rules** — exact keys, mandatory tables, no placeholders, ISO dates, no filler, `force` to revise.
5. **How to learn more** — the three introspection actions and the auto-loaded docs.
6. **Error recovery** — five named errors and the one-line fix for each.

The **INTAKE GATE** is the anti-hallucination hinge: *"If a critical fact is
missing (names, recipients, dates, amounts, metrics, scope), ask concise
bulleted questions and STOP. Never invent financial, legal or operational
numbers."* Everything else is formatting; this is the rule that stops a small
model from inventing a budget.

---

## 5. `schemas.json` — the contract

One object per template. This is the single source of truth: the validator, the
`get_template_info` skeleton, and the blueprints in `tooldocs/` all derive from
it. The plan is to write `schemas.json` **first** and then write the blueprints
against it, so the 1:1 requirement is satisfied by construction rather than by
review.

```jsonc
{
  "version": 1,
  "templates": {
    "incident_postmortem": {
      "name": "Incident Postmortem (RCA)",
      "category": "ops",
      "doc": "tool-docsmith-02-ops-quality-compliance.md",
      "description": "Timeline, root cause, impact, corrective actions",
      "mandatory_intake_questions": [
        "What happened, and when (ISO date/time + timezone)?",
        "Who was affected, and for how long?",
        "What is the evidence (logs, tickets, timestamps)?",
        "Who owns each corrective action?"
      ],
      "sections": [
        { "key": "incident_summary", "title": "Incident Summary",
          "required": true, "min_words": 60, "table": false,
          "forbid": ["speculation about cause before the timeline"] },
        { "key": "timeline", "title": "Timeline",
          "required": true, "min_words": 40, "table": true,
          "columns": ["Time", "Event", "Source"] },
        { "key": "root_cause_analysis", "title": "Root Cause Analysis",
          "required": true, "min_words": 80, "table": false },
        { "key": "corrective_actions", "title": "Corrective Actions",
          "required": true, "min_words": 30, "table": true,
          "columns": ["Action", "Owner", "Due Date", "Status"] }
      ],
      "optional_sections": ["lessons_learned"],
      "limits": { "min_total_words": 250, "max_total_words": 4000 }
    }
  }
}
```

### 5.1 The 27 templates and their required section keys

The order below **is** the document order. `†` marks a table-mandatory section
(the exact column headers live in `schemas.json`, not here).

**`01-business-finance.md`**

| template_id | required sections |
|---|---|
| `business_plan` | executive_summary, company_overview, market_analysis, product_service, business_model, go_to_market, financial_plan†, risks_and_mitigations† |
| `investment_prospectus` | offering_summary, company_overview, market_opportunity, product_technology, business_model, traction†, use_of_funds†, team†, risk_factors† |
| `executive_summary` | purpose, situation, key_findings†, recommendation, next_steps† |
| `action_plan` | objective, scope, milestones†, owners_and_roles†, dependencies_and_risks†, budget_and_resources† |
| `statement_of_work` | parties_and_reference, scope_of_work, deliverables†, acceptance_criteria, schedule_and_milestones†, assumptions_and_exclusions, fees_and_payment†, change_control |
| `competitive_analysis` | market_overview, competitor_profiles†, feature_comparison†, positioning, differentiation, threats_and_opportunities† |

**`02-ops-quality-compliance.md`**

| template_id | required sections |
|---|---|
| `sop` | purpose_and_scope, definitions, roles_and_responsibilities†, required_materials, procedure†, quality_checks, records_and_retention, revision_history† |
| `quality_inspection_report` | inspection_summary, scope_and_reference, method_and_criteria, findings†, defects_and_nonconformance†, disposition, corrective_actions†, signoff |
| `incident_postmortem` | incident_summary, impact, timeline†, root_cause_analysis, contributing_factors, detection_and_response, corrective_actions†, lessons_learned |
| `compliance_audit` | audit_scope_and_objectives, criteria_and_references, methodology, findings†, nonconformities†, evidence_reviewed, remediation_plan†, conclusion |
| `policy_document` | purpose, scope, definitions, policy_statements, roles_and_responsibilities†, compliance_and_enforcement, exceptions, review_and_revision |

**`03-tech-engineering.md`**

| template_id | required sections |
|---|---|
| `prd` | overview, problem_statement, goals_and_success_metrics†, target_users, requirements†, user_stories†, acceptance_criteria, non_goals, dependencies_and_risks† |
| `rfc_adr` | status_and_metadata, context, decision, options_considered†, consequences, implementation_plan |
| `technical_spec` | overview, architecture, components_and_interfaces†, data_model†, api_reference†, error_handling, security, performance, deployment |
| `runbook` | service_overview, prerequisites, deployment_procedure, verification_steps, common_failures†, rollback_procedure, escalation†, reference_links |
| `release_notes` | release_summary, highlights, new_features†, improvements†, bug_fixes†, breaking_changes, upgrade_notes, known_issues |

**`04-sales-grants-governance.md`**

| template_id | required sections |
|---|---|
| `rfp` | overview_and_background, scope_and_requirements†, deliverables_and_timeline†, evaluation_criteria†, response_instructions, terms_and_conditions, submission_details |
| `grant_application` | applicant_overview, statement_of_need, project_description, goals_and_outcomes†, methodology, budget†, sustainability_plan, evaluation_plan |
| `feasibility_study` | executive_summary, problem_and_objectives, options_analyzed†, cost_benefit_analysis†, technical_feasibility, risks_and_mitigations†, recommendation, implementation_roadmap |
| `board_update` | headline_metrics†, performance_against_plan†, operational_update, risks_and_issues†, financial_position†, decisions_requested†, outlook |
| `case_study` | customer_overview, challenge, solution, implementation, results†, customer_quote, takeaways |

**`06-everyday-comms-letters.md`** — section keys taken **verbatim** from the spec

| template_id | required sections |
|---|---|
| `formal_response_rebuttal` | acknowledgment_context, point_by_point_facts†, requested_resolution, deadline_next_steps |
| `demand_notice_letter` | parties_reference, statement_of_facts†, specific_breach, required_remedy_deadline† |
| `cover_letter` | hook_role_fit, quantified_achievements†, company_mission_alignment, call_to_action |
| `executive_memo_email` | bluf, key_context_data†, decision_needed† |
| `offer_resignation_letter` | role_effective_date, key_terms_transition†, appreciation_signoff |
| `structured_essay_brief` | hook_thesis, supporting_arguments†, counterargument_rebuttal, synthesis_conclusion |

> **Note on the correspondence templates:** they are deliberately *short*. A
> cover letter with 4 sections and a 900-word floor is a bad cover letter. These
> six carry a lower `min_total_words` (150–350) and their `min_words` per
> section are single sentences, not paragraphs. The validator must not push a
> model into padding a letter to hit a word count — see §7.4.

---

## 6. The `tooldocs/` corpus

Seven files, flat directory, all written in full — no stubs. Target ~40–70 KB
total, which is the same order as blender's corpus (54 KB across 3 files).

| File | Contents |
|---|---|
| `00-router-index.md` | Plain-English intent → `template_id` → doc name → line range. The entry point for "how should I respond to this?" and "turn these notes into a plan". Also the 4-step loop restated, and the "I don't know which template" decision tree. |
| `01-business-finance.md` | 6 blueprints |
| `02-ops-quality-compliance.md` | 5 blueprints |
| `03-tech-engineering.md` | 5 blueprints |
| `04-sales-grants-governance.md` | 5 blueprints |
| `05-writing-style-rules.md` | Formatting + anti-fluff rules, tone calibration, table syntax, ISO dates |
| `06-everyday-comms-letters.md` | 6 blueprints |

### 6.1 Every blueprint has the same five parts

Enforced by review, because a small model copies what it sees:

1. **Template ID & purpose** — one sentence.
2. **Mandatory intake questions** — verbatim from `schemas.json`.
3. **Ordered section keys & titles** — matching `schemas.json` 1:1, in document order.
4. **Section-by-section content makeup** — bullet requirements, required table columns, and *forbidden* content per section.
5. **Good vs. Bad example** — a tiny concrete snippet. This is the part that actually teaches a 7B model the format. Both halves are mandatory: showing only the good example doesn't teach the failure mode.

### 6.2 Line ranges

The blueprint section for each template is delimited by a stable heading:

```markdown
## incident_postmortem — Incident Postmortem (RCA)
```

`templates.py` finds `## <template_id>` headings and records start/end. The
heading format is therefore a **contract**: the parser must be written to
tolerate the em-dash suffix, and the blueprints must never use `## ` for
anything else that could be mistaken for a template heading.

---

## 7. The validator

Runs automatically inside `render_document`, and standalone via
`validate_draft`. It never raises — it returns a verdict.

### 7.1 Checks, in order

1. **Template exists** → else list all 27 ids in the error.
2. **Unknown section keys** → reject; list the template's valid keys. (Catches a model inventing `executive_summary` on an `sop`.)
3. **Missing required sections** → name every one that's absent, with the `get_template_info` skeleton pointer.
4. **Per-section length** → `min_words` from `schemas.json`, counted on prose with markdown syntax stripped.
5. **Table-mandatory sections** → must contain a real pipe table: header row, a `| --- |` separator row, ≥ 1 data row. **Column headers must match `columns` case-insensitively**, and the column *count* must match.
6. **Banned placeholders** → `[TBD]`, `[INSERT`, `[TODO]`, `TODO:`, `Lorem ipsum`, `XXX`, `<insert`, `TBC`, `???`, `N/A` (as a whole cell only, not as prose).
7. **Total length** → `min_total_words` / `max_total_words`.

### 7.2 The error/hint contract

```json
{
  "valid": false,
  "error": "Section 'timeline' must contain a Markdown pipe table with columns: Time | Event | Source",
  "hint": "Rewrite 'timeline' as a table. First line: | Time | Event | Source |. Second line: | --- | --- | --- |. Then one row per event. No pipes inside cell text — use ' / ' instead.",
  "section": "timeline",
  "found_columns": ["When", "What"],
  "expected_columns": ["Time", "Event", "Source"]
}
```

**One error at a time, most-fundamental first.** A small model that is handed
five problems at once fixes none of them. Fix keys → fix tables → fix
placeholders → fix length, and return the first failure with a hint specific
enough to act on without re-reading anything.

### 7.3 `render_document` calls the validator first

If validation fails and `force` is not `true`, nothing is written and the error
comes back verbatim. This is the whole guardrail: **no invalid document ever
reaches disk.** `force: true` is the escape hatch for a human-directed override,
and it is documented in the systemPrompt so the model knows revision is possible
without knowing it can bypass the checks casually.

### 7.4 What the validator must *not* do

Reject good short documents. A four-line cover letter is correct. So:
`min_words` on correspondence templates is set at sentence level (8–15 words),
`min_total_words` at 150–350, and no template's floor is allowed to exceed what
a competent human would actually write. The word floor exists to catch an empty
section, not to enforce length.

---

## 8. The renderers

### 8.1 DOCX (default) — `render_docx.py`

The Markdown-in-sections → Word mapping:

| Markdown | Word |
|---|---|
| `# Title` / `title` param | Title banner paragraph + metadata grid |
| `## ` | `Heading 1` |
| `### ` | `Heading 2` |
| `- ` / `* ` | `List Bullet` |
| `1. ` | `List Number` |
| `**bold**` / `*italic*` | inline runs |
| pipe table | real `Table` object, styled |

Details that will otherwise bite:

- **Metadata grid** — a 2-column borderless table of Author / Date / Document ID / Status. **Empty fields are omitted entirely**, so a casual letter doesn't get a `Document ID:` row with nothing after it. This is the single most visible "does this look like a real document" detail.
- **Header row shading and cell padding have no public python-docx API** — they need raw `w:shd` / `w:tblCellMar` XML on the `tcPr`. Budget for it; it's the fiddliest part of the renderer.
- **Page numbers in the footer** need a `PAGE` field, which is also raw XML (`w:fldSimple` or a `w:instrText` run).
- **Column widths** — Word auto-fits badly with long cell text; set explicit widths from the column count.
- **Long cell text with no spaces** (URLs, IDs) overflows; the renderer should insert zero-width breaks past ~40 chars.

### 8.2 HTML — `render_html.py`

One self-contained file: inline `<style>`, no external assets, system font stack,
`@page` margins, `thead { display: table-header-group }` so tables repeat across
printed pages, and a print-friendly palette. Purpose: instant browser preview and
Ctrl-P → PDF, which is the "I need a PDF" path without shipping a PDF library.

### 8.3 Markdown — `render_md.py`

The normalizer: assemble the title, metadata block, and sections in order with
consistent heading levels. Useful as a diffable artifact and as the input to any
future converter.

### 8.4 The python-docx / lxml decision — flagged, not buried

`python-docx` depends on `lxml`, which is a C extension. This is in tension with
the spec's "pure-Python/wheel-safe" instruction, and it matters for one of the
four named platforms:

- **Windows / macOS / Linux** — lxml ships wheels for all of these, including `manylinux` aarch64. Fine.
- **Android (ARM64)** — there is no Android wheel tag on PyPI; lxml must build from source, needing libxml2 headers and a compiler. On Termux that is doable but not automatic.

The spec's real intent is clearly "don't ship weasyprint/wkhtmltopdf/pycairo",
and it names `python-docx` as the acceptable dependency — so the dependency list
stays `python-docx>=1.1.0` and nothing else. But the tool must not **hard-fail**
where lxml can't install:

**Decision: `render_docx.py` imports `docx` inside a `try`, and the tool detects
availability at startup.** If it is missing, `render_document(format="docx")`
returns a structured error naming `html` as the working alternative, and
`list_templates`/`get_template_info` report `docx_available: false`. DocSmith
degrades; it never dies. (A pure-stdlib OOXML writer is a possible Phase 3 — a
`.docx` is a zip of XML — but it is not worth building until a platform actually
needs it.)

---

## 9. Small-model guardrails

Beyond the validator, four mechanisms do the heavy lifting:

1. **`get_template_info` is the safety net.** If the model never reads a single
   tooldoc, it can still succeed: the action returns the ordered sections, the
   table columns, and a fill-ready JSON skeleton. This is deliberately redundant
   with `tooldocs/` — the docs teach *judgment*, the action supplies *structure*.
2. **The intake gate** (§4.1) — ask, don't invent.
3. **The `hint` field** — every rejection is self-correcting. The model is told to read `hint` and retry, and the hint names the exact fix.
4. **`self_check`** (dev-only action) — verifies `schemas.json` ↔ `tooldocs/` 1:1 coverage, that every blueprint heading parses, and that every `columns` list is non-empty. Run it in CI and before packaging; it catches drift that would otherwise silently mislead a model.

---

## 10. Cross-platform specifics

- **`pathlib.Path` everywhere** — no string concatenation, no `os.sep`.
- **Output directory resolution** — a candidate chain, first existing writable wins:
  `DOCSMITH_OUTPUT_DIR` env → `~/Documents/DocSmith` → `~/DocSmith` → the tool's own `out/` dir. Created on demand. Handles Windows Documents redirection, Android `/storage/emulated/0/Documents/DocSmith`, and a locked-down home dir.
- **Filename sanitisation** — `YYYY-MM-DD_<template_id>_<slug>.<ext>`; slug from the title, `[a-z0-9-]`, collapsed and trimmed. Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`) get a suffix; trailing dots and spaces stripped; total length capped. `output_dir` is resolved and confined (no `..` escape).
- **No subprocess probes.** DocSmith needs no external binary — no `which`, no `where`, no PATH walking. This sidesteps the entire failure class in `tools_windows_compat.md` §2–§3 by construction.
- **Probe-result discipline** (same document's central finding): the python-docx availability check returns *available* / *absent* / *could not check (because X)* — the third is never collapsed into the second. If the import fails for an unexpected reason, say so rather than reporting "python-docx is not installed".
- **Clean shutdown** — SIGTERM/SIGINT handlers, matching `aimail/app.py:58-64`.
- **CORS** — `Access-Control-Allow-Origin: *` on every response plus `do_OPTIONS`.

---

## 11. Risks and open decisions

| # | Risk | Mitigation | Status |
|---|------|-----------|--------|
| 1 | `list_templates` exceeds 8000 chars → silently stashed, model blind to the template list | Measured; slim shape (5555 chars). **Add a test asserting `len(json.dumps(list_templates())) < 7500`** so a future field can't break it silently | decided |
| 2 | python-docx/lxml can't install on Android | Soft import; degrade to html/md with a clear error | decided |
| 3 | Blueprint line ranges drift | Computed at runtime from the docs, never hardcoded | decided |
| 4 | A webview preview would be genuinely nice for "show me the document" | Out of scope for v1 — `format="html"` already gives an instant preview and the user's browser is one click away. Revisit only if users ask | deferred |
| 5 | `plan.md` inside `tools/docsmith/` ships inside the `.songtool` | Harmless (it isn't in `tooldocs/`, so it is never auto-loaded). Either move it to `pre_release/` before packaging or accept it | open — minor |
| 6 | `systemPrompt` is 2703 chars vs the 2.5 KB cap | Accept (under the guide's 3 KB ceiling); trim the "How to Learn More" block only if truncation is observed | decided |
| 7 | 27 templates × 5 blueprint parts is a lot of prose to write and keep in sync | `schemas.json` first, blueprints written against it, `self_check` in CI | decided |

---

## 12. Build order

Each phase ends somewhere verifiable. Do not start a phase until the previous
one's check passes.

**Phase 1 — skeleton and transport** (smallest thing that a `rpc.ping` can reach)
`bridge_context.json`, `app.py` with `--port`/`Cohira_BRIDGE_PORT`, CORS, `rpc.ping`,
`rpc.discover`, SIGTERM, `list_actions`. Install with
`node scripts/package-tool.mjs docsmith` and confirm SONG sees the tool and
auto-loads the (empty) `tooldocs/`.

**Phase 2 — the contract**
`schemas.json` for all 27 templates. `templates.py`: load schemas, scan
`tooldocs/` for `## <id>` headings, build the index, compute line ranges.
`list_templates` + `get_template_info` + `self_check`.
*Check:* `list_templates` serializes under 7500 chars; `self_check` reports 27/27
templates matched (it will fail until Phase 4 writes the docs — that's the point).

**Phase 3 — validation**
`validate.py`, all seven checks, the error/hint contract, `validate_draft`.
*Check:* a deliberately broken draft for `incident_postmortem` returns the
table error with the exact expected columns; a good draft returns `{valid: true}`.

**Phase 4 — the corpus**
All 7 `tooldocs/*.md` files, written in full, blueprints generated against
`schemas.json` (section keys verbatim). Router index with the intent→template
map and real line ranges.
*Check:* `self_check` → 27/27; every blueprint has all five parts; every
blueprint's section list matches its schema entry exactly.

**Phase 5 — renderers**
`render_md.py` → `render_html.py` → `render_docx.py` (hardest last).
`render_document` wires validator → renderer → path resolution → the
`{ok, path, format, word_count, sections_rendered}` return.
*Check:* one template rendered in all three formats; the DOCX opens in Word with
shaded header rows, a metadata grid, and a page number in the footer.

**Phase 6 — hardening**
`test_rpc.py` (the `aimail/test_rpc.py` pattern: free port, real server, exercise
ping/discover/execute/validate/render), the 8000-char assertion, a `self_check`
pass, Windows reserved-name tests, a path-traversal attempt, a template with
`format="docx"` when `docx` is unavailable. Then package.

### Acceptance checklist

- [ ] `bridge_context.json` has `id`, `name`, `entry`, a complete `systemPrompt`, and `pre_check: "rpc.ping"`.
- [ ] `app.py` accepts `--port <port>` **and** falls back to `Cohira_BRIDGE_PORT`, binds `127.0.0.1`.
- [ ] `rpc.ping` → `{"pong": true}`; `rpc.discover` → `docsmith.execute` + `docsmith.list_actions`, `transport: ["http"]`.
- [ ] CORS headers on every response; `do_OPTIONS` present.
- [ ] SIGTERM and SIGINT exit cleanly.
- [ ] `list_templates` < 7500 chars (asserted in a test).
- [ ] All 27 template_ids present in `schemas.json` **and** as `## <id>` headings in `tooldocs/`.
- [ ] `get_template_info` returns a skeleton whose keys are exactly the required sections.
- [ ] `validate_draft` catches: missing section, unknown key, non-table in a table section, wrong columns, placeholder text, too-short section.
- [ ] Every rejection includes a `hint` that names the fix.
- [ ] `render_document` refuses to write an invalid draft unless `force: true`.
- [ ] `.docx`, `.html`, `.md` all render for at least one template; DOCX opens in Word with header shading, metadata grid, footer page number.
- [ ] Empty metadata fields are omitted from the rendered document.
- [ ] Filenames sanitised; Windows reserved names and `..` handled.
- [ ] `~/Documents/DocSmith/` (or the resolved fallback) is created on demand.
- [ ] `python-docx` missing → `format="docx"` returns a structured error naming `html`, not a traceback.
- [ ] `requirements.txt` contains only `python-docx>=1.1.0`.
- [ ] `self_check` passes 27/27.
- [ ] `node scripts/package-tool.mjs docsmith` → `tools/docsmith.songtool`, installs, and SONG auto-loads all 7 tooldocs into CodeView.

---

## 13. What I could not verify

- **Nothing has been run.** No DocSmith code exists yet; every SONG fact above is read from source, not observed at runtime.
- **The 8000-char stash threshold is measured, not hit.** I computed the payload sizes with `json.dumps` locally; I did not push a real `list_templates` through SONG's JSON-RPC manager. The assertion in Phase 6 is what turns this from an estimate into a fact.
- **lxml on Android** is inferred from the absence of an Android wheel tag on PyPI, not from an attempted build. If Android matters, that is a spike, and it may decide the python-docx question outright.
- **python-docx 1.1.0 vs 1.2.0.** The spec pins `>=1.1.0`; the current release is 1.2.0 and its requirements are `lxml>=3.1.0`, `typing_extensions>=4.9.0`. Nothing in this plan depends on a 1.2-only API, but that should be confirmed against the version actually installed in the shared venv.
- **Whether a small model can actually follow the 4-step loop** is the one thing no amount of planning settles. The loop, the intake gate, and the hint contract are my best design for it; the first real test is a 7B model asked for a cover letter with no name supplied, and the thing to watch is whether it asks or invents.
