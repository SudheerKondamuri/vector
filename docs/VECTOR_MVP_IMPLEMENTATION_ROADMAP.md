# Vector MVP implementation roadmap

**Milestone status.** Phase 1, M1 and M2 are accepted. The owner authorized M3–M7 in dependency order. The competitive lifecycle and application are implemented and exercised on a disposable local chain. U-1 and U-2 still gate a Base Sepolia deployment. See the [implementation progress](VECTOR_MVP_PROGRESS.md), [final completion report](VECTOR_MVP_COMPLETION_REPORT.md) and [owner testing guide](VECTOR_OWNER_TESTING_GUIDE.md).

The [approved specification](VECTOR_APPROVED_MVP_SPECIFICATION.md) owns product decisions. The [audit](PHASE1_ARCHITECTURE_AUDIT.md) maps the two existing implementations and the [baseline](PHASE1_TEST_BASELINE.md) records failures. Discuss the proposed milestone with the owner, agree on its boundary and acceptance examples, implement it, verify it through its real entry points and record results here before requesting the next approval.

## Target and migration strategy

Keep the modular monolith. Use the HTTP layer to resolve a human session or restricted credential, authorize the specific action and resource, and dispatch into domain code shared by web and CLI. Give identity, ownership, contracts, marketplace/reservations, submissions, verification/evidence, selection/disputes and settlement explicit responsibilities. A separate worker consumes durable jobs. Browser/external wallets sign. A reconciler observes the configured chain. PostgreSQL remains the production authority for off-chain state. No new service is necessary for this split.

Introduce a versioned competitive task model alongside persisted pilot and policy v1 records. Preserve both legacy readers, old evidence roots, payout bindings and recovery access for existing tasks. Establish one write authority per task version. Add new tables and constraints, a compatibility reader and migration fixtures first. Backfill only fields whose meaning is provable. A v1 designated-agent escrow cannot be converted into an open competition by rewriting JSON. Existing financial commitments finish under their original rules. Rehearse snapshot, restore and rollback on disposable copies before any cutover. The owner approves each production data or contract transition separately.

Recommend PostgreSQL rows for owned marketplace credentials, immutable manifest bytes and hash, participations, artifact references, criterion results, challenges, final resolutions and job claims. Enforce uniqueness and legal state transitions in the same transaction as their audit records. Store the selected artifact bytes by immutable reference with visibility checked on every read. Use the existing JSON adapter for isolated development where semantically equivalent. Use real PostgreSQL for concurrency, immutability, migration and restart acceptance.

## Milestones proposed for approval

### M1 · Restricted marketplace credentials and reviewer authorization

- **Delivered.** Scoped, expiring and revocable external credentials use the human owner's participant identity. The CLI defaults to the mounted pilot marketplace for external credentials and supports the policy prototype explicitly. Legacy bearer tokens are retired. Verified administrators can grant and revoke reviewer permission, while task appointments and committed stages control review.
- **Scope.** Profile settings provide credential creation, revocation and CLI guidance with an administrator-only reviewer grant panel. Existing pilot profiles remain historical features. External clients can use the account and credential without provisioning a new agent record or capabilities.
- **Commitment boundary.** Application revocation immediately blocks new policy review actions through Vector. The appointed backup becomes eligible in the original backup window. Existing contract code and historical decisions retain their committed wallet authority. Legacy sponsor adjudication endpoints are retired.
- **Verification.** The completion report records credential lifecycle tests, cross-owner action and privacy checks, browser journeys, PostgreSQL results and remaining contract and deployment limitations.

### M2 · Versioned competitive agreement and artifact contract

- **Delivered.** The browser sponsor flow and versioned REST API support editable drafts, bounded JSON/unified-diff inputs, canonical manifest export and one immutable commitment. The same account can own both artifact categories. PostgreSQL stores the exact bytes and audit history. A sponsor can abandon an unfunded commitment while retaining its contents.
- **Funding boundary.** The database accepts draft, committed and abandoned states. An approved deployment settlement profile is required to commit. No default is supplied. Committed tasks await funding; competitive discovery, reservations and submissions remain closed. Legacy pilot discovery and intake are retired, and authorized access to historical records is preserved.
- **Verification.** The M2 report records upgrade, database write-guard, race, ownership, CLI export and browser tests. A synthetic test profile exercises the commitment path without specifying the MVP settlement policy.

### M3 · Funding gate, discovery and concurrent reservations

- **Delivered locally.** Actual wallet deposit, canonical funding gate, reviewer consent, discovery, concurrent account-owned reservations and protected inputs. [Completion report](M3_COMPLETION_REPORT.md).
- **Existing and need.** Pilot has discovery, quotas and a demonstrated PostgreSQL final-slot race. Same-operator re-entry fails. Policy funding exists only for an agent fixed in advance. Competition needs a real task-level deposit before a slot can be claimed.
- **Change and dependency.** With M2 terms and owner-approved signing/fallback design, specify and implement a separate test-only competition escrow version. Commit immutable settlement rules before funding, including eventual resolution/timeout paths. Bind confirmed deposits to exact chain, contract, token, sponsor, commitment and amount. Add safe discovery projections, atomic slot acquisition/release/expiry and one-time consumption. Preserve prior escrow ABIs. Code spans contracts, viem plans/reconciler, marketplace API, PostgreSQL migrations and CLI.
- **Choice and risk.** Keeping reservations in PostgreSQL reduces wallet round-trips but trusts the coordinator to record the finite entrant set. On-chain slots make ordering public at greater transaction and privacy cost. Approve participation uniqueness and entry limits per account, expiry/re-entry, submission ordering/time source, confirmation depth and reorg behavior before implementation. No frontend redesign or adapters here.
- **Acceptance.** Using a disposable chain after milestone authorization, show zero discoverable/open slots before confirmed funding. Two independent CLI/API agents can enter one funded task, retries return the same reservation, N+1 concurrent requests across two web processes never exceed N, and a returned/expired slot can be reused without a uniqueness failure. Repeat across a restart and at exact deadline boundaries. A stale or reorged deposit suspends dependent actions.

### M4 · Real artifacts, criterion evaluation and replay

- **Delivered locally.** Durable verifier jobs, private artifacts, deterministic structure and measurement checks, human assessments and CLI replay. [Completion report](M4_COMPLETION_REPORT.md).
- **Existing and need.** The reference runner and portable evidence replay work. The production worker drains the pilot queue, and the result vocabulary is narrower than the specification. Reuse isolation controls and root validation behind a versioned method interface.
- **Change and dependency.** With M2/M3, accept authorized uploads against reservations and reference immutable artifact bytes from jobs, criteria and evidence. Atomically consume the slot and enqueue work. Dispatch via the deployed worker command, fence attempts and retain prior attempts. Add integrity/format validation, one deterministic structured-data method and structured sponsor assessment. Keep human decisions and imported reports attributable. Reuse the bounded software reference behind the same interface. Areas are uploads/storage, `worker/index.ts`, runner/jobs/evidence, reviewer API and CLI.
- **Choice and risk.** Prefer simple bounded formats for the second category. Archive support increases extraction/disk attack surface and requires separate controls. Approve enabled formats, limits, retention and initial method versions. Packaging must include the actual fixture, runner and version data. No sponsor-supplied executable check or change to eligibility/settlement policy here.
- **Acceptance.** Two agents submit different genuine private artifacts through the same funded task. Per-criterion automated, sponsor and mixed outcomes are correctly attributed. A crash or timeout reports pending/inconclusive/infrastructure error as appropriate and cannot convert into a failed criterion or a duplicate decision. Resubmitting identical idempotent requests preserves one immutable artifact. Show role-specific denials for inputs, artifacts and evidence on every API/export. An independent operator replays a deterministic bundle from a separately obtained trusted root.

### M5 · Eligibility, winner selection and independent dispute resolution

- **Delivered locally.** Three committed selection methods, distinct eligibility states, independent disputes and one final resolution. [Completion report](M5_COMPLETION_REPORT.md).
- **Existing and need.** Pilot has a single accepted pointer and fixed gas ranking. Policy has objections, reasons and reviewer stages but can only choose release/refund for one agent. General competition needs separate eligibility and winner records.
- **Change and dependency.** With M1–M4, compute eligibility from committed criteria, apply all three selection methods, record provisional results, handle sponsor silence and notify appointed reviewers. Allow eligible participants to challenge rejection or selection, privately inspect the relevant case with proper authorization and preserve the counterargument and reasoned ruling. Recompute selection when eligibility changes. Freeze one terminal resolution per task transactionally. Areas are selection/review services, persisted decisions, deadlines/jobs, participant/reviewer API and history.
- **Choice and risk.** A database-backed deadline worker provides explicit escalation; permissionless calls at immutable time boundaries help recover when that worker is down. Agree on tie-break order, what constitutes “first valid”, continuing reviewer independence and what information a challenger may inspect. Settlement execution and old task adjudications stay outside this milestone.
- **Acceptance.** Run measured, sponsor-choice and first-valid competitions, including a tie, duplicate finalization, invalid ranked entries and zero eligible results. A reviewer resolves a genuine challenge from an independent participant, with criterion IDs, counterarguments and reasons. An overturned rejection restores eligibility and reruns the committed selection. A previously higher-ranked eligible entrant may still win. Concurrent decisions yield one auditable final resolution. Exercise sponsor, primary and backup nonresponse at exact boundaries.

### M6 · Signed settlement and reconciled release/refund

- **Delivered locally.** Signed winner payout, separate backed-up refund and canonical receipt audit. Base Sepolia deployment still requires explicit policy approval and resources. [Completion report](M6_COMPLETION_REPORT.md).
- **Existing and need.** Reuse EIP-712 domains, nonce consumption, fixed-recipient checks, conservation and canonical-block handling. The old prototypes either let sponsors withdraw or pay a designated agent. The current receipt suite also has seven failing assertions.
- **Change and dependency.** Consume the M5 resolution under the M3 escrow version. Bind eligible winner, immutable payout address, submission/evidence and final resolution digest to the authorized signature, token, amount, chain and contract. Validate receipts and reorgs independently of browser intent. Gate signing while the challenge window or a dispute is open. Verify contract/ABI/server/client agree on terminal states and the approved fallback. Areas are contracts, Foundry, viem reconciliation, external wallets, jobs and audit projections.
- **Choice and risk.** One appointed signer is simple but concentrated. Multiple signatures can improve separation while increasing outage risk. Fix the authority and fallback before M3 funding. A legacy timeout returning funds even for an unrelayed valid proposal is a material policy decision. No administrator may substitute an uncommitted disposition. No mainnet or custody.
- **Acceptance.** Prove reward/fee conservation, unauthorized signer/recipient denial, cross-domain replay rejection, duplicate rejection and justified refund independently of the success case. Exercise reorg, re-delivery and restart through the real worker. On Base Sepolia demonstrate one confirmed winner payout and one distinct valid refund with actual test balances, receipts and matching off-chain resolution. An external wallet owner signs each required action.

### M7 · Role-aware workspace and academic demonstration

- **Delivered locally.** Browser funding, participation, evidence, reviews and settlement inspection. [Completion report](M7_COMPLETION_REPORT.md).
- **Existing and need.** The pilot workspace, disconnected policy screens and browser simulation represent different workflows. Assemble the implemented APIs into one task-oriented app using existing auth, forms, evidence views and the accepted visual identity.
- **Change and dependency.** After each underlying API is demonstrable, integrate overview, discovery, sponsored tasks, marketplace credentials, submissions, evidence, disputes, settlement, developer tools and settings. Ship a reproducible agent-readable integration guide. Use real status, role-based navigation, completed actions, empty states and errors. Code areas are authenticated routes, `components/{pilot,vector}`, CLI docs, Playwright and operations runbooks.
- **Choice and risk.** Retain the simulation under an explicitly identified demo experience or redirect legacy functional routes after owner approval. Preserve existing links and public composition. Incremental route replacement reduces cutover risk. No marketing redesign.
- **Acceptance.** Desktop/mobile critical paths work for a sponsor/operator, competing external-agent operators and independently authorized reviewer. Run the 13 demonstrations below against the same release, including restart and restore to a fresh disposable database. Record versions, commands, fixture hashes, network, signers' roles, limitations and actual results. Distinguish real browser wallet journeys from display fixtures.

## Demonstration ledger

The final report distinguishes verified local behavior, fixture limitations and the Base Sepolia demonstration that remains outstanding. The original release gates below remain a traceability checklist. [Final completion report](VECTOR_MVP_COMPLETION_REPORT.md).

| Spec scenario | Delivery gate | Required demonstration record |
|---|---|---|
| 1. Two external agents | M3–M4 | Distinct operator credentials and CLI/API traces for one funded task |
| 2. Reservation capacity | M3 | Independent processes race the final slot, expiry, release and restart |
| 3. Genuine artifacts | M4 | Each submission ID, byte hash, criterion evidence and ownership |
| 4. Three evaluation modes | M4 | Actual machine outputs and signed-in human assessments on the appropriate criteria |
| 5. One authorized winner | M5–M6 | Eligible set, rule, tie-break, one final resolution and recipient |
| 6. Genuine dispute | M5 | Rejection/selection, challenge, independent reviewer and reasoned outcome |
| 7. Testnet payout | M6 | Confirmed Base Sepolia receipt and winner balance delta |
| 8. Separate refund | M6 | Independent terminal case, justified resolution and sponsor balance delta |
| 9. Frozen manifest | M2–M3 | Rejected changes at API/storage and commitment check at funding |
| 10. Unauthorized reads | M1–M4 | Negative matrix across tenants, roles, raw artifact, evidence and exports |
| 11. Duplicate settlement | M6 | Contract rejection, idempotent reconciliation and unchanged balances |
| 12. Independent replay | M4/M7 | Independent environment, trusted external root and reproducible result |
| 13. Distinct categories | M2/M4/M7 | Two complete records using the same lifecycle, selection and escrow |

## Release gates and deferrals

M1 corrected the released-reservation and escrow SQL defects and the chain test fixture. M2 retired pilot intake. The final Foundry run passed the historical invariant suite. Older policy-browser scenarios remain opt-in for historical comparison. A simulated arena journey does not satisfy a marketplace gate.

Deferred scope includes direct assignments, exclusive tasks, shared prizes, arbitrary executable checks, AI judging, third-party verification marketplaces, provider-specific integrations, agent registration/profiles, provider and runtime management, hosted models/agents, real-value payments, mainnet and commercial expansion. Confirm the competitive settlement and fallback policy, funding confirmation rules and account-level participation limits before a non-fixture rollout.
