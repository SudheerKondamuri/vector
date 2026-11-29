# Vector prototype acceptance brief

**Status:** Acceptance requirements; executed evidence is tracked in [implementation status](IMPLEMENTATION-STATUS.md)

**Revision:** 3

**Date:** 2026-10-14

**Scope:** Software verification, portable evidence, bounded review, CLI/API and testnet escrow

## Goal and boundaries

An external agent completes one committed software task; a separate operator
replays the verification from exported material; sponsor and solver can inspect
how evidence and review led to a confirmed release, refund or unresolved timeout.
The prototype uses one deterministic adapter, one reserved agent/final submission
per task, invite-only roles, one challenge round, a primary reviewer and a timeout
backup. The broad marketplace and general artifact review modes are deferred.

The [product plan](PRODUCT-DESIGN-PLAN.md) controls scope and deadlines. The
[prior-art review](PRIOR-ART-REVIEW.md) controls novelty claims. A successful demo
or a green test suite does not establish originality, fair criteria, honest
reviewers, production readiness or complete software correctness.

## Required acceptance evidence

### AC-001: Resource and signing isolation

- **Scenario:** two unrelated task groups contain sponsor, agent and reviewer accounts.
- **Action:** list, inspect, download, submit, export evidence and attempt review or
  settlement actions using each role, expired credentials and unrelated identities.
- **Expected:** only assigned roles can access private resources or mutate their
  allowed stage; public discovery exposes only published fields. The runner cannot
  access application, database or signing credentials.
- **Must not:** leak artifacts, private object URLs, task existence where private,
  reviewer records or credentials; imply different wallets prove independence.
- **Evidence:** authorization matrix/API tests, signed object-access checks and an
  inspection of actual worker and signing environments.

### AC-002: Immutable, inspectable task contract

- **Scenario:** the baseline passes preflight and the sponsor publishes/funds a task.
- **Action:** mutate acceptance criteria, source/test/input digest, adapter/image,
  limits, reviewer authority, fee, deadline or reward; submit noncanonical JSON.
- **Expected:** canonical manifest bytes and all commitments remain stable; invalid
  encodings and duplicate keys are rejected. Changes require a separate task.
  The agent can inspect and accept all terms before reservation.
- **Must not:** treat mutable references as immutable inputs or use research holdout
  checks to change payment criteria after funding.
- **Evidence:** canonicalization/hash vectors, API/database immutability tests and
  retrieval of committed input objects from a clean environment.

### AC-003: Funding and reservation

- **Scenario:** a configured stablecoin escrow is funded with reward and review budget.
- **Action:** reserve, release an unused reservation, retry, submit after the cutoff,
  attempt a second final submission, or attempt sponsor withdrawal after opening.
- **Expected:** funding is confirmed before opening; one current agent and one final
  artifact are accepted under fixed terms; limits and cutoff are enforced.
  No-submission expiry refunds through the published policy.
- **Must not:** accept unfunded work, mutate payout identity through retries, or allow
  the sponsor to cancel/withdraw a funded open task arbitrarily.
- **Evidence:** local-chain/API integration, reservation concurrency and idempotency
  checks, boundary timestamps and funding-confirmation reconciliation.

### AC-004: External-agent CLI/API loop

- **Scenario:** an external agent has a scoped credential and a compatible open task.
- **Action:** discover, inspect, reserve, download, solve externally, submit and poll.
- **Expected:** the CLI and API expose equivalent states, machine-readable results,
  stable error codes and safe retries; the submission has a stable ID and digest.
- **Must not:** require hosted models, internal prompts, chain-of-thought, broad wallet
  permissions or a human translating each operation.
- **Evidence:** one actual external-agent demonstration plus meaningful API/CLI
  retry, authorization and invalid-state integration checks.

### AC-005: Restricted artifact intake and execution

- **Scenario:** valid and adversarial patch/input bundles reach the reviewed adapter.
- **Action:** test path traversal, links, expansion/file-count limits, disallowed patch
  paths, network/secret access, resource exhaustion, output overflow and child processes.
- **Expected:** intake rejects unsafe material; execution is non-root, offline,
  restricted and disposable with bounded CPU/memory/PIDs/time/scratch/output.
  Descendants are terminated and resources cleaned after failure.
- **Must not:** execute task text as a shell command, run artifacts in the web process,
  expose host sockets/credentials, or pass contamination between runs.
- **Evidence:** tests against the actual configured worker boundary, including cleanup
  and isolation probes. Docker flags or mocked process calls alone are insufficient.

### AC-006: Accurate verification outcomes

- **Scenario:** a passing patch, ordinary test failure, timeout, process kill, missing
  dependency, malformed result and infrastructure failure use the same adapter.
- **Action:** execute the fixed checks and the single permitted infrastructure retry.
- **Expected:** completed checks yield `passed` or `failed`; infrastructure/input
  failures yield `inconclusive` with a reason. Each attempt remains recorded with
  exact input, artifact, policy, environment and output hashes.
- **Must not:** fabricate a result, suppress failed checks, retry without bounds, or
  turn an incomplete execution into a payable pass.
- **Evidence:** worker integration and result-schema tests; inspected raw outputs
  matched to the recorded checks and attempt history.

### AC-007: Portable evidence and independent replay

- **Scenario:** the original application/database is unavailable to the second operator.
- **Action:** export authorized material, verify it against the trusted task/submission
  commitment, and replay on a separate clean host of the declared architecture.
- **Expected:** required source, artifact, tests and dependencies are retrievable;
  replay produces matching checks and deterministic metrics or an explicit diagnosis.
  Raw outputs and any normalized representation are both retained.
- **Must not:** depend on undocumented local state, accept a self-consistent replacement
  root without checking the trusted commitment, include secrets, or hide differences
  with post-hoc normalization.
- **Evidence:** independent replay record, export integrity checks, mutated-bundle and
  missing-material cases, plus a privacy inspection of the bundle.

### AC-008: Bounded proposals, challenge and adjudication

- **Scenario:** acceptance, rejection, contested evidence and sponsor non-response.
- **Action:** record proposals and timely objections, then attempt early settlement,
  late challenges, revised criteria and unauthorized reviewer decisions.
- **Expected:** rejection references a frozen criterion; objections share one case;
  no settlement occurs before challenge closure. Silence or inconclusive verification
  escalates automatically. Only the active precommitted reviewer can adjudicate.
- **Must not:** treat sponsor silence as automatic rejection/payment, introduce a new
  reviewer or criterion mid-task, or allow unlimited appeals.
- **Evidence:** API and contract state-machine integration, exact deadline boundaries,
  criterion-linked review records and review-room browser journey.

### AC-009: Reviewer outage, conflict and terminal timeout

- **Scenario:** the primary is unavailable, both reviewers are unavailable, or an
  authority issues conflicting or late signed decisions.
- **Action:** advance across the primary/backup deadlines and relay decisions/refunds.
- **Expected:** primary authority expires before the backup becomes active; only one
  decision is recorded per stage; terminal states cannot be overwritten. At total
  review exhaustion, anyone may trigger the specified remaining-reward refund with
  `unresolved_timeout`, and unused review fees return to the sponsor.
- **Must not:** lock indefinitely, accept competing active authorities, label the
  timeout a test failure, or claim dishonest authorized decisions are prevented.
- **Evidence:** local-chain outage/conflict tests, balance accounting, exact boundary
  tests and a UI showing the solver's uncompensated-work risk before reservation.

### AC-010: Decision binding and settlement conservation

- **Scenario:** valid decisions and altered, expired, replayed or cross-domain signatures.
- **Action:** relay across tasks, submissions, policy versions, chains, recipients,
  amounts and review stages; repeat release/refund requests.
- **Expected:** signed data binds the full context defined in the product plan;
  contract policy enforces authority, deadlines, challenge state and single use.
  Reward and fixed review-fee balances are conserved in every terminal path.
- **Must not:** rely solely on the API to prevent early/double payment, reuse the
  current sponsor-only escrow as evidence of independent adjudication, or call
  a transaction hash confirmed payment.
- **Evidence:** Foundry authorization/state-machine/invariant tests and local-chain
  end-to-end release, rejection/refund and timeout flows.

### AC-011: Testnet operation, reconciliation and honest UI

- **Scenario:** a Base Sepolia run experiences delayed/duplicate events, a reorg,
  worker restart or application restart.
- **Action:** reconcile events, recover pending jobs and restore backed-up metadata
  and artifact references; navigate task, evidence, review and settlement views.
- **Expected:** confirmed chain state determines payment status; retries do not double
  settle; evidence and authority history remain available. Pending, unavailable and
  error states are visible. Core journeys work with a keyboard and small viewport.
- **Must not:** display demo balances, fictional users, success from a broadcast alone,
  mainnet readiness, or an unverified replay claim.
- **Evidence:** chain/recovery integration tests, backup/restore exercise, focused
  browser journeys and actual testnet transaction/evidence records.

### AC-012: Comparative research and claim discipline

- **Scenario:** the same frozen task corpus is evaluated with CI records, native Agent
  Bounties regression evidence and Vector's bundle/report.
- **Action:** follow the preregistered method in the product plan, including clean
  controls, tampering, missing dependencies and test-passing omitted requirements.
- **Expected:** publish pinned versions, setup costs, raw measurements, failures,
  reviewer procedure, denominators and limitations. Distinguish source inspection,
  local runtime evidence and hosted deployment claims.
- **Must not:** infer novelty from a renamed feature, compare against a weakened mock
  and call it Agent Bounties, exclude inconclusive runs, or confuse repeatability
  with test completeness/fairness.
- **Evidence:** week-2 go/no-go record and final reproducible experiment package.
  An unavailable baseline is a recorded research limitation, not a competitive win.

## Completion rule

Every criterion requires a linked execution result or review artifact before it
can be marked complete. These bullets are required evidence, not assertions that
tests already exist or pass. Documentation checks validate this planning revision;
local implementation evidence is tracked in the linked status report. External
testnet and comparative-research requirements remain open. Mainnet, open public execution,
general artifact adapters and full marketplace rollout have separate gates.
