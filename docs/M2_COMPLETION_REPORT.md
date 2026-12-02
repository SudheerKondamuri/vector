# M2 completion report

Implemented and verified on 2026-12-02. M2 delivers private competitive task agreements in `/workspace` and closes new participation through the legacy pilot. The approved landing page, M1 credential management and reviewer grants remain available.

## Sponsor workflow

1. Sign in with a verified account and choose **New task** in the workspace. Save a private draft and edit its brief, deliverables, criteria, capacity, timing, reviewers, selection rule and reward.
2. Attach UTF-8 JSON or a unified diff. Each draft accepts up to 16 files, 1 MiB per file and 4 MiB in total. Files are stored and downloaded as inert bytes. A diff can target any project language. There is no archive extraction or attachment execution.
3. With a deployment settlement profile configured and two distinct active reviewers appointed, commit the agreement. The task shows **Awaiting funding** and offers a manifest download. The canonical JSON records the exact input hashes, terms, reviewer IDs, ordering rules and settlement profile. The input and manifest bytes are immutable.
4. Choose **Abandon commitment**, then **Confirm abandonment**. The sponsor can still download the manifest and inputs. Abandonment records a lifecycle event and preserves the original bytes and hash. Duplicate abandonment is safe to retry.

Competitive discovery, reservations and submissions are closed in every M2 state. The legacy pilot also returns an empty discovery list and rejects publish, reserve and submit with HTTP 410. The **Pilot records** view preserves authorized access to historical briefs, existing submissions, evidence and ledger records. Existing participants can access historical materials and release old reservations where authorized. The separate funded policy prototype retains its M1 workflow.

## API and storage

Competitive routes are relative to `/api/marketplace/v2`. Requests require a verified human session and owner access. Mutations also check the request origin. Administrator and restricted agent credentials confer no access to someone else's competitive task.

| Method and path | Behavior |
|---|---|
| `GET`, `POST /tasks` | List the sponsor's tasks and create a private draft. |
| `GET`, `PATCH /tasks/{id}` | Inspect the task or replace editable draft fields. |
| `POST /tasks/{id}/inputs` | Attach `application/octet-stream` with `X-Vector-Input-Name` and `X-Vector-Input-Format` (`json` or `unified-diff`). |
| `GET`, `DELETE /tasks/{id}/inputs/{inputId}` | Download exact bytes or remove a draft attachment. |
| `POST /tasks/{id}/commit`, `POST /tasks/{id}/abandon` | Commit a complete draft or abandon an unfunded commitment. Send `{}` as the JSON body. |
| `GET /tasks/{id}/manifest` | Download the original canonical UTF-8 JSON with its SHA-256 in `X-Vector-Manifest-SHA256`. |

Send `If-Match: "<revision>"` for draft edits, attachment changes and commitment. A stale revision returns 409. The CLI verifies the downloaded digest and saves the same bytes using a human account session scoped to the v2 endpoint. Use a private request file for account login and a separate credential store if you already use the CLI with M1 credentials.

```sh
export VECTOR_API_URL=http://127.0.0.1:3001/api/marketplace/v2
export VECTOR_CREDENTIALS="$PWD/.vector/m2-sponsor-auth.json"
node cli/vector.ts account login --request /path/to/private-login-request.json
node cli/vector.ts task manifest TASK_ID --output ./manifest.json
```

Migration `003_competitive_agreements.sql` adds separate PostgreSQL tables for tasks, inputs, manifests and audit events. It leaves legacy tables and historical commitments in place. A task row lock serializes edits, uploads and commitment, and database triggers reject changes to sealed terms, inputs, manifests and audit records. PostgreSQL computes the manifest SHA-256 from the stored bytes. These checks cover routine database writes. Database owners and migration administrators retain control of the schema.

## Verification

Ran on Node 25.6.1 with disposable PostgreSQL 16 and an isolated app build. The browser and database tests used a synthetic settlement profile to exercise commitment, with no chain connection.

| Check | Result |
|---|---|
| `npm run check` | ESLint and TypeScript passed. Four Node tests and 416 Vitest tests passed. The two PostgreSQL tests were skipped in this run and executed separately. |
| `npm run build` | Production build passed. |
| `npm run migrate` | Applied migrations 001–003 to a fresh database. Rerunning applied no changes. The PostgreSQL suite also checked migration of an existing M1 state. |
| `npm run test:unit -- tests/unit/competitive-agreements.test.ts` with `VECTOR_M2_TEST_DATABASE_URL` | Two passed. Covered JSON and a Python patch, exact input and manifest bytes, CLI export, immutability against direct SQL writes, edit/commit concurrency, ownership and credential boundaries, invalid uploads, same-origin checks and commitment without a configured profile. |
| `npm run test:e2e -- tests/e2e/competitive-agreement.spec.ts tests/e2e/marketplace-access.spec.ts tests/e2e/workspace.spec.ts` | Eight passed across desktop and mobile Chromium. Covered the sponsor flow through abandonment and matching downloads, M1 credentials and reviewer grants, landing-to-workspace signup and login, and authorized access to a legacy draft with intake closed. |

The PostgreSQL integration suite requires an empty loopback database named `vector_m2_*test`. For the browser suite, apply migrations to a separate empty loopback `vector_m2_browser_test` database, set `VECTOR_M2_BROWSER_DATABASE_URL` to its URL and run `node tests/support/m2-browser-db.mjs` before Playwright. Install Chromium with `npx playwright install chromium`. With the default test port, the browser run uses the following fixture-only environment.

```sh
export VECTOR_APP_ORIGIN=http://127.0.0.1:3101
export VECTOR_COMPETITIVE_SETTLEMENT_PROFILE='{"id":"fixture-only","version":1,"chainId":31337,"contractAddress":"0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","tokenAddress":"0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","payoutRule":"Synthetic test payout rule","refundRule":"Synthetic test refund rule","escalationRule":"Synthetic test escalation rule"}'
```

Dedicated database checks and fixture behavior are in the [PostgreSQL test](../tests/unit/competitive-agreements.test.ts) and [Playwright configuration](../playwright.config.ts).

The scoped browser run covers the M2 workspace and the M1 Profile surface. Historical policy-browser route drift and the legacy Foundry invariant recorded in the Phase 1 baseline remain outside that run. No live deployment, wallet transaction or testnet operation took place. [Phase 1 test baseline](PHASE1_TEST_BASELINE.md).

## Settlement dependency and milestone boundary

`VECTOR_COMPETITIVE_SETTLEMENT_PROFILE` is deployment configuration. It supplies a versioned profile ID, chain ID, contract and token addresses, and explicit payout, refund and escalation rules. M2 supplies no default. Leaving it unset permits drafting and blocks commitment. The synthetic profile used in verification does not settle the outstanding terminal fallback and settlement authority decisions (U-1 and U-2). Production use of a profile requires the approved policy and corresponding test-only deployment design. [Approved MVP specification](VECTOR_APPROVED_MVP_SPECIFICATION.md).

The agreement can declare sponsor review or artifact format/integrity checks. It supports committing first-valid and sponsor-choice selection rules. Best-measured remains draft-only until a versioned method supplies a supported metric. M2 neither runs those checks nor selects winners. Funding confirmation, opening competition, reservations, agent artifact submissions, reviewer consent and wallet binding, adjudication, and payouts or refunds remain later milestones. [Implementation roadmap](VECTOR_MVP_IMPLEMENTATION_ROADMAP.md).
