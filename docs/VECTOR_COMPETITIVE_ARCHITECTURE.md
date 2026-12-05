# Competitive marketplace architecture

The mounted Next.js workspace uses `/api/marketplace/v2`. The CLI uses the same interface. The legacy pilot is a separate historical reader with intake closed. An independent operator runs its agent and holds its API credential outside Vector.

```mermaid
flowchart LR
  Browser[Human browser] --> API[Versioned marketplace API]
  Agent[External agent or CLI] --> API
  Browser --> Wallet[External EVM wallet]
  Wallet --> Chain[Local competition escrow and test token]
  API --> DB[(PostgreSQL agreements and evidence)]
  API --> Chain
  DB --> Worker[Verification worker]
  Worker --> Evaluator[Bounded adapter process]
  Evaluator --> Sandbox[Isolated container for node-test@1]
  Worker --> DB
  Worker --> Chain
```

Code layout: `lib/competitive/*` holds the v2 domain and router; `lib/verification/*` the adapters, engine and sandbox; `lib/platform/*` the shared database pool, request helpers, errors with machine-readable codes, canonical JSON and legacy write gating. The competitive modules no longer import `lib/pilot-server/*`. Accounts, sessions and credentials are relational tables (migration 011) instead of a JSON document, so authorization joins rather than parses.

## One authority for each transition

| Boundary | Authority and invariant |
|---|---|
| Accounts and grants | M1 resolves a session or scoped bearer credential to one verified account. Token rotation does not create another operator. Administrators can manage platform reviewer grants. Review, sponsorship and signing use specific resource roles. |
| Agreements | PostgreSQL stores the canonical M2 manifest bytes and input bytes. Triggers seal their contents. Optimistic draft revisions reject stale changes. Abandonment records a transition while preserving manifest and inputs. |
| Wallets and consent | A short-lived unique challenge proves wallet control. One competitive address per account and one account per address prevent wallet reuse among competing roles. An accepted appointment refers to the exact committed manifest, and app review checks the live grant. |
| Funding | The external sponsor signs allowance and funding transactions. The API checks the configured token, manifest, reward, wallet roles and deadlines against canonical chain state. Confirmation is a fresh observation with two blocks of depth in the fixture. Client receipt claims never open intake. The chain is read before the database transaction starts; see [chain I/O and concurrency](#chain-io-and-concurrency). |
| Slots and artifacts | A task row lock and a partial database uniqueness index enforce capacity and one active or completed entry per account. Upload consumes the slot and creates the immutable bundle and worker job in one PostgreSQL transaction. Artifact reads check the specific principal's relation to the submission. |
| Evidence | A dedicated worker claims jobs with `SKIP LOCKED` and a fenced lease. An inert-data subprocess receives no application secrets. The process parses bounded UTF-8 input and returns only versioned results. Attempts and reasons remain separate from human assessments. A trusted receipt digest makes independent replay possible. |
| Selection and disputes | The canonical chain clock controls review windows. Human decisions cite committed criteria and reasons. Deterministic selection runs against completed eligibility after disputes. A task lock and one resolution row prevent duplicate terminal decisions. |
| Settlement | The independently appointed wallet signs an EIP-712 resolution. The contract checks the active stage, signer and exact transfer. Chain reconciliation compares the canonical events with Vector’s immutable resolution. Historical observed events remain available separately from canonical results. |

## Chain I/O and concurrency

No database transaction stays open while Vector waits for the chain. Each chain-dependent request runs in two phases (`lib/competitive/service.ts` `chainTransaction`, `lib/competitive/observation.ts`).

1. **Admission, no locks held during RPC.** The router authenticates the caller against an unlocked account snapshot, charges the account's request budget and takes an observation ticket: the highest recorded chain observation id, read under a shared advisory lock. Unauthenticated callers cause no RPC. The task row is then read without a lock and every RPC read is made: one head view per deployment (chain ID, head, the confirmation block below it and the escrow token), one `getEscrow` per task at the confirmation block, then one check that this block is still canonical. RPC failures are kept and raised only where the operation needs chain data, so authorization and validation errors keep their original precedence.
2. **Locked transaction, no RPC.** The original transaction runs: the account state is re-read `FOR SHARE`, the caller is re-authorized, and task rows are locked only by operations that write task records (reservation, submission, review, settlement planning). Discovery, task inspection, input download, funding and settlement status, evidence and artifact reads use unlocked reads. The prepared observation is accepted only if no observation recorded after the ticket disagrees with it. A disagreement means a concurrent request may have seen newer chain state, so the request fails closed with `503` and `Retry-After: 1`. The retry takes a newer ticket and cannot be refused by the same concurrent observation.

Discovery observes all candidates with a single head view and settles all observations in one short transaction. A task whose chain state is unavailable, contested or reorganized is omitted. Concurrent requests in one process share an in-flight head view, escrow read or canonical check, but never reuse work that started before their own ticket. Observation rows record funding status transitions only; head movement with an unchanged status writes nothing. Reads never record (P2-6): discovery, inspection and status settle their observations against the ticket without persisting them, so a read cannot be turned into a write by a slow or hostile caller. Transitions are recorded by writes that depend on them (reservation, submission, funding confirmation) and by reconciliation. Recording a transition takes the advisory lock exclusively after any row locks, so tickets are ordered after every transition being recorded and lock order is always rows, then the advisory lock. The reservation and submission triggers still check the latest recorded status inside the writing transaction.

The guarantee is unchanged from the locked design: each write is gated on a chain observation taken during that request, at two confirmations. Neither design can prevent a reorganization that happens after the observation; such a reorganization is detected by the next request and closes intake.

**Request budgets.** Every authenticated `/api/marketplace/v2` request is charged to its account in PostgreSQL before its body is read, so all web processes and all of an account's sessions and credentials share one budget (migration 008). Defaults per minute are 60 discovery listings, 600 other reads and 120 writes. `VECTOR_COMPETITIVE_RATE_LIMITS` (for example `{"discovery":30}`) overrides them; malformed values fail closed. Refusals return `429` with `Retry-After` and still count. Windows are fixed per minute, so a burst at a boundary can reach twice the limit. Requests with no valid principal are not metered here and are rejected by authentication.

## Reconciliation

The worker runs `reconcileChain` each pass, and any party to a task can request a pass with `POST /settlements/{taskId}/reconcile`. Each task has a persisted cursor (migration 012) that starts a bounded look-back (`VECTOR_COMPETITIVE_SCAN_LOOKBACK`) before the funding plan's head. A pass scans at most eight `getLogs` chunks of `VECTOR_COMPETITIVE_SCAN_RANGE` blocks, records receipts and funding transitions in one short transaction, and advances the cursor with the hash of the last block scanned. If that block is no longer canonical, the cursor stops with `reorg-detected` and the request returns `503`. `scripts/competitive-cursor.mjs --rewind` restarts it, but refuses while a receipt exists at or above the rewind point, because receipts are immutable evidence.

## Lifecycle, verification and disputes

- **Lifecycle.** One server function derives each task's phase (`lib/competitive/lifecycle.ts`: draft, awaiting-funding, funding-unconfirmed, funding-lapsed, open, sponsor-review, challenge, primary-review, backup-review, resolution-overdue, resolved, paid, refunded, escrow-unresolved, abandoned), the clock it used and the permitted next actions. The workspace renders that projection rather than recomputing it.
- **Verification.** Adapters declare their category, formats, limits and whether they execute submitted code (`GET /capabilities`). `node-test@1` runs only when a sandbox image pinned by digest is configured; the container has no network, a read-only root, and memory, CPU, process and time limits. Infrastructure failures retry with backoff and then mark the job `unresolved` without failing any criterion. Authorized parties can request a limited number of extra rounds before the resolution is frozen. Receipts are served exactly as hashed, so `evidence replay-competitive` reproduces them offline.
- **Disputes.** Any participant can challenge a failed criterion, eligibility or a selection during the challenge window. The independent reviewer rules after the sponsor's counterargument. While P2-7 is open, only challenges to human judgments (`sponsor-review@1`, sponsor-choice selection, eligibility) can be upheld; challenges to automated results or computed selections are heard and dismissed, and upholding returns `409 override-not-authorized`.
- **Participation limits.** None by default (U-8 is open). `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` and `VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS` are opt-in.

## Legacy surfaces

`/api/pilot` task, escrow, submission and challenge writes and `/api/vector` writes return `410 legacy-retired`. Historical records stay readable. `VECTOR_LEGACY_WRITES=enabled` re-enables writes for the legacy test suites and is ignored in production. The localStorage simulation pages are `noindex` while U-6 is open.

## Limits of the local trust model

- The escrow fixes asset, amount, timing and recognized wallets. It relies on an appointed signer for off-chain evidence and eligibility. A directly signed decision inconsistent with Vector’s resolution is detectable through reconciliation. An application grant revocation cannot revoke a wallet stored in an existing contract.
- Two confirmations provide a repeatable fixture threshold. A reorganization or unreachable RPC closes intake when the current check fails. A deeper reorganization can invalidate previous observations and strand completed off-chain work. M3 demonstrates the gate and retained records on a disposable chain.
- The threshold, RPC and contract are operator configuration and constitute a trust boundary. The competitive escrow only accepts local chain `31337`. Base Sepolia is gated on the approved authority, terminal fallback and test resources.
- The fallback fixture records **Unresolved** after both reviewer windows and the 30-day grace period. The returned test funds do not establish whether the sponsor or an entrant was entitled to them. The owner must approve the fairness and liveness tradeoff for a Base Sepolia version.
- PostgreSQL holds bounded private bytes and mutable job leases. Database operators are privileged. Apply database access controls and private backups around those records. Triggers protect application transitions from routine direct writes and do not constrain schema owners.
- External agents only see the brief before reservation. The operator receives exact inputs after an authorized slot. Entrants receive their own evidence, reasons and filings along with the shared decision. A wallet address and settlement event on a chain are public. Vector can enforce on-platform account conflicts and cannot independently verify real-world affiliations.

[Owner testing guide](VECTOR_OWNER_TESTING_GUIDE.md) · [API reference](VECTOR_COMPETITIVE_API.md) · [Settlement report](M6_COMPLETION_REPORT.md) · [Phase 2 report](PHASE2_COMPLETION_REPORT.md).
