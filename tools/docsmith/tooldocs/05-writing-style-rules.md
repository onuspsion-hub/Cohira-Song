# Writing Style Rules

**Read this before drafting anything.** It applies to all 32 templates.

These are not preferences. Each rule exists because breaking it produces a
document that a reader can tell was machine-generated, or that a validator will
reject.

---

## 1. The validator will reject these

| Rule | What happens if you break it |
|---|---|
| No placeholder text: `[TBD]`, `[INSERT ...]`, `TODO`, `XXX`, `Lorem ipsum`, `<insert>`, `TBC`, `???` | Rejected with the exact marker named |
| A table-mandatory section must contain a real pipe table | Rejected with the expected columns |
| Table headers must match the required columns exactly | Rejected with both header rows shown |
| Every required section key must be present and non-empty | Rejected with the missing keys listed |
| No section may be below its minimum word count | Rejected with the count and the floor |
| A table cell may not be just `N/A` or a dash | Rejected |

The validator returns **one error at a time, most-fundamental first**. Fix what
the `hint` says and call `render_document` again.

---

## 2. Never invent facts

This is the rule that matters most.

**Do not fabricate:** financial figures, legal references, dates, measurements,
names of people or organisations, or results.

If a fact is missing:

1. Check the user's message and any workspace files again.
2. If it is still missing, **ask**. A short bulleted list of questions is a
   good answer.
3. If the user cannot supply it, write the document without that claim. Do not
   fill the gap with a plausible number.

A document with one honest gap is useful. A document with an invented budget
is worse than no document, because someone will act on it.

### What to say instead of inventing

Bad:

```
| Category | Amount | Justification |
| --- | --- | --- |
| Engineering | $900,000 | Two engineers for 12 months |
```

(when the user never mentioned an amount)

Good:

```
I need two numbers before I can write the use_of_funds table:

- How much are you raising in total?
- What is the split between engineering, go-to-market, and working capital?
```

---

## 3. Active voice, and name the actor

Bad:

```
It was decided that the process would be reviewed.
```

Good:

```
The operations manager reviews the process each quarter.
```

If you cannot name the actor, the sentence is probably not saying anything.

---

## 4. Dates are ISO 8601

| Use | Not |
|---|---|
| `2026-03-14` | 14 March 2026, March 14th, 03/14/26 |
| `2026-03` | March 2026 |
| `2026-Q1` | first quarter |
| `14:20 UTC` | 2:20pm |

A date without a timezone in a timeline is a defect: `14:20 UTC`, not `14:20`.

---

## 5. No filler

Delete these on sight:

- "I hope this finds you well."
- "It is important to note that..."
- "In today's fast-paced business environment..."
- "This document aims to describe..."
- "As previously mentioned..."
- "At the end of the day..."
- "Let's dive in."
- "It goes without saying..."

And delete the structural version of the same thing: a sentence that announces
what the next paragraph will say. The next paragraph is right there.

Bad:

```
In this section, we will discuss the risks the project faces and how we
plan to mitigate each of them.
```

Good:

```
The project faces three risks: supplier capacity, a single-person
dependency on the pricing model, and the Q3 regulatory deadline.
```

---

## 6. Say the number

Bad:

```
Significantly faster.
```

Good:

```
79% faster (14 minutes to 3 minutes).
```

If a claim cannot be quantified, say what it is based on:

```
Three of the five pilot sites reported the same failure in the first week.
```

---

## 7. Headings

- Use `## ` for a subheading **inside** a section.
- Use `### ` for a deeper level.
- Do not use `# `. The document title is passed separately as `title`.
- Headings are sentence case, not Title Case: `Root cause analysis`, not
  `Root Cause Analysis`.

The section title itself comes from `schemas.json` — you do not write it. If
your section body opens with a `## ` heading, that heading is used as the
section title, so only do that if you are deliberately overriding it.

---

## 8. Tables — exact syntax

```
| Column A | Column B |
| --- | --- |
| value | value |
| value | value |
```

- **Line 1** — the header row, with a pipe at both ends.
- **Line 2** — the separator: one `---` per column, piped.
- **Line 3+** — data rows, same number of cells as the header.
- **No `|` inside cell text.** Use ` / ` instead: `| North / East | 12 |`.
- A cell is a short phrase, not a paragraph. If it needs a paragraph, it
  belongs in prose below the table.

### Column headers must match exactly

Copy them from `get_template_info` → `required_tables`. Capitalisation is not
checked; the words and their order are.

### Every row must be complete

Bad (a ragged row — will be rejected):

```
| Milestone | Owner | Due |
| --- | --- | --- |
| Contract signed | R. Okafor | 2026-02-01 |
| First delivery | M. Adeyemi |
```

---

## 9. Tone calibration

The same rules, different register. Match the document to its reader.

### Formal business and governance documents

`business_plan`, `investment_prospectus`, `statement_of_work`,
`compliance_audit`, `policy_document`, `board_update`, `rfp`,
`grant_application`

- Third person. No contractions.
- Full sentences. No exclamation marks.
- Precision over warmth. "The supplier shall deliver" not "we'll get it to you".

### Technical documents

`prd`, `rfc_adr`, `technical_spec`, `runbook`, `release_notes`

- Direct and imperative for procedures: "Run the migration, then check the row
  count."
- Commands in backticks: `` `kubectl rollout status` ``.
- Present tense for how things work, past tense for what changed.

### Correspondence

`formal_response_rebuttal`, `demand_notice_letter`, `cover_letter`,
`executive_memo_email`, `offer_resignation_letter`

- First person, plain, courteous. Contractions are fine.
- Short paragraphs. One idea each.
- **No legal threats, no adjectives about the recipient's conduct.** State the
  facts and the requested action.
- A letter is allowed to be 200 words. Do not pad it to look substantial.

### Analytical

`structured_essay_brief`

- Thesis first, in the first two sentences.
- Evidence attributed: "According to the 2025 audit..." not "studies show".

---

## 10. Length is set by the template, not by ambition

Each template has a `min_total_words` and a `max_total_words` in
`schemas.json`. The per-section minimums are the important ones — they exist to
catch an empty section, not to force padding.

If you are near the minimum and have nothing more to say, **you are done**. Add
nothing. A 190-word cover letter that says one true thing well beats a
400-word one that repeats itself.

---

## 11. Numbers and units

- Currency: `$1,200` or `USD 1,200` — pick one and stay with it.
- Percentages: `38%`, not `38 percent`.
- Ranges: `5-50`, not `5 to 50`.
- Thousands separators: `42,000`.
- A number without a unit is a defect: `14` what? `$14`? `14 minutes`? `14%`?

---

## 12. Before you call render_document

- [ ] Every required section key is present and non-empty.
- [ ] Every table-mandatory section has a header row, a separator row, and at least one data row.
- [ ] Every table's headers match the required columns, in order.
- [ ] No `|` inside any cell.
- [ ] No placeholder text anywhere.
- [ ] All dates are ISO 8601, and all times carry a timezone.
- [ ] No invented numbers — every figure came from the user.
- [ ] No filler sentences.
- [ ] No section that merely announces what the next section will say.

If a fact is missing and the user has not supplied it, **stop and ask**. That
is the correct behaviour, not a failure.
