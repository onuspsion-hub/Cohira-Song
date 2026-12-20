# DocSmith Router Index

**Read this first when you don't know which template to use.**

It maps plain-English intent to a `template_id`, and tells you which blueprint
file to read and which lines to read.

**Calling convention:** everything goes through `docsmith.execute`:

```json
{"action": "render_document", "params": {"template_id": "sop", "title": "...", "sections": {...}}}
```

The `docsmith.` prefix on the action name is optional.

---

## The 4-Step Loop

Every document, in this order:

```
1. MATCH   → list_templates, pick a template_id
2. LOAD    → get_template_info(template_id) + read the blueprint lines
3. INTAKE  → ask for any missing critical fact. Do not invent numbers.
4. RENDER  → render_document. Fix what the hint says. Repeat until ok.
```

### Step 1 — Match

```
docsmith.execute(action="list_templates")
```

Returns 32 entries: `id`, `name`, `desc`, `doc`, `lines`. Pick the `id` whose
`desc` matches what the user asked for. If two fit, pick the more specific one
(a `statement_of_work` over a `business_plan` when the user is describing a
contract scope).

### Step 2 — Load

```
docsmith.execute(action="get_template_info", params={"template_id": "sop"})
```

Returns `required_sections`, `required_tables` (with exact column headers),
`mandatory_intake_questions`, `limits`, and a **fill-ready `skeleton`** object.

Then read the blueprint:

```
cv_get_lines("tool-docsmith-02-ops-quality-compliance.md", 12, 118)
```

The line range for each template is in the table below, and also in the
`lines` field of `list_templates` and `blueprint_lines` of `get_template_info`.
**Those values are computed at runtime from these files, so they are always
correct** — trust them over any number you remember.

Also read `tool-docsmith-05-writing-style-rules.md` — it is short and it
governs every template.

### Step 3 — Intake gate

Check the `mandatory_intake_questions` against what the user actually said.

**If a critical fact is missing — a name, a recipient, a date, an amount, a
metric, a scope boundary — ask for it and stop.** A short bulleted list of
questions is a good answer. A document with an invented budget is not.

Never fabricate: financial figures, legal references, dates, measurements,
names of people or organisations, or results.

### Step 4 — Render

```
docsmith.execute(action="render_document", params={
  "template_id": "sop",
  "title": "Warehouse Receiving Procedure",
  "metadata": {"author": "R. Okafor", "date": "2026-03-14"},
  "sections": { ... },
  "format": "docx"
})
```

Validation runs automatically. On failure you get:

```json
{"valid": false, "error": "Section 'timeline' must contain a Markdown pipe table...", "hint": "Rewrite 'timeline' as a pipe table. Line 1: | Time | Event | Source | ..."}
```

**Fix exactly what `hint` says, then call `render_document` again.** Do not
try a different template. Do not re-read the whole blueprint. One error comes
back at a time, most-fundamental first — fix it and the next one appears.

---

## Which template do I need?

### By what the user said

| The user says | template_id | Blueprint |
|---|---|---|
| "write a business plan" / "startup plan" | `business_plan` | 01 |
| "investor deck doc" / "we're raising" / "prospectus" | `investment_prospectus` | 01 |
| "summarise this for the board" / "one-page brief" / "tl;dr" | `executive_summary` | 01 |
| "turn these notes into a plan" / "what do we do next" | `action_plan` | 01 |
| "scope of work" / "SOW" / "what's in the contract" | `statement_of_work` | 01 |
| "who are our competitors" / "market positioning" / "SWOT" | `competitive_analysis` | 01 |
| "how do we do this" / "standard steps" / "work instruction" | `sop` | 02 |
| "inspection report" / "QA report" / "we found defects" | `quality_inspection_report` | 02 |
| "what went wrong" / "outage write-up" / "root cause" / "postmortem" | `incident_postmortem` | 02 |
| "audit report" / "are we compliant" / "control findings" | `compliance_audit` | 02 |
| "policy" / "rules for staff" / "acceptable use" | `policy_document` | 02 |
| "product requirements" / "feature spec" / "PRD" | `prd` | 03 |
| "architecture decision" / "why did we choose X" / "ADR" / "RFC" | `rfc_adr` | 03 |
| "technical design doc" / "tech spec" / "API spec" | `technical_spec` | 03 |
| "how to deploy" / "on-call guide" / "ops runbook" / "rollback" | `runbook` | 03 |
| "release notes" / "changelog" / "what's new in 2.1" | `release_notes` | 03 |
| "write an RFP" / "tender" / "we need proposals from vendors" | `rfp` | 04 |
| "grant application" / "apply for funding" | `grant_application` | 04 |
| "is this viable" / "should we do this" / "business case" | `feasibility_study` | 04 |
| "board update" / "investor update" / "quarterly update" | `board_update` | 04 |
| "case study" / "success story" / "customer story" | `case_study` | 04 |
| "how should I respond to this?" / "dispute" / "rebuttal" / "complaint" | `formal_response_rebuttal` | 06 |
| "demand letter" / "formal notice" / "they haven't paid" | `demand_notice_letter` | 06 |
| "cover letter" / "applying for this job" | `cover_letter` | 06 |
| "memo" / "email to the team" / "BLUF" / "decision needed" | `executive_memo_email` | 06 |
| "resignation letter" / "accepting the offer" / "counter-offer" | `offer_resignation_letter` | 06 |
| "essay" / "position paper" / "argue that..." / "op-ed" | `structured_essay_brief` | 06 |
| "lab report" / "science write-up" / "we did an experiment" | `lab_report` | 07 |
| "book report" / "book review" / "I read this book" | `book_report` | 07 |
| "research paper" / "term paper" / "essay with sources" | `research_paper` | 07 |
| "presentation" / "slides outline" / "I have to present" | `presentation_outline` | 07 |
| "short answer" / "answer this question" / "show your working" | `short_answer` | 07 |

### By situation

| Situation | Use |
|---|---|
| The user pasted someone else's letter or complaint and wants a reply | `formal_response_rebuttal` |
| The user needs to *demand* something (money, a fix, a cure) | `demand_notice_letter` |
| The user wants to *inform* someone of a decision | `executive_memo_email` |
| The user has a decision to justify to a technical audience | `rfc_adr` |
| The user has a decision to justify to a business audience | `executive_summary` or `feasibility_study` |
| Something broke and the user needs to understand why | `incident_postmortem` |
| Something broke and the user needs to *fix* it next time | `runbook` |
| The user is describing a job they want done by someone else | `statement_of_work` |
| The user is describing a product they want built | `prd` |
| The user is describing how a system is built | `technical_spec` |
| A student has experiment results to write up | `lab_report` |
| A student has read a book and has to write about it | `book_report` |
| A student is making an argument that needs sources | `research_paper` |
| A student has to present something | `presentation_outline` |
| A student has one question to answer, with working | `short_answer` |

---

## Every template, with its blueprint location

`lines` are computed at runtime and reported by `list_templates` /
`get_template_info`. The numbers below are regenerated from the same source, so
they agree.

| template_id | Name | Blueprint doc | Lines |
|---|---|---|---|
| `business_plan` | Business Plan | tool-docsmith-01-business-finance.md | 14-88 |
| `investment_prospectus` | Investment Prospectus | tool-docsmith-01-business-finance.md | 89-168 |
| `executive_summary` | Executive Summary | tool-docsmith-01-business-finance.md | 169-238 |
| `action_plan` | Action Plan | tool-docsmith-01-business-finance.md | 239-310 |
| `statement_of_work` | Statement of Work | tool-docsmith-01-business-finance.md | 311-385 |
| `competitive_analysis` | Competitive Analysis | tool-docsmith-01-business-finance.md | 386-454 |
| `sop` | Standard Operating Procedure | tool-docsmith-02-ops-quality-compliance.md | 9-87 |
| `quality_inspection_report` | Quality Inspection Report | tool-docsmith-02-ops-quality-compliance.md | 88-162 |
| `incident_postmortem` | Incident Postmortem (RCA) | tool-docsmith-02-ops-quality-compliance.md | 163-244 |
| `compliance_audit` | Compliance Audit | tool-docsmith-02-ops-quality-compliance.md | 245-321 |
| `policy_document` | Policy Document | tool-docsmith-02-ops-quality-compliance.md | 322-409 |
| `prd` | Product Requirements Document | tool-docsmith-03-tech-engineering.md | 9-108 |
| `rfc_adr` | Architecture Decision Record | tool-docsmith-03-tech-engineering.md | 109-184 |
| `technical_spec` | Technical Specification | tool-docsmith-03-tech-engineering.md | 185-263 |
| `runbook` | Runbook | tool-docsmith-03-tech-engineering.md | 264-347 |
| `release_notes` | Release Notes | tool-docsmith-03-tech-engineering.md | 348-430 |
| `rfp` | Request for Proposal | tool-docsmith-04-sales-grants-governance.md | 9-86 |
| `grant_application` | Grant Application | tool-docsmith-04-sales-grants-governance.md | 87-165 |
| `feasibility_study` | Feasibility Study | tool-docsmith-04-sales-grants-governance.md | 166-243 |
| `board_update` | Board Update | tool-docsmith-04-sales-grants-governance.md | 244-320 |
| `case_study` | Case Study | tool-docsmith-04-sales-grants-governance.md | 321-403 |
| `formal_response_rebuttal` | Formal Response / Rebuttal | tool-docsmith-06-everyday-comms-letters.md | 13-80 |
| `demand_notice_letter` | Demand Notice Letter | tool-docsmith-06-everyday-comms-letters.md | 81-149 |
| `cover_letter` | Cover Letter | tool-docsmith-06-everyday-comms-letters.md | 150-218 |
| `executive_memo_email` | Executive Memo / Email | tool-docsmith-06-everyday-comms-letters.md | 219-286 |
| `offer_resignation_letter` | Offer / Resignation Letter | tool-docsmith-06-everyday-comms-letters.md | 287-359 |
| `structured_essay_brief` | Structured Essay / Brief | tool-docsmith-06-everyday-comms-letters.md | 360-445 |
| `lab_report` | Lab Report | tool-docsmith-07-education.md | 19-89 |
| `book_report` | Book Report | tool-docsmith-07-education.md | 90-157 |
| `research_paper` | Research Paper | tool-docsmith-07-education.md | 158-232 |
| `presentation_outline` | Presentation Outline | tool-docsmith-07-education.md | 233-303 |
| `short_answer` | Short Answer | tool-docsmith-07-education.md | 304-380 |

---

## The sections object

`sections` is a plain object: **key → Markdown string**. The keys are exactly
the `required_sections` that `get_template_info` returns.

```json
{
  "incident_summary": "On 2026-02-11 at 14:20 UTC the checkout API began returning 503s to 38% of requests. The cause was a connection pool exhaustion...",
  "timeline": "| Time | Event | Source |\n| --- | --- | --- |\n| 14:20 | 503 rate crosses 30% | alerting |\n| 14:26 | On-call acknowledges | pager |",
  "root_cause_analysis": "The pool was sized for 20 connections while the new worker tier opened 60..."
}
```

Each **value** is Markdown, so inside a section you may use:

| Syntax | Renders as |
|---|---|
| `## Subheading` | subheading within the section |
| `### Sub-subheading` | deeper subheading |
| `- item` or `* item` | bullet list |
| `1. item` | numbered list |
| `**bold**` | bold run |
| `*italic*` | italic run |
| `` `code` `` | monospace run |
| pipe table | real Word table (DOCX) / styled table (HTML) |

### Pipe table syntax — exact

```
| Column A | Column B |
| --- | --- |
| value | value |
| value | value |
```

- Line 1: the header row, pipes at both ends.
- Line 2: the separator, `| --- | --- |` — one `---` per column.
- Line 3+: one row per item, same number of cells as the header.
- **No `|` inside cell text.** Use ` / ` instead: `| North / East | 12 |`.

---

## Common mistakes, and what the error looks like

| Mistake | Error you get | Fix |
|---|---|---|
| Invented a section key | `Unknown section key(s) ...: summary` + the valid key list | Use the key list from `get_template_info` |
| Omitted a required section | `Missing required section(s) ...: risks_and_mitigations` | Fill the skeleton |
| Wrote prose where a table is required | `Section 'milestones' must contain a Markdown pipe table` | Use the 3-part table syntax |
| Wrong column headers | `table headers do not match the required columns` | Copy the exact header row from the hint |
| Left a placeholder in | `contains the placeholder text '[TBD]'` | Put the real fact in, or ask the user |
| Section too short | `Section 'impact' is too short: 14 word(s), minimum 50` | Add specific detail |
| Unknown template | `Unknown template_id 'prd_doc'` + all 32 ids | Pick from the list |
| Tried `.docx` where it isn't available | `Cannot render .docx: ...` | Use `format="html"` |

---

## Where files go

`render_document` returns `{"ok": true, "path": "<absolute path>", ...}`.
**Always show the user that path.**

Default location: `~/Documents/DocSmith/`
(Windows: `C:\Users\<name>\Documents\DocSmith\`,
Android: `/storage/emulated/0/Documents/DocSmith/`).

Filenames are `YYYY-MM-DD_<template_id>_<slug>.<ext>`, sanitised for the
platform. Collisions get `-2`, `-3`.

To put the file somewhere else, pass `output_dir`. To name it yourself, pass
`filename` (the extension is added if you omit it).

---

## What the formats are for

| Format | Use it when |
|---|---|
| `docx` (default) | The user wants to edit it in Word, or send it to someone who will. |
| `html` | The user wants to see it **now**, or wants a PDF (browser → Print → Save as PDF). |
| `md` | The user wants a diffable/plain-text artifact, or to paste into another tool. |

If `format="docx"` returns an error saying python-docx is unavailable, use
`format="html"` — it is self-contained and prints to PDF cleanly.
