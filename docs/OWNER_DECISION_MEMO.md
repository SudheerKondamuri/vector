# Owner decision memo

Date: 2026-12-05, updated 2026-12-25. Status: **U-1, U-2, P2-7 and U-8 were approved on 2026-12-05 as provisional MVP policies and are implemented. U-4, U-5, U-7, P2-1 and wallet replacement were confirmed on 2026-12-23 as provisional MVP decisions (below). Policy set @4 and the two account changes below need your decision before any public deployment.**

This memo collects the open product and financial decisions that stand between the local competitive MVP and a Base Sepolia pilot. For each one it records what the code does today, the options, a recommendation and what the decision blocks. The recommendations are input to the owner, not decisions. The code keeps every item below unresolved: U-1 and U-2 stay fixture-only, and the U-8 limits stay opt-in and off. *(Superseded 2026-12-05 for U-1, U-2, P2-7 and U-8: see each section's "Decision" and "Implemented" notes. The original analysis is kept below as the record.)*

A provisional MVP policy is a deliberately simple mechanism approved so that Vector can be evaluated as a working system. It is not a final long-term decision. Each policy has a versioned ID in `lib/competitive/policies.ts` and is sealed into every newly committed manifest as the set `vector-mvp-provisional@1`. A later version cannot change an existing agreement. The [specification](VECTOR_APPROVED_MVP_SPECIFICATION.md) (Sections 5.1 and 6) separates these policies from the permanent requirements. Implementation notes: [MVP_POLICIES_PROGRESS.md](MVP_POLICIES_PROGRESS.md).

Sources: [approved MVP specification](VECTOR_APPROVED_MVP_SPECIFICATION.md) (U-1 to U-8), [Phase 2 progress](PHASE2_PROGRESS.md) (P2-1 to P2-8), `contracts/src/VectorCompetitionEscrow.sol`, `lib/competitive/policies.ts`.

## What waits for you

| Decision | Why it needs you | Until then |
|---|---|---|
| Policy set @4 with the attestor, tasks without reviewers, and the times in the contract ([below](#policy-set-4-2026-12-24-built-and-tested-locally-your-decision-is-needed-before-any-public-deployment)) | It is a new signing authority and changes who is paid when people stay silent | Used on local test chains only |
| Accounts that can replace their wallet, and open sign-up ([below](#accounts-2026-12-24-built-and-tested-locally-two-decisions-of-2026-12-23-reopened)) | You had decided otherwise on 2026-12-23 | Wallet replacement is on in this branch. Production stays with invitations |
| Deployment on Base Sepolia | It needs your RPC address, a key with test money, and your go-ahead ([steps](BASE_SEPOLIA_DEPLOYMENT.md)) | Everything runs on a local chain |
| Deleting code that nothing reaches any more ([list](VECTOR_IMPLEMENTATION_PROGRESS.md#code-that-nothing-reaches-any-more)) | Deleting is not undone by a restart | It stays in the repository and has no effect |
| A GitHub App, publishing the command line tool to npm, a domain and a server | They are registered or paid for in your name | Private repositories are uploaded with `vector repo pack` or as a folder. Each deployment offers the tool for download |

## Release stabilization decisions (2026-12-23, owner-approved, provisional)

The owner confirmed the current behaviour for the pilot. These are provisional MVP decisions, not permanent product
policy: each can be revisited, and none changes a committed agreement, the settlement rules or policy set @3.

| # | Decision | What it means in the code today |
|---|---|---|
| U-5 | **Invite-only registration** | Production is invite-only unless the operator sets `VECTOR_SIGN_UP=open` (since 2026-12-24, see below); admins issue invitations. |
| U-4 | **PostgreSQL artifact storage, existing limits** | Superseded the same day by the transformation mandate, which asked for practical sizes: files of up to 512 MiB go to an object store (a directory or an S3-compatible service). Small inputs and earlier files stay in PostgreSQL. |
| U-7 | **Installable CLI package, not published** | `npm run cli:pack` builds `dist/cli/vector-cli-<version>.tgz` (commands `vector` and `vector-mcp`), installed from the file. Nothing is published to a registry. Since 2026-12-24 every deployment also offers this file for download. |
| Wallets | **Permanent wallet linking** (reopened, see below) | Option A of [WALLET_REPLACEMENT_EVALUATION.md](WALLET_REPLACEMENT_EVALUATION.md): a linked payout wallet cannot be changed (trigger `competitive_wallet_immutable`). A user who loses a wallet uses a new account. Vector never asks for seed phrases or private keys. |
| P2-1 | **Keep `outcome-impact@1`** | An unresolved entry blocks selection only if it could change the outcome; if every such entry is declared unrecoverable, the reviewers authorize an unresolved-verification refund. Earlier policy sets keep their rules. |

## Policy set @4 (2026-12-24): built and tested locally, your decision is needed before any public deployment

The transformation mandate asked for a new settlement policy, because a valid winner could go unpaid when both reviewers stayed silent. It is described in
[VECTOR_SETTLEMENT_DESIGN.md](VECTOR_SETTLEMENT_DESIGN.md). It applies to new agreements on local test chains. Existing agreements keep their terms.

| To decide | What is built | If you say no |
|---|---|---|
| **A new signing authority (changes U-2).** The "attestor", a separate process with its own key, announces final outcomes. Its announcement pays after 48 hours unless a reviewer settles or the attestor cancels it. Whoever steals the key could take open rewards if nobody reacts in that time. | On when the deployment names an attestor | Name none. Every task then needs two reviewers, and with silent reviewers a winner of automatic checks can go unpaid, as in @3. |
| **Tasks without reviewers.** Where automatic checks decide everything, the sponsor may appoint nobody. Nobody can then overrule a check. | Offered only with an attestor | Remove the choice from the composer and from `commitDraft`. |
| **Silence accepts work** when one participant at a time works and every automatic check passed. | In the agreement, shown before anybody takes part | A new policy set without it. |
| **The times:** 48 hours wait, 5 days until the refund, 30 days after an unsent payment | Constants of the contract | A new contract version. |

## Accounts (2026-12-24): built and tested locally, two decisions of 2026-12-23 reopened

The transformation mandate asked to evaluate registration and wallets again. Both changes are on the local branch. The reasons are in [DR-17 and DR-18](VECTOR_DECISION_RECORDS.md).

| To decide | What is built | If you say no |
|---|---|---|
| **An account can replace its wallet** (you had chosen permanent wallets). It counts for later agreements only. If both wallets sign, it counts at once. With the password alone it counts after 48 hours, the owner gets an email, and it can be cancelled. The risk: somebody who has the password and hides that email for 48 hours can receive rewards of work that starts later. | On for every account | Remove the two routes and the button. Accounts then keep the wallet they have. |
| **The operator can open sign-up** (`VECTOR_SIGN_UP=open`). Your decision, invitations only, stays the default in production. | Off in production | Nothing to do. |

## Policy set @3 (2026-12-10, owner-approved settlement direction)

New agreements commit to `vector-mvp-provisional@3` on escrow generation 3. Agreements committed under @1 or @2 keep their original semantics and contracts.

- **U-2 revised as `reviewer-authorization-lanes@1`.** Objective lane (deterministic selection, no sponsor judgment): the resolution is derived mechanically and frozen, and either appointed reviewer may authorize it. Judgment lane: primary then backup, one reviewer at a time. Still no platform key.
- **U-1 revised as `sponsor-refund-after-authorization-timeout@1`.** A 72-hour recovery period follows the 48-hour authorization period; the sponsor refund opens at challenge end + 120 hours.
- **P2-1 partly addressed by `outcome-impact@1`.** An unresolved entry blocks selection only if it could change the outcome. If every entry that could is declared unrecoverable, the reviewers authorize an unresolved-verification refund (escrow status 5), recorded separately from a no-winner refund and from the timeout refund.
- **Limitation (disclosed in the agreement).** If both reviewers stay unavailable until the terminal deadline, a valid entrant is not paid. In the objective lane the contract cannot stop either reviewer from signing a different outcome outside the app; it only limits signing to the two appointed keys.

## Summary

| # | Decision | Today | Blocks | Recommendation |
|---|---|---|---|---|
| U-2 | Who signs settlement | **Decided 2026-12-05 (provisional): `reviewer-signature@1`.** Appointed reviewers sign; any party executes; no platform key | Nothing in code. Base Sepolia deployment still needs credentials and the owner's go-ahead | Done |
| U-1 | Terminal fallback if nobody settles | **Decided 2026-12-05 (provisional): `sponsor-refund-after-reviewer-timeout@1`.** Anyone can refund the sponsor from challenge end + 48 hours | As U-2 | Done |
| P2-1 | Submission whose verification never resolves | **Decided 2026-12-23 (provisional): keep `outcome-impact@1`** (policy set @3) | Nothing | Done |
| P2-7 | Can a reviewer overturn automated results | **Decided 2026-12-05 (provisional): `reviewer-evidence-correction@1`.** Reviewers invalidate evidence and re-run it, or declare it unrecoverable; they never set a result | Nothing | Done |
| U-8 | Re-entry and entry limits | **Decided 2026-12-05 (provisional): `per-task-reservation-limits@1`.** Optional per-task limits, sealed at commitment; env limits removed | Nothing | Done |
| U-6 | `/arena` simulation pages | Mounted, `noindex` | Public demo clarity | (b): redirect them to `/workspace` and archive the simulation |
| U-5 | Registration mode | **Decided 2026-12-23 (provisional): invite-only** | Nothing | Done |
| U-4 | Artifact storage | **Decided 2026-12-23 (provisional): PostgreSQL `bytea`, existing limits** | Larger datasets (revisit above ~1 MiB) | Done |
| U-7 | CLI distribution | **Decided 2026-12-23 (provisional): installable package, not published** | Nothing | Done |
| — | Wallet replacement | **Decided 2026-12-23 (provisional): permanent linking.** Reopened by the transformation mandate; replacement is built | Public deployment | Confirm the replacement as built |
| U-3 | Automated adapters | Resolved by the Phase 2 directive (P2-2) | Nothing | Confirm the record |

## U-2: settlement authority (financial)

**Question.** Which key authorizes paying the winner or refunding the sponsor?

**Today (local fixture).** `settle` accepts an EIP-712 `Resolution` signed by the escrow's `primary` reviewer during the first stage after the challenge window closes, and by the `backup` during the second. Anyone may submit the signed resolution. The contract checks shape (a payout cannot go to the sponsor or a reviewer; a refund must go to the sponsor) but not eligibility. There is no platform key.

**Options (spec).** (a) Appointed reviewer per escrow, plus sponsor direct release; (b) platform coordinator signer plus backup reviewer; (c) direct on-chain role calls.

**Recommendation.** (a), as implemented, without the sponsor shortcut for now. It keeps Vector out of custody: no platform key can move funds, and a compromised server can only propose resolutions that a reviewer must sign. The cost is that reviewers must hold and use a wallet within the stage. Option (b) is simpler for users but makes Vector a custodian-like signer. That has legal and security weight and needs key management the MVP does not have.

**Blocks.** Base Sepolia deployment and any non-fixture funds.

**Decision (2026-12-05, provisional MVP policy).** Only appointed independent reviewers may authorize settlement. Vector must not hold a platform-controlled settlement signing key. Outcome determination, settlement authorization and transaction execution stay separate. The architecture stays extensible for future decentralized authorization and Chainlink-based automation, which are not implemented now.

**Implemented as `reviewer-signature@1`.** The active reviewer freezes the resolution, then signs its EIP-712 typed data from their own wallet through `POST /settlements/:taskId/plan`. Vector verifies the signature against the reviewer wallet committed in the escrow. It records the authorization in `vector_competitive_settlement_authorizations` (migration 014, immutable, one per stage) and notifies the sponsor and entrants (`settlement-authorized`). `GET /settlements/:taskId` returns the live authorization with its executable transaction until the signer's stage ends on chain. Any party, for example the winner, broadcasts it. The reviewer never has to. The contract (`vector-competition-escrow/2`) accepts the primary's signature in the 24 hours after the challenge window and the backup's in the next 24 hours. The sponsor shortcut from option (a) was not added.

## U-1: terminal fallback (financial)

**Question.** What happens to the escrow if neither reviewer settles in time?

**Today (local fixture).** After `challengeEnd + 2 stages + 30 days`, anyone may call `recoverUnresolved`, which returns the reward to the sponsor with status `unresolved`, a status that rules on no one's eligibility. The function is marked test-only.

**Options (spec).** (a) Time-locked sponsor refund after a grace period; (b) a platform or multisig backup signer; (c) on-chain claim by the top automatically verified submission, else a refund.

**Recommendation.** (a), with the grace period stated in the funded terms, so every participant accepts it before reserving. It needs no new authority and cannot pay the wrong person. Its weakness is that a sponsor colluding with absent reviewers gets their money back. Mitigation: show reviewer response history, and let participants see the fallback before they reserve. Option (c) pays out without human review, which conflicts with tasks that have human criteria. Option (b) reintroduces a platform signer (see U-2).

**Safety and liveness analysis needed before approval:** who can trigger the fallback, the earliest time, the outcome for each party, and confirmation that the fallback cannot be front-run into a payout.

**Blocks.** Base Sepolia deployment and any non-fixture funds.

**Decision (2026-12-05, provisional MVP policy).** Allow a time-locked sponsor refund after both reviewer windows expire without settlement. Disclose the condition and its fairness limitations in the immutable agreement before participation. Prevent premature refunds, unauthorized payouts and duplicate settlement.

**Implemented as `sponsor-refund-after-reviewer-timeout@1`.** The test-only `recoverUnresolved` and its 30-day grace period are gone. `refundAfterReviewerTimeout(id)` can be called by anyone from `challengeEnd + 2 days`. That is exactly when `settle` stops being accepted, so there is no overlap and no gap. The function pays only the sponsor and sets the terminal status `TimeoutRefunded` (4). Terminal states are final, so a refund cannot follow a settlement or be repeated, and a settlement cannot follow a refund. The safety and liveness questions above are answered as follows. Anyone can trigger the refund, at the backup window's end at the earliest. The sponsor receives the reward and entrants receive nothing. It cannot be front-run into a payout, because no payout is accepted from that instant. The manifest's `policies.fallback` discloses the time and three limitations, and discovery shows them before reservation. API: `POST /settlements/:taskId/fallback` (409 `fallback-not-available` before, `already-settled` after). Settlement status `timeout-refunded`, lifecycle phase `timeout-refunded`. After both windows, the phase is `resolution-overdue` even with a frozen resolution. CLI: `vector settlement fallback TASK_ID`. The mitigation of showing reviewer response history was not implemented.

## P2-1: verification that never resolves

**Question.** If a submission's automated verification stays `unresolved` after all automatic and manual retries (an infrastructure failure, not a failed criterion), is it eligible?

**Today.** The selection stays pending. Vector neither disqualifies the submission nor treats it as eligible. The task then reaches the U-1 path.

**Status 2026-12-05.** Still open. U-1 was decided, so a task blocked by unresolved verification now ends in the reviewer-timeout refund instead of staying locked. P2-7 adds a way for the reviewer to re-run defective verification or declare it unrecoverable. An unrecoverable verification still leaves the selection pending.

**Recommendation.** Decide with U-1. A workable rule: an unresolved submission is excluded from automatic selection, the participant is notified, and the participant may challenge. The alternative, letting it block the task, gives any participant whose submission breaks the verifier the power to stall a task.

## P2-7: overriding automated results

**Question.** Spec 2.9 lets participants challenge any rejection or selection. May the independent reviewer uphold a challenge against an automated criterion result or a selection computed from the committed rule?

**Today.** Such challenges can be filed, are shown to the sponsor and reviewers, and can be dismissed. Upholding returns `409 override-not-authorized`.

**Recommendation.** Allow the appointed independent reviewer to uphold them, with a recorded reason of at least the existing length, and include the override in the frozen resolution and the audit history. Automated checks can be wrong (a misconfigured criterion, a flaky test), and today the only remedy is none. Upholding still needs the reviewer's signature (U-2), so no new authority is created.

**Decision (2026-12-05, provisional MVP policy).** Independent reviewers may invalidate demonstrably incorrect verification evidence and authorize re-execution. They cannot arbitrarily override deterministic verification results. Original evidence, correction history and verification provenance are preserved. Infrastructure failures are not treated as submission failures. Fundamentally defective or unrecoverable verification remains explicitly unresolved. This replaces the recommendation above: reviewers do not uphold an automated result directly.

**Implemented as `reviewer-evidence-correction@1`.** `POST /reviews/:taskId/corrections` takes `{ submissionId, disposition: re-execute | unrecoverable, basis, reason }`. The basis is one of `replay-mismatch`, `environment-defect`, `adapter-defect` or `infrastructure-defect`. Only the active reviewer can call it, over a human session, during their window, before the resolution is frozen and once verification has finished, at most twice per submission. Corrections are stored in `vector_competitive_corrections` (migration 014, immutable, one per receipt). Re-execute invalidates the current receipt and requeues the same bytes. The old receipt is kept and marked `invalidated`, and the criteria show `re-executing` meanwhile. Unrecoverable leaves the job unresolved, blocks retries (`verification-unrecoverable`) and keeps the criteria `unresolved`, so the selection stays pending. Upholding a rejection challenge on an automated criterion requires a `basis` and records a re-execute correction. A computed selection still cannot be upheld (`override-not-authorized`). Agreements committed before the policy keep dismiss-only. CLI: `vector review correct`.

## U-8: competitive participation rules

**Question.** How many active and completed entries may one account have per task, and when may it re-enter after release or expiry?

**Today.** No limit by default. `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` and `VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS` let a deployment opt in. One submission per account per task is already enforced.

**Risk if left open.** One account can repeatedly reserve and release to hold capacity away from others (reservation hoarding).

**Recommendation for the pilot.** At most 3 reservations per account per task and a 15-minute cool-down after a release or expiry. Both are configuration only; no code change is needed.

**Decision (2026-12-05, provisional MVP policy).** Reservation limits and cooldowns must be configurable per task. They become immutable when the agreement is committed and apply consistently across all credentials of the same account. No universal participation restriction is imposed silently.

**Implemented as `per-task-reservation-limits@1`.** The draft field `participation { maxReservationsPerAccount (1–1000), cooldownMinutes (0–1440) }` is optional, and both values default to no limit. It is sealed into the manifest's `policies.participation` at commitment. Reservations are counted per account across its sessions and API credentials. The API returns `409 reservation-limit` and `429 reservation-cooldown` with `Retry-After`. Discovery returns `policies`, so the terms are visible before reservation. The environment settings `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` and `VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS` are removed, and the configuration check reports them as unsupported. The 3-per-task and 15-minute values above are not defaults. Each sponsor chooses per task.

**Revised as `per-task-reservation-terms@2` (policy set `vector-mvp-provisional@2`, 2026-12-09).** The owner-approved additional functionality adds a per-task reservation duration. The draft field gains `reservationMinutes` (5 to 10,080; default 30), sealed as `policies.participation.reservationSeconds`. A reservation lasts that long or until the submission deadline, whichever is earlier. This is a new versioned ID, not an edit: agreements committed under `@1` keep `per-task-reservation-limits@1` and their fixed 30-minute reservations, and the server reads both sets from the committed manifest. Limits and cool-downs are unchanged.

## U-6: legacy simulation pages

**Today (updated 2026-12-09).** The simulation was removed under the completion mandate's instruction to remove simulated runtime functionality. `/arena`, `/agents`, `/escrows`, `/activity` and `/settings` now redirect into the application (Explore, Developers, Workspace, notifications and account). Legacy pilot records stay readable through the API only. U-6 is therefore resolved in practice by option (b); the owner may still confirm it.

**Recommendation.** (b): redirect those routes to `/workspace` and keep the simulation code out of the public build. Visitors cannot currently tell simulated escrows from real ones. The landing page is unaffected.

## U-5, U-4, U-7: confirmations

- **U-5 registration.** Production is invite-only (`NODE_ENV=production` forces it). Admins issue invitations. Recommendation: confirm invite-only for the pilot.
- **U-4 artifact storage.** Competitive artifacts and inputs are stored in PostgreSQL `bytea`, bounded at 1 MiB per input and per artifact (4 MiB per submission), and are backed up with the database. Recommendation: confirm for the pilot. Move to content-addressed object storage only when tasks need larger files.
- **U-7 CLI.** Operators run `node cli/vector.ts` from a checkout (Node 25+), or install the self-contained package that `npm run cli:pack` builds (`npm install -g ./dist/cli/vector-cli-<version>.tgz`, command `vector`). Nothing is published to the npm registry. Recommendation: confirm for the pilot, and publish to a registry only once the API is stable and the owner approves.
- **U-3 adapters.** Recorded as resolved by the Phase 2 owner directive (P2-2): artifact format, JSON Schema, CSV schema, numeric metric, patch-applies and the sandboxed `node-test@1`. Recommendation: confirm the record.

## Suggested order

1. ~~U-2, then U-1 (with P2-1).~~ U-1 and U-2 were decided on 2026-12-05 (provisional). P2-1 is still open. Base Sepolia deployment tooling and a runbook exist ([BASE_SEPOLIA_DEPLOYMENT.md](BASE_SEPOLIA_DEPLOYMENT.md)). Deploying needs the owner's RPC endpoint, a testnet-only deployer key and the owner's go-ahead.
2. ~~P2-7 and U-8, before inviting outside participants.~~ Decided on 2026-12-05 (provisional).
3. ~~U-6, U-5, U-4, U-7 and U-3.~~ U-5, U-4, U-7, P2-1 and wallet replacement confirmed on 2026-12-23. U-6 is resolved in practice (redirects) and U-3 by P2-2.
