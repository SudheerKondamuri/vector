# CLAUDE.md

Follow [AGENTS.md](AGENTS.md) first. This file only points Claude Code at the authoritative sources and records practical notes. It does not define product scope.

## Authoritative documents (in precedence order)

1. [Approved MVP specification](docs/VECTOR_APPROVED_MVP_SPECIFICATION.md): product decisions, acceptance scenarios, open decisions U-1 to U-8.
2. [MVP implementation roadmap](docs/VECTOR_MVP_IMPLEMENTATION_ROADMAP.md) and [progress notes](docs/VECTOR_MVP_PROGRESS.md): milestone status and the approval boundary.
3. [MVP completion report](docs/VECTOR_MVP_COMPLETION_REPORT.md), milestone reports `docs/M1_…` to `docs/M7_COMPLETION_REPORT.md`, and [competitive architecture](docs/VECTOR_COMPETITIVE_ARCHITECTURE.md).
4. [Owner testing guide](docs/VECTOR_OWNER_TESTING_GUIDE.md): how to start the disposable stack and run the end-to-end checks. [Phase 2 progress](docs/PHASE2_PROGRESS.md) (resume checklist, decisions P2-1 to P2-8) and [Phase 2 completion report](docs/PHASE2_COMPLETION_REPORT.md).
5. [Owner decision memo](docs/OWNER_DECISION_MEMO.md): U-1, U-2, P2-7 and U-8 approved 2026-12-05 as provisional MVP policies (implementation notes: [MVP policies progress](docs/MVP_POLICIES_PROGRESS.md)); U-4 to U-7 and P2-1 remain open with recommendations.
6. [Phase 1 architecture audit](docs/PHASE1_ARCHITECTURE_AUDIT.md) and [test baseline](docs/PHASE1_TEST_BASELINE.md).

Pilot plans, the settlement ADR, `docs/validation/` and root `new.md` are historical or unrelated. Do not treat them as current requirements.

## Hard constraints (summarised from AGENTS.md and the spec)

- The landing page (`/`, `app/page.tsx`, `components/landing/**`, `components/vector/landing/**`) is accepted and locked.
- Financial policy changes (U-1 terminal fallback, U-2 signing authority), Base Sepolia deployment and any non-fixture settlement authority need explicit owner approval.
- Chains: disposable local Anvil (31337) and Base Sepolia only. Wallets are external and user-controlled.
- Enforce authorization on the server. Do not run untrusted artifacts in the web process.
- Report verification honestly: what ran, on which Node version, and what was skipped.

## Code map (current competitive MVP)

- `lib/competitive/policies.ts`: the provisional MVP policies (policy set `vector-mvp-provisional@1`, sealed into each manifest) and the settlement profile registry (`local-competitive` v2, `base-sepolia-competitive` v2) with confirmation depths.
- `lib/competitive/*`: v2 domain (agreements, funding, reservations, submissions, verification jobs, review, settlement, lifecycle, notifications, reconciliation in `reconcile.ts`, config validation in `config.ts`). HTTP router in `lib/competitive/http.ts`, mounted at `app/api/marketplace/v2/[...path]/route.ts`. API reference: `docs/VECTOR_COMPETITIVE_API.md`; agent walkthrough: `docs/VECTOR_AGENT_QUICKSTART.md`.
- `lib/verification/*`: verification adapters (`adapters.ts`), engine, and the Docker sandbox for `node-test@1`.
- `lib/platform/*`: shared database pool, request helpers, `PilotError` with machine-readable `code`, canonical JSON, and legacy write gating (`legacy.ts`).
- `worker/competitive.ts` and `worker/competitive-evaluate.ts`: verifier worker and its bounded child process.
- `contracts/src/VectorCompetitionEscrow.sol`: competition escrow `vector-competition-escrow/3` (chains 31337 and 84532 only; objective and judgment lanes, 48 h authorization + 72 h recovery, then authorization-timeout refund). Generation 2 lives in `contracts/legacy/` for agreements funded on it; `lib/competitive/escrow-code.json` registers all generations.
- `db/migrations/003`–`014`: competitive schema, immutability triggers, request budgets, verification lifecycle, challenge targets (013: one challenge per participant per contested decision), relational identity tables (011: `vector_accounts`, sessions, credentials), chain reconciliation cursors (012) and settlement authorizations and verification corrections (014).
- `components/pilot/*`: the mounted `/workspace` UI, including the competitive screens.
- `cli/vector.ts`: agent CLI over the v2 REST API `submission check` runs the committed criteria offline before upload. `cli/mcp.ts`: thin MCP (stdio) adapter over the same API with the operator's credential; no state, no signing.
- `scripts/competitive-seed.mjs`: seeds a running `--serve` stack with funded demo tasks and an operator credential, and settles them (`--settle`).
- `scripts/competitive-deploy.mjs`: escrow deployment and `--check` for 31337/84532 (runbook: `docs/BASE_SEPOLIA_DEPLOYMENT.md`). Nothing is deployed to Base Sepolia; that needs the owner's RPC, testnet key and go-ahead.
- Legacy surfaces still mounted but write-retired: `/api/pilot` task/escrow/submission/challenge writes and `/api/vector` writes return 410 `legacy-retired` unless `VECTOR_LEGACY_WRITES=enabled` outside production (the legacy test suites opt in). The `/arena`, `/agents`, `/escrows`, `/activity`, `/settings` localStorage simulation is `noindex` (U-6 is unresolved).

## Commands

```sh
npm run check                                   # lint, typecheck, Node and Vitest unit tests
npm run build                                   # needed before the local stack scripts
PATH="$HOME/.foundry/bin:$PATH" forge test --root contracts
PATH="$HOME/.foundry/bin:$PATH" node scripts/competitive-local.mjs --check          # disposable PG + Anvil, HTTP/CLI end-to-end
PATH="$HOME/.foundry/bin:$PATH" node scripts/competitive-local.mjs --browser-check  # adds Chromium run and screenshots
```

- `npm run test:competitive` runs every competitive suite with the coverage gate in `vitest.competitive.config.ts` (`lib/competitive/**`, `lib/verification/**`). It needs `VECTOR_COMPETITIVE_TEST_DATABASE_URL`, `VECTOR_M2_TEST_DATABASE_URL` and `VECTOR_SANDBOX_TEST_IMAGE`.
- PostgreSQL unit suites are skipped under `npm run check` unless `VECTOR_M2_TEST_DATABASE_URL` / `VECTOR_COMPETITIVE_TEST_DATABASE_URL` point at a disposable loopback `vector_*test` database. See the owner testing guide.
- Chain reads must stay outside locked transactions: use `chainTransaction` in `lib/competitive/service.ts` and the observer in `lib/competitive/observation.ts`. See "Chain I/O and concurrency" in `docs/VECTOR_COMPETITIVE_ARCHITECTURE.md`.
- Foundry is installed in `~/.foundry/bin`, which is not on the default PATH.
- `forge test` rewrites `contracts/cache/solidity-files-cache.json`. Do not commit that change unless asked.
- The Vitest coverage gate in `vitest.config.ts` covers legacy pilot modules only; the competitive gate is `vitest.competitive.config.ts`.
- Reads never record chain state (P2-6). Receipts and funding transitions are recorded by `reconcileChain` (worker) or `POST /settlements/:id/reconcile`.
- U-1, U-2, P2-7 and U-8 are provisional MVP policies (owner-approved 2026-12-05), read only from the committed manifest; replace them with a new versioned ID, never by editing one. See `docs/MVP_POLICIES_PROGRESS.md`.
