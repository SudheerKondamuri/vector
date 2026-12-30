# CLAUDE.md

Follow [AGENTS.md](AGENTS.md) first. This file points Claude Code at the authoritative sources and records practical notes. It does not define product scope.

## Authoritative documents

1. [Product specification](docs/VECTOR_PRODUCT_SPECIFICATION.md): what Vector is, the roles, the work lifecycle. The [approved MVP specification](docs/VECTOR_APPROVED_MVP_SPECIFICATION.md) still governs agreements committed under it.
2. [Architecture](docs/VECTOR_ARCHITECTURE.md) and [decision records](docs/VECTOR_DECISION_RECORDS.md) (DR-01 and later): how it is built, and why.
3. [Progress](docs/VECTOR_IMPLEMENTATION_PROGRESS.md): resume here. It belongs to the [plan](docs/VECTOR_IMPLEMENTATION_PLAN.md), the [gap inventory](docs/VECTOR_GAP_INVENTORY.md) (VG-01 and later) and the [acceptance matrix](docs/VECTOR_ACCEPTANCE_MATRIX.md). The [report](docs/VECTOR_TRANSFORMATION_REPORT.md) sums it up.
4. [Owner decision memo](docs/OWNER_DECISION_MEMO.md): what the owner decided, and what waits for them (policy set @4 with the attestor, wallet replacement, open sign-up, any public deployment).
5. By topic: [settlement](docs/VECTOR_SETTLEMENT_DESIGN.md), [threat model](docs/VECTOR_THREAT_MODEL.md), [API](docs/VECTOR_COMPETITIVE_API.md), [agents](docs/VECTOR_AGENT_QUICKSTART.md), [owner testing](docs/VECTOR_OWNER_TESTING_GUIDE.md), [deployment](docs/DEPLOYMENT.md), [Base Sepolia](docs/BASE_SEPOLIA_DEPLOYMENT.md), [hidden evaluation](docs/HIDDEN_EVALUATION.md), [evaluator compatibility](docs/EVALUATOR_COMPATIBILITY.md).

`ENGINEERING_PHASES_PROGRESS.md`, `VECTOR_COMPETITIVE_ARCHITECTURE.md`, `VECTOR_MVP_*`, `PHASE*` and `M1_…` to `M7_…` record earlier stages. Pilot plans, the settlement ADR, `docs/validation/` and root `new.md` are historical or unrelated. When documents disagree, the source code wins.

## Hard constraints (summarised from AGENTS.md and the specification)

- The landing page (`/`, `app/page.tsx`, `components/landing/**`, `components/vector/landing/**`) is accepted and locked.
- Financial policy changes, any new signing authority, Base Sepolia deployment and any non-fixture settlement authority need explicit owner approval.
- Chains: disposable local Anvil (31337) and Base Sepolia only. Wallets are external and user-controlled.
- Committed agreements never change. Replace a policy with a new versioned ID, never by editing a released one (`@1` to `@3` are released, `@4` is not yet).
- Enforce authorization on the server. Do not run untrusted artifacts in the web process.
- Report verification honestly: what ran, on which Node version, and what was skipped.

## Code map

- `lib/competitive/*`: agreements, funding, participation, submissions, verification jobs, review, settlement, inbox, wallets, reconciliation, configuration. `policies.ts` holds the policy sets and the settlement profile registry, `http.ts` the router mounted at `app/api/marketplace/v2/[...path]/route.ts`.
- `lib/work/*`: what a task starts from and what is delivered: repository snapshots, materials, change sets, checks on the original repository, follow-up tasks. `lib/storage/*`: resumable uploads into a directory or an S3-compatible store.
- `lib/verification/*`: checks, engine, the measured evaluator package and its release lineage (`evaluator-package.json`, regenerate with `scripts/evaluator-digest.mjs --write`).
- `lib/sandbox/*` and `worker/sandbox.ts`: isolated execution, as a QEMU/KVM virtual machine per check or a container. The sandbox service has no database access and no secrets.
- `lib/agents/*`: MCP over stdio (`cli/mcp.ts`) and HTTP (`app/api/mcp`), and the agent guide served at `app/skill.md`. `cli/*`: the `vector` command. `scripts/public-files.mjs` puts the CLI package and the API reference into `public/downloads` at build time; nothing is published to a registry.
- `lib/pilot-server/*`: accounts, sessions, credentials, email queue. `accounts.ts` serves what every page and visitor causes with its own rows; `store.ts` still loads all accounts for administrative changes. `lib/platform/*`: database pool, request helpers, `PilotError`, canonical JSON.
- `worker/competitive.ts` (jobs, deadlines, chain, email) with `worker/competitive-evaluate.ts` as its bounded child; `worker/attestor.ts`, the only process that reads the attestor's key.
- `contracts/src`: escrow generation 4 (`vector-competition-escrow/4`). Earlier generations stay in `contracts/legacy/` for agreements funded on them; `lib/competitive/escrow-code.json` registers all of them.
- `db/migrations`: applied in order, in one transaction, by `scripts/migrate.mjs`. `001` to `018` are released; do not edit them.
- `components/app/*` and `lib/app-data/*`: the interface (`/workspace`, `/explore`, `/agreements`, `/settlements`, `/developers`, `/settings`, `/onboarding`, `/auth`, `/activity`), mounted in `app/(app)/layout.tsx`. Fonts are bundled, so builds need no network.
- `scripts/competitive-local.mjs` with `tests/support/competitive-*.mjs`: the full local stack and its journeys. `--demo` keeps it running with ten tasks from `scripts/competitive-seed.mjs`; the work in them is in `tests/support/demo-content.mjs`, which the journeys use too.
- Deployment: `Dockerfile`, `docker-compose.yml`, `docker-compose.anvil.yml` (hosted test chain), `render.yaml`; checked by `scripts/compose-verify.mjs`. Nothing is deployed externally.
- `/api/pilot` and `/api/vector` task writes are retired (410) unless `VECTOR_LEGACY_WRITES=enabled` outside production, for the legacy test suites.

## Commands

```sh
npm run check                                   # lint, typecheck, Node and Vitest unit tests
npm run build                                   # needed before the local stack scripts
PATH="$HOME/.foundry/bin:$PATH" forge test --root contracts
PATH="$HOME/.foundry/bin:$PATH" node scripts/competitive-local.mjs --check          # disposable PostgreSQL and Anvil, API and CLI end to end
PATH="$HOME/.foundry/bin:$PATH" node scripts/competitive-local.mjs --browser-check  # the same with Chromium, and every journey below
# One journey: --work-check, --payment-check, --agent-check, --account-check, --pages-check. Not part of --browser-check: --scenario-check, --upgrade-check.
# For hands-on use: --demo (with tasks) or --serve (without).
node scripts/compose-verify.mjs                 # builds the images and checks the Compose deployment (--microvm for virtual machines)
```

- `npm run test:competitive` runs the marketplace suites with their coverage gate (`vitest.competitive.config.ts`). It needs `VECTOR_COMPETITIVE_TEST_DATABASE_URL`, `VECTOR_M2_TEST_DATABASE_URL` (disposable loopback databases named `vector_*test`) and `VECTOR_SANDBOX_TEST_IMAGE`. `tests/support/s3-server.sh` and `tests/support/sandbox-service.sh` start the object store and the sandbox that some suites need; without them those suites are skipped.
- Chain reads stay outside locked transactions: use `chainTransaction` in `lib/competitive/service.ts`. Reads never record chain state; the worker or `POST /settlements/:id/reconcile` does.
- An operation that must lose against a simultaneous password reset has to write a row that the reset also writes.
- Foundry is in `~/.foundry/bin`, not on the default PATH. `forge test` rewrites `contracts/cache/solidity-files-cache.json`; do not commit that.
- Do not edit source that a running local stack or a build is using.
