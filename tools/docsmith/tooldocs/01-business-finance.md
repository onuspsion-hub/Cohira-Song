# Blueprints — Business & Finance

Six templates. Each blueprint has the same five parts:

1. **Template ID & purpose**
2. **Mandatory intake questions** — ask these before drafting if the user hasn't answered them
3. **Ordered section keys** — exactly the keys `schemas.json` expects, in document order
4. **Section-by-section makeup** — what goes in, what is forbidden
5. **Good vs. Bad** — a tiny concrete example to copy the shape of

Section keys are **exact**. A typo is rejected with the valid key list.

---

## business_plan — Business Plan

**Purpose:** a complete plan for a business: what it is, who buys it, how it
makes money, what it costs, and what could go wrong.

**Mandatory intake questions**

- What does the business do, in one sentence?
- Who is the customer, and what do they pay for today?
- What is the revenue model and the price point?
- What are the three-year revenue and cost projections, or the assumptions behind them?
- How much capital is needed, and what will it be spent on?
- Who is on the team and what can they already point to?

**Ordered section keys**

`executive_summary` → `company_overview` → `market_analysis` →
`product_service` → `business_model` → `go_to_market` →
`financial_plan` (table) → `risks_and_mitigations` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `executive_summary` | 90 | What the business is, the market, the model, the ask. Must stand alone — a reader who reads only this should understand the business. | New facts that appear nowhere else in the document |
| `company_overview` | 70 | Legal name, what it does, where it operates, stage, history | Mission-statement filler ("to delight customers") |
| `market_analysis` | 80 | Market size with a source, the segment being served, the trend driving demand | Unsourced TAM numbers; "the market is huge" |
| `product_service` | 70 | What the product is, what problem it removes, what the customer gets | Feature lists with no benefit stated |
| `business_model` | 70 | Revenue streams, price point, unit economics, cost structure | "We'll monetise later" |
| `go_to_market` | 60 | Channels, first 100 customers, sales motion, CAC assumption | "We'll go viral" |
| `financial_plan` | 40 | Table: `Period \| Revenue \| Costs \| Net Profit \| Notes` | A single number with no period; invented figures the user never gave |
| `risks_and_mitigations` | 30 | Table: `Risk \| Likelihood \| Impact \| Mitigation \| Owner` | Risks that are all external (competitors, regulation) and none internal |

**Good vs. Bad — `financial_plan`**

Good:

```
| Period | Revenue | Costs | Net Profit | Notes |
| --- | --- | --- | --- | --- |
| Year 1 | $180,000 | $210,000 | -$30,000 | 60 accounts at $250/mo from month 4 |
| Year 2 | $540,000 | $420,000 | $120,000 | 150 accounts, one hire in Q2 |
```

Bad:

```
Year 1 revenue: $180,000. Year 2 revenue: $540,000.
```

Why bad: it is a table-mandatory section, the columns are missing, and the
assumption that makes the number credible is gone.

**Good vs. Bad — `market_analysis`**

Good:

```
Independent restaurants in the UK with 5-50 covers number about 48,000
(Business Register extract, 2025). Of these, roughly 30% still take
reservations by phone.
```

Bad:

```
The restaurant market is enormous and growing every year. There are
millions of potential customers.
```

Why bad: no number, no source, no segment, and it would be true of any
business.

---

## investment_prospectus — Investment Prospectus

**Purpose:** an investor-facing offering document: what is being offered, on
what terms, why the opportunity exists, and what the money buys.

**Mandatory intake questions**

- What instrument is being offered (equity, debt, SAFE) and on what terms?
- How much is being raised, and at what valuation or cap?
- What traction exists today (revenue, users, contracts, dates)?
- What exactly will the funds be spent on, by category and amount?
- Who is on the team, and what is their relevant history?
- What are the principal risks an investor should price in?

**Ordered section keys**

`offering_summary` → `company_overview` → `market_opportunity` →
`product_technology` → `business_model` → `traction` (table) →
`use_of_funds` (table) → `team` (table) → `risk_factors` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `offering_summary` | 80 | The instrument, the amount, the valuation/cap, the minimum, the close date | Vague terms ("flexible structure") |
| `company_overview` | 70 | Legal entity, incorporation, location, stage | Marketing language |
| `market_opportunity` | 80 | The market, the wedge, why now, with sources | Unattributed market sizes |
| `product_technology` | 70 | What it does, how it works, what is defensible | Undisclosed "proprietary algorithm" claims with no substance |
| `business_model` | 70 | How revenue is generated, pricing, unit economics | Revenue without a price |
| `traction` | 30 | Table: `Metric \| Value \| Period \| Source` | Projections mixed in with actuals |
| `use_of_funds` | 30 | Table: `Category \| Amount \| Purpose` | Categories that do not sum to the raise |
| `team` | 30 | Table: `Name \| Role \| Background` | Advisors listed as if they were employees |
| `risk_factors` | 30 | Table: `Risk \| Likelihood \| Impact \| Mitigation` | A risk table with no real risks |

**Good vs. Bad — `use_of_funds`**

Good:

```
| Category | Amount | Purpose |
| --- | --- | --- |
| Engineering | $900,000 | Two backend engineers, 12 months |
| Go-to-market | $450,000 | Two AEs, UK and Ireland |
| Working capital | $150,000 | 6 months runway buffer |
```

Bad:

```
| Category | Amount | Purpose |
| --- | --- | --- |
| Growth | $1,500,000 | Scale the business |
```

Why bad: the category is not actionable, there is no headcount or duration,
and an investor cannot check it against a plan.

**Good vs. Bad — `traction`**

Good:

```
| Metric | Value | Period | Source |
| --- | --- | --- | --- |
| Paying accounts | 62 | 2026-01 | Stripe |
| Net revenue retention | 118% | Q4 2025 | Stripe / internal |
```

Bad:

```
| Metric | Value | Period | Source |
| --- | --- | --- | --- |
| Users | 10,000 | Soon | Forecast |
```

Why bad: a projection in a traction table, with a source that is not a source.

---

## executive_summary — Executive Summary

**Purpose:** a one-page decision brief. The reader is busy and will read only
this.

**Mandatory intake questions**

- What decision or approval is being requested, and from whom?
- What are the three most important findings or facts?
- What is the recommendation, in one sentence?
- Who owns each next step and by when?

**Ordered section keys**

`purpose` → `situation` → `key_findings` (table) → `recommendation` →
`next_steps` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `purpose` | 30 | Who asked for this, what decision it supports, what the reader should do after reading | Restating the title |
| `situation` | 60 | The facts of the current state, with dates and numbers | Opinion; background that does not change the decision |
| `key_findings` | 30 | Table: `Finding \| Evidence \| Implication` | Findings with no implication column filled in |
| `recommendation` | 50 | One clear recommendation, with the main reason, and what it costs | Options without a recommendation |
| `next_steps` | 20 | Table: `Action \| Owner \| Due Date` | Actions with no owner |

**Good vs. Bad — `key_findings`**

Good:

```
| Finding | Evidence | Implication |
| --- | --- | --- |
| Support volume is 3x the plan | 412 tickets in Q1 vs 130 planned | Current headcount cannot clear the backlog before June |
```

Bad:

```
| Finding | Evidence | Implication |
| --- | --- | --- |
| Support is busy | Lots of tickets | Something needs to change |
```

Why bad: "lots" is not evidence, and "something needs to change" is not an
implication the reader can act on.

**Good vs. Bad — `recommendation`**

Good:

```
Approve the two temporary support hires at $48,000 total for six months.
This clears the backlog by 2026-06-30 without committing to permanent
headcount. The alternative — reducing the ticket intake — was rejected
because it slows onboarding, which is the current growth constraint.
```

Bad:

```
We should consider hiring more support staff, or possibly reducing
ticket volume. Both options have merit.
```

Why bad: it recommends nothing.

---

## action_plan — Action Plan

**Purpose:** who does what, by when, and what it depends on.

**Mandatory intake questions**

- What is the objective, and what does success look like?
- What is the start date and the target completion date?
- Who owns each workstream or milestone?
- What are the known dependencies, blockers, and risks?
- What is the budget and what resources are committed?

**Ordered section keys**

`objective` → `scope` → `milestones` (table) → `owners_and_roles` (table) →
`dependencies_and_risks` (table) → `budget_and_resources` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `objective` | 40 | What done looks like, measured, with a date | "Improve" or "optimise" with no measure |
| `scope` | 50 | What is in scope, and explicitly what is not | A scope list with no exclusions |
| `milestones` | 25 | Table: `Milestone \| Owner \| Start \| Due \| Status` | Dates in any format but YYYY-MM-DD |
| `owners_and_roles` | 20 | Table: `Name \| Role \| Responsibility` | "The team" as an owner |
| `dependencies_and_risks` | 25 | Table: `Item \| Type \| Impact \| Mitigation` | A risk with no mitigation |
| `budget_and_resources` | 20 | Table: `Item \| Quantity \| Unit Cost \| Total` | A total that does not add up |

**Good vs. Bad — `milestones`**

Good:

```
| Milestone | Owner | Start | Due | Status |
| --- | --- | --- | --- | --- |
| Supplier contract signed | R. Okafor | 2026-01-15 | 2026-02-01 | In progress |
| First delivery accepted | M. Adeyemi | 2026-02-02 | 2026-03-01 | Not started |
```

Bad:

```
| Milestone | Owner | Start | Due | Status |
| --- | --- | --- | --- | --- |
| Get going | us | soon | Q1 | TBD |
```

Why bad: no named owner, no ISO date, a placeholder status, and a milestone
that cannot be verified.

**Good vs. Bad — `dependencies_and_risks`**

Good:

```
| Item | Type | Impact | Mitigation |
| --- | --- | --- | --- |
| Supplier capacity | Dependency | Delivery slips 2 weeks | Signed second-source agreement with B Ltd |
```

Bad:

```
| Item | Type | Impact | Mitigation |
| --- | --- | --- | --- |
| Everything | Risk | High | Monitor closely |
```

Why bad: not specific enough to act on.

---

## statement_of_work — Statement of Work

**Purpose:** a contractual scope. What will be delivered, by when, for how
much, and what happens when the scope changes.

**Mandatory intake questions**

- Who are the parties (legal names) and what is the reference number?
- What is in scope, and explicitly what is out of scope?
- What are the deliverables and their acceptance criteria?
- What are the dates, milestones, and payment triggers?
- What is the fee, currency, and payment terms?
- How are changes to scope requested and approved?

**Ordered section keys**

`parties_and_reference` → `scope_of_work` → `deliverables` (table) →
`acceptance_criteria` → `schedule_and_milestones` (table) →
`assumptions_and_exclusions` → `fees_and_payment` (table) → `change_control`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `parties_and_reference` | 40 | Both legal names, the reference number, the effective date, the agreement this sits under | Trading names where a legal entity exists |
| `scope_of_work` | 70 | The work, described in verifiable terms | Adjectives instead of deliverables |
| `deliverables` | 25 | Table: `Deliverable \| Description \| Due Date \| Acceptance Criteria` | A deliverable with no acceptance criterion |
| `acceptance_criteria` | 50 | How acceptance is decided, who decides, how long the review window is | "Subject to client satisfaction" |
| `schedule_and_milestones` | 20 | Table: `Milestone \| Date \| Payment Trigger` | A milestone with no payment trigger |
| `assumptions_and_exclusions` | 40 | What is assumed true and what is excluded | An empty exclusions list |
| `fees_and_payment` | 20 | Table: `Item \| Amount \| Terms` | A fee with no currency or term |
| `change_control` | 40 | How a change is requested, priced, approved | "Changes will be agreed as needed" |

**Good vs. Bad — `deliverables`**

Good:

```
| Deliverable | Description | Due Date | Acceptance Criteria |
| --- | --- | --- | --- |
| Data migration | Migration of 42,000 customer records | 2026-04-30 | Record count matches source; 0 duplicate emails |
```

Bad:

```
| Deliverable | Description | Due Date | Acceptance Criteria |
| --- | --- | --- | --- |
| Migration | Do the migration | ASAP | Client happy |
```

Why bad: no quantity, no date, and an acceptance criterion that is not
testable.

**Good vs. Bad — `change_control`**

Good:

```
Either party may request a change in writing to the project manager.
The supplier will respond within 5 business days with an impact
assessment covering cost, schedule, and scope. No change is effective
until both parties sign the revised schedule.
```

Bad:

```
Changes will be discussed and agreed between the parties.
```

Why bad: no mechanism, no timeframe, no authority.

---

## competitive_analysis — Competitive Analysis

**Purpose:** where we stand against the alternatives the buyer is actually
comparing us to.

**Mandatory intake questions**

- Which competitors are in scope, and why those?
- What dimensions matter to the buyer when comparing?
- What evidence supports each claim about a competitor?
- Where are we genuinely stronger and genuinely weaker?

**Ordered section keys**

`market_overview` → `competitor_profiles` (table) →
`feature_comparison` (table) → `positioning` → `differentiation` →
`threats_and_opportunities` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `market_overview` | 60 | The segments, how buyers choose, what has changed recently | A definition of the industry |
| `competitor_profiles` | 25 | Table: `Competitor \| Focus \| Strengths \| Weaknesses` | A competitor with no weakness |
| `feature_comparison` | 20 | Table: `Feature \| Us \| Competitor A \| Competitor B` | A row where we win every cell |
| `positioning` | 60 | The position we hold, and the position we want | Buzzword positioning |
| `differentiation` | 50 | What is genuinely hard to copy, and why | A feature anyone can ship in a sprint |
| `threats_and_opportunities` | 25 | Table: `Factor \| Type \| Impact \| Response` | Threats with no response |

**Good vs. Bad — `feature_comparison`**

Good:

```
| Feature | Us | Competitor A | Competitor B |
| --- | --- | --- | --- |
| Offline mode | Yes | No | Partial |
| SSO | No | Yes | Yes |
```

Bad:

```
| Feature | Us | Competitor A | Competitor B |
| --- | --- | --- | --- |
| Everything | Best | Worse | Worse |
```

Why bad: every cell is a claim with no scope, and it is not credible.

**Good vs. Bad — `differentiation`**

Good:

```
Our advantage is the 14-year archive of anonymised maintenance records.
A competitor can match the software in one quarter; they cannot recreate
the dataset, and without it their predictions are materially worse.
```

Bad:

```
We differentiate on quality, customer service, and innovation.
```

Why bad: three adjectives that any competitor could also claim, with no
evidence and no reason it is hard to copy.
