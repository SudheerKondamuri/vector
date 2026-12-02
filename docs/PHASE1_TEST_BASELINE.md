# Phase 1 test baseline

**2026-12-02 · main · d0e7b4b393ac580c90ec2601c5dc7509e85ec078.** The clean application build, database migration and bounded fixture replay succeeded. The unit, coverage, browser and combined contract suites did not all pass. No competitive MVP acceptance scenario was certified end to end.

## Revision and isolation

The previous version of this document at `d0e7b4b:docs/PHASE1_TEST_BASELINE.md` describes another workspace (`/app/applet`, Node 22 and 19 Vitest files). Preserve that as historical evidence. Here the npm lockfile and both escrow contracts are tracked, 25 Vitest files run, and Docker, Foundry and Chromium were usable. The prior missing-lockfile, missing-CLI and build-blocked conclusions do not apply to this checkout. Its Bun dependency advisory output and the older production audit in `docs/validation/dependencies.json` concern different dependency baselines. No fresh registry security audit was performed.

Tests used a private archive of tracked HEAD at `/var/tmp/vector-phase1.5152rWfG/src`, copied installed dependencies, and fresh output/data paths. No source, test, configuration, development database, existing build directory or test expectation was changed to run a check. A temporary bundle of the unmodified pilot HTTP handler was used for the supplemental PostgreSQL exercise. No user credentials, user environment file or wallet was loaded. No contract was deployed to a chain and no wallet transaction was sent. Foundry runs its own in-memory test EVM.

The package requires Node >=25 and CI selects 25.x. The system default was 26.8.1; this audit selected **25.6.1 and npm 11.9.0**. Vitest 4.0.18, Playwright 1.63.0 (Chromium revision 1243), Foundry 1.5.1, native solc 0.8.30 and Docker 29.7.2 were used. `npm ls --depth=0` exited 0 with the declared top-level versions and two extraneous optional-platform packages. These runs prove the installed dependency baseline; a fresh `npm ci` install was not measured.

Equivalent clean setup from the repository root on this host:

```bash
audit_root=$(mktemp -d /var/tmp/vector-phase1.XXXXXXXX)
mkdir "$audit_root/src" "$audit_root/logs"
git archive d0e7b4b | tar -x -C "$audit_root/src"
cp -a --reflink=auto node_modules "$audit_root/src/node_modules"
cd "$audit_root/src"
audit_path="/home/omni/.nvm/versions/node/v25.6.1/bin:/home/omni/.foundry/bin:/usr/local/bin:/usr/bin:/bin"
audit_run() { env -i HOME="$HOME" PATH="$audit_path" NEXT_TELEMETRY_DISABLED=1 "$@"; }
```

## Executed checks

Commands below ran under that clean environment unless noted. Logs, browser traces and credential-bearing browser artifacts belong in the private scratch directory only.

| Command | Result | Evidence and interpretation |
|---|---|---|
| `npm run lint` | 0 | ESLint completed on the clean tree. |
| `npm run typecheck` | 0 | TypeScript completed with no diagnostics. |
| `npm test` | 1 | Four Node tests passed. First Vitest run: 399 passed, 8 failed out of 407. Seven failures were in chain reconciliation. One host-runner timeout test observed a just-killed descendant in state R while asserting Z or an absent process. See rerun below. |
| `npm run test:coverage` | 1 | 400 passed, 7 chain tests failed. The host-runner test passed on this invocation. No passing coverage gate or project-wide percentage. Configured coverage includes selected pilot/server/verifier modules, escrow demo, ledger, eligibility and workspace validation; it omits the policy backend, worker, contracts and most UI. |
| `npm run verify:reference` | 0 | Bundled optimized patch passed. Pinned compiler/EVM measured 267,162 → 121,370 fixed-call execution gas (13 cases, 54.570635% reduction). Deployment is measured separately. This fixture proves a bounded measurement. |
| `node scripts/vector-evidence-smoke.mjs --image "$(docker image inspect --format '{{.Id}}' vector-reference:final)"` | 0 | Image ID `sha256:4a92b55ee871fdb64e364bc06579b6d0cd71582da2dac874c3be25bc57242b0d`. Original and same-host replay passed with a matching diagnosis, 35 checks and 15 metrics. Wrong-output artifact failed; self-consistent tampering was rejected against the original root. Runtime probe observed UID 10001, read-only root, loopback-only network, zero effective capabilities, no-new-privileges, 768 MiB memory, 64 PIDs and one CPU. Used a preexisting image pinned by ID, not a fresh packaging build or independent-party replay. |
| `node --experimental-strip-types --test lib/convergence-field.test.ts` | 1 | Native Node could not resolve the extensionless `./convergence-field` import. This file is outside both default test inclusions. |
| `bun test lib/convergence-field.test.ts` | Passed | Five field/landing-data tests passed under Bun 1.4.0. This supplemental run does not change the Node result. |
| `npm run build` | 0 | Clean Next 15.5.27 production compilation and prerender completed. Autoprefixer reported mixed support for start/end values in legacy dashboard CSS. No previously built output or parallel dev server was used. |
| `forge test --root contracts -vv` | 1 | 30 of 31 passed: 27 policy tests plus its stateful invariant passed; two legacy tests passed and `VectorEscrowTest.invariantEscrowFundsRemainConserved` failed. The mock token could mint directly to the escrow, violating the test's equality between total balance and tracked deposits. This result does not establish loss of a depositor's reward. |
| `npm run test:e2e -- --list` | 0 | 28 cases in three files, desktop/mobile Chromium. Listing was followed by actual execution. |
| `PLAYWRIGHT_BROWSERS_PATH=../browsers CI=1 node node_modules/playwright/cli.js install chromium` | 0 | Installed the pinned browser under the audit root. Playwright selected the Ubuntu fallback build on this OS. |
| `PLAYWRIGHT_BROWSERS_PATH="$audit_root/browsers" VECTOR_E2E_PORT=43191 npm run test:e2e` | 1, 16 passed / 12 failed | One worker, zero retries, fresh temporary JSON test data and a new loopback production server. The E2E harness supplied its own synthetic account and session. |
| Playwright `chromium.launch()` and `page.goto('http://127.0.0.1:43191/')` at widths 1440 and 390 | Passed | Both HTTP 200. Exact accepted heading, seven canvases, three workspace links and a footer in both DOMs. This confirms the rendered route and content, not pixel equivalence to an unpublished Studio export. |

### Regression details

A second unmodified `npm test` run exited 1 with all four Node tests passing and **400 Vitest tests passing, seven failing**. All seven were the same chain reconciliation cases. The descendant timeout assertion passed on both the second run and the coverage run. Its first-run failure remains recorded; these results do not establish whether a descendant can survive cleanup.

`tests/unit/vector-chain.test.ts` failed on rebuilding proposals, clearing stale proposals for pending/failed/reorged/missing-event receipts, disappearing receipts versus transport outages, and identifying the challenge party/review stage. Its mocked store supplies `tasks` only. `synchronizeTask` now also reads `state.users` and protocol `events` when reconciling tracked transactions. The mismatch is visible in source. Reconcile the fixture with the real store shape, then test against real receipts on a separately authorized disposable chain before drawing conclusions about deployed behavior. The seven failing assertions are not seven confirmed on-chain defects.

### Browser results by route family

| Suite (desktop and mobile) | Passed | Failed | Observed boundary |
|---|---:|---:|---|
| `demo.spec.ts` | 10 | 0 | Browser-only simulation, including simulated funding and refund. |
| `workspace.spec.ts` | 6 | 2 | Both viewports completed a real reference verification/review/export, private operator submissions with explicitly external reports, and a failing reference case followed by task closure. Both landing-to-signup cases timed out waiting for the exact “Open workspace” link. |
| `vector.spec.ts` | 0 | 10 | On each viewport the old landing headline was absent, the old workspace link was absent, two policy flows stopped during provisioning with HTTP 503 for missing canonical `VECTOR_APP_ORIGIN`, and the expected redirect from the arena to the policy workspace did not occur. The settlement-controls case uses display fixtures. |

The accepted heading was present in the browser. Historical headline/redirect assertions are incompatible with the actual routes. A failure before an assertion about a wallet or reviewer does not verify or falsify that later assertion.

To isolate the provisioning error, a supplemental run used `PLAYWRIGHT_BROWSERS_PATH="$audit_root/browsers" VECTOR_E2E_PORT=43192 VECTOR_APP_ORIGIN=http://127.0.0.1:43192 npm run test:e2e -- --project=desktop --grep 'committed draft|settlement controls' --timeout=20000`. It exited 1 with two failures. Supplying the origin allowed account and wallet-profile provisioning. The draft journey reached the mounted pilot workspace and timed out locating “Task title” via the policy UI's create URL. The display-fixture case reached draft creation, which returned 503 for missing escrow/token configuration. No contract was deployed to satisfy that prerequisite.

## Disposable PostgreSQL experiments

Used fresh `postgres:16-alpine` containers (image repository digest `sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea`). PostgreSQL data lived on tmpfs; the only exposed port was an ephemeral loopback port. Each container was stopped after its experiment. No existing database or Compose stack was used.

The start command was `docker run --rm -d --tmpfs /var/lib/postgresql/data -p 127.0.0.1::5432 -e POSTGRES_DB=vector_phase1_test -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" postgres:16-alpine`. The second run used database name `vector_race_test`. Waited for `pg_isready -h 127.0.0.1` inside that container. Passed only its temporary connection string as `DATABASE_URL` and selected `VECTOR_STORAGE=postgres`.

| Exact command or operation | Observed result |
|---|---|
| `npm run migrate`, then `npm run migrate` again | Both exit 0. First applied `001_production_foundation.sql`; second found it already applied. |
| `node --input-type=module` with `createPostgresPilotStore`, two concurrent `mutate` calls, `close`, reopen and `read` | Appended two distinct valid synthetic attempt markers with `Promise.all`; both were present after reconnect. This exercises serialization and durability across pool reopen, not host restart or full recovery. |
| `npm run worker:once` then `SELECT count(*) FROM vector_worker_heartbeats` | Exit 0 on an empty pilot queue, no RPC or SMTP configured. Count was 1. No submitted job was executed by this command. |
| SQL `PREPARE audit_escrow AS` followed by the verbatim `INSERT INTO vector_escrows ...` from `createPostgresPilotStore.syncNormalized` | Server rejected the statement at parse time with SQLSTATE 42601, “INSERT has more expressions than target columns”. The projection names 24 columns and 25 placeholders, and supplies 24 values. No financial record or transaction was created. The earlier baseline correctly identified this defect but had not verified it on a database. |
| `npm run migrate` on second database, then `./node_modules/.bin/esbuild lib/pilot-server/http.ts --bundle --platform=node --packages=external --format=esm --outfile=.phase1-handler.mjs` | Exit 0 for both. Bundling enabled native Node to invoke the unchanged framework-independent pilot request handler with PostgreSQL, including its extensionless imports. |
| `node --input-type=module` calling that handler with real `Request` objects | Three synthetic accounts registered (201). Created (201) and published (200) the external task from `tests/unit/marketplace.test.ts`, with `maxSubmissions: 1`, a new deadline and no invitations. Concurrent POSTs to the task's `reserve` action from different operators yielded **200 / 409**. Winner's `release-reservation` returned **200** and its subsequent `reserve` returned **503**. The unique constraint covers the released row too. No repository was fetched or submission executed. This exercise covered a pilot operator race, not independent funded competition. |

## Checks intentionally outside this run

- The package has **no** `test:workflow`, `test:evidence:container` or `test:backup` npm aliases. The corresponding standalone scripts are present. The evidence smoke was run directly. `scripts/vector-workflow-smoke.mjs` calls `deploy-local.mjs`, deploys contracts, sends transactions and changes chain time. The audit excluded deployment. The historical [local workflow report](validation/local-workflow.json) covers a different application wiring and designated-agent flow.
- `scripts/vector-backup-smoke.mjs` requires an already populated workflow/evidence database, uses a separate restore target and exercises database replacement/restore behavior. No user database was selected, no destructive restore performed, and no new populated workflow was generated. The [historical restore report](validation/local-backup.json) is evidence for that earlier drill only.
- `scripts/vector-container-smoke.mjs` is a packaging/nested-worker check that mounts the Docker control socket. The audit ran the reference verifier isolation smoke directly. It did not run arbitrary user code, build a release image, exercise legacy remote-repository fetch, or validate the whole deployment. Current Dockerfile packaging omissions are recorded in the architecture audit.
- Live Base Sepolia settlement, third-party wallet interaction, real SMTP delivery, genuinely separate reviewers and independent-machine replay remain unverified. No chain keys, tickets to a running environment or external accounts were needed or requested. `docs/validation/` snapshots, mock receipts and synthetic browser fixtures are not substitutes for these demonstrations.
