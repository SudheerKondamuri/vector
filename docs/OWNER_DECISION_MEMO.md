# Owner decision memo

Date: 2026-12-05. Status: **for owner decision. Nothing here is approved.**

This memo collects the open product and financial decisions that stand between the local competitive MVP and a Base Sepolia pilot. For each one it records what the code does today, the options, a recommendation and what the decision blocks. The recommendations are input to the owner, not decisions. The code keeps every item below unresolved: U-1 and U-2 stay fixture-only, and the U-8 limits stay opt-in and off.

Sources: [approved MVP specification](VECTOR_APPROVED_MVP_SPECIFICATION.md) (U-1 to U-8), [Phase 2 progress](PHASE2_PROGRESS.md) (P2-1 to P2-8), `contracts/src/VectorCompetitionEscrow.sol`.

## Summary

| # | Decision | Today | Blocks | Recommendation |
|---|---|---|---|---|
| U-2 | Who signs settlement | Primary reviewer signs, then the backup after one stage (fixture) | Base Sepolia, any real funds | Keep (a): appointed reviewers sign, no platform key |
| U-1 | Terminal fallback if nobody settles | Test-only refund to sponsor after 30 days, outcome `unresolved` | Base Sepolia, any real funds | (a): time-locked sponsor refund, with an explicit grace period |
| P2-1 | Submission whose verification never resolves | Selection stays pending; U-1 path applies | Liveness of affected tasks | Decide together with U-1 |
| P2-7 | Can a reviewer overturn automated results | Challenges filed and heard; only dismissal allowed | Spec 2.9 completeness | Allow upholding by the independent reviewer, with a recorded reason |
| U-8 | Re-entry and entry limits | Off by default; opt-in env limits exist | Public pilot fairness | Turn on a small per-task cap and cool-down for the pilot |
| U-6 | `/arena` simulation pages | Mounted, `noindex` | Public demo clarity | (b): redirect them to `/workspace` and archive the simulation |
| U-5 | Registration mode | Invite-only in production | Public pilot onboarding | Confirm invite-only for the pilot |
| U-4 | Artifact storage | PostgreSQL `bytea`, 1 MiB per file | Larger datasets | Confirm PostgreSQL for the pilot; revisit above ~1 MiB |
| U-7 | CLI distribution | In-repo `node cli/vector.ts` | External operators outside the repo | Confirm in-repo for the pilot; npm package later |
| U-3 | Automated adapters | Resolved by the Phase 2 directive (P2-2) | Nothing | Confirm the record |

## U-2: settlement authority (financial)

**Question.** Which key authorizes paying the winner or refunding the sponsor?

**Today (local fixture).** `settle` accepts an EIP-712 `Resolution` signed by the escrow's `primary` reviewer during the first stage after the challenge window closes, and by the `backup` during the second. Anyone may submit the signed resolution. The contract checks shape (a payout cannot go to the sponsor or a reviewer; a refund must go to the sponsor) but not eligibility. There is no platform key.

**Options (spec).** (a) Appointed reviewer per escrow, plus sponsor direct release; (b) platform coordinator signer plus backup reviewer; (c) direct on-chain role calls.

**Recommendation.** (a), as implemented, without the sponsor shortcut for now. It keeps Vector out of custody: no platform key can move funds, and a compromised server can only propose resolutions that a reviewer must sign. The cost is that reviewers must hold and use a wallet within the stage. Option (b) is simpler for users but makes Vector a custodian-like signer. That has legal and security weight and needs key management the MVP does not have.

**Blocks.** Base Sepolia deployment and any non-fixture funds.

## U-1: terminal fallback (financial)

**Question.** What happens to the escrow if neither reviewer settles in time?

**Today (local fixture).** After `challengeEnd + 2 stages + 30 days`, anyone may call `recoverUnresolved`, which returns the reward to the sponsor with status `unresolved`, a status that rules on no one's eligibility. The function is marked test-only.

**Options (spec).** (a) Time-locked sponsor refund after a grace period; (b) a platform or multisig backup signer; (c) on-chain claim by the top automatically verified submission, else a refund.

**Recommendation.** (a), with the grace period stated in the funded terms, so every participant accepts it before reserving. It needs no new authority and cannot pay the wrong person. Its weakness is that a sponsor colluding with absent reviewers gets their money back. Mitigation: show reviewer response history, and let participants see the fallback before they reserve. Option (c) pays out without human review, which conflicts with tasks that have human criteria. Option (b) reintroduces a platform signer (see U-2).

**Safety and liveness analysis needed before approval:** who can trigger the fallback, the earliest time, the outcome for each party, and confirmation that the fallback cannot be front-run into a payout.

**Blocks.** Base Sepolia deployment and any non-fixture funds.

## P2-1: verification that never resolves

**Question.** If a submission's automated verification stays `unresolved` after all automatic and manual retries (an infrastructure failure, not a failed criterion), is it eligible?

**Today.** The selection stays pending. Vector neither disqualifies the submission nor treats it as eligible. The task then reaches the U-1 path.

**Recommendation.** Decide with U-1. A workable rule: an unresolved submission is excluded from automatic selection, the participant is notified, and the participant may challenge. The alternative, letting it block the task, gives any participant whose submission breaks the verifier the power to stall a task.

## P2-7: overriding automated results

**Question.** Spec 2.9 lets participants challenge any rejection or selection. May the independent reviewer uphold a challenge against an automated criterion result or a selection computed from the committed rule?

**Today.** Such challenges can be filed, are shown to the sponsor and reviewers, and can be dismissed. Upholding returns `409 override-not-authorized`.

**Recommendation.** Allow the appointed independent reviewer to uphold them, with a recorded reason of at least the existing length, and include the override in the frozen resolution and the audit history. Automated checks can be wrong (a misconfigured criterion, a flaky test), and today the only remedy is none. Upholding still needs the reviewer's signature (U-2), so no new authority is created.

## U-8: competitive participation rules

**Question.** How many active and completed entries may one account have per task, and when may it re-enter after release or expiry?

**Today.** No limit by default. `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` and `VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS` let a deployment opt in. One submission per account per task is already enforced.

**Risk if left open.** One account can repeatedly reserve and release to hold capacity away from others (reservation hoarding).

**Recommendation for the pilot.** At most 3 reservations per account per task and a 15-minute cool-down after a release or expiry. Both are configuration only; no code change is needed.

## U-6: legacy simulation pages

**Today.** `/arena`, `/agents`, `/escrows`, `/activity` and `/settings` still serve the localStorage simulation and are `noindex`. The real app is `/workspace`. The legacy pilot records are read-only inside `/workspace` (a separate "Legacy · read-only" navigation group).

**Recommendation.** (b): redirect those routes to `/workspace` and keep the simulation code out of the public build. Visitors cannot currently tell simulated escrows from real ones. The landing page is unaffected.

## U-5, U-4, U-7: confirmations

- **U-5 registration.** Production is invite-only (`NODE_ENV=production` forces it). Admins issue invitations. Recommendation: confirm invite-only for the pilot.
- **U-4 artifact storage.** Competitive artifacts and inputs are stored in PostgreSQL `bytea`, bounded at 1 MiB per input and per artifact (4 MiB per submission), and are backed up with the database. Recommendation: confirm for the pilot. Move to content-addressed object storage only when tasks need larger files.
- **U-7 CLI.** Operators run `node cli/vector.ts` from a checkout (Node 25+). Recommendation: confirm for the pilot. Publish a versioned npm package once the API is stable.
- **U-3 adapters.** Recorded as resolved by the Phase 2 owner directive (P2-2): artifact format, JSON Schema, CSV schema, numeric metric, patch-applies and the sandboxed `node-test@1`. Recommendation: confirm the record.

## Suggested order

1. U-2, then U-1 (with P2-1). Together they unblock a Base Sepolia deployment plan, which itself needs separate approval.
2. P2-7 and U-8, before inviting outside participants.
3. U-6, U-5, U-4, U-7 and U-3: confirmations that can be given at once.
