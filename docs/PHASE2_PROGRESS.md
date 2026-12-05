# Phase 2 engineering refinement — progress log

Working log for the owner-authorized Phase 2 refinement (2026-12-03). Authoritative product rules stay in the [approved specification](VECTOR_APPROVED_MVP_SPECIFICATION.md). The final summary goes in `PHASE2_COMPLETION_REPORT.md`. Nothing here is committed or pushed unless the owner asks.

## Baseline carried in

- Chain I/O and concurrency hardening (uncommitted): `chainTransaction`, `observation.ts`, `admission.ts`, migration 008, concurrency harness. Verified, see [progress notes](VECTOR_MVP_PROGRESS.md).
- The pre-existing modification of `contracts/cache/solidity-files-cache.json` belongs to the owner. Do not commit it.

## Resume checklist (read first after an interruption)

- Test env: `. /tmp/claude-1000/s/976580619153/scratchpad/p2env.sh` (if missing: disposable container `vector-p2-pg` on 127.0.0.1:55432, password `p2local`, databases `vector_p2test`, `vector_m2_p2test`; sandbox image `node@sha256:81db02c4…`). Start it with `docker start vector-p2-pg`; remove it at the end.
- Node ≥25 (verified on v26.8.1). Foundry at `~/.foundry/bin`. Back up and restore `contracts/cache/solidity-files-cache.json` around `forge test` (owner modification, never commit).
- Nothing is committed. Do not commit or push without authorization. No Base Sepolia. U-1/U-2 stay open.
- Status of each batch is in the table below; the log records what ran and what did not.

## Batches

| # | Batch | Status |
|---|---|---|
| B1 | Verification job lifecycle, retries, recovery, escalation (migration 009) | done: 10 PG tests |
| B2 | Verification adapter framework (`lib/verification`), new deterministic methods, sandboxed software tests | done: 15 unit + 6 real-Docker tests |
| B3 | Review/selection/dispute correctness, superseded records, deadline sweeps, notifications | done: migration 010, 7 PG review tests, selection tests |
| B4 | Server-derived lifecycle and UI corrections | done: `lifecycle.ts`/`status.ts`, 5 unit tests, UI reworked |
| B5 | Normalized identity storage replacing the account JSON row | done: migration 011, `identity-store.ts`, `competitive/identity.ts`, `lib/platform`, 4 PG tests |
| B6 | Bounded chain reconciliation with cursors; no writes on reads | done: migration 012, `reconcile.ts`, `config.ts`, 5 PG tests + config test |
| B7 | Legacy route/API retirement | done: `lib/platform/legacy.ts`, nav regrouped, closure test |
| B8 | Security review and fixes | done: error codes, cursor recovery tool, opt-in re-entry limits (U-8 open) |
| B9 | Competitive coverage, contract tests and invariants | done: `npm run test:competitive` gate, 8 contract tests incl. fuzz conservation |
| B10 | Application design refinement | done: landing retheme, screenshot-driven fixes at 390/768/1440 |
| B11 | Agent API/CLI documentation, machine-readable errors | done: CLI commands and exit codes, API reference, quickstart, 38 CLI tests |
| B12 | Local deployment configuration for the competitive stack | done: `.env.competitive.example`, sandbox option in launcher, owner guide |
| B13 | Final validation, screenshots, completion report | done: see `PHASE2_COMPLETION_REPORT.md` |

## Decisions and blockers

- (P2-1) A submission whose verification stays unresolved after all automatic and manual retries keeps the task's selection pending. Vector does not disqualify it or make it eligible. Its terminal treatment is a product/financial policy decision tied to U-1, and the local fixture's 30-day unresolved exit is the only terminal path.

- (P2-2) U-3 (initial automated adapters) is treated as resolved by the Phase 2 owner directive, which asks for JSON Schema, CSV, metric, integrity, patch and isolated test adapters. Recorded in the completion report.
- (P2-3) `node-test@1` treats a run that does not finish within the committed limit, or a runner that exits before reporting, as the criterion failing: the sandbox worked and the committed condition was not met. Only failures of the sandbox machinery itself (no image, daemon error, no harness report, outer timeout) are infrastructure errors. This prevents a submission from blocking selection indefinitely with an infinite loop.
- (P2-4) Deadline notifications use the database clock and are advisory. Authorization always uses the confirmed chain timestamp.
- (P2-7) **Open owner decision.** Whether an independent reviewer may override automated evidence or a selection computed from the committed rule. Spec 2.9 lets participants challenge any rejection or selection, and these challenges are heard, but Vector has no approved override authority: they can be dismissed with a reason, not upheld (`code: override-not-authorized`, `upholdable: false` in the review view).
- (P2-8) U-8 (re-entry after release/expiry, per-account entry limits) stays unresolved. Vector applies no re-entry limit by default. `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` and `VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS` let a deployment opt in; both are off unless set.
- (P2-6) GET views never write. Escrow status transitions and settlement receipts are recorded by write operations, by the worker's reconciliation pass (every 15 s, at most 25 tasks, 8 chunks of `VECTOR_COMPETITIVE_SCAN_RANGE` blocks per task) and by an explicit `POST /settlements/:id/reconcile` from a party to the task. Until the terminal receipt is recorded, settlement status reads `awaiting-reconciliation`. A detected reorganization below a cursor stops that cursor (`reorg-detected`) for operator review; nothing is deleted or rescanned automatically (receipts are immutable).
- (P2-5) Lists show the lifecycle from stored state (latest recorded escrow observation, funding intent, frozen resolution) and the database clock, labelled `clock: "server"`; they make no RPC calls. Chain-checked views (review, discovery detail) use confirmed chain time. Reward display uses `VECTOR_COMPETITIVE_TOKEN_DISPLAY` (`{"symbol","decimals"}`, default `TEST`/6 for the local fixture token). It is display-only and never enters manifests.

## Log

- 2026-12-03: Phase 2 started. Read the specification, roadmap, reports and source.
- 2026-12-04: B1/B2 implemented. `lib/verification/{methods,adapters,json-schema,csv,patch,engine,profile,sandbox,sandbox-harness}`; `lib/competitive/{jobs,verification,notifications,deadlines,lifecycle}`; migration 009. Tests: `competitive-verification` (PG), `verification-adapters`, `verification-sandbox` (needs `VECTOR_SANDBOX_TEST_IMAGE=node@sha256:81db02c4…` locally). Disposable PG container `vector-p2-pg` on 127.0.0.1:55432 (db `vector_p2test`, password `p2local`), to be removed at the end.
- 2026-12-04: B3 implemented. `review.ts` rewritten: rejection/eligibility/selection challenges, deterministic results not disputable, reviewer supersession with provenance, live recalculation, baseline recorded only by writes, server-derived `actions`, `schedule`, decision timeline, notifications. `selection.ts`: first-valid decides once earlier entries are resolved. Tests: `competitive-review` (PG, RPC boundary mocked), `competitive-selection`.
- 2026-12-04: B4 implemented. `deriveLifecycle` (15 phases incl. funding-unconfirmed, funding-lapsed, resolution-overdue, paid/refunded/escrow-unresolved terminal), exact `formatAmount`/`parseAmount`, `formatInstant` (always names the time zone). `status.ts` adds lifecycle to sponsor list/detail, appointments and participation (with verification state and won/not-selected outcome); discovery adds reward display, schedule and evaluation mode. Abandon is offered only in `awaiting-funding`/`funding-lapsed`, matching the server rule. UI: shared `lifecycle-view.tsx` (phase badge, stage timeline, zoned times); sponsor screen enters rewards in token units and configures adapters from `/capabilities`; review screen rewritten to use server `actions`, verification attempts/retry, eligibility challenges, supersession and decision history. PG suites re-run: 65 passed, 2 skipped.
- 2026-12-04: B5 implemented. Migration 011 copies users, sessions, legacy API tokens, marketplace credentials and reviewer-grant history out of `vector_pilot_state` into constrained tables (`vector_accounts`, `vector_account_sessions`, `vector_api_tokens`, `vector_marketplace_credentials`, `vector_reviewer_grants`), removes them from the payload and adds a CHECK so they cannot return. The unused, empty 001 `vector_api_tokens` table is replaced only after verifying it is empty. The PostgreSQL pilot store assembles state from a REPEATABLE READ snapshot and writes back only changed identity rows inside its serializable transaction. Competitive code no longer parses pilot state: `lib/competitive/identity.ts` resolves the caller's own session/credential rows (share-locked in write transactions, so logout/revocation waits for an in-flight operation) and the reviewer directory, with the pilot's exact error semantics. Shared primitives moved to `lib/platform/` (errors, request/origin/session token, database pool, canonical JSON); legacy paths re-export them. `lib/competitive`, `lib/verification` and the competitive worker now import nothing from `lib/pilot-server` or `lib/vector`. Seed/admin/backup scripts write the tables. Test `competitive-identity` (legacy copy exactness, CHECK, diff writes via xmin, auth semantics, revocation waits). `npm run check` on Node 26.8.1 with PG and Docker suites: 486 Vitest + 4 Node tests passed.
- 2026-12-04: B6 implemented. Migration 012 adds one cursor per funded task (next block, anchor hash of the last scanned block, complete flag, last error), seeded at a bounded look-back (`VECTOR_COMPETITIVE_SCAN_LOOKBACK`, default 50,000 blocks) before the head seen when the funding intent is planned; pre-012 intents start at 0 once. Settlement events are no longer read from block 0 on every view. `settleObservations(..., persist)` gives reads a validate-only mode, and discovery, discovery detail, funding status, participation inputs, review view and settlement status are read-only. Growth: observations store only status transitions, receipts at most two per task, cursors one row per task, rate-limit windows are pruned, notifications are deduplicated. `config.ts` validates every competitive setting without echoing values; the worker exits on a bad configuration and supports `--check-config`. Tests: `competitive-reconcile` (PG + stub RPC: no writes on reads, bounded ranges from the cursor, transitions recorded, completion stops scanning, reorg stops the cursor, party-only trigger, look-back), configuration report test. The e2e workflow now reconciles explicitly after settlement.
- 2026-12-04: B7 implemented. Nothing deleted. `/api/pilot` refuses every task, escrow, submission and challenge write with 410 (accounts, sessions, credentials, reviewer grants, invitations and profiles stay available); `/api/vector` (policy prototype) refuses every write with 410. Reads of historical records still work. `VECTOR_LEGACY_WRITES=enabled` re-opens them outside production only; the six legacy unit suites set it explicitly. The `/arena`, `/agents`, `/escrows`, `/activity`, `/settings` browser-only simulation stays (the locked landing page links to `/arena`; U-6 unresolved), already shows a SIMULATION MODE banner, and is now `noindex`; the workspace no longer links to it. Workspace navigation: Overview, Sponsored tasks, Marketplace, Review, Notifications (new view with unread badge), Profile and access, Guide; pilot records, pilot activity and the operator directory moved to a "Legacy · read-only" group (hidden on mobile, linked from the Guide). Competitive views no longer wait for the legacy record list to load.
- 2026-12-04: B8 security review. Findings and dispositions:
  - **Reservation hoarding (superseded 2026-12-05).** Originally fixed with a hard cap (migration 013) and a default cool-down; withdrawn after the spec audit because it decided U-8. Now opt-in mechanisms only, off by default (P2-8).
  - **Machine-readable errors (fixed).** `PilotError` gained an optional `code`; the competitive and pilot APIs return `{ error, code, fields?, retryAfter? }`, deriving generic codes (`not-found`, `conflict`, `rate-limited`…) from the status. Legacy refusals use `legacy-retired`.
  - **Reorg recovery (added).** A cursor that stops with `reorg-detected` had no recovery path. `scripts/competitive-cursor.mjs --status | --rewind TASK_ID BLOCK` lists and restarts cursors and refuses to rewind below a recorded receipt (receipts are never deleted).
  - **Orphaned receipts (reviewed, fail-safe).** Settlement status is gated by the live chain observation; a stored terminal receipt alone never yields `paid`/`refunded`, and a mismatch shows `unrecognized-chain-record`.
  - **Reviewed, no change needed:** new endpoints (`/settlements/:id/reconcile`, `/submissions/:id/retry`, `/reviews/:id/history`, `/notifications`) authorize the caller as a party before any RPC or write and are charged to the write/read budgets; identity lookups lock only the caller's rows; session cookies are HttpOnly, SameSite=Lax, Secure over HTTPS; human writes require same-origin; legacy writes closed (B7); verifier sandbox keeps `--network=none`, dropped capabilities, read-only root, unprivileged user and resource limits.
- 2026-12-04: B9. `vitest.competitive.config.ts` / `npm run test:competitive` gates coverage of `lib/competitive`, `lib/verification` and `lib/platform` (87 tests, measured 71.8% statements / 66.5% branches / 76.2% functions / 78.4% lines; thresholds 71/66/76/78). It refuses to run without the disposable PostgreSQL URLs and sandbox image, so it cannot pass by skipping. Weakest unit coverage: `marketplace.ts`, `submissions.ts`, `wallet.ts`, `settlement.ts` (chain-dependent; exercised end to end by `competitive-local.mjs --check`, not measured). New `contracts/test/VectorCompetitionEscrowInvariants.t.sol` (8 tests): funding validation, exact-transfer enforcement against a fee token, backup authority replacing primary after the first stage, no authority between stages and recovery, justified refund only to the sponsor with no artifact, payout refused to zero/escrow/sponsor/reviewers and for empty artifacts or unknown outcomes, no cross-escrow replay or recipient substitution, high-s signature refused, and a 256-run fuzz of conservation across paid/refunded outcomes. Foundry: 42/42 pass; the owner's `solidity-files-cache.json` modification was backed up and restored.
- 2026-12-05: Session interrupted during B10 lint/typecheck/build (build log empty: build did not finish). B10 CSS retheme applied but not yet rendered. Container `vector-p2-pg` restarted. Owner asked to complete B10–B13, extend coverage to marketplace/submissions/wallet/settlement, and audit Phase 2 changes (especially new participation restrictions) against the spec.
- 2026-12-05: Spec audit of Phase 2 participation changes. Two corrections:
  1. B8 had added a hard cap of 3 reservations per operator per task (trigger, migration 013) and a 15-minute default cool-down. That decided U-8 without approval. Migration 013 (uncommitted, never deployed) was removed; the API limits are now opt-in and off by default (P2-8). The hoarding risk is recorded as input to U-8.
  2. Phase 2 had stopped participants from filing a rejection challenge on an automated criterion and a selection challenge under first-valid/best-measured. Spec 2.9 grants both rights, and the committed code accepted them. Filing is restored; upholding them is refused because no override authority is approved (P2-7). The review UI offers only "Dismiss" for such challenges and explains why. `competitive-review` tests updated (7/7 pass).
  Other Phase 2 refusals in marketplace/submissions/funding are relocations of existing checks (chain I/O refactor), not new rules. Legacy write closure follows the owner-approved closure of legacy pilot participation (spec header).

### Checkpoint 2026-12-04 (session interrupted by usage limit)

Done in this session:
- `competitive-local.mjs --browser-check` now passes M3–M6, including the CLI evidence replay (fixed: CLI await, and receipts served exactly as hashed).
- Concurrency check: the idle-transaction sampler now names the last statement. The reorg step expected a read to record `[1, 0]`. That contradicted P2-6 (reads never write), so it now records the disappearance through an explicit `/settlements/:id/reconcile` and asserts that a repeated reconcile adds no duplicate. The earlier "365 ms idle transaction" failure did not recur (1 ms and 0 ms on rerun). Not yet re-run after the reorg-step change.
- `/capabilities` now requires authentication; `/api/vector` errors carry a `code`.
- The coverage agent added PostgreSQL suites for the marketplace, submissions, wallet, settlement and HTTP modules, plus `tests/support/stub-chain.ts`. `npm run test:competitive`: 161 tests pass, global floors 95/91/84/88 plus per-file floors. Risk: the global branch floor of 84 depends on `competitive-cli.test.ts`. It flagged that `discoverTask` returns 409 rather than 404 for an inert profile (existence leak, not changed).

Next, in order (superseded: all done, see "2026-12-05 completion" below):
1. Wire `tests/support/competitive-phase2.mjs` (written, NOT yet run) into `scripts/competitive-local.mjs` after `verifyConcurrency`: pass `tokenAddress`. Check the CLI replay output fields it assumes (`reproduced`; `notReplayed` exists), then run `--check` with and without `VECTOR_SANDBOX_IMAGE`.
2. Run `--browser-check` for data-filled screenshots; design3 serve-mode screenshots via scratchpad `shoot.mjs`; iterate on the CSS.
3. B12: update the owner testing guide (migrations 001–012, `.env.competitive.example`, sandbox, `test:competitive`, cursor tool, new CLI commands, opt-in limits, legacy 410, P2-7).
4. B13: `npm run check`, build, forge (back up and restore `contracts/cache/solidity-files-cache.json`), write `docs/PHASE2_COMPLETION_REPORT.md`, update the architecture doc, MVP progress and CLAUDE.md.
5. Cleanup: remove the `vector-p2-pg` container and `contracts/cache/test-failures`. Nothing committed.

### 2026-12-05 completion

- Phase 2 end-to-end scenarios A–C (`tests/support/competitive-phase2.mjs`) are wired into `competitive-local.mjs` and pass: CSV first-valid with a dismissed automated-result challenge, Markdown sponsor-choice with a dismissed selection challenge, `node-test@1` in the sandbox with a sandboxed replay. Scenario C runs only with `VECTOR_SANDBOX_IMAGE` and prints `skipped` otherwise.
- Regression fixed: the committed-task view crashed in the browser because `formatInstant` combined `dateStyle`/`timeStyle` with `timeZoneName`. Explicit fields and a regression test were added. The browser check now saves failure screenshots and prints page errors.
- Design: phase badge moved above the title, doubled panel spacing removed, skip link clipped rather than translated.
- Coverage agent: marketplace, submissions, wallet, settlement and HTTP PostgreSQL suites plus `tests/support/stub-chain.ts`. No library changes.
- Final verification on Node v26.8.1:
  - `npm run check`: 494 passed, 81 skipped.
  - `npm run test:competitive`: 162 passed; coverage 89.1 / 84.27 / 92.1 / 95.43.
  - `npm run build`: pass.
  - `forge test`: 42 passed; the cache was restored.
  - `--browser-check` with the sandbox: M3–M7, concurrency and Phase 2 A–C all pass.
- Cleanup: `contracts/cache/test-failures` removed. The disposable container `vector-p2-pg` is removed at the end of the session.

### 2026-12-05 sign-in throttle fix (post-Phase 2, owner-requested)

- **Problem:** the sign-in limiter had a site-wide bucket of 60 failed logins per 15 minutes (30 for registration). Any single source could lock every user out with about 4 requests per minute.
- **Fix:**
  - Buckets now depend on whether a trusted client address is available (`clientAddress` in `lib/platform/request.ts`, which reads `X-Forwarded-For` only when `VECTOR_TRUSTED_PROXY_HOPS` is set).
  - With an address: per source and account 8, per account 40, per source 60, each per 15 minutes. Without one: per account 8.
  - A flood backstop of 300 logins or 120 registrations per minute site-wide bounds scrypt work and stored counters.
  - `docker-compose.yml` sets 1 hop for the Caddy service.
- **Why 1 hop is safe:** verified with a real Caddy 2.11.9 container. A forged client `X-Forwarded-For` (single value or list) is replaced by the connecting address. Only Caddy publishes ports in the compose file.
- **Validation:** `getProductionConfig` rejects an invalid hop count. `clientAddress` treats an invalid value as "trust nothing".
- **Tests:** `tests/unit/auth-throttle.test.ts` (11 tests). The lockout regression test fails against the old global limit (429 on the 61st attempt) and passes now.
- **Verification:** `npm run check` 505 passed, 81 skipped. The local end-to-end stack was not rerun for this change; its browser login has no forwarding header and uses the per-account path.
- **Docs:** `docs/OPERATIONS.md`, `.env.example`, `.env.production.example`.

### 2026-12-05 MVP hardening after Phase 2 (autonomous session)

- **Genuine AI participation.** A Claude subagent acted as an external operator, using only the CLI and the public docs against a seeded local stack (`scripts/competitive-seed.mjs`, new). It completed a data task (`summary.json`; 4/4 criteria passed; offline replay complete) and a code task (slugify patch; `node-test@1` passed 4/4 in the Docker sandbox; `--sandbox` replay complete). Both were settled as paid on local chain 31337. It reported eight friction points, all addressed below.
- **Agent DX:**
  - `submission check --request UPLOAD.json --materials DIR [--sandbox]` runs the committed criteria offline before upload and exits 1 on a failing criterion.
  - `submission status` now starts with a `verdict` block (the current receipt's per-criterion results and counts).
  - `evidence replay-competitive --require-complete` exits 8 (`replay_incomplete`) when executing criteria were skipped.
  - New `participation list` and `review status TASK_ID` commands, and a competitive `challenge open` covering rejection, eligibility and selection challenges.
  - `package.json` declares `"type": "module"`, which removes the Node `MODULE_TYPELESS_PACKAGE_JSON` warning that broke "stderr is JSON".
  - Receipts name the sandbox in `environment.boundary` when submitted code ran in it.
  - The quickstart documents the patch header format, the `task download` layout, the trusted-root requirement for `EVIDENCE_SHA256` and the replay exit semantics.
- **Code-review fixes:**
  - Migration 013 widens the dispute uniqueness key to include the target, so one participant can file a selection challenge and eligibility challenges.
  - Audit history hides the sponsor's nomination from participants, as `reviewView` does.
  - Verification rejects duplicate file names in a bundle.
  - `artifact-format@1` keeps its original CSV check (no row cap; empty file accepted) so recorded verdicts replay; a differential test pins it to the strict parser otherwise.
  - Notification IDs beyond the PostgreSQL bigint range are rejected (server and CLI).
  - `evidence export` refuses a current receipt that records an execution error.
  - The throttle comment and the operations doc now state that a single targeted account can still be locked for a window.
- **Legacy browser suite.** Playwright pins `VECTOR_APP_ORIGIN` (it inherited the developer's `.env.local`). The historical-draft test now uses a seeded draft and asserts the 410 refusals. The legacy navigation is reachable on mobile as a second row; it had been hidden below 780 px.
- **Contracts.** The legacy `VectorEscrow` invariant fuzzed the mock token's public `mint`, and a persisted counterexample (minting directly to the escrow) failed every run from an untracked repo-root `cache/`. The invariant now targets only the escrow (strict equality kept), and the stale failure was moved out of the repository. **Known weakness:** all 4,096 calls of that legacy invariant revert (random senders cannot fund), so it is close to vacuous, as it was before. The MVP escrow's conservation fuzz test does exercise full sequences.
- **CI (local only, not pushed, not run on GitHub).** New `competitive` job (PostgreSQL service with two `vector_*test` databases, digest-pinned sandbox image, `npm run test:competitive`) and `competitive-stack` job (Foundry, Chromium, `competitive-local.mjs --browser-check`, screenshots uploaded).
- **Owner decision memo:** `docs/OWNER_DECISION_MEMO.md`. Nothing in it is approved; U-1, U-2 and U-8 stay unresolved in code.
- **Coverage gate:** `auth-throttle.test.ts` joins the competitive suite because `lib/platform/request.ts` is inside the gate. The thresholds are unchanged.
- **Verification (Node v26.8.1):**
  - `npm run test:competitive`: 186 passed; 89.58 statements / 84.94 branches / 92.39 functions / 95.67 lines.
  - `npx playwright test`: 18 passed, 2 skipped.
  - `forge test`: 42 passed, three runs; the cache was restored.
  - `npm run build`: pass.
  - `competitive-local.mjs --browser-check` with the sandbox: M3–M7, concurrency, slow RPC, reorganization, rate limits and Phase 2 A–C all pass.
  - Live CLI smoke against a seeded stack: check, upload, verdict, export, `--require-complete` replay, participation, review status, and challenge refused outside the window (409, exit 5).
