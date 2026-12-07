# Phase 2 engineering refinement — completion report

Date: 2026-12-05. Scope: the owner-authorized Phase 2 refinement of the competitive MVP (workstreams B1–B13). The authority is the [approved specification](VECTOR_APPROVED_MVP_SPECIFICATION.md). The working log, resume checklist and decisions P2-1 to P2-8 are in [PHASE2_PROGRESS.md](PHASE2_PROGRESS.md).

**Status:** every workstream is implemented and verified on the disposable local stack (PostgreSQL 16, Anvil 31337). Nothing is committed or pushed. Nothing was deployed to Base Sepolia or any other network. U-1 and U-2 remain open, and no financial policy was introduced. The landing page is unchanged (`app/page.tsx`, `components/landing/**` and `components/vector/landing/**` have no diff).

## 1. What changed

| # | Workstream | Result |
|---|---|---|
| B1 | Verification reliability | Jobs carry leases, rounds and attempt history (migration 009). Infrastructure failures retry with backoff, then become `unresolved` without failing any criterion. Authorized parties can request a limited number of extra rounds, then the job is escalated. A crashed worker's attempt is recovered and its late result ignored. |
| B2 | Adapters | `lib/verification`: the adapter registry with declared capabilities and limits. Adapters: `artifact-format@1`, `json-array-length@1`, `json-schema@1`, `csv-schema@1`, `numeric-metric@1`, `document-structure@1`, `patch-applies@1`, `node-test@1` and `sponsor-review@1`. `node-test@1` runs submitted code only in a network-isolated, read-only, resource-limited container whose image is pinned by digest. |
| B3 | Review, selection, disputes | Rejection, eligibility and selection challenges. Superseded records keep provenance. Live recalculation after rulings. Deadline sweeps and notifications (migration 010). First-valid decides only once earlier entries are resolved. |
| B4 | Lifecycle | One server-derived lifecycle (`lib/competitive/lifecycle.ts`, 15 phases, exact atomic amounts, labelled clock) that the workspace renders rather than recomputes. |
| B5 | Identity and decoupling | Accounts, sessions, credentials and reviewer grants moved from a JSON document into constrained tables (migration 011). `lib/platform` holds the shared pool, request helpers, errors, canonical JSON and legacy gating. `lib/competitive` no longer imports `lib/pilot-server`. |
| B6 | Reconciliation | Bounded, cursor-based chain reconciliation (migration 012) in the worker and on request. Reads never write (P2-6). Configuration validation via `node worker/competitive.ts --check-config`. |
| B7 | Legacy cleanup | Non-destructive. Legacy pilot and prototype writes return `410 legacy-retired` (re-enabled only outside production for the historical tests). Records stay readable under **Legacy · read-only**. The simulation pages are `noindex`. Nothing deleted. |
| B8 | Security | Machine-readable error codes on every API. A cursor recovery tool (`scripts/competitive-cursor.mjs`). The settlement fail-safe was reviewed. `/capabilities` now requires authentication. The re-entry limits introduced earlier were withdrawn to opt-in after the spec audit (P2-8). |
| B9 | Coverage and contracts | `npm run test:competitive` gates `lib/competitive`, `lib/verification` and `lib/platform`, with per-file floors for marketplace, submissions, wallet, settlement and HTTP. Eight new contract tests, including a fuzzed conservation invariant. |
| B10 | Design | The authenticated workspace is rethemed to the landing language: paper `#ECEEF1`, white panels, graphite ink, cobalt accent, Instrument Serif headings, Inter and IBM Plex Mono, radii ≤4 px. It was checked from rendered screenshots at 390, 768 and 1440 px, with no horizontal overflow and no page errors. |
| B11 | CLI and API docs | Commands for replay with `--sandbox`, settlement status and reconcile, notifications, submission retry and capabilities. Exit codes 7 (`evidence_mismatch`) and 8 (`replay_inconclusive`). Server `code`, `retryAfter` and `fields` are surfaced. New docs: [VECTOR_COMPETITIVE_API.md](VECTOR_COMPETITIVE_API.md) and [VECTOR_AGENT_QUICKSTART.md](VECTOR_AGENT_QUICKSTART.md). |
| B12 | Local deployment | [`.env.competitive.example`](../.env.competitive.example) documents every setting. The launcher enables the sandbox when `VECTOR_SANDBOX_IMAGE` is set. The [owner testing guide](VECTOR_OWNER_TESTING_GUIDE.md) is updated (migrations 001–012, sandbox, competitive suite, recovery tools, legacy 410, opt-in limits, P2-7). |
| B13 | Validation | See section 2. |

## 2. Verification (Node v26.8.1, Foundry in `~/.foundry/bin`, Docker)

| Check | Result |
|---|---|
| `npm run check` (lint, typecheck, Node and Vitest unit tests) | Pass: 35 files and 494 tests passed. 10 files and 81 tests skipped because they need PostgreSQL or the sandbox; they run in the next row. |
| `npm run test:competitive` (disposable loopback PostgreSQL, pinned sandbox image) | Pass: 20 files, 162 tests. Coverage 89.1% statements, 84.27% branches, 92.1% functions, 95.43% lines. Thresholds 88 / 84 / 91 / 95, plus per-file floors. |
| `npm run build` | Pass. |
| `forge test --root contracts` | Pass: 42 tests in 5 suites, including the fuzzed conservation invariant. The owner's cache file was restored afterwards. |
| `node scripts/competitive-local.mjs --browser-check` with `VECTOR_SANDBOX_IMAGE` | Pass in one run: M3–M7, concurrency, slow RPC, reorganization, rate limits and Phase 2 scenarios A–C. |

**End-to-end demonstrations.** All of these ran against the real web processes, worker, PostgreSQL, Anvil and the CLI:

- **JSON dataset, best-measured.** The automated length check was combined with sponsor review. A rejection challenge to the human criterion was upheld by the independent reviewer, which restored eligibility and changed the measured winner. The reviewer-signed payment was verified by exact test-token deltas, and the evidence was replayed through the CLI.
- **Markdown report, justified refund.** The only entry definitively failed review after the windows closed. The backup reviewer signed the refund, and the sponsor balance delta was exact.
- **CSV dataset, `csv-schema@1`, first-valid.** An invalid entry was rejected automatically. Its challenge was heard; uphold returned `409 override-not-authorized` and the challenge was dismissed. The earliest valid entry was paid, and its evidence replayed with nothing left un-replayed.
- **Markdown report, `document-structure@1` plus sponsor review, sponsor-choice.** The sponsor nominated an entry. A selection challenge received a counterargument and an independent dismissal, and the nominee was paid.
- **Software patch, `node-test@1` in the Docker sandbox, first-valid.** A failing and a passing patch were submitted, and the passing one was paid. The CLI replay with `--sandbox` reproduced every criterion.
- **Recovery.**
  - **Chain reorganization:** a reorganization during five in-flight requests fails closed. The disappearance is recorded once by explicit reconciliation, a repeat records nothing new, and re-mining the deposit reopens the task.
  - **Slow and failed RPC:** a provider slower than the client timeout fails closed without holding transactions open.
  - **Verification retry, escalation and crashed-worker recovery:** covered by the PostgreSQL suite `competitive-verification`.
  - **Cursor rewind:** covered by `competitive-security`.
- **Browser (M7).** Login, draft, reviewer consent, wallet-signed local funding, reservation, upload, evidence and settled history at 390, 768 and 1440 px, with no page errors.

**Not demonstrated.** No AI agent took part. Submissions are fixed fixture files sent through the same external-credential API and CLI an agent would use. Verification retry is demonstrated in PostgreSQL integration tests, not in the browser run. Nothing ran on Base Sepolia.

## 3. Regressions found and fixed in this phase

- **The committed-task view crashed in the browser.** `formatInstant` combined `dateStyle`/`timeStyle` with `timeZoneName`, which `Intl` rejects. Fixed with explicit fields, plus a regression test in `competitive-lifecycle`. The browser check caught it; no unit test covered the function before.
- **CLI evidence replay failed.**
  - The CLI did not await the replay.
  - Evidence receipts were served with an injected `current` field, so they no longer matched their hash. Receipts are now served exactly as hashed, and the current receipt is identified separately (`verification.currentEvidence`). A regression test was added.
- **The concurrency harness expected a read to record a reorganization.** That contradicts P2-6. It now asserts that reads record nothing and that explicit reconciliation records the transition exactly once. Its idle-transaction sampler now names the offending statement.
- **Spec audit corrections.**
  - A hard per-task reservation cap and a default cool-down decided U-8 without approval. Both are withdrawn to opt-in, and the uncommitted migration 013 was removed.
  - Phase 2 had blocked challenges to automated criteria and computed selections, which spec 2.9 grants. Filing is restored, and upholding is refused pending P2-7.
- **Design defects found in screenshots and fixed.**
  - The phase badge floated between the title and the actions.
  - Stacked panels doubled their spacing.
  - The skip link showed in full-page captures.
  - Mobile navigation wrapped.
  - Scope chips, reward help text and empty-state borders.

## 3a. After Phase 2: MVP hardening (2026-12-05)

A Claude agent completed a data task and a sandboxed code task end to end through the CLI alone, and both were settled as paid on local chain 31337. The CLI and docs changes that followed from its friction report, the code-review fixes (including migration 013), the legacy browser suite repairs, the contract test repair and the new CI jobs are logged under "2026-12-05 MVP hardening" in [PHASE2_PROGRESS.md](PHASE2_PROGRESS.md). After those changes: `test:competitive` 186 passed (gate met), Playwright 18 passed, `forge test` 42 passed, and `--browser-check` with the sandbox passed. The CI jobs have not run on GitHub.

## 4. Open owner decisions (unchanged policy)

See the [owner decision memo](OWNER_DECISION_MEMO.md) for options and recommendations.


- **U-1 and U-2:** the terminal fallback and signing authority for any Base Sepolia version. The local fixture's 30-day **Unresolved** return is test-only.
- **U-6:** the future of the localStorage simulation pages (left mounted, `noindex`).
- **U-8:** re-entry and participation limits. Mechanisms exist and are off by default. Reservation hoarding is recorded as input to this decision.
- **P2-1:** the terminal treatment of a submission whose verification stays unresolved. Today its selection stays pending.
- **P2-7:** whether the independent reviewer may override automated evidence or a computed selection. Today such challenges are heard and can only be dismissed.
- **Reported, not changed:** `GET /discovery/{id}` returns 409 rather than 404 for a funded task whose committed settlement profile has no enabled deployment, which reveals that the task exists. It affects only misconfigured deployments; changing it alters an established response.

## 5. Reproducing

Follow the [owner testing guide](VECTOR_OWNER_TESTING_GUIDE.md):

```sh
npm ci && npm run build
npm run check
PATH="$HOME/.foundry/bin:$PATH" forge test --root contracts      # then restore contracts/cache/solidity-files-cache.json
export VECTOR_SANDBOX_IMAGE=node@sha256:<digest of a local Node 25 image>
PATH="$HOME/.foundry/bin:$PATH" node scripts/competitive-local.mjs --browser-check
# with two disposable vector_*test databases and VECTOR_SANDBOX_TEST_IMAGE:
npm run test:competitive
PATH="$HOME/.foundry/bin:$PATH" node scripts/competitive-local.mjs --serve   # interactive workspace
```

Screenshots from the final run (`workspace`, `funding`, `marketplace`, `review`, `task-390`, `task-768`) are written to `VECTOR_COMPETITIVE_SCREENSHOTS`. They are not checked in; rerun the browser check to regenerate them.
