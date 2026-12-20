# Blueprints — Everyday Comms & Letters

Six templates for correspondence and short-form writing. Same five parts each:
purpose, intake questions, ordered section keys, section makeup, good-vs-bad.

**These are short by design.** A cover letter with a 900-word floor is a bad
cover letter. Per-section minimums here are sentence-level (6-15 words), and
total floors are 120-400 words. If you have said the thing, stop.

Section keys are **exact**. A typo is rejected with the valid key list.

---

## formal_response_rebuttal — Formal Response / Rebuttal

**Purpose:** a structured reply to a dispute, complaint, or escalation —
acknowledging it, answering it point by point, and stating what you want.

**Mandatory intake questions**

- Who are you writing to, and what did they claim or ask?
- What is your reference (their letter, ticket, invoice, date)?
- What are the facts that support your position, with evidence?
- What outcome do you want, and by when?

**Ordered section keys**

`acknowledgment_context` → `point_by_point_facts` (table) →
`requested_resolution` → `deadline_next_steps`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `acknowledgment_context` | 30 | What you received, when, your reference, what this letter responds to | Admitting or denying anything yet |
| `point_by_point_facts` | 8 | Table: `Claim \| Fact \| Evidence` | A row where "Fact" restates the claim |
| `requested_resolution` | 25 | What you want them to do, specifically | A demand with no specific action |
| `deadline_next_steps` | 25 | By when, and what happens next if not resolved | A threat you will not carry out |

**Good vs. Bad — `point_by_point_facts`**

Good:

```
| Claim | Fact | Evidence |
| --- | --- | --- |
| Invoice 4471 was never received | It was delivered and signed for on 2026-01-14 | Courier POD 88421, signed J. Marsh |
| No reminder was sent | Two reminders were sent | Emails of 2026-01-28 and 2026-02-11 |
```

Bad:

```
| Claim | Fact | Evidence |
| --- | --- | --- |
| They say we didn't send it | We did send it | We have records |
```

Why bad: "Fact" restates the claim, and "we have records" is not evidence
anyone can check.

**Good vs. Bad — `requested_resolution`**

Good:

```
Please withdraw the late-payment charge of $145 applied on 2026-02-20,
and confirm in writing that invoice 4471 is settled in full. No further
action is required from us.
```

Bad:

```
Please do the right thing and sort this out.
```

Why bad: no specific action, nothing that can be confirmed.

---

## demand_notice_letter — Demand Notice Letter

**Purpose:** a formal notice that an obligation has been breached, and what
must happen by when.

**Mandatory intake questions**

- Who are the parties and what is the contract or account reference?
- What are the facts, in date order, with evidence?
- What specific obligation has been breached?
- What remedy do you require, and by what date?

**Ordered section keys**

`parties_reference` → `statement_of_facts` (table) → `specific_breach` →
`required_remedy_deadline` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `parties_reference` | 25 | Both parties, the agreement reference, the date of this notice | Ambiguous party names |
| `statement_of_facts` | 8 | Table: `Date \| Event \| Evidence` | An undated event |
| `specific_breach` | 35 | The exact clause or obligation breached, and how | Characterising the other party's conduct |
| `required_remedy_deadline` | 6 | Table: `Remedy \| Deadline` | A remedy with no date |

**Good vs. Bad — `statement_of_facts`**

Good:

```
| Date | Event | Evidence |
| --- | --- | --- |
| 2026-01-05 | Goods delivered, invoice 4471 issued | Signed delivery note DN-2214 |
| 2026-02-04 | Payment due, 30 days from invoice | Agreement clause 6.2 |
| 2026-03-06 | No payment received | Bank statement extract |
```

Bad:

```
| Date | Event | Evidence |
| --- | --- | --- |
| Recently | You stopped paying | Our records |
```

Why bad: no dates, no invoice reference, no evidence anyone can verify.

**Good vs. Bad — `specific_breach`**

Good:

```
Clause 6.2 of the Supply Agreement requires payment within 30 days of
invoice. Invoice 4471 was issued on 2026-01-05 and was therefore due on
2026-02-04. As at the date of this notice, $4,850 remains unpaid.
```

Bad:

```
You have acted in bad faith and breached the agreement in numerous ways.
```

Why bad: names no clause, no amount, no dates, and "bad faith" is an
allegation you would have to prove.

---

## cover_letter — Cover Letter

**Purpose:** a targeted pitch for one specific role, showing fit with evidence.

**Mandatory intake questions**

- What is the role, company, and where did you see it?
- What are your two or three most relevant achievements, with numbers?
- What about the company or mission do you actually care about?
- Who is the letter addressed to, and what is the ask?

**Ordered section keys**

`hook_role_fit` → `quantified_achievements` (table) →
`company_mission_alignment` → `call_to_action`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `hook_role_fit` | 40 | The role, who you are, why this role specifically | "I am writing to apply for..." as the first sentence |
| `quantified_achievements` | 12 | Table: `Achievement \| Metric \| Relevance` | An achievement with no number |
| `company_mission_alignment` | 40 | Something specific about them and how your work connects | Generic praise |
| `call_to_action` | 20 | What you want next, and when you are available | "I look forward to hearing from you" as the only sentence |

**Good vs. Bad — `hook_role_fit`**

Good:

```
Your Staff Engineer role on the payments platform is the first posting
I have seen that puts reconciliation reliability in the title. I have
spent the last four years doing exactly that: at Northgate I rebuilt the
reconciliation pipeline that closes 1.2 million transactions a night.
```

Bad:

```
I am writing to express my strong interest in the position advertised
on your careers page. I believe I would be a great fit for your team.
```

Why bad: it says nothing about the role or the applicant, and it could be
sent to any company.

**Good vs. Bad — `quantified_achievements`**

Good:

```
| Achievement | Metric | Relevance |
| --- | --- | --- |
| Rebuilt nightly reconciliation pipeline | 1.2M transactions per night, zero missed closes in 18 months | Core requirement of this role |
| Cut p99 settlement latency | 4.2s to 380ms | Same architecture you describe in the job post |
```

Bad:

```
| Achievement | Metric | Relevance |
| --- | --- | --- |
| Hard worker | Always gave 100% | Good fit |
```

Why bad: not an achievement, not a metric, not relevant to anything.

---

## executive_memo_email — Executive Memo / Email

**Purpose:** a short, high-signal message that leads with the conclusion and
ends with what you need from the reader.

**Mandatory intake questions**

- What is the single most important sentence?
- What data or context supports it?
- What decision or action is needed, from whom, by when?

**Ordered section keys**

`bluf` → `key_context_data` (table) → `decision_needed` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `bluf` | 30 | The conclusion, in the first sentence, with the ask | Any preamble before the conclusion |
| `key_context_data` | 10 | Table: `Item \| Value \| Source` | Data with no source |
| `decision_needed` | 8 | Table: `Decision \| Owner \| Deadline` | A decision with no owner |

**Good vs. Bad — `bluf`**

Good:

```
We need approval for two temporary support hires by 2026-04-15. The
support backlog is 412 tickets, three times plan, and at the current
clear rate it will not clear before June without them. Cost is $48,000
for six months.
```

Bad:

```
I wanted to reach out and share some thoughts about the support
situation we have been seeing over the last few weeks. As you know,
support volumes have been quite high recently...
```

Why bad: three sentences and the reader still does not know what is being
asked.

**Good vs. Bad — `decision_needed`**

Good:

```
| Decision | Owner | Deadline |
| --- | --- | --- |
| Approve 2 temporary support hires | D. Whitfield | 2026-04-15 |
| Confirm the $48,000 comes from the Q2 contingency | D. Whitfield | 2026-04-15 |
```

Bad:

```
| Decision | Owner | Deadline |
| --- | --- | --- |
| Sort out support | Leadership | Soon |
```

Why bad: no named owner, no date, and "sort out support" is not a decision.

---

## offer_resignation_letter — Offer / Resignation Letter

**Purpose:** a clean employment transition: an offer acceptance, a
counter-offer, or a resignation.

**Mandatory intake questions**

- What is the role and the effective date?
- What are the key terms (compensation, start date, notice period)?
- What is the transition plan, and who takes over what?

**Ordered section keys**

`role_effective_date` → `key_terms_transition` (table) →
`appreciation_signoff`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `role_effective_date` | 30 | The role, the effective date, the purpose of the letter | Ambiguity about which date is which |
| `key_terms_transition` | 10 | Table: `Item \| Detail` | A term that is not in the offer or contract |
| `appreciation_signoff` | 30 | Brief, sincere, and the sign-off | Long emotional passages; airing grievances |

**Good vs. Bad — `key_terms_transition`**

Good:

```
| Item | Detail |
| --- | --- |
| Position | Senior Analyst, Data Quality |
| Start date | 2026-05-04 |
| Salary | $92,000 per year, paid monthly |
| Reports to | Head of Data, M. Adeyemi |
```

Bad:

```
| Item | Detail |
| --- | --- |
| Position | The role we discussed |
| Start date | Soon |
| Salary | Agreed |
```

Why bad: none of these terms can be checked against the offer, and "agreed"
is not a number.

**Good vs. Bad — `appreciation_signoff` (resignation)**

Good:

```
I am grateful for the four years here, particularly for the chance to
build the reconciliation team from two people to nine. I am happy to
help with the handover in whatever way is most useful.
```

Bad:

```
I want to thank you for the opportunities, although I have often felt
that my contributions were not fully recognised, and I hope this is a
lesson to the organisation.
```

Why bad: it is a grievance in a resignation letter. The letter is a record
that will be read by HR and possibly by your next employer.

---

## structured_essay_brief — Structured Essay / Brief

**Purpose:** a thesis-driven argument: the claim, the evidence, the strongest
objection, and the synthesis.

**Mandatory intake questions**

- What is your thesis, in one sentence?
- What are the strongest arguments for it, and what evidence supports each?
- What is the strongest objection, and how do you answer it?
- What is the conclusion or call to action?

**Ordered section keys**

`hook_thesis` → `supporting_arguments` (table) →
`counterargument_rebuttal` → `synthesis_conclusion`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `hook_thesis` | 50 | The hook, then the thesis in one clear sentence | A thesis that hedges ("may possibly be somewhat") |
| `supporting_arguments` | 12 | Table: `Argument \| Evidence \| Strength` | An argument with no evidence |
| `counterargument_rebuttal` | 60 | The strongest opposing case, stated fairly, then answered | A straw man |
| `synthesis_conclusion` | 50 | What follows from the argument, and what should be done | Restating the thesis |

**Good vs. Bad — `counterargument_rebuttal`**

Good:

```
The strongest objection is that remote work reduces the informal
collaboration that produces junior engineers. That objection has real
support: the 2024 internal survey found that engineers with under two
years' tenure reported 40% fewer unplanned conversations with senior
colleagues. The rebuttal is that this measures a practice, not a
constraint. The same survey found that teams with a weekly one-to-one
and a shared review rotation reported no decline. The variable is
structured mentorship, not physical proximity.
```

Bad:

```
Some people say remote work is bad, but they are wrong because remote
work is actually good and everyone likes it.
```

Why bad: the objection is not stated fairly, no evidence is offered on
either side, and the rebuttal is an assertion.

**Good vs. Bad — `supporting_arguments`**

Good:

```
| Argument | Evidence | Strength |
| --- | --- | --- |
| Structured mentorship replaces proximity | Teams with weekly 1:1s reported no decline (2024 survey) | Strong - direct measure |
| Retention improves | 12% lower attrition in remote-eligible roles over 2 years | Moderate - confounded by role type |
```

Bad:

```
| Argument | Evidence | Strength |
| --- | --- | --- |
| It's better | Everyone knows this | Very strong |
```

Why bad: no evidence, no source, and the "strength" is an assertion rather
than a judgement about the evidence.

---

## Which letter do I need?

| Situation | Template |
|---|---|
| Someone sent you a complaint or claim and you need to answer it | `formal_response_rebuttal` |
| You need to formally demand payment, a fix, or a cure | `demand_notice_letter` |
| You are applying for a job | `cover_letter` |
| You need a decision or action from a colleague or stakeholder | `executive_memo_email` |
| You are accepting an offer, countering, or resigning | `offer_resignation_letter` |
| You are arguing a position with evidence | `structured_essay_brief` |
