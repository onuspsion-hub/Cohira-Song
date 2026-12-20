# Blueprints — Sales, Grants & Governance

Five templates. Same five parts each: purpose, intake questions, ordered
section keys, section makeup, good-vs-bad.

Section keys are **exact**. A typo is rejected with the valid key list.

---

## rfp — Request for Proposal

**Purpose:** asking suppliers to bid on a defined piece of work, in a way that
lets you compare the bids fairly.

**Mandatory intake questions**

- What is being procured, and what outcome is expected?
- What are the mandatory requirements versus desirable ones?
- What deliverables and dates are required?
- How will proposals be evaluated, and with what weights?
- What must a response contain, and by when must it arrive?

**Ordered section keys**

`overview_and_background` → `scope_and_requirements` (table) →
`deliverables_and_timeline` (table) → `evaluation_criteria` (table) →
`response_instructions` → `terms_and_conditions` → `submission_details`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `overview_and_background` | 60 | Who is issuing this, what they need, the context | Marketing about the issuer |
| `scope_and_requirements` | 20 | Table: `ID \| Requirement \| Priority` | A requirement with no priority |
| `deliverables_and_timeline` | 20 | Table: `Deliverable \| Due Date \| Notes` | A date with no deliverable |
| `evaluation_criteria` | 15 | Table: `Criterion \| Weight \| Notes` | Weights that do not sum to 100 |
| `response_instructions` | 60 | What the response must contain, in what order, in what format | "Submit a proposal" |
| `terms_and_conditions` | 60 | The contractual terms the bidder must accept | Terms the bidder cannot see |
| `submission_details` | 40 | Address, deadline with timezone, contact, format | A deadline with no timezone |

**Good vs. Bad — `evaluation_criteria`**

Good:

```
| Criterion | Weight | Notes |
| --- | --- | --- |
| Price | 30 | Total cost of 3 years including support |
| Technical capability | 40 | Scored against R-1 to R-9 |
| Delivery track record | 20 | Two comparable references required |
| Support model | 10 | Response times and escalation |
```

Bad:

```
| Criterion | Weight | Notes |
| --- | --- | --- |
| Best value | High | We will pick the best one |
```

Why bad: no weights to score against, so bids cannot be compared, and "best
value" is not a criterion.

**Good vs. Bad — `submission_details`**

Good:

```
Proposals must be received by 17:00 GMT on 2026-03-30. Submit as a
single PDF to procurement@example.org with the subject "RFP-2026-014 -
<your company name>". Late submissions are not considered. Questions
must be sent to the same address by 2026-03-09; answers are published to
all bidders by 2026-03-16.
```

Bad:

```
Send us your proposal by the end of March.
```

Why bad: no address, no format, no timezone, no deadline date, no question
cutoff.

---

## grant_application — Grant Application

**Purpose:** a funding request: the need, the plan, the outcomes, the budget,
and what happens when the money runs out.

**Mandatory intake questions**

- Who is the applicant organisation, and what is its track record?
- What is the need, and what evidence shows it is real?
- What exactly will the funding make possible?
- What outcomes will be measured, and against what targets?
- What is the budget, by category?
- What happens after the grant period ends?

**Ordered section keys**

`applicant_overview` → `statement_of_need` → `project_description` →
`goals_and_outcomes` (table) → `methodology` → `budget` (table) →
`sustainability_plan` → `evaluation_plan`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `applicant_overview` | 60 | Legal name, registration, track record, relevant prior work | Mission statements |
| `statement_of_need` | 80 | The need, who has it, the evidence, why now | Emotion with no data |
| `project_description` | 80 | What will actually happen, with who and when | Restating the need |
| `goals_and_outcomes` | 20 | Table: `Outcome \| Measure \| Target` | An outcome with no measure |
| `methodology` | 70 | How the project will be delivered, the staffing, the partners | "We will deliver the project" |
| `budget` | 20 | Table: `Category \| Amount \| Justification` | A budget that does not total the request |
| `sustainability_plan` | 50 | What happens after the grant ends | "We will seek further funding" |
| `evaluation_plan` | 50 | How success will be measured, by whom, when | "We will monitor progress" |

**Good vs. Bad — `goals_and_outcomes`**

Good:

```
| Outcome | Measure | Target |
| --- | --- | --- |
| Participants complete the training | % of enrolled participants completing all 6 sessions | 80% of 120 enrolled |
| Participants enter employment | % in paid work 6 months after completion | 45% |
```

Bad:

```
| Outcome | Measure | Target |
| --- | --- | --- |
| Improve lives | Success | Many people helped |
```

Why bad: no measure, no number, no population.

**Good vs. Bad — `budget`**

Good:

```
| Category | Amount | Justification |
| --- | --- | --- |
| Trainer fees | $18,000 | 6 cohorts x 6 sessions x $500 per session |
| Venue hire | $6,000 | 6 cohorts x 6 sessions x $167 per session |
| Participant travel | $9,600 | 120 participants x 6 sessions x $13.33 per trip |
| Total | $33,600 | |
```

Bad:

```
| Category | Amount | Justification |
| --- | --- | --- |
| Project costs | $33,600 | Needed for the project |
```

Why bad: one line, no unit cost, and nothing a funder can check.

---

## feasibility_study — Feasibility Study

**Purpose:** whether something should be done: options, costs, benefits,
technical reality, and a recommendation.

**Mandatory intake questions**

- What is being evaluated, and why now?
- What options are on the table?
- What are the costs and benefits of each option?
- Is it technically feasible, and what would it take?
- What is the recommendation, and what is the roadmap?

**Ordered section keys**

`executive_summary` → `problem_and_objectives` → `options_analyzed` (table) →
`cost_benefit_analysis` (table) → `technical_feasibility` →
`risks_and_mitigations` (table) → `recommendation` → `implementation_roadmap`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `executive_summary` | 80 | The question, the options, the recommendation, the reason | A summary that recommends nothing |
| `problem_and_objectives` | 60 | What is being decided and what a good outcome looks like | Background that does not affect the decision |
| `options_analyzed` | 20 | Table: `Option \| Description \| Verdict` | One option presented as a comparison |
| `cost_benefit_analysis` | 20 | Table: `Item \| Cost \| Benefit \| Net` | Benefits with no quantification or note |
| `technical_feasibility` | 70 | Whether it can be built, what it requires, what is unknown | "It is technically possible" |
| `risks_and_mitigations` | 20 | Table: `Risk \| Likelihood \| Impact \| Mitigation` | A risk with no mitigation |
| `recommendation` | 60 | The recommendation, the reason, and what would change it | A list of options with no pick |
| `implementation_roadmap` | 50 | Phases, dates, decision points | "Then we implement it" |

**Good vs. Bad — `cost_benefit_analysis`**

Good:

```
| Item | Cost | Benefit | Net |
| --- | --- | --- | --- |
| Year 1 | $240,000 build, $60,000 run | $180,000 labour saved | -$120,000 |
| Year 2 | $60,000 run | $310,000 labour saved | +$250,000 |
| Year 3 | $60,000 run | $310,000 labour saved | +$250,000 |
```

Bad:

```
| Item | Cost | Benefit | Net |
| --- | --- | --- | --- |
| Building it | Expensive | Big savings | Positive |
```

Why bad: no numbers, no timeframe, no basis.

**Good vs. Bad — `recommendation`**

Good:

```
Proceed with Option B, phased: build the core in 2026 and defer the
reporting module to 2027. Option A is cheaper up front but depends on a
vendor API that is being deprecated in Q3 2026. Option C was rejected
because the two-year payback exceeds the board's 18-month threshold.
This recommendation would change if the vendor confirms a supported
migration path before 2026-06-01.
```

Bad:

```
All three options have merit and should be considered further.
```

Why bad: does not decide, and does not say what evidence would change the
answer.

---

## board_update — Board Update

**Purpose:** a periodic update for a board or investors: the numbers, the
issues, and the decisions you need from them.

**Mandatory intake questions**

- What period does this update cover?
- What are the headline numbers, actual against target?
- What are the top risks or issues right now?
- What decisions or approvals are requested from the board?
- What is the outlook for the next period?

**Ordered section keys**

`headline_metrics` (table) → `performance_against_plan` (table) →
`operational_update` → `risks_and_issues` (table) →
`financial_position` (table) → `decisions_requested` (table) → `outlook`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `headline_metrics` | 15 | Table: `Metric \| Actual \| Target \| Status` | A metric with no target |
| `performance_against_plan` | 15 | Table: `Area \| Plan \| Actual \| Variance` | A variance with no explanation in the text |
| `operational_update` | 70 | What happened, what changed, what it means | A list of activities with no meaning |
| `risks_and_issues` | 15 | Table: `Issue \| Impact \| Mitigation \| Owner` | An issue with no owner |
| `financial_position` | 15 | Table: `Item \| Amount \| Period` | A balance with no date |
| `decisions_requested` | 15 | Table: `Decision \| Options \| Recommendation \| Deadline` | A decision with no deadline |
| `outlook` | 50 | What you expect next period and what would change it | Optimism with no basis |

**Good vs. Bad — `decisions_requested`**

Good:

```
| Decision | Options | Recommendation | Deadline |
| --- | --- | --- | --- |
| Approve the second support hire | Approve / defer to Q3 | Approve now; backlog is 412 tickets | 2026-04-15 |
| Extend the pilot with B Ltd | Extend 6 months / end | Extend; they are the largest account | 2026-04-30 |
```

Bad:

```
| Decision | Options | Recommendation | Deadline |
| --- | --- | --- | --- |
| Hiring | Yes or no | Maybe later | None |
```

Why bad: no context, no recommendation, no date, and nothing for the board to
actually decide.

**Good vs. Bad — `headline_metrics`**

Good:

```
| Metric | Actual | Target | Status |
| --- | --- | --- | --- |
| New accounts | 62 | 80 | Behind |
| Gross margin | 71% | 68% | Ahead |
| Monthly churn | 3.1% | 4.0% | Ahead |
```

Bad:

```
| Metric | Actual | Target | Status |
| --- | --- | --- | --- |
| Growth | Good | More | OK |
```

Why bad: no numbers, no unit, no period.

---

## case_study — Case Study

**Purpose:** a customer story with measurable results, written for a
prospective customer.

**Mandatory intake questions**

- Who is the customer, and what do they do?
- What was the problem before the intervention?
- What exactly was done, and over what period?
- What results were measured, and how?
- Is there an approved quote from the customer?

**Ordered section keys**

`customer_overview` → `challenge` → `solution` → `implementation` →
`results` (table) → `customer_quote` → `takeaways`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `customer_overview` | 50 | Who they are, size, sector, what they do | Marketing about the customer |
| `challenge` | 70 | The problem, with the cost of the problem | A vague "needed to improve efficiency" |
| `solution` | 70 | What was deployed, how it was configured, why that way | A product feature list |
| `implementation` | 60 | Timeline, phases, who did what, obstacles | "It was easy" |
| `results` | 15 | Table: `Metric \| Before \| After \| Change` | A result with no baseline |
| `customer_quote` | 20 | An approved, attributed quote | A quote with no attribution |
| `takeaways` | 50 | What another customer in this position should know | Restating the results |

**Good vs. Bad — `results`**

Good:

```
| Metric | Before | After | Change |
| --- | --- | --- | --- |
| Invoice processing time | 14 minutes | 3 minutes | -79% |
| Invoices processed per month | 1,200 | 4,800 | +300% |
| Error-related credit notes | 38 per month | 4 per month | -89% |
```

Bad:

```
| Metric | Before | After | Change |
| --- | --- | --- | --- |
| Efficiency | Low | High | Big improvement |
```

Why bad: no baseline number, no after number, no unit.

**Good vs. Bad — `customer_quote`**

Good:

```
"Before we moved to the platform, two people spent most of every month
closing the books. Now one person does it in four days." - M. Adeyemi,
Finance Director, Northgate Logistics
```

Bad:

```
"Great product, highly recommended!"
```

Why bad: no attribution, no role, no specifics, and it says nothing a
prospect could use.

---

## How these five differ

| You need... | Template |
|---|---|
| to ask suppliers to bid | `rfp` |
| to ask a funder for money | `grant_application` |
| to decide whether to do something | `feasibility_study` |
| to report to your board or investors | `board_update` |
| to show a prospect what you did for someone else | `case_study` |
