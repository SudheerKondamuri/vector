# Vector MVP implementation progress

Phase 1, M1 and M2 are accepted. The owner authorized M3–M7 in dependency order and authorized isolated local fixtures where financial policy still requires approval. The accepted M2 worktree is intentionally preserved alongside this work. See the [approved specification](VECTOR_APPROVED_MVP_SPECIFICATION.md) and [roadmap](VECTOR_MVP_IMPLEMENTATION_ROADMAP.md).

## M3–M6 verified on the disposable local stack

Migration 004 adds proof-of-ownership wallet links, reviewer appointment acceptance, immutable funding intents, chain observations and account-limited slot reservations. The v2 API, workspace and CLI now expose the funding and participation paths. The escrow constructor allows only chain 31337 and uses the fixed `local-competitive-v1` policy. Status is read from canonical chain state with two confirmations. Private inputs require the caller's active or consumed slot and a current funding check. The legacy pilot remains closed.

The real HTTP and CLI run verified this gate and then uploaded distinct artifact bundles, replayed the isolated verifier receipt, resolved a hybrid-criteria dispute, recalculated the measured winner and settled a payout and a separate backup-reviewer refund. Migrations 005, 006 and 007 add uploads and attempts, review and resolutions, and canonical receipt observations. [M3](M3_COMPLETION_REPORT.md) · [M4](M4_COMPLETION_REPORT.md) · [M5](M5_COMPLETION_REPORT.md) · [M6](M6_COMPLETION_REPORT.md).

## M7 verified and ready for local owner testing

The mounted workspace exposes browser workflows for funding, competition, uploads, evidence, disputes and settlement. The accepted public landing source and assets are unchanged. The final live run passed at desktop, tablet and mobile widths and the active Playwright suite passed all 20 tests. The snapshot of the approved design, screenshots and implementation checks are linked from the [M7 report](M7_COMPLETION_REPORT.md). The owner can start the disposable stack with the [testing guide](VECTOR_OWNER_TESTING_GUIDE.md).

The next implementation step, after owner approval of U-1 and U-2, is to define and test a distinct settlement version for Base Sepolia with the approved signer and fallback rules. Fund, dispute and settle on Base Sepolia only after validating the required test resources and authorization.

## Post-MVP hardening: marketplace concurrency and chain I/O (2026-12-03)

This follows the independent assessment of the completed MVP. It changes no product rule, financial policy or contract.

- **Execution-error recovery (assessment item 1) is not implemented.** No code, migration or test for it exists. Recovering a submission whose automated check exhausted its retries changes eligibility policy and needs owner approval first.
- **No locks or open transactions during RPC.** Chain-dependent operations read the chain before their transaction and validate the result inside it against a ticket, failing closed with `503` and `Retry-After` when a concurrent request recorded a different funding status. Discovery and other read-only operations no longer lock task rows. Writers still lock the task row, now for database work only. [Design](VECTOR_COMPETITIVE_ARCHITECTURE.md#chain-io-and-concurrency).
- **Less redundant chain work.** Discovery uses one head view for all candidates (5 + N RPC calls instead of 6N). Concurrent requests share in-flight reads that started after their ticket. Observation rows record funding status transitions only.
- **Request budgets.** Migration 008 adds per-account, per-minute budgets shared by every web process: 60 discovery listings, 600 reads and 120 writes by default, configurable with `VECTOR_COMPETITIVE_RATE_LIMITS`. Refusals return `429` with `Retry-After`.

Verification on Node 26.8.1, PostgreSQL 16 and Anvil:

- `npm run check` passed: 4 Node tests; 428 Vitest tests passed and 8 skipped (they need PostgreSQL). `npm run build` passed.
- With a disposable PostgreSQL, the M2 suite (now applying every migration) and the new `competitive-observations` suite passed 13 of 13. The new suite covers transition-only recording, refusal of an observation contradicted after its ticket and acceptance of the retry, a single row from 12 concurrent recorders, tickets ordered after an in-progress recording, shared per-account budgets, invalid limit configuration, single-head batching, in-flight sharing, mid-observation branch change, a provider slower than the client timeout and mismatched deposits.
- `node scripts/competitive-local.mjs --browser-check` passed M3–M7 and the new concurrency scenario, with each web process behind its own RPC proxy. With 700 ms per RPC call on one process, a reservation and release on the same task through the other process took 115 ms, and no application transaction stayed idle for more than 3 ms. Discovery made 8 RPC calls for 3 funded candidates. Four concurrent reservations for two slots across both processes yielded exactly two. Concurrent identical submissions converged on one ID and conflicting bytes were rejected. A provider slower than the 2 s client timeout produced a closed listing and a `503` reservation in 2,025 ms without recording a funding change. A reorganization during five in-flight requests created no reservation, and the task's history was exactly confirmed, removed and confirmed again after the deposit was replayed. The discovery budget accepted 60 listings across both processes before `429` with `Retry-After`.
- Against unmodified HEAD with the same scenario, the reservation and release waited 10,531 ms behind the slow discovery, so the scenario detects the previous locking behavior.
- Contracts were not changed and Foundry was not rerun.

## Phase 2 engineering refinement (2026-12-05)

Verification lifecycle and adapters, including a sandboxed `node-test@1`. Dispute and selection corrections. A server-derived lifecycle. Relational identity storage. Bounded reconciliation, with reads that never write. Legacy write retirement. Machine-readable errors. CLI and API documentation. A workspace redesigned to the landing language. A competitive coverage gate. Every workstream is verified on the disposable local stack; see the [Phase 2 completion report](PHASE2_COMPLETION_REPORT.md). Open decisions P2-1 (terminal treatment of unresolved verification), P2-7 (override authority) and U-8 (re-entry limits, opt-in only) are recorded there. Nothing is committed and nothing was deployed.

## MVP hardening and first AI operator (2026-12-05)

A Claude agent, using only the CLI and the public docs, completed and was paid for a data task and a sandboxed code task on the local stack. Its friction report led to an offline `submission check`, a per-criterion `verdict` in `submission status`, `--require-complete` replay, review/participation/challenge CLI commands and quickstart fixes. Code-review fixes include migration 013 (dispute uniqueness). New CI jobs run the competitive suites and the full local stack; they are local only and have not run on GitHub. Open decisions are collected in the [owner decision memo](OWNER_DECISION_MEMO.md). Details: [Phase 2 progress](PHASE2_PROGRESS.md).

## Outstanding policy

U-1 and U-2 remain open for a Base Sepolia deployment. The local fixture assigns signed settlement to the accepted primary reviewer, then the backup, with one day each after challenges close. After 30 additional days, the fixture permits a permissionless return to the sponsor recorded as **Unresolved**. This test-only exit can deprive an eligible participant of payment if neither reviewer acts. It is not a finding that the sponsor deserves a refund. Off-chain revocation can block Vector actions but does not remove wallet authority from an already funded escrow. The application must not treat the fixture as an approved guarantee or deploy it to Base Sepolia.
