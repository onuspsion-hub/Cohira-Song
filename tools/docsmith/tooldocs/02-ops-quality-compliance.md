# Blueprints — Operations, Quality & Compliance

Five templates. Same five parts each: purpose, intake questions, ordered
section keys, section makeup, good-vs-bad.

Section keys are **exact**. A typo is rejected with the valid key list.

---

## sop — Standard Operating Procedure

**Purpose:** how a task is actually performed, by whom, with what, and how you
know it was done correctly.

**Mandatory intake questions**

- What task does this procedure cover, and what does it exclude?
- Who performs it, and who approves or checks it?
- What materials, systems, or access are needed before starting?
- What are the actual steps, in order, as performed today?
- How do you know it was done correctly?
- Who owns this document, and when was it last revised?

**Ordered section keys**

`purpose_and_scope` → `definitions` → `roles_and_responsibilities` (table) →
`required_materials` → `procedure` (table) → `quality_checks` →
`records_and_retention` → `revision_history` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `purpose_and_scope` | 40 | What the procedure covers, what it excludes, which site/team | "This document describes..." preamble |
| `definitions` | 30 | Only terms a new starter would not know | Dictionary definitions of ordinary words |
| `roles_and_responsibilities` | 15 | Table: `Role \| Responsibility` | Personal names where a role belongs |
| `required_materials` | 30 | Tools, systems, access, PPE, documents needed before step 1 | "As required" |
| `procedure` | 20 | Table: `Step \| Action \| Owner \| Notes` | Steps that say "handle appropriately" |
| `quality_checks` | 40 | What is checked, by whom, how often, what happens on failure | "Check for quality" |
| `records_and_retention` | 30 | What record is created, where it is kept, how long | "Keep records" |
| `revision_history` | 10 | Table: `Version \| Date \| Author \| Change` | An empty history |

**Good vs. Bad — `procedure`**

Good:

```
| Step | Action | Owner | Notes |
| --- | --- | --- | --- |
| 1 | Scan each pallet label with the handheld | Receiver | Reject any label that will not scan |
| 2 | Compare pallet count to the delivery note | Receiver | Discrepancy above 2 units goes to the supervisor |
| 3 | Sign the delivery note and file it in bay 4 | Receiver | Retain 24 months |
```

Bad:

```
| Step | Action | Owner | Notes |
| --- | --- | --- | --- |
| 1 | Receive the goods | Warehouse | Follow procedure |
| 2 | Check everything is fine | Warehouse | |
```

Why bad: no tool named, no threshold, no owner beyond a department, and
"follow procedure" inside a procedure is circular.

**Good vs. Bad — `quality_checks`**

Good:

```
Every 20th pallet is re-weighed on the floor scale. A variance above
0.5% of the delivery note weight stops the line and the supervisor
re-checks the previous 19 pallets. All checks are logged on form
WH-04 with the time and initials.
```

Bad:

```
Quality checks should be performed regularly to ensure standards
are maintained.
```

Why bad: no frequency, no threshold, no owner, no record.

---

## quality_inspection_report — Quality Inspection Report

**Purpose:** what was inspected, against what, what was found, and what
happens to the item now.

**Mandatory intake questions**

- What was inspected (item, batch, lot, or site)?
- Against what standard or specification?
- What was the sample size or inspection method?
- What defects were found, with severity and location?
- What is the disposition (accept, reject, rework, hold)?

**Ordered section keys**

`inspection_summary` → `scope_and_reference` → `method_and_criteria` →
`findings` (table) → `defects_and_nonconformance` (table) → `disposition` →
`corrective_actions` (table) → `signoff`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `inspection_summary` | 60 | What was inspected, when, by whom, the headline result | Burying a fail in the middle of a paragraph |
| `scope_and_reference` | 40 | Item/batch/site, quantity, the standard or spec, the reference number | "Various items" |
| `method_and_criteria` | 50 | How it was inspected, sample size, acceptance criteria | "Visual inspection" with no criteria |
| `findings` | 20 | Table: `Finding \| Requirement \| Result` | A result that is not pass or fail |
| `defects_and_nonconformance` | 20 | Table: `ID \| Defect \| Severity \| Location` | A defect with no severity |
| `disposition` | 40 | Accept / reject / rework / hold, and the reason | "To be decided" |
| `corrective_actions` | 20 | Table: `Action \| Owner \| Due Date \| Status` | An action with no owner |
| `signoff` | 20 | Who inspected, who reviewed, dates | A signature block with no name |

**Good vs. Bad — `defects_and_nonconformance`**

Good:

```
| ID | Defect | Severity | Location |
| --- | --- | --- | --- |
| D-01 | Weld porosity 2.1 mm | Major | Bracket 4, left flange |
| D-02 | Label adhesive lifting | Minor | 3 of 50 cartons |
```

Bad:

```
| ID | Defect | Severity | Location |
| --- | --- | --- | --- |
| 1 | Poor quality | High | Some units |
```

Why bad: no measurable description, no count, no location you could go and
look at.

**Good vs. Bad — `disposition`**

Good:

```
Lot 4471 is rejected. D-01 exceeds the 1.5 mm porosity limit in
spec QS-12 section 4.3. The 47 remaining units are held in quarantine
bay Q2 pending rework by the supplier; rework is not authorised in-house
because the affected flange is not replaceable on site.
```

Bad:

```
The lot has some issues and will be looked at by the team.
```

Why bad: no decision, no reason, no location, no next state.

---

## incident_postmortem — Incident Postmortem (RCA)

**Purpose:** what happened, why, what the impact was, and what changes so it
does not happen again.

**Mandatory intake questions**

- What happened, and when (date, time, timezone)?
- Who or what was affected, and for how long?
- What is the evidence (logs, tickets, timestamps)?
- What was the root cause, as distinct from the trigger?
- Who owns each corrective action, and by when?

**Ordered section keys**

`incident_summary` → `impact` → `timeline` (table) → `root_cause_analysis` →
`contributing_factors` → `detection_and_response` → `corrective_actions` (table) →
`lessons_learned`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `incident_summary` | 60 | What broke, when, for how long, the cause in one sentence | Speculation about cause |
| `impact` | 50 | Who was affected, how many, for how long, what it cost | "Significant impact" |
| `timeline` | 20 | Table: `Time \| Event \| Source` | Times with no timezone; events with no source |
| `root_cause_analysis` | 80 | Why it happened, the mechanism, the evidence | "Human error" as a root cause |
| `contributing_factors` | 50 | What made it worse or possible | Blame of individuals |
| `detection_and_response` | 50 | How it was found, how long that took, how it was handled | "It was fixed" |
| `corrective_actions` | 20 | Table: `Action \| Owner \| Due Date \| Status` | "Be more careful" |
| `lessons_learned` | 40 | What generalises beyond this incident | Restating the corrective actions |

**Good vs. Bad — `timeline`**

Good:

```
| Time | Event | Source |
| --- | --- | --- |
| 14:20 UTC | 503 rate crosses 30% | Alertmanager |
| 14:26 UTC | On-call acknowledges | PagerDuty |
| 14:41 UTC | Pool size raised from 20 to 60 | Deploy log |
```

Bad:

```
| Time | Event | Source |
| --- | --- | --- |
| Around 2pm | The site went down | Someone noticed |
| Later | We fixed it | - |
```

Why bad: no timezone, no precision, no verifiable source, and the
resolution step is not described.

**Good vs. Bad — `root_cause_analysis`**

Good:

```
The connection pool was sized at 20 when the service was written for a
single worker. In release 4.2 (2026-02-04) the worker tier was scaled to
three instances, each opening its own 20-connection pool, so the database
saw 60 concurrent connections against a limit of 50. Connections queued,
requests timed out at 5s, and the 503s followed. The sizing was never
reviewed because the pool size lives in a config file that the scaling
runbook does not mention.
```

Bad:

```
The engineer made a mistake and deployed a bad change. Human error was
the root cause. We will be more careful in future.
```

Why bad: "human error" is a stopping point, not a cause. It names no
mechanism, no evidence, and no system condition that made the error possible.

---

## compliance_audit — Compliance Audit

**Purpose:** what was tested, against what criteria, what was found, and what
is being done about it.

**Mandatory intake questions**

- What is being audited, and for what period?
- Which standards, regulations, or policies are the criteria?
- What controls were tested, and how?
- What evidence was reviewed for each finding?
- What are the nonconformities and their severity?
- Who owns remediation, and by when?

**Ordered section keys**

`audit_scope_and_objectives` → `criteria_and_references` → `methodology` →
`findings` (table) → `nonconformities` (table) → `evidence_reviewed` →
`remediation_plan` (table) → `conclusion`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `audit_scope_and_objectives` | 50 | What was audited, the period, what the audit set out to establish | "A thorough audit was conducted" |
| `criteria_and_references` | 40 | The standards, clauses, and internal policies used | An unnamed "best practice" |
| `methodology` | 50 | Sampling, interviews, document review, testing approach | "Reviewed the documents" |
| `findings` | 20 | Table: `Finding \| Control \| Result \| Severity` | A result that is not a compliance state |
| `nonconformities` | 20 | Table: `ID \| Nonconformity \| Clause \| Severity` | A nonconformity with no clause |
| `evidence_reviewed` | 40 | What documents, systems, or records were examined, with dates | "All relevant documents" |
| `remediation_plan` | 20 | Table: `Action \| Owner \| Due Date \| Status` | A remediation with no date |
| `conclusion` | 50 | The overall opinion, and its basis | A conclusion that contradicts the findings table |

**Good vs. Bad — `nonconformities`**

Good:

```
| ID | Nonconformity | Clause | Severity |
| --- | --- | --- | --- |
| NC-1 | Access reviews not performed for 2 of 4 quarters | ISO 27001 A.9.2.5 | Major |
| NC-2 | Backup restore test not evidenced | ISO 27001 A.12.3.1 | Minor |
```

Bad:

```
| ID | Nonconformity | Clause | Severity |
| --- | --- | --- | --- |
| 1 | Documentation could be better | Best practice | Low |
```

Why bad: no clause, no specific failure, and "could be better" is an
observation rather than a nonconformity.

**Good vs. Bad — `evidence_reviewed`**

Good:

```
Access review records for Q1 and Q2 2025 (documents AR-2025-01,
AR-2025-02); Q3 and Q4 were requested on 2026-01-12 and not provided by
the audit close on 2026-01-30. Backup restore log BR-2025-11 was
reviewed; no restore test is recorded for the year.
```

Bad:

```
We looked at the access management documentation and the backup
documentation and they seemed mostly fine.
```

Why bad: no document identifiers, no dates, no gap identified.

---

## policy_document — Policy Document

**Purpose:** a rule that applies to a defined population, with a defined owner
and defined consequences.

**Mandatory intake questions**

- What does this policy govern, and who does it apply to?
- What is the specific rule or requirement?
- Who enforces it, and what happens on a breach?
- How are exceptions requested and approved?
- Who owns the policy, and how often is it reviewed?

**Ordered section keys**

`purpose` → `scope` → `definitions` → `policy_statements` →
`roles_and_responsibilities` (table) → `compliance_and_enforcement` →
`exceptions` → `review_and_revision`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `purpose` | 40 | Why the policy exists, in one paragraph | The policy restated as a list of rules |
| `scope` | 40 | Who and what it applies to, and any explicit carve-outs | "Everyone" with no carve-outs |
| `definitions` | 30 | Terms used in a specific way in this policy | Terms defined identically to the dictionary |
| `policy_statements` | 80 | The rules, each numbered, each testable | "Employees should act responsibly" |
| `roles_and_responsibilities` | 15 | Table: `Role \| Responsibility` | A responsibility with no role |
| `compliance_and_enforcement` | 50 | Who monitors, what happens on breach, the escalation path | "Non-compliance will be dealt with" |
| `exceptions` | 30 | How to request an exception, who approves, how long it lasts | "Exceptions are at management discretion" |
| `review_and_revision` | 30 | Owner, review frequency, next review date, version | No next review date |

**Good vs. Bad — `policy_statements`**

Good:

```
1. Company devices must have full-disk encryption enabled before any
   company data is stored on them. The IT team verifies this during
   onboarding and again at each annual review.
2. Company data must not be stored on personal cloud accounts. The only
   approved storage is the corporate SharePoint tenant.
3. A lost or stolen device must be reported to the IT service desk within
   4 hours of discovery.
```

Bad:

```
Employees must take reasonable care of company information and act
responsibly at all times.
```

Why bad: "reasonable" and "responsibly" are not testable, so the policy
cannot be enforced or audited.

**Good vs. Bad — `exceptions`**

Good:

```
An exception is requested by email to the Information Security Manager
with the reason, the scope, and the duration. Exceptions are approved or
refused within 5 business days and recorded in the exceptions register.
Approved exceptions are valid for a maximum of 90 days and must be
re-requested if still needed.
```

Bad:

```
Exceptions may be granted by management where appropriate.
```

Why bad: no mechanism, no approver, no duration, no record.

---

## How the ops templates differ

| You need... | Template |
|---|---|
| to tell someone *how* to do a task | `sop` |
| to record what was *found* in an inspection | `quality_inspection_report` |
| to explain *why* something broke | `incident_postmortem` |
| to state *whether* controls are working | `compliance_audit` |
| to set a *rule* people must follow | `policy_document` |
