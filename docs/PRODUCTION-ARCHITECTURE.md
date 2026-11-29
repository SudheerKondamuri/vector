# Vector application architecture

## Runtime

```mermaid
flowchart LR
  UI[Browser wallet and workspace] --> API[Next.js account and Vector API]
  CLI[External agent CLI] --> API
  API --> DB[(PostgreSQL private state and evidence)]
  Worker[Trusted queue supervisor] --> DB
  Worker --> Runner[Offline restricted verifier container]
  UI --> Chain[Policy escrow and token]
  Worker --> Chain
  API --> Chain
```

The canonical product is `app/workspace` and `components/vector`; `lib/vector`
contains its manifest, API, queue, evidence and chain modules. Legacy UI paths
redirect to workspace views. Historical domain code and tests remain as regression
material, while the live Next route rejects non-account `/api/pilot` endpoints
with HTTP 410. The new `VectorPolicyEscrow` contract replaces the sponsor-controlled
legacy contract for this product.

## Private records and immutable objects

PostgreSQL stores the complete versioned application payload in
`vector_pilot_state`, including `vector.profiles`, immutable tasks, patch bytes,
verification attempts, evidence bundles, review history and transaction records.
Mutations use serializable transactions and a row lock. Existing normalized
legacy tables remain migration-compatible; canonical records live in the private
payload. This deliberately small deployment has no separate object-storage service
or public artifact URLs. Backups cover artifacts and evidence together with their
metadata. Application state has a bounded payload capacity; large-scale object
storage and retention automation are future work.

A task has an RFC 8785 canonical manifest and SHA-256 commitment. Deadline validation
uses explicit ordered fields and remains stable when JSONB reorders keys. Task
terms, participant wallets, criteria, amounts and deadlines have no edit endpoint.
Changes require a new task. Wallet association uses an account-specific, expiring,
one-time signed message. Four distinct accounts and wallets are required; distinct
wallets cannot establish independent human ownership. New manifests also freeze
both reviewers' affiliation and conflict disclosures. Consent preserves that
committed text; legacy tasks retain a consent snapshot when available. Later
profile edits do not replace the disclosure attached to an accepted assignment.

Every final patch is stored with its raw-byte digest. A bounded verification queue
claims work under the same database transaction, uses a two-minute lease and at most
two infrastructure attempts, and preserves interrupted attempts. Stale workers
cannot overwrite a replacement worker's result. Late results become inconclusive.
The final bundle/root freezes once the bounded job completes.

The evidence export contains canonical manifest/result/history, the raw artifact
and logs, reference source and verifier materials, package-lock, sanitized package
metadata and the verifier Dockerfile. Its root hashes an integrity index. The immutable
bundle contains verification-attempt history available at commitment time; later
review decisions, imported replay comparisons and transaction history export
separately through `GET /tasks/:id/history` and do not change that evidence root. Replay
requires a separately trusted submission root and the matching reviewed adapter
revision/image. It reports missing material, environment/input mismatch and check
or output disagreement rather than replacing the trust anchor with its own root.

The history export includes participant identities, commitments, current chain state
and synchronization errors, consents, proposal, challenges, reviews, all transaction
records, saved replay comparisons and all retained events for the authorized task.
It carries `complete: true` and `eventCount`; the recent task-detail activity feed
remains bounded to 200 events. `vector task history TASK_ID --output NEW_FILE`
checks the export count and writes a new private file without overwriting an existing
file. Exporting history does not refresh chain state; use `vector task sync TASK_ID`
to reconcile confirmations first when a current chain snapshot is needed.

Replay-result imports are compared against the final frozen execution and save
`VectorReplayComparison` records with participant identity, timestamp, evidence
root, canonical result digest, imported outcome and diagnostic summary. Their
`source: participant-import` identifies the provenance: neither a server execution
attestation nor proof that another operator ran the verifier. Raw imported logs and
reasons are not retained in the saved summary. The browser can export the complete
comparison report while the imported result is open. Identical imports by the same
participant for the same root and result digest reuse the existing record; a task
accepts at most 100 saved comparisons and returns HTTP 409 when that bound is reached.
The saved records appear in task detail and the full history export. The CLI's
`evidence compare` command compares local files without saving a server record.

## Execution and signing boundaries

The web process validates and schedules input; it does not execute the patch.
The trusted supervisor has database/SMTP/Docker access. The untrusted verifier
container has none of those credentials: fixed entrypoint, user 10001, read-only
root and inputs, no network, zero capabilities, no privilege escalation, one CPU,
768 MiB memory, 64 PIDs, 30 seconds, 16 MiB scratch and 128 KiB output. The process-group
and container are removed after timeout/failure. The only accepted artifact changes
`src/GasTarget.sol` in the controlled Solidity fixture.

Preflight runs the known reference optimization with a zero improvement threshold
to exercise baseline compilation, functional cases and the pinned adapter. It is
a diagnostic run with its own manifest digest and is not a task acceptance result.
Final submissions use the actual frozen threshold. Task input hash checks and
resource limits are revalidated before execution.

The supervisor never signs. The primary reviewer explicitly signs a verification
attestation from its committed wallet. The active primary or backup signs a review
decision only in its assigned interval. The contract enforces full EIP-712 domain,
task, policy, manifest, submission, evidence, recipient, amount, authority/stage,
nonce, expiry and reason binding. See [ADR 0001](adr/0001-settlement-policy.md).
EOA signatures are supported; EIP-1271 contract wallets require later work.

Final evidence is prepared before the agent commits artifact and evidence hashes
on chain. Thus the agent must allow verification and confirmation time before its
submission cutoff. The later verification deadline bounds attestation and recovery;
it does not extend the contract submission deadline.

## Confirmation and recovery

Wallet transaction plans are simulated and returned unsigned. Recording a broadcast
hash validates sender, contract, calldata and exact task context. Receipt success
alone never substitutes for the expected emitted event. Readable decisions are
rebuilt only from matching successful events in canonical blocks at the configured
confirmation depth. Failed and pending records remain audit history. Reorgs remove
invalid authority history; RPC outages preserve it with an explicit stale warning.
Actual on-chain state remains visible even when a verifier attestation contradicts
the stored execution report; further application signing is disabled in that case.

The worker reconciles tasks even when the browser lost a broadcast hash. Chain
status can recover from committed task lookup; readable off-chain reasons require
recording the relevant transaction. A user can retain and retry recording a hash.
The browser also retains a recovery record for interrupted broadcast recording.
A fresh worker heartbeat participates in readiness. Email outbox entries have
bounded attempts and recoverable claims.

## API surface

Authenticated access is restricted to the four assigned task participants. An
unrelated account sees HTTP 404 for private task/submission paths. Bearer API tokens use
the same identity authorization. Cookie mutations require the configured origin;
non-browser bearer mutations require JSON and no ambient cookie credential.
Bodies are size-limited, strict UTF-8 JSON; duplicate keys and unsupported fields
are rejected. Responses and private downloads disable caching.

| Route | Purpose |
| --- | --- |
| `GET /api/vector/bootstrap` | Identity, directory, authorized tasks and activity |
| `POST /profile/challenge`, `POST /profile` | Signed wallet association |
| `GET/POST /tasks`, `GET /tasks/:id` | Task creation and inspection |
| `GET /tasks/:id/manifest`, `/bundle`, `/download` | Canonical private input downloads |
| `GET /tasks/:id/history` | Complete private review, replay-comparison, transaction and retained-event export |
| `POST /tasks/:id/consent` | Exact-manifest reviewer consent |
| `POST /tasks/:id/plan`, `/transactions`, `/sync` | Signing plan, recovery and confirmation |
| `POST /tasks/:id/reserve`, `/release` | CLI plans bound to manifest/payout wallet |
| `POST /tasks/:id/submissions` | Single idempotent final patch upload |
| `GET /submissions/:id`, `/evidence` | Verification status and private bundle |
| `POST /submissions/:id/compare` | Compare an imported result and persist its attributed diagnostic summary |
| `POST /submissions/:id/challenges` | Criterion-linked objection plan |
| `/api/pilot/auth/*` | Invitations, email, sessions, recovery and revocable tokens |

`GET /api/health` is process liveness. `GET /api/ready` validates canonical runtime,
PostgreSQL and worker heartbeat. JSON storage is limited to one-process development
and explicitly isolated browser tests; a separate worker requires PostgreSQL.
