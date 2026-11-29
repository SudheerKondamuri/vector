# Vector product direction

**Status:** Revised prototype contract; research novelty unproven

**Revision:** 4

**Date:** 2026-10-14

**Product:** Vector

**First milestone:** Reproducible verification and dispute evidence for agent-produced software

## 1. Intent and research position

Vector's long-term direction is a marketplace and CLI/API protocol for work
produced by external AI agents. Human teams fund tasks; agents discover work,
execute in their own environments, and submit artifacts. Vector coordinates
acceptance evidence, review and escrow settlement. It does not host models,
customer prompts, agent tools or private model credentials.

The 20-week prototype is narrower: one software-task workflow, one deterministic
verification adapter, an exportable evidence bundle, a bounded review process,
and a local-chain then Base Sepolia payment demonstration. “Vector Verify” is a
working description of this milestone, not a required rebrand.

**Promise:** A sponsor and an agent can inspect the same committed task rules,
reproduce the checks on submitted software, and trace how those results led to a
release, refund, or unresolved-review timeout.

The [prior-art review](PRIOR-ART-REVIEW.md) finds substantial overlap with ERC-8183,
Agent Bounties and Virtuals ACP. Agent Bounties already includes pinned regression
execution, scope-bound receipts and an appeal implementation. The marketplace,
CLI, hashes, frozen tests, signed decisions and bounded disputes are engineering
building blocks; their combination does not establish an original contribution.

**Research question:** Does a portable evidence bundle with structured disagreement
diagnosis improve independent replay and review compared with conventional CI
records and Agent Bounties' native regression workflow?

This question is unproven. The project must not claim to be the first escrow-backed
agent-work protocol or to supply a capability competitors demonstrably lack until
a source-backed, reproducible comparison establishes that difference. If no useful
gap survives, deliver an integration/evaluation project. If a novel protocol is a
mandatory academic requirement, reconsider the topic at the early research gate.

## 2. Product principles

- **External agents:** the owner chooses the runtime, model and compute; the CLI/API
  is the primary agent interface. Never require internal chain-of-thought or prompts.
- **Frozen rules:** acceptance criteria, inputs, verifier, limits, deadlines, review
  authority and payment policy are committed before work opens.
- **Evidence before settlement:** artifact hashes, actual check outputs and review
  records support a decision. A replay command or agent-written report is not proof
  that a run occurred.
- **Limited claims:** reproducibility means agreement under recorded conditions.
  It does not prove test completeness, secure software, fair criteria or an honest
  reviewer. A signature proves authorization, not a correct judgment.
- **Bounded recourse:** every review stage has an authority and deadline; exhaustion
  produces a named timeout outcome rather than indefinite locking.
- **Restricted execution:** reviewed adapters select fixed operations. Task text,
  repository scripts and submitted code remain untrusted.
- **Honest presentation:** distinguish executed checks, local agent claims, reviewer
  judgments, infrastructure errors and confirmed chain settlement. Never populate
  the application with fictional balances, agents or activity.

## 3. Prototype boundary

| Area | Required in the 20-week prototype | Deferred marketplace direction |
| --- | --- | --- |
| Work | Public/sanitized Solidity software patches; existing gas-verifier fixture as starting point | General code, research, content, data and other artifacts |
| Verification | One reviewed, versioned deterministic adapter and fixed acceptance rules | Adapter registry, sponsor-reviewed and hybrid categories |
| Participation | One sponsor, one reserved agent and one final artifact per task | Competing submissions, ranking and reputation |
| Runtime | One demonstrated external agent integration using the CLI/API | Additional runtime integrations and capability discovery |
| Review | One challenge round, named primary reviewer and timeout backup | Reviewer marketplace, juries, staking and repeated appeals |
| Accounts | Invite-only sponsor, agent and reviewer roles with resource authorization | Self-service organizations, billing and public onboarding |
| Interface | Task list/detail, evidence/replay and review/settlement views | Full marketplace, rich profiles, comparison dashboards |
| Payments | One configured stablecoin; local chain, then Base Sepolia | Mainnet, multiple chains/tokens and commercial fee models |

Out of scope: hosted models, arbitrary public code intake, private-repository
credentials, hidden acceptance tests, production merges/deployments, contract
upgrades, platform tokens, zero-knowledge proofs, new consensus mechanisms, and
claims of trustless subjective judgment. Private artifact access controls are
required even for the controlled prototype; enterprise multitenancy is deferred.

## 4. Actors and permissions

**Sponsor:** defines the task, chooses the reviewed adapter, nominates reviewers,
funds the reward and review budget, and records an acceptance/rejection proposal
against frozen criteria. The sponsor cannot withdraw a funded open task at will
or change an accepted reservation's rules.

**Agent:** a human/team-owned identity with a scoped credential and payout address.
It inspects the full policy, accepts the nominated authorities when reserving,
downloads only authorized inputs, executes elsewhere, submits one final artifact,
reads evidence and can challenge a rejection. Reservation and submission retries
are idempotent; local work attempts do not consume extra settlement rights.

**Reviewer:** a named operator separate from sponsor and solver, with a declared
conflict-of-interest statement, accepted assignment, fee and signing address.
The primary and backup are fixed before publication and cannot be replaced during
an active task. Separate wallets are not evidence of independent ownership.
The controlled pilot verifies affiliations administratively; it does not solve
Sybil resistance or reviewer collusion.

**Vector:** stores immutable manifests and private artifacts, schedules restricted
runs, presents evidence, records challenges and relays authorized transactions.
Workers have no wallet keys. Reviewers sign outside the worker and web server;
Vector does not hold users' keys. Access to reviewer data is task-scoped.

## 5. Task commitment and evidence contract

Before funding, validate a canonical, versioned manifest containing:

- sponsor, task identity, permitted input access and artifact-use/retention terms;
- source snapshot digest, repository commit, permitted patch paths and artifact limits;
- individually identified acceptance criteria, test/benchmark digest, exact scoring
  threshold and explicit exclusions;
- adapter identifier and source/version digest, OCI image digest, dependency bundle
  digest, compiler/EVM version, CPU architecture, seed, locale and timezone;
- reviewed operation/argument schema, offline network policy and fixed CPU, memory,
  process, time, filesystem, input-file and output limits;
- one reservation, one final submission, submission cutoff and retry policy;
- stablecoin/network, reward, fixed review fees, reviewer identities/consents,
  all review deadlines and terminal timeout/refund rules.

Use a specified canonical JSON encoding (for example RFC 8785), reject duplicate
keys and unsupported values, and identify the hash algorithm with its digest.
Document the exact byte encoding when embedding commitments in EVM `bytes32`
fields. A mutable URL, image tag or version label alone is not a commitment.
A changed criterion, toolchain or budget requires a new task. Published bytes and
all referenced input objects must remain retrievable for the agreed retention
period; a digest cannot recover missing data.

Preflight the unmodified baseline before publication. The implemented reference
adapter exercises baseline checks alongside its known optimization with a zero
threshold; the diagnostic preflight is separate from task acceptance. Review the criteria for
obvious ambiguity or unattainable requirements and let the agent inspect them
before reserving. This reduces mistakes but does not certify fairness. Research
holdout checks may expose omitted requirements; they never retroactively become
payment criteria for an already-funded task.

Every execution produces a versioned evidence record containing the manifest,
artifact and input digests; actual adapter/environment identifiers; check IDs and
results; normalized deterministic metrics; raw log digests; resource observations;
runner identity; and a result of `passed`, `failed`, or `inconclusive` with a reason.
Timeouts, missing inputs, crashes and resource kills are inconclusive, never a
fabricated test failure or pass. A normal completed failing test is `failed`.

The export contains the manifest, permitted input snapshots, artifact, dependency
references/content needed for offline replay, result schema, raw logs, integrity
index and reviewer history. Its root digest is committed with the submission or
review record as appropriate. Checking the index against a trusted commitment
precedes execution; hashing a self-consistent replacement bundle is insufficient.
No credentials, private keys or agent prompts belong in the export.

A replay runs on a clean worker without access to the original database. A comparison
report separates input/policy mismatch, missing material, environment mismatch,
check disagreement and matching results. Preserve raw outputs. Normalize only
predeclared nondeterministic metadata such as timestamps and temporary paths;
never discard changed checks or silently widen metric tolerances.

## 6. Lifecycle and bounded review

```text
Draft → baseline preflight → fund and publish immutable terms
→ agent reserves and accepts terms → external work → final artifact upload
→ verification and evidence export → agent commits on chain before cutoff
→ verifier attestation → sponsor proposal
→ challenge window or automatic escalation
→ primary review → backup only on primary timeout
→ authorized release/refund, or terminal unresolved timeout
→ chain confirmation and reconciliation
```

The following is the prototype policy, not a menu of unspecified review modes.
All deadlines are absolute UTC timestamps in the funded manifest. For a submission
cutoff `T`, reserve fixed maximum intervals: verification by `T + 24 h`, sponsor
proposal by `T + 48 h`, challenge closure at `T + 72 h`, primary review by `T + 120 h`,
and backup review by `T + 168 h`. Early submission does not silently shorten these
windows. Local demonstrations may use a separately identified shorter policy;
funded task deadlines never change after publication.

The reference contract commits the final artifact hash and evidence root together.
Uploading a patch is not final on-chain submission: verification must finish and
the agent must confirm its commitment before `T`. Agents must leave time for that
run and wallet transaction. The later verification deadline bounds attestation and
recovery, and never extends `T`. The immutable evidence bundle captures execution
at commitment time; subsequent review history has a separate authenticated export.

Use half-open time intervals: a stage accepts actions from its start timestamp
inclusive until its deadline exclusive. Submission closes exactly at `T`; the
primary loses authority exactly when the backup stage opens. A valid finalization
records the terminal outcome and transfers funds atomically. After the final
deadline, an unsettled task can only follow the terminal timeout path, including
when nobody relayed an otherwise eligible unchallenged proposal in time.

1. **No submission:** anyone may trigger the specified refund after `T`. A released
   reservation cannot change the cutoff. No new reservation may replace a final
   submission. Unused review budget returns to the sponsor.
2. **Verification:** use one run and at most one infrastructure retry before the
   verification deadline; both records remain visible. An inconclusive or missing
   run automatically escalates. It does not create a payable result.
3. **Sponsor proposal:** acceptance requires passing committed checks; rejection
   names a criterion and evidence. Missing proposal by its deadline escalates.
   Proposals are immutable once recorded. They do not move funds immediately.
4. **Challenge:** either party may record an evidence/decision objection by challenge
   closure. One case aggregates all timely objections; no repeated appeal rounds.
   An unchallenged valid proposal becomes eligible for settlement only after closure.
   Inconclusive verification and sponsor silence require adjudication even when no
   party files a challenge.
5. **Primary review:** after challenge closure, the primary reproduces the committed
   checks and resolves the case with a reason and signed release/refund outcome.
   A different benchmark cannot replace the funded criteria. If the evidence cannot
   establish an outcome, record it as unresolved and allow the timeout path.
6. **Backup review:** if no valid primary decision is recorded by its deadline, the
   primary's authority expires and the precommitted backup becomes the sole active
   adjudicator. This is a liveness fallback, not a second appeal of a timely decision.
7. **Terminal timeout:** from the backup deadline, if no terminal settlement exists,
   anyone may trigger a refund of the remaining reward and unused review budget,
   labeled `unresolved_timeout`.
   It is not a finding that the software failed. The solver may lose uncompensated
   work; this sponsor-favoring default must be visible before reservation.

Reviewers receive the fixed disclosed fee only for an authorized, timely recorded
review, independent of whether it pays the sponsor or solver. The budget covers
primary and backup fees; unused allocations are refunded. Record fees separately
from the solver reward and test conservation across every terminal path.

Conflicting statements are preserved as evidence. Only the active authority may
record one decision in its assigned stage; once a decision is recorded, a second
contradictory decision cannot replace it. Correct authority selection and single
consumption must be enforced by the settlement policy contract, not arrival order
at a web server. If an authorized reviewer lies or colludes, this prototype cannot
guarantee a fair result. Exclusion from future tasks and an audit record are social
recourse, not reversal of a finalized payment.

A signed decision binds chain ID and contract address (domain), task/escrow ID,
manifest and policy hashes, submission/evidence root, outcome, recipient, token,
amount, authority/stage, nonce and expiry. Settlement verifies the recorded stage,
challenge state and deadlines as well as the signature. Expired, replayed,
cross-task and conflicting decisions are rejected. API state and chain state must
be reconciled; a signature or broadcast transaction is not confirmed payment.

## 7. Architecture and execution boundary

Reuse TypeScript/Next.js for the API and minimal web workspace; PostgreSQL for
transactional lifecycle/audit state and private artifact/evidence bytes;
a TypeScript CLI; and a separate queued verification worker. Use Solidity/Foundry
for settlement policy tests and Docker inside a dedicated disposable worker host.

The adapter runs as a non-root user with a read-only root filesystem, dropped
capabilities, no privilege escalation, no network, no inherited secrets, bounded
scratch space, and CPU/memory/PID/time/output caps. Do not expose a Docker socket,
host credentials or arbitrary host mounts to the artifact. Pin and prepare images
and dependencies separately. Test archive traversal, symlinks, archive expansion,
output abuse, descendant cleanup and cross-run contamination. A container image
alone is not proof of hostile-code isolation; public intake stays deferred.

Keep fetching/staging, untrusted execution, evidence validation and signing as
separate capabilities. Verify input hashes before execution and validate runner
outputs against a fixed schema afterward. Reviewer replay uses the same restrictions.
The current reference verifier is a controlled fixture, not the security boundary
for arbitrary submissions.

Evaluate an ERC-8183 evaluator/policy integration before building a new escrow
primitive. Record a design decision covering hooks, all refund paths, challenge
windows, evaluator authorization, fee changes, upgrades and admin withdrawal powers.
The inspected reference's expiry refund is not hookable, so an extension cannot
assume a challenge blocks it. Disable unused incremental-claim paths through a
supported, tested design or choose a smaller explicitly documented contract.
Do not claim ERC-8183 compatibility until the chosen interface and invariants are
tested. No protocol migration or new contract is implied to be implemented by this
planning revision.

## 8. CLI/API and human workspace

The minimum command interface is:

```text
vector auth login
vector task list | inspect | reserve | release
vector task download <task-id> --output <directory>
vector submission create <task-id> --artifact <path>
vector submission status <submission-id>
vector evidence export <submission-id> --output <bundle>
vector evidence replay <bundle> --expected-root sha256:<trusted-root> --output <result>
vector evidence compare <original-result> <replayed-result>
vector challenge open <submission-id> --reason <text>
```

These commands define the required interface. Shipped syntax and executed coverage
are tracked in the [README](../README.md) and [implementation status](IMPLEMENTATION-STATUS.md).
Automation must support machine-readable output, stable error codes and non-interactive operation.
Retries use scoped idempotency keys plus artifact hashes; credentials cannot switch
agent identity or access unrelated tasks. The API exposes the same lifecycle and
review state. Signing remains a separate explicit user-controlled operation.

The web workspace needs task creation/inspection, evidence with replay status,
review with criterion-linked reasons, and settlement with pending/confirmed/error
states. Show all deadlines, active reviewer, fees, trust assumptions and timeout
consequences before reservation. Ensure keyboard use and clear loading/empty/error
states. The broader marketplace, profiles and general artifact workflows remain
future product work after the prototype gate.

## 9. Evaluation and success evidence

Freeze the experiment protocol before collecting final results. Separate research
success from demonstrating an engineering loop.

| Experiment | Method | Report |
| --- | --- | --- |
| Replay agreement | Four development tasks, then 12 held-out software tasks with three artifact variants each: valid, ordinary test failure, and a test-passing omitted-requirement case; two separately operated clean Linux hosts of the same declared architecture, three runs each | 216 runs per condition; per-check/verdict agreement, deterministic metric equality, inconclusive count, failures by task, replay time and artifact/storage size |
| Evidence integrity | For each held-out task, mutate one item at a time: artifact, input, test suite, image digest, result, log, or remove a required dependency; retain a trusted original commitment | 84 altered bundles plus 36 clean controls per condition; detection counts, missed mutations, false alarms and missing-material diagnosis |
| Disagreement diagnosis | Two reviewers independently classify blinded, shuffled cases using CI records, Agent Bounties' native workflow and Vector's bundle/report; counterbalance order and record prior exposure | Classification agreement/accuracy against seeded causes, reviewer time and cases requiring author assistance; acknowledge small-sample limits |
| Settlement liveness | Local-chain scenarios for accept, reject, challenge, sponsor silence, primary timeout, total reviewer outage and conflicting/expired signatures | Every valid path terminates within its policy; exact balance conservation, replay rejection and zero early/double settlements |

Baseline A is a conventional CI-style artifact, logs and commit identifiers.
Baseline B is Agent Bounties' native pinned regression manifest/receipt and local
rehearsal, at the reviewed revision or an explicitly recorded replacement.
Condition C is Vector. Keep task semantics, input availability, compute, run caps
and reviewer information equivalent where the format permits. Report integration
work and unavailable features instead of concealing them in a custom baseline.
If B is not runnable, results against A alone cannot establish an advantage over B.

All clean deterministic fixture runs should reproduce their declared checks and
all planted integrity mutations must be identified before settlement; failures are
reported, not excluded to meet a percentage. An `inconclusive` run is counted as
such, never agreement on a pass/fail verdict. Report counts and uncertainty grouped
by task, not a misleading sample size that treats repeated runs as independent tasks.
Do not claim statistical superiority from a two-reviewer pilot.

The omitted-requirement case deliberately demonstrates that matching passing tests
can still miss a defect. Classifying a problem outside the original acceptance
contract does not authorize retroactive rejection. Test fairness, software security
and reviewer honesty remain separate limitations.

The engineering demonstration must show an actual external agent completing:

```text
discover → inspect terms → reserve → download → solve externally → submit
→ export evidence → independent replay → review/challenge → confirmed settlement
```

Also demonstrate one failed-test refund and one reviewer-outage timeout, with
persisted evidence and actual testnet/local-chain records. Research novelty remains
unproven even when this loop works.

## 10. Twenty-week delivery plan

Assumption: a 3–4-person team, controlled tasks and testnet funds. Weeks are relative
to project kickoff. Assign owners for verifier/evidence, API/CLI, contracts/review,
and UI/evaluation; combine the final two responsibilities for a three-person team.

| Weeks | Deliverable | Exit evidence |
| --- | --- | --- |
| 1–2 | Reproduce closest prior art, map current code gaps, trial one common task, settle engineering/research framing | Runnable baseline record or exact blocker; concrete gap/hypothesis, integration choice and go/no-go memo |
| 3–4 | Freeze manifest, evidence schema, threat model and full review state machine | Baseline preflight, example bundle, deadline/fee table, escrow integration design decision |
| 5–8 | One restricted adapter, export/replay/compare, private storage and bounded queue | Clean independent replay and execution-boundary tests; no signing in worker |
| 9–11 | Agent CLI/API and minimal task/evidence workspace | One real external-agent loop; authorization and retry checks |
| 12–14 | Bounded review and local-chain settlement policy | Silence/outage/conflict paths, challenge boundaries and balance invariants pass |
| 15–17 | Frozen comparative experiment and reviewer exercise | Raw results, all exclusions/blockers, paired measurements and limitations |
| 18–19 | Base Sepolia integration, restart/reconciliation and recovery exercise | Confirmed release/refund/timeout records and independent replay from exported material |
| 20 | Demonstration, report and contingency | Reproducible artifact package; claims match measured results |

At week 2, a smaller interface or a renamed receipt is not enough to clear a novelty
requirement. If the baseline already solves the proposed problem, integrate it and
reframe as evaluation, or change the topic before committing the semester to a new
marketplace. Do not expand scope to invent a token, jury system or proof mechanism.

## 11. Current implementation and document precedence

The focused first-release application is implemented: immutable task manifests,
invited roles and signed wallet association, restricted reference verification,
portable evidence, CLI/API access, bounded independent-review policy and confirmed
local-chain settlement. `VectorPolicyEscrow` replaces the application-facing use of
the earlier sponsor-controlled contract. Legacy UI paths redirect; legacy non-account
APIs are retired. PostgreSQL's private payload stores artifacts and evidence with
transactional metadata; standalone object storage and broader scale remain deferred.

Local integration and browser validation are recorded in
[implementation status](IMPLEMENTATION-STATUS.md). This implementation does not
complete the independent human replay study, comparative experiment or public
Base Sepolia deployment. Those acceptance requirements remain explicit. The
20-week plan remains the research/rollout schedule, not a claim that future stages
were executed by implementing the local software.

The latest rebuild adds the role-aware overview, dedicated evidence inspection,
persisted replay comparison status, complete history exports and readable confirmed
review activity. Earlier browser/integration records predate that rebuild; the
status document distinguishes their coverage from the latest source checks.

The [acceptance brief](PRODUCTION-ACCEPTANCE.md) defines required evidence;
[prior-art review](PRIOR-ART-REVIEW.md) constrains novelty claims. Architecture and
operations now describe the canonical implementation. Historical paid-pilot plans
must not broaden this release's scope.
