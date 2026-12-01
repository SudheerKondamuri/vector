# Vector — Phase 1 Verification and Testing Baseline

**Audit Date:** 2026-12-01  
**Workspace Root:** `/app/applet`  
**Source-Code Modifications Made for Testing:** None (0 files edited).

---

## 1. Runtime Environment & Available Tooling

Verified via direct command execution (`node -v`, `npm -v`, `which forge docker psql bun playwright`, `ls -la package-lock.json bun.lock`):

| Tool / Artifact | Observed State | Project Expectation (`package.json` / `Dockerfile` / `docs/`) | Status |
|---|---|---|---|
| **Node.js** | `v22.23.5` | `package.json` `"engines": { "node": ">=25.0.0" }`; `Dockerfile` uses `node:25-bookworm-slim` | **Version Mismatch** (tests ran under Node 22.23.5) |
| **npm** | `10.9.9` | Standard npm scripts | Available |
| **Bun** | `1.4.4` (`/usr/local/bin/bun`) | `bun.lock` present (206,051 bytes) | Available |
| **`package-lock.json`** | **Missing** (`ENOENT`) | `Dockerfile` lines 3 & 29 execute `COPY package.json package-lock.json ./` and `RUN npm ci` | **Broken Docker Build Prerequisite** |
| **Foundry (`forge` / `anvil`)** | **Not installed** (neither in `PATH` nor `/root/.foundry/bin`) | Required by `contracts/test/VectorEscrow.t.sol` and local-chain settlement tests | **Missing / Blocker** |
| **Docker (`docker`)** | **Not installed** | Required by `worker/index.ts`, `lib/production/external-verifier.ts`, and `docker-compose.yml` | **Missing / Blocker** |
| **PostgreSQL (`psql` / server)** | **Not installed / not running** | Required by `scripts/migrate.mjs`, `createPostgresPilotStore`, and `AC-001` persistence tests | **Missing / Blocker** |
| **Playwright CLI** | `1.63.0` installed in `node_modules` | Required by `npm run test:e2e` | CLI present, **Chromium binary missing** (`/root/.cache/ms-playwright/b` is empty; no `chromium`/`google-chrome` in `PATH`) |

---

## 2. Commands Executed and Verbatim Results

### Summary Matrix

| # | Check Category | Exact Command Executed | Exit Code | Outcome | Key Evidence |
|---|---|---|---|---|---|
| 1 | Linting | `npm run lint` (`eslint .`) | `0` | **PASSED** | Zero lint errors or warnings across repository. |
| 2 | Type Checking | `npm run typecheck` (`tsc --noEmit`) | `0` | **PASSED** | Zero TypeScript diagnostics across `app/`, `components/`, `lib/`, `tests/`. |
| 3 | Unit & Integration Test Suite | `npm test` (`node --experimental-strip-types --test lib/demo.test.ts && vitest run`) | `0` | **PASSED** | 4/4 tests in `lib/demo.test.ts` + 265/265 tests across 19 Vitest files (duration 16.24s). Uses JSON file storage only; **zero PostgreSQL tests executed**. |
| 4 | Coverage Gate | `npm run test:coverage` (`vitest run --coverage`) | `0` | **PASSED (within configured subset)** | 82.43% Stmts, 80.36% Branch, 85.61% Funcs, 89.36% Lines (threshold: 80%). See Section 4 for major blind spots (`jobs.ts` = 0%, Postgres store untested, `lib/production/*` excluded). |
| 5 | Reference Verifier CLI | `npm run verify:reference` (`node scripts/reference-verify.mjs`) | `0` | **PASSED** | Compiled and executed bundled `GasTarget.sol` with `solc 0.8.30` and `@ethereumjs/vm 10.1.3` across 13 fixed test cases; aggregate gas `267,162 -> 121,370` (`54.57%` reduction) in `2,608ms`. |
| 6 | Landing Field Tests (Node) | `node --experimental-strip-types --test lib/convergence-field.test.ts` | `1` | **FAILED** | `ERR_MODULE_NOT_FOUND`: Cannot find `/app/applet/lib/convergence-field` (extensionless TS import fails under Node native ESM; file is also excluded from `npm test`). |
| 7 | Landing Field Tests (Bun) | `bun test lib/convergence-field.test.ts` | `0` | **PASSED** | 5/5 tests passed in `66ms` under Bun 1.4.4. |
| 8 | Dependency Vulnerability Audit | `bun audit` | `1` (vulnerabilities found) | **FAILED (Security Findings)** | **10 vulnerabilities reported: 2 critical, 2 high, 6 moderate** (`next@15.5.27`, `vitest@4.0.18`, `@vitest/mocker@4.0.18`, `zod@3.22.4/3.25.76`). |
| 9 | Production Application Build | `npm run build` (`next build`) | `1` | **FAILED (Environment Conflict / Prerender Error)** | Webpack compilation succeeded in `35.9s` (with autoprefixer warnings in `components/dashboard.css`), then failed during static page generation on `/_error: /404` with `Error: <Html> should not be imported outside of pages/_document` while `next dev` was concurrently sharing `.next/`. (Dev server cache was cleared and dev server restarted cleanly afterward; `GET /` returned HTTP `200` and `GET /api/health` returned `{"status":"ok"}`.) |
| 10 | Smart Contract Tests | `forge test` (in `contracts/`) | — | **SKIPPED / BLOCKED** | `forge` binary is not installed in the workspace environment. |
| 11 | Playwright E2E Suite | `npm run test:e2e` (`playwright test`) | — | **SKIPPED / BLOCKED** | 18 E2E tests discovered via `npx playwright test --list` (`demo.spec.ts` + `workspace.spec.ts` × desktop/mobile), but execution is blocked by: (a) missing Playwright Chromium binary, (b) `playwright.config.ts` requiring `npm run start` (production build), and (c) known selector drift in `tests/e2e/workspace.spec.ts:66` expecting link text `"Open workspace"` while the accepted landing page renders `"Open pilot workspace"` / `"Workspace"`. |
| 12 | PostgreSQL Migration & Persistence Tests | `npm run migrate`, `npm run worker:once` | — | **SKIPPED / BLOCKED** | No PostgreSQL instance or `DATABASE_URL` configured; no Docker daemon available to run `docker-compose.yml`. |
| 13 | External Verifier Container Tests | `docker build verifier/`, `runExternalVerification()` | — | **SKIPPED / BLOCKED** | No Docker CLI or daemon installed in this environment. |

---

## 3. Detailed Failure & Vulnerability Logs

### 3.1 Dependency Security Audit (`bun audit`)
Running `bun audit` against `bun.lock` reported **10 known advisories**:

- **CRITICAL — `next@15.5.27`** (direct dependency):
  - `GHSA-2464-fhr4-w9xw`: Unauthenticated Remote Code Execution in Image Optimization API when SVG files are used (`<=15.5.27`).
- **HIGH — `next@15.5.27`**:
  - `GHSA-p3m5-59mp-jv5r`: Denial of Service in App Router using Server Actions (`<=15.5.27`).
- **MODERATE — `next@15.5.27`**:
  - `GHSA-7qx7-33qx-rqx2`: SVG rejection bypass in image optimization (`<=15.5.28`).
  - `GHSA-f3mh-rxg3-f5g2`: HttpOnly cookie exposure through internal response header on Next.js Edge runtime routes (`<=15.5.28`).
  - `GHSA-pc58-hwjq-p385`: Cross-client response injection and disclosure in self-hosted Next.js applications forwarding fetched responses (`<=15.5.28`).
- **CRITICAL — `vitest@4.0.18`** (dev dependency):
  - `GHSA-5xrq-8626-4rwp`: Arbitrary file read/execution when Vitest UI server is listening (`>=4.0.0 <4.1.0`).
- **MODERATE — `@vitest/mocker@4.0.18` / `vitest@4.0.18`**:
  - `GHSA-82fw-gwwq-j7x9`: Path traversal / arbitrary file read via Redirect Mock (`<4.1.11`).
  - `GHSA-qxg6-89mg-rqv8`: Code injection via unauthenticated manual mock registration (`<4.1.12`).
- **HIGH — `zod@3.22.4, 3.25.76`** (transitive via `viem` and `@walletconnect/ethereum-provider`):
  - `GHSA-mrhx-c7xc-m3w5`: Memory exhaustion while validating oversized constrained collections (`<4.6.6`).

### 3.2 Production Build (`npm run build`) Failure & Live Dev Server Note
- Executing `npm run build` compiled all bundles in `35.9s`, produced 8 PostCSS/autoprefixer warnings in legacy `components/dashboard.css` (`start`/`end` flex values), and failed during static prerendering of `/_error: /404` with `Error: <Html> should not be imported outside of pages/_document`.
- Because `next dev` was concurrently active in the workspace container sharing `.next/`, the interrupted build temporarily deleted `.next/prerender-manifest.json`. Clearing `.next` and restarting the dev server restored live serving immediately (`GET /` → `200`, `GET /api/health` → `200`).
- A clean isolated production build (without a concurrent `next dev` sharing `.next`) remains **unverified** and should be confirmed in Milestone 1 alongside upgrading `next` past `15.5.28`.

### 3.3 E2E Test Drift Observed in Static Inspection
Even once Chromium and a production build are available, `tests/e2e/workspace.spec.ts:66` asserts:
```ts
await page.getByRole("link", { name: "Open workspace", exact: true }).first().click();
```
However, the accepted landing page (`components/landing/landing-nav.tsx`, `product-showcase.tsx`, `closing-footer.tsx`) uses `"Open pilot workspace"` / `"Pilot workspace"`. That E2E assertion is already out of sync with the accepted landing page and will fail until updated in a later milestone (without changing the landing page).

---

## 4. Existing Test Coverage Observations

Measured verbatim from `npm run test:coverage` (`vitest.config.ts` scope):

| File / Module | % Stmts | % Branch | % Funcs | % Lines | Critical Observation |
|---|---:|---:|---:|---:|---|
| **Configured Subset Total** | **82.43%** | **80.36%** | **85.61%** | **89.36%** | Passes 80% threshold only because production/worker modules are excluded from `vitest.config.ts`. |
| `lib/pilot-server/jobs.ts` | **0.00%** | **0.00%** | **0.00%** | **0.00%** | Entire verification job claim/complete/fail module has **zero test coverage**. |
| `lib/pilot-server/store.ts` | 74.86% | 80.23% | 71.64% | 77.81% | File-based JSON store is tested; **entire PostgreSQL adapter (`createPostgresPilotStore`, `syncNormalized`, `claimVerificationJob`, `finishVerificationJob`, `heartbeat`) is completely untested** — masking a fatal 24-column / 25-placeholder SQL syntax error in `syncNormalized` (`store.ts:434`). |
| `lib/pilot-server/service.ts` | 83.63% | 74.77% | 80.85% | 92.25% | Tested only against JSON storage in single-process Vitest runs; no multi-process concurrency tests. |
| `lib/pilot-server/settlement.ts` | 86.23% | 76.19% | 100.00% | 100.00% | Tests post-acceptance escrow intents against JSON store without any live EVM RPC or contract verification. |
| `lib/pilot-server/auth.ts` | 87.90% | 80.08% | 91.66% | 94.77% | Good unit coverage of scrypt hashing, sessions, invites, reset flows. |
| `lib/pilot-server/http.ts` | 94.14% | 89.59% | 100.00% | 97.59% | Strong unit coverage of CSRF origin check, body bounds, route dispatch. |
| `lib/pilot-verifier/*` | 88.01% | 86.75% | 96.22% | 92.96% | Thorough coverage of Solidity patch parsing and bundled `GasTarget.sol` EVM verifier. |
| `lib/escrow.ts` | 93.51% | 89.00% | 100.00% | 100.00% | Tests the **simulated client-side `localStorage` demo** (legacy `/arena`). |

### Modules Completely Excluded from Coverage Tracking (`vitest.config.ts`)
- `lib/production/config.ts`, `lib/production/email.ts`, `lib/production/external-verifier.ts`, `lib/production/chain-reconciler.ts` (have partial unit tests in `tests/unit/`, but are omitted from `coverage.include`).
- `lib/marketplace.ts`, `lib/settlement-domain.ts`, `lib/settlement.ts`, `lib/pilot-client.ts`.
- `worker/index.ts`, `verifier/entrypoint.mjs`, `scripts/*.mjs`.
- `app/api/health/route.ts`, `app/api/ready/route.ts`, `app/api/pilot/[...path]/route.ts`.
- All frontend UI components except `components/pilot/workspace-validation.tsx`.
- `contracts/src/VectorEscrow.sol` (Foundry tests never executed in this environment).

---

## 5. Functionality That Remains Unverified

The following capabilities have **not** been independently verified in this Phase 1 baseline:
1. **PostgreSQL Storage & Migrations:** `001_production_foundation.sql`, `scripts/migrate.mjs`, `scripts/create-admin.mjs`, `scripts/backup.mjs`, `scripts/restore.mjs`, and all `createPostgresPilotStore` SQL queries (and code inspection already confirmed a breaking SQL error at `lib/pilot-server/store.ts:434`).
2. **Background Worker & External Container Execution:** `worker/index.ts`, `lib/production/external-verifier.ts`, `verifier/Dockerfile`, and `verifier/entrypoint.mjs` have never been executed against a real Docker daemon or public repository.
3. **Smart Contract Behavior & Invariants:** `contracts/src/VectorEscrow.sol` and `contracts/test/VectorEscrow.t.sol` were not compiled or executed via `forge test`.
4. **WalletConnect & On-Chain Transaction Flow:** Browser wallet signing, Base Sepolia RPC calls, and `reconcileSettlementEvents()` against a live or local Anvil RPC.
5. **Browser End-to-End Journeys:** All 18 Playwright tests in `tests/e2e/`.
6. **Production Next.js Build & Docker Compose Stack:** Clean `npm run build` and `docker compose up` (blocked by missing `package-lock.json` and missing Docker).
7. **All Seven Mandatory MVP Acceptance Scenarios (Section 19):** None of Scenarios 1–7 pass today because competitive pre-funded escrow, agent identities/CLI, generalized task contracts/evidence, hybrid verification, and independent reviewer dispute resolution are either missing or incompatible in the current codebase.
