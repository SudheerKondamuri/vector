# Provisional MVP policies: implementation progress

Owner instruction (2026-12-05): implement the four decisions approved as **provisional MVP policies** (U-2, U-1, P2-7, U-8), complete Base Sepolia readiness without deploying, validate everything, demonstrate the full lifecycle and commit on a local branch. Do not push. No mainnet or real funds.

Branch: `mvp/phase2-policies`. The verified Phase 2 baseline is committed there in 8 commits (`0c124de`..`112728b`). The owner's `contracts/cache/solidity-files-cache.json` modification is never committed. Run forge only through `.vector/forge.sh` (git-ignored), which restores it from `.vector/solidity-cache.owner.json` afterwards. Test database settings: `source .vector/p2env.sh` (container `vector-p2-pg`, tmpfs, port 55432; recreate it if missing).

## Design

All policy definitions live in one module, `lib/competitive/policies.ts`. A committed manifest carries a `policies` object with the policy IDs, their parameters and the disclosure text participants accept when they reserve. Code reads policies from the manifest, never from deployment settings. A manifest without `policies` (committed before this change) keeps its original semantics: no participation limits, challenges to automated evidence can only be dismissed, and the fallback of its own settlement profile.

| Policy | ID | Mechanism |
|---|---|---|
| U-2 settlement authority | `reviewer-signature@1` | Outcome determination: the reviewer freezes the resolution. Authorization: the active reviewer's EIP-712 signature, verified and recorded (`vector_competitive_settlement_authorizations`). Execution: any party broadcasts the recorded transaction. No platform key. |
| U-1 terminal fallback | `sponsor-refund-after-reviewer-timeout@1` | Contract `refundAfterReviewerTimeout(id)` from `challengeEnd + 2 days` (when backup authority ends; settlement stops at the same instant, so there is no overlap and no gap). Anyone may call it; funds go only to the sponsor. Disclosed in the manifest with its fairness limitations. |
| P2-7 verification correction | `reviewer-evidence-correction@1` | The active reviewer may invalidate a submission's current automated receipt with a basis and reason, which re-queues verification of the same bytes; or declare it unrecoverable, which leaves it explicitly unresolved. Reviewers never set a verdict. Original receipts are kept; corrections are immutable rows. At most 2 corrections per submission. Upholding a rejection challenge on an automated criterion means invalidation and re-execution. Computed selections still cannot be overridden. |
| U-8 participation | `per-task-reservation-limits@1`, then `per-task-reservation-terms@2` | Optional draft field `participation { maxReservationsPerAccount, cooldownMinutes }`, committed into the manifest (always explicit, null means unlimited). Enforced per account across credentials. The deployment-wide environment limits are removed. `@2` (set `vector-mvp-provisional@2`, 2026-12-09) adds `reservationMinutes`, sealed as `reservationSeconds`; `@1` agreements keep 30 minutes. |

**Policy set @4 (2026-12-24, local test chains only).** U-2 becomes `standing-outcome@1` and U-1 becomes `sponsor-refund-after-timeout@1` on escrow generation 4: a final outcome is announced on chain by an attestor and paid after 48 hours when nobody responds. See [the settlement design](VECTOR_SETTLEMENT_DESIGN.md) and [what the owner has to decide](OWNER_DECISION_MEMO.md).

**Policy set @3 (2026-12-10).** U-2 becomes `reviewer-authorization-lanes@1` and U-1 becomes `sponsor-refund-after-authorization-timeout@1` on escrow generation 3, with selection rule `outcome-impact@1` and the unresolved-verification refund. Profiles `local-competitive` v3 and `base-sepolia-competitive` v3 are the deployable ones; v2 and v1 stay settleable for their agreements (`LEGACY_SETTLEMENT_PROFILES`). Details: [architecture](VECTOR_COMPETITIVE_ARCHITECTURE.md), "Settlement", and [OWNER_DECISION_MEMO.md](OWNER_DECISION_MEMO.md), "Policy set @3".

Settlement profiles become a code registry keyed by `id`+`version` (`local-competitive` v2 for 31337, `base-sepolia-competitive` v2 for 84532). The environment supplies the deployment (chain, contract, token); the disclosed rule texts come from code. Profile v1 manifests were at first not settleable by this build. Since 2026-12-09 they are: `local-competitive-v1` is registered as escrow generation 1, reviewers settle it as before, and its fallback is `legacy-unresolved-recovery@1` (`recoverUnresolved`, 30 days after the backup window). See `docs/COMPLETION_PROGRESS.md`.

## Checklist

- [x] 1. `policies.ts`, profile registry, manifest `policies`, U-8 draft field and enforcement
- [x] 2. Contract: U-1 fallback function, chain allowlist (31337, 84532), version constant; forge tests
- [x] 3. Migration 014: settlement authorizations, verification corrections
- [x] 4. U-2: record authorization, executable transaction for any party, expiry by stage
- [x] 5. U-1: fallback plan endpoint, settlement status, lifecycle labels
- [x] 6. P2-7: corrections endpoint, ruling integration, candidates/verification state, evidence bundle, retry interaction
- [x] 7. Base Sepolia: RPC rules, confirmation depth, deploy script, preflight check, simulated 84532 run
- [x] 8. CLI: correction, fallback and authorization commands
- [x] 9. UI: draft participation fields, policy disclosure, corrections, authorization execution, fallback, chain-aware wallet checks
- [x] 10. Tests: unit, PostgreSQL, forge, e2e scenarios for every policy including failure paths
- [x] 11. Docs: spec, decision memo, architecture, API, CLI, owner guide, completion report
- [x] 12. Demonstration with external AI agents; screenshots
- [x] 13. Logical commits

## Log

- 2026-12-05: Baseline committed. Design recorded above.
- 2026-12-05: Steps 1–6 done. `npm run test:competitive`: 196 passed, coverage gate met. Notes: `policiesOf` fails closed on unknown policy sets (via `participationLimits`/`correctionsEnabled`). After both reviewer windows a frozen-but-unexecuted resolution shows `resolution-overdue` (only the timeout refund remains). The correction test uses a simulated defective engine (test fixture). Next: 7 Base Sepolia deploy script, 8 CLI, 9 UI.
- 2026-12-05: Steps 7–9 done. Base Sepolia: `scripts/competitive-deploy.mjs` + `docs/BASE_SEPOLIA_DEPLOYMENT.md` (verified on simulated anvil chain 84532; not deployed). Confirmation override can only raise the profile depth. CLI: `settlement fallback`, `review correct`. UI: policy terms before reserving, draft participation fields, corrections, authorization execution, timeout refund, chain-aware wallet checks. Seed: two operator credentials, `--timeout ID`, winner executes on `--settle`. New e2e file `tests/support/competitive-policies.mjs` (U-8, P2-7, U-2, U-1). `--browser-check` with sandbox: every stage passes. Forge 48 passed. `.vector/forge.sh [test|build]`.
- Known gaps: app chain check verifies `token()` but not `VERSION()`/code; `configurationReport` partly reads process.env (rateLimits, jobSettings); loopback http accepted for 84532 (simulation).
- 2026-12-05: Steps 10–13 done. Docs updated (spec, memo, architecture, API, quickstart, owner guide, CLAUDE.md, Base Sepolia runbook). Demonstration with two Claude subagents as independent operators recorded in `docs/MVP_DEMONSTRATION.md` (screenshots in `docs/screenshots/policies/`). Fixed from agent feedback: participants no longer see the current leader before the challenge window. The stale, previously skipped `competitive-agreement.spec.ts` was updated and passes in M2 browser mode (`VECTOR_M2_BROWSER_DATABASE_URL`, fresh `vector_m2_browser_test` database each run). Final results: `npm run check` 524 passed / 86 skipped (PostgreSQL suites, run below); `npm run test:competitive` 197 passed, coverage gate met; forge 48 passed; Playwright default 18 passed + 2 skipped (M2-only spec), M2 mode spec 2 passed; `--browser-check` with sandbox: all 15 stages verified; `npm run build` passes.
