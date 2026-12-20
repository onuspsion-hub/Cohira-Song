# Blueprints — Tech & Engineering

Five templates. Same five parts each: purpose, intake questions, ordered
section keys, section makeup, good-vs-bad.

Section keys are **exact**. A typo is rejected with the valid key list.

---

## prd — Product Requirements Document

**Purpose:** what is being built, for whom, why, and how you will know it
worked. The reader is an engineer who needs to know what "done" means.

**Mandatory intake questions**

- What problem is this solving, and for whom?
- How will success be measured (metric and target)?
- What are the must-have requirements versus nice-to-have?
- What is explicitly out of scope for this version?
- What are the dependencies, risks, and constraints?

**Ordered section keys**

`overview` → `problem_statement` → `goals_and_success_metrics` (table) →
`target_users` → `requirements` (table) → `user_stories` (table) →
`acceptance_criteria` → `non_goals` → `dependencies_and_risks` (table)

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `overview` | 60 | What this is, in two paragraphs, and the release it targets | Marketing copy |
| `problem_statement` | 60 | Who has the problem, what it costs them today, how they work around it | A solution described as a problem |
| `goals_and_success_metrics` | 20 | Table: `Goal \| Metric \| Target` | A goal with no metric |
| `target_users` | 50 | The user segments, and what each one needs | "Everyone" |
| `requirements` | 20 | Table: `ID \| Requirement \| Priority` | A requirement that cannot be tested |
| `user_stories` | 15 | Table: `ID \| As a \| I want \| So that` | A story with an empty "so that" |
| `acceptance_criteria` | 50 | The conditions that make the feature done | "Works as expected" |
| `non_goals` | 40 | What is deliberately excluded, and why | An empty list |
| `dependencies_and_risks` | 20 | Table: `Item \| Type \| Impact \| Mitigation` | A dependency on a team with no date |

**Good vs. Bad — `goals_and_success_metrics`**

Good:

```
| Goal | Metric | Target |
| --- | --- | --- |
| Reduce time to first invoice | Median minutes from signup to first invoice | Under 9 minutes |
| Cut support contacts | Contacts per 100 invoices | Below 4 |
```

Bad:

```
| Goal | Metric | Target |
| --- | --- | --- |
| Make onboarding better | Onboarding quality | High |
```

Why bad: no measurable metric, no baseline, no number to hit.

**Good vs. Bad — `requirements`**

Good:

```
| ID | Requirement | Priority |
| --- | --- | --- |
| R-1 | An invoice can be created from an accepted quote without re-entering customer details | Must |
| R-2 | Invoice numbers are sequential per legal entity with no gaps | Must |
| R-3 | Draft invoices are recoverable after a browser refresh | Should |
```

Bad:

```
| ID | Requirement | Priority |
| --- | --- | --- |
| 1 | Good invoicing | High |
| 2 | Fast and reliable | High |
```

Why bad: not testable, no IDs to trace to acceptance criteria, and "fast" is
not defined.

**Good vs. Bad — `non_goals`**

Good:

```
- Multi-currency invoicing. Deferred to v2; all current customers invoice
  in a single currency and the exchange-rate handling is a separate
  design problem.
- Recurring invoice scheduling. Out of scope for this release; the manual
  path already works and no customer has asked for it.
```

Bad:

```
- We are not building features outside the current scope.
```

Why bad: says nothing about what was actually excluded or why.

---

## rfc_adr — Architecture Decision Record

**Purpose:** a record of one decision, the forces behind it, the options that
were rejected, and the consequences accepted.

**Mandatory intake questions**

- What decision was made, in one sentence?
- What forced the decision (constraints, forces, deadline)?
- What alternatives were considered, and why were they rejected?
- What are the consequences, including the ones we are accepting?
- What is the status (proposed, accepted, superseded)?

**Ordered section keys**

`status_and_metadata` → `context` → `decision` →
`options_considered` (table) → `consequences` → `implementation_plan`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `status_and_metadata` | 25 | Status, date, decider, supersedes/superseded by | A status of "maybe" |
| `context` | 70 | The forces: constraints, scale, deadline, existing system, what makes this hard | A restatement of the decision |
| `decision` | 60 | The decision in one sentence, then the specifics | Hedging ("we might") |
| `options_considered` | 20 | Table: `Option \| Pros \| Cons \| Decision` | One option with no alternatives |
| `consequences` | 60 | What becomes easier, what becomes harder, what is now impossible | Only the benefits |
| `implementation_plan` | 40 | What changes, in what order, who does it | "Implement the decision" |

**Good vs. Bad — `options_considered`**

Good:

```
| Option | Pros | Cons | Decision |
| --- | --- | --- | --- |
| Postgres LISTEN/NOTIFY | No new infrastructure, sub-second latency | Loses queued events on restart | Rejected |
| Redis Streams | Durable, consumer groups, replay | One more service to run and monitor | Chosen |
| Polling the table | Simplest possible | 30s lag at current query cost | Rejected |
```

Bad:

```
| Option | Pros | Cons | Decision |
| --- | --- | --- | --- |
| Redis | Good | Costs money | Chosen |
| Database | Already have it | Slow | Rejected |
```

Why bad: no specificity, no real trade-off, and nothing a future reader could
use to reconsider the decision.

**Good vs. Bad — `consequences`**

Good:

```
Easier: adding a new consumer is a config change, and each consumer has
its own offset so a slow one cannot block the others.
Harder: we now operate a stateful service with its own backup and failover
requirements. The on-call runbook needs a new section.
Accepted: events are retained for 7 days only. If a consumer is down for
longer than that, its queue must be rebuilt from the source tables.
```

Bad:

```
This decision is good because it is fast and scalable.
```

Why bad: lists only benefits, names no cost, and nothing is accepted.

---

## technical_spec — Technical Specification

**Purpose:** how a system is built: components, interfaces, data, failure
modes, security, performance.

**Mandatory intake questions**

- What system or component does this specify?
- What are the components and how do they talk to each other?
- What are the key entities and fields?
- What are the interfaces (methods, paths, payloads)?
- What are the failure modes and how are they handled?
- What are the security and performance requirements?

**Ordered section keys**

`overview` → `architecture` → `components_and_interfaces` (table) →
`data_model` (table) → `api_reference` (table) → `error_handling` →
`security` → `performance` → `deployment`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `overview` | 60 | What it does, who uses it, what it is built on | A restatement of the title |
| `architecture` | 80 | Components, how they connect, where state lives, the request path | A diagram described only as "see diagram" |
| `components_and_interfaces` | 20 | Table: `Component \| Responsibility \| Interface` | A component with no interface |
| `data_model` | 20 | Table: `Entity \| Field \| Type \| Notes` | A field with no type |
| `api_reference` | 20 | Table: `Method \| Path \| Request \| Response` | An endpoint with no response shape |
| `error_handling` | 60 | Failure modes, what the caller sees, what is retried | "Errors are handled" |
| `security` | 50 | Auth, authorization, secrets, data at rest and in transit | "It's secure" |
| `performance` | 50 | Expected load, latency targets, what is measured | "Fast" |
| `deployment` | 50 | How it is built, configured, released, rolled back | "Deploy as usual" |

**Good vs. Bad — `api_reference`**

Good:

```
| Method | Path | Request | Response |
| --- | --- | --- | --- |
| POST | /v1/invoices | {customer_id, lines[]} | 201 {id, status, total_cents} |
| GET | /v1/invoices/{id} | - | 200 {id, status, lines[], total_cents} |
```

Bad:

```
| Method | Path | Request | Response |
| --- | --- | --- | --- |
| POST | /invoice | Invoice data | Invoice or error |
```

Why bad: no version prefix, no field names, no status code, no shape.

**Good vs. Bad — `error_handling`**

Good:

```
A downstream timeout on the pricing service returns 503 with a
Retry-After header of 5 seconds. The caller retries up to 3 times with
exponential backoff starting at 200 ms. After 3 failures the invoice is
marked pending_pricing and a background job retries every 5 minutes for
up to 2 hours. The user sees "Pricing unavailable - we'll finish this
automatically" rather than an error.
```

Bad:

```
If something fails we log it and return an error. Retries are handled
by the client.
```

Why bad: no status code, no retry policy, no user-facing behaviour.

---

## runbook — Runbook

**Purpose:** the operational steps for a service: deploy, verify, recover,
escalate.

**Mandatory intake questions**

- What service or system does this runbook cover?
- What must be true before you start (access, tools, state)?
- What are the exact commands or steps?
- How do you verify the change worked?
- What is the rollback procedure?
- Who do you escalate to, and when?

**Ordered section keys**

`service_overview` → `prerequisites` → `deployment_procedure` →
`verification_steps` → `common_failures` (table) → `rollback_procedure` →
`escalation` (table) → `reference_links`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `service_overview` | 50 | What the service does, its dependencies, its blast radius | Marketing description |
| `prerequisites` | 40 | Access, tools, versions, the state that must be true | "Standard access" |
| `deployment_procedure` | 60 | The exact commands, in order, with what to expect after each | "Deploy the service" |
| `verification_steps` | 50 | The checks that prove it worked, with expected output | "Verify it works" |
| `common_failures` | 20 | Table: `Symptom \| Cause \| Fix` | A symptom with no fix |
| `rollback_procedure` | 50 | How to go back, how long it takes, what it does not undo | "Revert the change" |
| `escalation` | 15 | Table: `Level \| Contact \| When` | A contact with no trigger |
| `reference_links` | 20 | Dashboards, repos, other runbooks | An empty section |

**Good vs. Bad — `deployment_procedure`**

Good:

```
1. Confirm the release is green in CI:
   gh release view v2.4.1 --json isLatest
2. Drain the node:
   kubectl drain node-3 --ignore-daemonsets --delete-emptydir-data
   Expect: "node/node-3 cordoned" then the pod eviction list.
3. Apply the manifest:
   kubectl apply -f k8s/api-2.4.1.yaml
   Expect: deployment.apps/api configured
4. Watch the rollout until it reports success:
   kubectl rollout status deployment/api --timeout=5m
   Expect: "deployment \"api\" successfully rolled out"
```

Bad:

```
1. Run the deploy script.
2. Make sure it worked.
```

Why bad: no command, no expected output, no way to tell success from a
silent failure.

**Good vs. Bad — `common_failures`**

Good:

```
| Symptom | Cause | Fix |
| --- | --- | --- |
| Rollout stalls at "Waiting for rollout to finish: 1 old replicas pending" | A pod is stuck terminating on a finalizer | kubectl delete pod <name> --force; then re-run rollout status |
| 502s from the ingress after a green rollout | Readiness probe path changed in the new build | Roll back, then fix the probe path in the manifest |
```

Bad:

```
| Symptom | Cause | Fix |
| --- | --- | --- |
| It doesn't work | Unknown | Retry |
```

Why bad: not a symptom anyone can match, and "retry" is not a fix.

---

## release_notes — Release Notes

**Purpose:** what changed in this version, and what the reader must do about
it.

**Mandatory intake questions**

- What is the version number and release date?
- What changed, grouped into features, improvements, and fixes?
- Are there breaking changes, and what replaces the old behaviour?
- What must users do to upgrade?
- What known issues remain?

**Ordered section keys**

`release_summary` → `highlights` → `new_features` (table) →
`improvements` (table) → `bug_fixes` (table) → `breaking_changes` →
`upgrade_notes` → `known_issues`

**Section makeup**

| Key | Min words | Content | Forbidden |
|---|---|---|---|
| `release_summary` | 50 | The version, the date, the theme of the release | Marketing superlatives |
| `highlights` | 40 | The two or three things most users should know | Restating every item |
| `new_features` | 10 | Table: `Item \| Description` | A feature with no description |
| `improvements` | 10 | Table: `Item \| Description` | Internal refactors the user cannot see |
| `bug_fixes` | 10 | Table: `ID \| Fix` | A fix with no reference |
| `breaking_changes` | 40 | What breaks, and what to do instead | Breaking changes buried in the fixes table |
| `upgrade_notes` | 40 | The steps to upgrade, in order | "Upgrade as usual" |
| `known_issues` | 30 | What is still broken and any workaround | An empty section that says "none" when there are issues |

**Good vs. Bad — `breaking_changes`**

Good:

```
The `/v1/orders` endpoint now returns `total_cents` as an integer rather
than a decimal string. Clients that parse it as a string must divide by
100 or update their parser. The old format is not available in v2.5.
```

Bad:

```
Some API changes were made. Please update your integration.
```

Why bad: does not say which endpoint, what changed, or what to do.

**Good vs. Bad — `bug_fixes`**

Good:

```
| ID | Fix |
| --- | --- |
| #4127 | Draft invoices no longer lose line items when the browser is refreshed |
| #4133 | The invoice number sequence no longer skips numbers after a failed save |
```

Bad:

```
| ID | Fix |
| --- | --- |
| - | Fixed some bugs |
```

Why bad: no ID to trace, no description of what was actually fixed.

---

## How the tech templates differ

| You need... | Template |
|---|---|
| to define *what* to build and how you will know it worked | `prd` |
| to record *why* one technical choice was made | `rfc_adr` |
| to describe *how* the system is built | `technical_spec` |
| to describe *how to operate* it | `runbook` |
| to tell users *what changed* | `release_notes` |
