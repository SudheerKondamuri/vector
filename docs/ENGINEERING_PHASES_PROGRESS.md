# Engineering phases 1–4: progress record

Resume point for the autonomous completion mandate of 2026-12-10. Keep this file current; it is the checklist.

## Baseline

- Branch `main`, HEAD `81ede1d` (clean). CI run #24 on `81ede1d`: success (all jobs). Run #23 (`27f055f`) failed; fixed in `fbe2e61`.
- Node v26.8.1. Last full local verification (2026-12-09): `npm run check` 523 passed / 91 skipped, `test:coverage` gate met, `test:competitive` 215 passed with gate met, `forge test` 48 passed, Playwright 8+2 skipped in JSON and PostgreSQL modes, `competitive-local.mjs --browser-check` all stages, build passes.
- Existing capabilities found before Phase 1 (do not rebuild):
  - Adapters `lib/verification/adapters.ts`: `sponsor-review@1`, `artifact-format@1`, `json-array-length@1`, `json-schema@1`, `csv-schema@1`, `numeric-metric@1`, `document-structure@1`, `patch-applies@1`, `node-test@1` (Docker sandbox, `sandbox.ts`).
  - Manifest `schemaVersion: 2` (`service.ts commitDraft`), policy set `vector-mvp-provisional@2` (`policies.ts`).
  - Receipt version 2 (`jobs.ts`): manifest, bundle, input digests, results, bounded logs, environment (runtime, adapters, sandbox image).
  - Replay: `replayCompetitiveEvidence` (`evaluation.ts`), CLI `evidence replay-competitive`.
  - Selection `selection.ts`: first-valid already ignores later pending entries; best-measured and sponsor-choice block on any pending entry.
  - Corrections (P2-7), reviewer windows (U-2), timeout refund (U-1), participation terms (U-8) under escrow generation 2.

## Status

Legend: done = implemented and verified with the tests named; partial = implemented, verification incomplete; blocked; todo.

### Phase 1: verification, agreements, correctness

| Milestone | Status | Notes |
|---|---|---|
| 1.1 Stabilize | done | Baseline green (CI #24, local suites above). Defects found by the 2026-12-09 agent run were fixed in `bed5e2d`. |
| 1.2 Verification commitments | done | Manifest schema 3 `verification` block (`lib/competitive/commitment.ts`): evaluator id, version and digest (`lib/verification/evaluator.ts`, `evaluator-package.json`, `scripts/evaluator-digest.mjs`), sandbox image and limits, config digests, dependency policy, hidden material. Worker refuses mismatches as `environment-defect` / `evaluator-config-defect` (unresolved). Commit refuses executing criteria without a pinned sandbox. Tests: `verification-commitment.test.ts`, `competitive-commitments.test.ts`. |
| 1.3 Hidden evaluation | done | Migration 016 (`visibility`, restricted evidence table). Hidden only for evaluation material; participants never receive bytes (download 404, export omits, CLI skips). Hidden tests served from memory by `sandbox-runner.mjs`; heap snapshots disabled. Receipt v3 seals hidden criteria to counts; full record restricted to sponsor/reviewers. Real-container tests in `verification-sandbox.test.ts`. Residual exposure in `docs/HIDDEN_EVALUATION.md`. |
| 1.4 Adapter capabilities | done | New `output-match@1` (JSON/CSV/text vs committed expected output, tolerances, unordered, may be hidden). `node-test@1` gains committed `loopback` for HTTP/API tests (container still `--network=none`). Human rubric = one `sponsor-review@1` criterion per rubric item (no new adapter). Benchmark adapter not added: wall-clock results are not deterministic. |
| 1.5 Evidence and replay | done | Receipt v3 binds evaluator, environment, config digests, hidden commitments, causes, restricted digest; v2 kept byte-compatible for old agreements. Replay checks evaluator identity, withholds hidden criteria, verifies restricted record, reports `ReplayMismatch` per criterion (CLI exit 7). |
| 1.6 Failure causes | done | `FAILURE_CAUSES` and `causeOfCode` in `engine.ts`. Failed carries only participant causes (`participant-invalid`, `resource-limit`); material and adapter defects become `execution-error`. Committed time or memory limits give `resource-limit`; outer timeouts give `resource-exhaustion`. |
| 1.7 Selection-impact analysis | done (inactive) | `analyzeSelection` with rules `unresolved-blocks@1` (historical, verified equal on 972 combinations) and `outcome-impact@1`. Activation only through policy set @3 in Phase 2. Tests: `competitive-selection-impact.test.ts`. |

### Phase 2: settlement and execution security

| Milestone | Status | Notes |
|---|---|---|
| 2.1 Contract audit | done | Guarantees and off-chain-only restrictions written up in the architecture doc ("What the contract enforces"). |
| 2.2 Resolution vs authorization | done | `finalizeResolution` (objective v2 document, judgment v1), `authorizingRole`, `settlementPlan`, reconcile. |
| 2.3 Reviewer authorization and recovery | done | Lanes and recovery turns in `lifecycle.ts`/`review.ts`/`settlement.ts`; boundary tests in `competitive-generation3.test.ts`. |
| 2.4 Escrow generation 3 | done | `contracts/src/VectorCompetitionEscrow.sol` (v2 moved to `contracts/legacy/`), migration 017, `escrow-code.json` with 3 generations. |
| 2.5 Chain reliability | done | Foundry invariant (conservation, one terminal outcome), domain version separation, lane binding check, legacy v1/v2 compatibility tests. |
| 2.6 Sandbox hardening | done | Found and fixed a forgeable test summary (authenticated reporter, frozen test/assert exports, evaluator 1.1.0); adversarial container tests. See docs/HIDDEN_EVALUATION.md. |
| 2.7 gVisor evaluation | blocked | `runsc` not installed; needs root and a Docker daemon change on the owner's host. No results fabricated. |

### Phase 3: agent integration and product

| Milestone | Status | Notes |
|---|---|---|
| 3.1 Server-authoritative actions | done | Participant `actions` (reserve/submit/release with reason codes and deadlines) on `GET /discovery/:id`, alongside existing sponsor actions, review actions and settlement fallback availability. |
| 3.2 REST and CLI | partial | CLI package now ships the sandbox runner/reporter (packaged `submission check` was missing the runner) and `vector-mcp`. Existing structured errors with `code`/`retryAfter` reused. |
| 3.3 MCP adapter | done | `cli/mcp.ts`, unit tests (`tests/unit/mcp-adapter.test.ts`) and an end-to-end stdio stage in the local stack check. |
| 3.4 Product experience | partial | Functional states only: recovery stages, unresolved-verification refund, objective-lane freeze/sign wording, generation-neutral timeout labels. Visual redesign is out of scope (the owner is designing the UI separately). |

### Phase 4: validation and completion

| Milestone | Status | Notes |
|---|---|---|
| 4.1 Regression | done | Results below (2026-12-10, Node v26.8.1). |
| 4.2 End-to-end agents | done | Deterministic clients in the local stack check (16 stages), plus a real-agent run on 2026-12-23 (two Claude Sonnet subagents, installed CLI package, hidden-material task, on-chain payout): docs/MVP_DEMONSTRATION.md, run 2. |
| 4.3 Base Sepolia readiness | partial | Generation 3 deploy + `--check` verified on a local Anvil simulating chain 84532 with a 6-decimal test token (VERSION, token, runtime code). Not deployed: needs owner RPC, testnet-only key and go-ahead. |
| 4.4 Security review | done | Self-review plus automated commit reviews; fixed: objective-lane freeze authority, forgeable node-test@1 summary, reporter key theft, foreign tests, setup-marker forgery, prototype pollution of the signed body. Residual risks in docs/HIDDEN_EVALUATION.md. |
| 4.5 Documentation | done | Architecture (generation 3, trust limits), runbook, decision memo (@3), policies progress, API (actions), agent quickstart (MCP), hidden evaluation (result integrity, sandbox controls, gVisor). |

## Phase 4 results (2026-12-10, Node v26.8.1)

| Command | Result |
|---|---|
| `npm run check` (with the PostgreSQL test databases) | 668 passed, 0 skipped |
| `npm run test:competitive` | 264 passed, coverage gate met (all files 91.05% statements) |
| `forge test --root contracts` | 62 passed (8 suites, incl. generation 3 invariant); cache file restored |
| `npx playwright test` (JSON storage) | 8 passed, 2 skipped (the PostgreSQL-only spec) |
| `npx playwright test` (PostgreSQL, documented procedure) | 8 passed, 2 skipped (the JSON-only spec) |
| `node scripts/competitive-local.mjs --browser-check` | all 16 stages verified, including MCP and the browser journey at 390/768/1440 px |
| `npm run build`, `escrow-code --check`, `evaluator-digest --check`, `npm run cli:pack` | pass |
| Generation 3 deploy + `--check` on local 84532 simulation | pass |

Screenshots: `docs/screenshots/engineering-phases/` (taken before the timeout-label wording fix, so `review.png` still says "Reviewer-timeout fallback refund").

## Release stabilization (2026-12-23, Node v26.8.1)

Baseline `ea67989`; CI run #32 on it failed at "Build production bundle" (next/font/google needs network at build).

- **Build:** fonts bundled in `app/fonts` (SIL OFL, from the Fontsource packages) via `next/font/local`; a build with no
  network at all (`unshare -rn npm run build`) passes.
- **Decisions:** U-4, U-5, U-7, P2-1 and permanent wallet linking recorded as provisional MVP decisions (owner decision
  memo). No agreement semantics or settlement rules changed.
- **Agent experience:** `submission status --summary`; `evidence export --output DIR`; missing-option errors name the
  usage line; `submission check` reports `complete` and accepts `--require-complete` (exit 8); quickstart updated.
- **Release:** concurrent migrations serialized by an advisory lock (tested: two simultaneous runs on a fresh database
  both exit 0, one applies all 18); hosted-chain state included in the backup runbook; CLAUDE.md synchronized.

| Check | Result |
|---|---|
| `npm run check` with both PostgreSQL suites | 697 passed, 0 skipped |
| `npm run test:coverage` (legacy gate) | passed |
| `npm run test:competitive` | 281 passed, gate met (90.79 / 87 / 91.98 / 95.99) |
| `escrow-code.mjs --check`, `evaluator-digest.mjs --check`, `npm run build`, `npm run cli:pack` | passed |
| `forge test` | 62 passed |
| Playwright, JSON storage | 8 passed, 2 skipped (PostgreSQL-only spec) |
| Playwright, PostgreSQL (migrated and seeded `vector_m2_browser_test`) | 8 passed, 2 skipped (JSON-only spec) |
| `competitive-local.mjs --browser-check` (CLI, MCP, sandbox, policies, Chromium) | all stages passed |
| `compose-verify.mjs` (images, hosted chain, worker, sandbox via host Docker, payout, gateway, restart) | all 13 checks passed |

## Decisions

(Recorded as made; each names the files it affects.)

- D1 (1.2): one evaluator package digest covers all adapters, the engine, the sandbox harness and runner (`EVALUATOR_FILES`). Per-adapter digests were rejected as extra machinery without a separate trust boundary.
- D2 (1.3): hidden criteria are sealed in the receipt itself rather than redacted per viewer, so the receipt a participant holds is the exact hashed receipt and stays replayable.
- D3 (1.4): `loopback` added as an optional `node-test@1` field. No existing agreement can carry it, because unknown fields were rejected, so their behaviour is unchanged.
- D4 (1.6): adapter `TypeError`/`ReferenceError` are adapter defects, but `RangeError` stays a participant failure, because deeply nested artifacts can trigger it. Otherwise a participant could make itself unresolved and block a first-valid outcome.
- D6 (2.4): the lane is bound on chain at funding rather than inferred, so the contract itself enforces which authority schedule applies; an escrow funded with the wrong lane is not recognized by the app.
- D7 (2.3): judgment-lane recovery alternates primary 36 h then backup 36 h, so there is never more than one discretionary authority, and a late first-turn signature is executable again in its signer's recovery turn.
- D8 (2.2): the objective resolution document omits reviewer and reason, so either reviewer freezes the identical digest.
- D5 (1.7): sponsor-choice under `outcome-impact@1` lets the sponsor pick among conclusively eligible entries while others are unresolved; a pending entry can never be selected.

## External blockers

- Base Sepolia deployment: owner RPC URL, testnet-only deployer key and explicit go-ahead.

## Known flaky test

- `tests/unit/vector-api.test.ts` "closes exactly at the submission deadline…" (retired legacy `/api/vector`): failed once in a full `npm run check` with the database suites enabled ("Sign in to continue"), then passed in three reruns. It mocks `Date.now` to the task deadline, so whether the test session has already expired at that instant depends on timing. Not caused by this work; legacy write paths are retired.

## UltraReview of the 20 phase commits (2026-12-11, PR #3 against `81ede1d`)

Fixed (commits c6c7c5e, c23bb75, 042cefe, 2c03f9e):
- A pending sponsor-choice nominee no longer counts as superseded under outcome-impact@1; it blocks selection. A nominee declared unrecoverable is still superseded (a reviewer selects among eligible entries; the unresolved refund applies only when none exists), following a follow-up automated security review.
- Reviewer appointments and participation history carry `recoveryHours` and the observed chain clock, so generation 3 tasks show the recovery period instead of a timeout refund; the workspace treats `recovery-review` as an active review phase; recovery stages count as after sponsor review.
- output-match@1 (evaluator 1.2.0): one work budget charged for comparisons actually made; budget overruns are evaluator-material errors (unresolved); commitment checks the expected file in the deliverable's format and refuses material over the worst-case budget; CSV ignoreOrder keeps cell order within rows.
- The worker hashes the evaluator files for every attempt.

Resolved afterwards (2026-12-11, evaluator 1.3.0, manifest schema 4):
- Finding 1: schema 4 commits hidden material by `HMAC-SHA256(salt, bytes)` (`hmac-sha256-salted@1`), no plain digest or size; salts in migration 018, immutable, given only to sponsor and reviewers for replay. Tests: `competitive-commitments.test.ts` (schema 4 block).
- Finding 5: `lib/verification/evaluator-lineage.ts` records every earlier release; agreements committed to one run only criteria whose code is unchanged, the rest are quarantined (unresolved at once, adapter-defect), never re-judged and never restored. Procedure and table: `docs/EVALUATOR_COMPATIBILITY.md`. Tests: `evaluator-integrity.test.ts`, `competitive-commitments.test.ts`.
- Finding 10: each attempt runs the evaluator child and sandbox entry files from a read-only snapshot of the measured bytes; the worker refuses when its loaded modules change on disk. Tests: `evaluator-integrity.test.ts`.
- Greedy tolerance pairing in output-match@1 replaced by maximum bipartite matching (owner-reported case `[2,0]` vs `[1,2]` ±1). Tests: `verification-commitment.test.ts` (exhaustive cross-check).

Results after the fixes (Node v26.8.1): `npm run check` with database suites 672 passed; `npm run test:competitive` 268 passed, coverage gate met; legacy coverage gate passes; build passes; `competitive-local.mjs --check` all stages verified; evaluator and escrow registries current. One sandbox timing test failed once with a 218 s wall-clock reading for a 6 s run (machine paused) and passed on rerun.
