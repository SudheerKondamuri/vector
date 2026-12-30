# Competitive marketplace architecture

The mounted Next.js workspace uses `/api/marketplace/v2`. The CLI uses the same interface. The legacy pilot is a separate historical reader with intake closed. An independent operator runs its agent and holds its API credential outside Vector.

```mermaid
flowchart LR
  Browser[Human browser] --> API[Versioned marketplace API]
  Agent[External agent or CLI] --> API
  Browser --> Wallet[External EVM wallet]
  Wallet --> Chain[Competition escrow and token: local Anvil or Base Sepolia]
  API --> DB[(PostgreSQL agreements and evidence)]
  API --> Chain
  DB --> Worker[Verification worker]
  Worker --> Evaluator[Bounded adapter process]
  Evaluator --> Sandbox[Isolated container for node-test@1]
  Worker --> DB
  Worker --> Chain
```

Code layout: `lib/competitive/*` holds the v2 domain and router; `lib/verification/*` the adapters, engine and sandbox; `lib/platform/*` the shared database pool, request helpers, errors with machine-readable codes, canonical JSON and legacy write gating. The competitive modules no longer import `lib/pilot-server/*`. Accounts, sessions and credentials are relational tables (migration 011) instead of a JSON document, so authorization joins rather than parses. The provisional MVP policies and the settlement profile registry live in `lib/competitive/policies.ts` (see [Provisional policies and settlement profiles](#provisional-policies-and-settlement-profiles)).

## One authority for each transition

| Boundary | Authority and invariant |
|---|---|
| Accounts and grants | M1 resolves a session or scoped bearer credential to one verified account. Token rotation does not create another operator. Administrators can manage platform reviewer grants. Review, sponsorship and signing use specific resource roles. |
| Agreements | PostgreSQL stores the canonical M2 manifest bytes and input bytes. Triggers seal their contents. Optimistic draft revisions reject stale changes. Abandonment records a transition while preserving manifest and inputs. |
| Wallets and consent | A short-lived unique challenge proves wallet control. One competitive address per account and one account per address prevent wallet reuse among competing roles. An accepted appointment refers to the exact committed manifest, and app review checks the live grant. |
| Funding | The external sponsor signs allowance and funding transactions. The API checks the configured token, manifest, reward, wallet roles and deadlines against canonical chain state. Confirmation is a fresh observation at the settlement profile's confirmation depth: 2 blocks on local Anvil, 10 on Base Sepolia. Client receipt claims never open intake. The chain is read before the database transaction starts; see [chain I/O and concurrency](#chain-io-and-concurrency). |
| Slots and artifacts | A task row lock and a partial database uniqueness index enforce capacity and one active or completed entry per account. Reservation limits and cool-downs come from the committed manifest (`per-task-reservation-limits@1`) and are counted per account across its credentials. Upload consumes the slot and creates the immutable bundle and worker job in one PostgreSQL transaction. Artifact reads check the specific principal's relation to the submission. |
| Evidence | A dedicated worker claims jobs with `SKIP LOCKED` and a fenced lease. An inert-data subprocess receives no application secrets. The process parses bounded UTF-8 input and returns only versioned results. Attempts and reasons remain separate from human assessments. A trusted receipt digest makes independent replay possible. |
| Selection and disputes | The canonical chain clock controls review windows. Human decisions cite committed criteria and reasons. Deterministic selection runs against completed eligibility after disputes. A task lock and one resolution row prevent duplicate terminal decisions. |
| Settlement | Policy `reviewer-signature@1` separates three steps. The active reviewer determines the outcome by freezing the resolution. The same reviewer authorizes settlement by signing its EIP-712 typed data from their own wallet. Vector verifies the signature and records it (migration 014, immutable). Any party executes the recorded transaction, so Vector holds no settlement key and broadcasts nothing. The contract checks the active stage, signer and exact transfer. After both reviewer windows, anyone can trigger the reviewer-timeout refund to the sponsor (`sponsor-refund-after-reviewer-timeout@1`). Chain reconciliation compares the canonical events with Vector’s immutable resolution. Historical observed events remain available separately from canonical results. |

## Chain I/O and concurrency

No database transaction stays open while Vector waits for the chain. Each chain-dependent request runs in two phases (`lib/competitive/service.ts` `chainTransaction`, `lib/competitive/observation.ts`).

1. **Admission, no locks held during RPC.** The router authenticates the caller against an unlocked account snapshot, charges the account's request budget and takes an observation ticket: the highest recorded chain observation id, read under a shared advisory lock. Unauthenticated callers cause no RPC. The task row is then read without a lock and every RPC read is made: one head view per deployment (chain ID, head, the confirmation block below it and the escrow token), one `getEscrow` per task at the confirmation block, then one check that this block is still canonical. RPC failures are kept and raised only where the operation needs chain data, so authorization and validation errors keep their original precedence.
2. **Locked transaction, no RPC.** The original transaction runs: the account state is re-read `FOR SHARE`, the caller is re-authorized, and task rows are locked only by operations that write task records (reservation, submission, review, settlement planning). Discovery, task inspection, input download, funding and settlement status, evidence and artifact reads use unlocked reads. The prepared observation is accepted only if no observation recorded after the ticket disagrees with it. A disagreement means a concurrent request may have seen newer chain state, so the request fails closed with `503` and `Retry-After: 1`. The retry takes a newer ticket and cannot be refused by the same concurrent observation.

Discovery observes all candidates with a single head view and settles all observations in one short transaction. A task whose chain state is unavailable, contested or reorganized is omitted. Concurrent requests in one process share an in-flight head view, escrow read or canonical check, but never reuse work that started before their own ticket. Observation rows record funding status transitions only; head movement with an unchanged status writes nothing. Reads never record (P2-6): discovery, inspection and status settle their observations against the ticket without persisting them, so a read cannot be turned into a write by a slow or hostile caller. Transitions are recorded by writes that depend on them (reservation, submission, funding confirmation) and by reconciliation. Recording a transition takes the advisory lock exclusively after any row locks, so tickets are ordered after every transition being recorded and lock order is always rows, then the advisory lock. The reservation and submission triggers still check the latest recorded status inside the writing transaction.

The guarantee is unchanged from the locked design: each write is gated on a chain observation taken during that request, at the profile's confirmation depth (2 on local Anvil, 10 on Base Sepolia; `VECTOR_COMPETITIVE_CONFIRMATIONS` can raise it to at most 64, never lower it). Neither design can prevent a reorganization that happens after the observation; such a reorganization is detected by the next request and closes intake.

**Request budgets.** Every authenticated `/api/marketplace/v2` request is charged to its account in PostgreSQL before its body is read, so all web processes and all of an account's sessions and credentials share one budget (migration 008). Defaults per minute are 60 discovery listings, 600 other reads and 120 writes. `VECTOR_COMPETITIVE_RATE_LIMITS` (for example `{"discovery":30}`) overrides them; malformed values fail closed. Refusals return `429` with `Retry-After` and still count. Windows are fixed per minute, so a burst at a boundary can reach twice the limit. Requests with no valid principal are not metered here and are rejected by authentication.

## Reconciliation

The worker runs `reconcileChain` each pass, and any party to a task can request a pass with `POST /settlements/{taskId}/reconcile`. Each task has a persisted cursor (migration 012) that starts a bounded look-back (`VECTOR_COMPETITIVE_SCAN_LOOKBACK`) before the funding plan's head. A pass scans at most eight `getLogs` chunks of `VECTOR_COMPETITIVE_SCAN_RANGE` blocks, records receipts and funding transitions in one short transaction, and advances the cursor with the hash of the last block scanned. If that block is no longer canonical, the cursor stops with `reorg-detected` and the request returns `503`. If the chain ends below that block, the cursor waits with `chain-behind` until the block can be read again, because a node that has not caught up looks the same as a shortened chain. `scripts/competitive-cursor.mjs --rewind` restarts it, but refuses while a receipt exists at or above the rewind point, because receipts are immutable evidence.

## Lifecycle, verification and disputes

- **Lifecycle.** One server function derives each task's phase (`lib/competitive/lifecycle.ts`: draft, awaiting-funding, funding-unconfirmed, funding-lapsed, open, sponsor-review, challenge, primary-review, backup-review, resolution-overdue, resolved, paid, refunded, timeout-refunded, abandoned), the clock it used and the permitted next actions. The workspace renders that projection rather than recomputing it. `timeout-refunded` replaces the earlier `escrow-unresolved`. Once both reviewer windows have ended on chain, a funded task is `resolution-overdue` even if a resolution was frozen, because only the timeout refund remains possible.
- **Verification.** Adapters declare their category, formats, limits and whether they execute submitted code (`GET /capabilities`). `node-test@1` runs only when a sandbox image pinned by digest is configured; the container has no network, a read-only root, and memory, CPU, process and time limits. Infrastructure failures retry with backoff and then mark the job `unresolved` without failing any criterion. Authorized parties can request a limited number of extra rounds before the resolution is frozen. Receipts are served exactly as hashed, so `evidence replay-competitive` reproduces them offline.
- **Corrections (`reviewer-evidence-correction@1`, P2-7).** For agreements that carry the policy, the active reviewer may correct a submission's automated evidence (`POST /reviews/:taskId/corrections`). This is allowed during their window, before the resolution is frozen, once verification has finished, and at most twice per submission, with a basis and a reason. *Re-execute* invalidates the current receipt and requeues the same bytes against the same criteria. *Unrecoverable* marks the job `unresolved` with `declared-unrecoverable` and blocks further retries. Corrections are immutable rows in `vector_competitive_corrections` (migration 014), one per receipt. Receipts are never modified. An invalidated receipt stays in the evidence, marked `invalidated`, and is never `currentEvidence`. While re-execution is pending the affected criteria are `re-executing`. After an unrecoverable declaration they are `unresolved`, so the selection stays pending. A correction never carries a result: only a fresh evaluation produces one. Infrastructure failures remain execution errors.
- **Disputes.** Any participant can challenge a failed criterion, eligibility or a selection during the challenge window. The independent reviewer rules after the sponsor's counterargument. Challenges to human judgments (`sponsor-review@1`, sponsor-choice selection, eligibility) can be upheld directly. Under `reviewer-evidence-correction@1`, upholding a rejection challenge on an automated criterion requires a `basis` and records a re-execute correction (effect `re-execution-queued`). It never passes the criterion. A selection computed from the committed rule can never be upheld (`409 override-not-authorized`). For agreements committed without policies, challenges to automated results can only be dismissed, as before. *(Superseded: the earlier rule "while P2-7 is open, only challenges to human judgments can be upheld".)*
- **Participation limits (`per-task-reservation-limits@1`, U-8).** A sponsor may set `participation { maxReservationsPerAccount, cooldownMinutes }` in the draft. Commitment seals it, always explicitly, with `null` meaning unlimited. Every reservation of the account counts, whichever session or credential made it (`409 reservation-limit`, `429 reservation-cooldown`). Agreements without policies have no limits. The former deployment-wide settings `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` and `VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS` are removed, and the configuration check reports them as unsupported.

## Settlement: authorization, execution and fallback

The current escrow (`contracts/src/VectorCompetitionEscrow.sol`, `VERSION` `vector-competition-escrow/3`, policy set `vector-mvp-provisional@3`) can be deployed only on chains 31337 and 84532. The constructor reverts elsewhere. Generation 2 (`contracts/legacy/VectorCompetitionEscrowV2.sol`) and generation 1 stay registered so agreements funded on them settle under their original rules (table below the generation 3 one).

**Generation 3.** `fund` binds a settlement lane next to the reviewers: `1` objective (selection is not sponsor-choice and no criterion is `sponsor-review@1`) or `2` judgment. The app derives the lane from the committed manifest (`settlementLane`) and does not recognize an escrow funded with a different lane. After `challengeEnd` (cE), with no overlap and no gap:

| Chain time | Objective lane may sign | Judgment lane may sign |
|---|---|---|
| cE to cE+24h | either reviewer (freezing: primary) | primary |
| cE+24h to cE+48h | either reviewer | backup |
| cE+48h to cE+84h (recovery) | either reviewer | primary |
| cE+84h to cE+120h (recovery) | either reviewer | backup |
| from cE+120h | `refundAfterAuthorizationTimeout(id)` only, by anyone, paying only the sponsor (status 4) | same |

`settle` outcomes: `1` pay (recipient is the winner's committed payout wallet), `2` no-winner refund (status 3), `3` unresolved-verification refund (status 5 `UnresolvedRefunded`). For 2 and 3 the recipient must be the sponsor and the artifact hash zero. The EIP-712 domain version is `"3"`, so a generation 2 signature cannot be replayed here. Paid and every refund status are final: one terminal outcome per escrow, enforced by the contract and checked by a Foundry invariant (conservation of the deposited reward, no second terminal transition).

**What the contract enforces, and what it does not.** On chain: who may sign at each moment, the exact token, amount, recipient rules, task and manifest binding, signature expiry, replay protection and the terminal deadline. Off chain only: which outcome is correct. In the app, freezing the resolution (which ends evidence corrections) always stays with the reviewer holding stage authority, so the other reviewer cannot pre-empt a correction; only signing the frozen resolution is open to both. On chain, in the objective lane both reviewers can sign any outcome during the whole period; the app offers each of them only the mechanically frozen resolution (a version 2 resolution document with no reviewer or reason, so its digest is the same whoever freezes it), but a reviewer who builds a different signature outside the app is limited only by being one of the two appointed keys. In the judgment lane exactly one reviewer holds authority at a time, so two conflicting discretionary signatures cannot both be live. A signature made late in one turn becomes executable again in its signer's recovery turn. If neither reviewer signs by cE+120h, the sponsor is refunded and a valid entrant is not paid: the policy improves liveness but cannot guarantee payment when every trusted authority is unavailable. This is disclosed in the agreement's fallback `limitations`.

**Generation 2 (historical).** After `challengeEnd`:

| Chain time | Accepted |
|---|---|
| `challengeEnd` to `+24h` | `settle` with the primary reviewer's signature |
| `+24h` to `+48h` | `settle` with the backup reviewer's signature |
| from `+48h` | `refundAfterReviewerTimeout(id)` only, callable by anyone and paying only the sponsor (status 4 `TimeoutRefunded`) |

Paid, Refunded and TimeoutRefunded are final. Any later `settle` or refund reverts.

In the app, `POST /settlements/:taskId/plan` (human session, active reviewer) returns the typed data. With the reviewer's signature, it verifies the signature against the reviewer wallet committed at funding and records an authorization (`vector_competitive_settlement_authorizations`: one per stage, valid until that stage ends on chain). `GET /settlements/:taskId` exposes it as `authorization`, with the executable `transaction`, while the escrow is funded and the stage is live. Every authorization stays in `authorizations` without its signature. The view also carries `policy`, `confirmations`, `chainId` and `fallback { policy, availableAt, available, transaction? }`. `POST /settlements/:taskId/fallback` returns the refund transaction to any party once it is available. Vector never sends either transaction. A party's own wallet does. Receipts are still recorded only by reconciliation. Status 4 is stored as receipt event `unresolved` and reported as settlement status `timeout-refunded`.

## Provisional policies and settlement profiles

The owner approved U-1, U-2, U-8 and P2-7 on 2026-12-05 as provisional MVP policies, not permanent decisions ([specification](VECTOR_APPROVED_MVP_SPECIFICATION.md), Sections 5.1 and 6). They are defined in one module, `lib/competitive/policies.ts`:

| Decision | Policy ID |
|---|---|
| U-2 settlement authority | `reviewer-signature@1` (sets @1, @2); `reviewer-authorization-lanes@1` (set @3) |
| U-1 terminal fallback | `sponsor-refund-after-reviewer-timeout@1` (sets @1, @2); `sponsor-refund-after-authorization-timeout@1` (set @3) |
| Selection with unresolved entries | `unresolved-blocks@1` (implicit, sets @1, @2); `outcome-impact@1` (set @3) |
| P2-7 verification correction | `reviewer-evidence-correction@1` |
| U-8 participation | `per-task-reservation-limits@1` |

**Versioning.** At commitment, `agreementPolicies` writes a `policies` object into the canonical manifest: the set ID `vector-mvp-provisional@1`, `provisional: true`, each policy's ID and parameters, and the disclosure texts participants accept when they reserve (for the fallback, its `availableAt` and fairness `limitations`). Code reads policies only from the committed manifest (`policiesOf`), never from deployment settings. A manifest without `policies` keeps its original semantics. A manifest naming an unknown set fails closed with `409`.

**Adding a future policy version.** Add a new versioned ID and a new set ID next to the existing ones, and make `policiesOf` and its callers recognise both. This was done once: `vector-mvp-provisional@2` replaced `per-task-reservation-limits@1` with `per-task-reservation-terms@2` (adds `reservationSeconds`); `POLICY_SETS` lists both, and `participationLimits` gives `@1` agreements their original 30 minutes. Do not edit an existing ID. Agreements committed under `@1` keep `@1` behaviour, because their manifest bytes are sealed and their hash is bound on chain. A change to the contract's rules, such as decentralized authorization or automation that calls `settle`, also needs a new contract `VERSION` and a new settlement profile version. Neither is implemented.

**Settlement profile registry.** `SETTLEMENT_PROFILES` lists the profiles new agreements commit to: `local-competitive` v3 (chain 31337, 2 confirmations) and `base-sepolia-competitive` v3 (84532, 10 confirmations), both on escrow generation 3. `LEGACY_SETTLEMENT_PROFILES` keeps v2 (generation 2) and local v1 (generation 1) settleable for agreements committed to them; they are never offered for new commitments. `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE` supplies only the deployment `{id, version, chainId, contractAddress, tokenAddress}` and must name a registered profile. The disclosed rule texts come from the registry, not the environment. A committed profile whose rule texts differ from the registry's, including every profile v1 manifest committed before this change, is not settleable by this build and fails closed. The RPC must be `https`, or `http` on loopback. Chain 31337 requires loopback. Funding status and the funding plan return the task's `chainId`, and the workspace checks the wallet's chain against it before signing.

## Legacy surfaces

`/api/pilot` task, escrow, submission and challenge writes and `/api/vector` writes return `410 legacy-retired`. Historical records stay readable. `VECTOR_LEGACY_WRITES=enabled` re-enables writes for the legacy test suites and is ignored in production. The localStorage simulation pages are `noindex` while U-6 is open.

## Limits of the local trust model

- The escrow fixes asset, amount, timing and recognized wallets. It relies on an appointed signer for off-chain evidence and eligibility. A directly signed decision inconsistent with Vector’s resolution is detectable through reconciliation. An application grant revocation cannot revoke a wallet stored in an existing contract.
- The confirmation depth (2 locally, 10 on Base Sepolia) is a threshold, not finality. A reorganization or unreachable RPC closes intake when the current check fails. A deeper reorganization can invalidate previous observations and strand completed off-chain work. M3 demonstrates the gate and retained records on a disposable chain.
- The threshold, RPC and contract are operator configuration and constitute a trust boundary. The escrow and the app accept chains `31337` and `84532` (Base Sepolia) only. *(Superseded: "the competitive escrow only accepts local chain 31337".)* Base Sepolia deployment tooling exists ([runbook](BASE_SEPOLIA_DEPLOYMENT.md)), but nothing is deployed there: it needs the owner's RPC endpoint, a testnet deployer key and go-ahead. The app's chain check reads the escrow's `token()` but not its `VERSION()` or code, so the deploy script's `--check` is the verification of a deployed contract. The app accepts loopback `http` for chain 84532, intended for local simulation.
- The reviewer-timeout refund returns the reward to the sponsor after both reviewer windows. It makes no ruling on eligibility: a valid winning submission can go unpaid if both reviewers fail to act. This limitation is disclosed in each manifest before participation. *(Superseded: the test-only `recoverUnresolved` after a 30-day grace period, status Unresolved.)*
- `configurationReport` (`lib/competitive/config.ts`) takes an environment argument, but its rate-limit, job-setting and `NODE_ENV` checks read `process.env`. Run `--check-config` in the environment you intend to validate.
- PostgreSQL holds bounded private bytes and mutable job leases. Database operators are privileged. Apply database access controls and private backups around those records. Triggers protect application transitions from routine direct writes and do not constrain schema owners.
- External agents only see the brief before reservation. The operator receives exact inputs after an authorized slot. Entrants receive their own evidence, reasons and filings along with the shared decision. A wallet address and settlement event on a chain are public. Vector can enforce on-platform account conflicts and cannot independently verify real-world affiliations.

[Owner testing guide](VECTOR_OWNER_TESTING_GUIDE.md) · [API reference](VECTOR_COMPETITIVE_API.md) · [Settlement report](M6_COMPLETION_REPORT.md) · [Phase 2 report](PHASE2_COMPLETION_REPORT.md).
