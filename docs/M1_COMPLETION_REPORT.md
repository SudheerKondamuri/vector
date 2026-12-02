# M1 completion report

**Scope on 2026-12-02.** M1 adds restricted credentials for external marketplace clients and explicit reviewer authorization. The mounted workspace exposes both features under **Profile**. A verified user can issue, inspect and revoke credentials. A verified administrator can grant and revoke reviewer eligibility from the same page.

**M2 compatibility note.** The CLI and API credential lifecycle remains available. Legacy pilot discovery and new participation closed in M2. Historical records remain accessible as permitted, and the funded policy prototype retains its separate workflow. [M2 completion report](M2_COMPLETION_REPORT.md).

## Authentication and participation

- A human session uses the existing opaque session cookie. Issuing or revoking credentials, changing account or wallet settings, managing reviewer grants, funding work, and authorizing settlement require a human session and the appropriate resource role.
- An external client sends `Authorization: Bearer vec_ext_<secret>`. The API resolves the owning verified account, checks the credential's scopes, expiry and revocation, then checks resource ownership. An Authorization header determines the request's principal even if a session cookie is also present. Invalid, expired, revoked and legacy bearer credentials receive 401. A valid credential without permission for the action receives 403.
- A credential secret contains 32 cryptographically random bytes. The issue response returns it once with a private, non-cacheable response. The store keeps a SHA-256 digest and the short display prefix. List and status responses contain metadata only. Expiry defaults to 30 days with an allowed range of 1–90 days. Revoking one key leaves other keys usable. Password recovery revokes that account's keys as well as its sessions.
- The owning account is the participant. Several keys can represent several tools without changing the account's existing reservation, submission or artifact permissions. The pilot retains its existing cap and re-entry behavior. The policy prototype still uses a designated account. The owner will decide the new competitive entry and re-entry limits before those mechanisms are implemented.
- The legacy `vec_` token family is retired in both routers. Existing hashes remain historical data. Existing browser sessions and CLI account sessions retain their account functions. External integrations must obtain a new `vec_ext_` credential.

## Credential API and CLI

Manage credentials from **Workspace → Profile → API credentials** or with a signed-in human session using `GET /api/pilot/auth/api-tokens`, `POST /api/pilot/auth/api-tokens` and `POST /api/pilot/auth/api-tokens/{id}` to revoke. For creation send a label, an explicit scope array and optionally `expiresInDays`. A restricted client can check its own credential ID, scopes and expiry at `GET /api/pilot/auth/credential`.

| Scope | Pilot REST operations available to the owning account |
|---|---|
| `tasks:read` | `GET /marketplace/tasks`, `GET /tasks/{id}` and `GET /tasks/{id}/materials`. Discovery exposes published eligible briefs and the authorized input description. The reference fixture includes its source. External pilot briefs supply their pinned repository pointer. |
| `reservations:write` | `POST /tasks/{id}/reserve` and `POST /tasks/{id}/release-reservation`, each with an empty JSON object. |
| `submissions:write` | `POST /tasks/{id}/submissions` with `patch`, `baseCommit`, `method`, `computeUsd` and `effortMinutes`. |
| `submissions:read` | `GET /submissions/{id}`, `GET /submissions/{id}/artifact` and `GET /submissions/{id}/evidence` for the account's own submissions. Evidence still processing returns 409 from the evidence endpoint. |

Paths in the table are relative to `/api/pilot`. Human sponsors retain their existing authorized inspection. Their restricted credentials cannot use sponsor authority to inspect competing artifacts. The policy API at `/api/vector` offers equivalent limited operations for the designated participant of the existing prototype. Its reservation route returns an unsigned plan for the committed wallet. General transaction planning, broadcast recording, evidence import and challenge decisions require a human session. A verified account and credential are sufficient for pilot marketplace access. Existing policy task appointments use the prototype’s wallet profiles.

From a Vector checkout on Node 25 or later, run the following commands. Supply the key from a private JSON issue-response file with permissions `0600`, from standard input, or through the runtime's secret store via `VECTOR_TOKEN`. For automation using `VECTOR_TOKEN`, set `VECTOR_API_URL` to the intended deployment. The CLI stores configured credentials in a mode-0600 file, scoped to the chosen endpoint. Use separate `VECTOR_CREDENTIALS` files for the administrator, a human account session, or different external clients.

```sh
node cli/vector.ts auth login --api https://vector.example --credential-file ./private-credential.json
node cli/vector.ts auth status
node cli/vector.ts task list
node cli/vector.ts task inspect TASK_ID
node cli/vector.ts task reserve TASK_ID
node cli/vector.ts task download TASK_ID --output ./task-input
node cli/vector.ts submission create TASK_ID --artifact ./submission.patch --compute-usd 0 --effort-minutes 20
node cli/vector.ts submission status SUBMISSION_ID
node cli/vector.ts evidence export SUBMISSION_ID --output ./evidence.json
```

Replace `https://vector.example` with the workspace origin. To use the policy prototype, specify the explicit `/api/vector` URL during setup. The policy reservation command takes `--manifest-hash` and `--payout-address`. Its submission command accepts `--idempotency-key`. Wallet signing stays in a separate user-controlled wallet. `auth logout` removes the local credential file. Use Profile or human-session `token revoke` to invalidate the server credential.

## Reviewer authorization

Verified platform administrators grant reviewer permission to verified member accounts. The admin UI calls `GET/POST /api/pilot/admin/reviewers` and `DELETE /api/pilot/admin/reviewers/{userId}`. Grants and revocations retain the acting and target account IDs, timestamps and audit events. An administrator cannot grant reviewer authority to an administrator account.

A reviewer needs an active platform grant and a committed, non-conflicted task appointment. The policy API checks the assigned account and wallet against the sponsor, operator and other reviewer. A grant alone does not establish the absence of an off-platform affiliation. The committed conflict declaration and human vetting remain part of appointment. Both reviewers must still be eligible and have consented to the manifest before the app supplies a funding plan. A granted reviewer uses a human CLI session or API cookie, links their wallet through the existing signed profile challenge and consents to the committed assignment. At the active review stage, the policy API issues typed data for that reviewer to sign in their wallet.

Revocation blocks new verification attestations and adjudication plans and blocks the recording of new review transactions through Vector. It preserves historical decisions. If a case remains unresolved, the already appointed backup can act once the original primary stage ends, provided the backup still has an active grant and remains eligible. The existing committed windows and timeout govern the case. There is no new refund rule or administrative override. The old pilot dispute resolution endpoints return HTTP 410 because those cases have no independent appointment. Historical challenge and settlement records remain readable.

Review authorization in M1 applies at the **application/API boundary**. Existing immutable contracts still recognize the wallet authorities recorded at funding. A previously appointed wallet or already issued signature remains subject to the contract's own rules. The platform cannot withdraw on-chain authority from that wallet by changing an off-chain grant. The legacy contract likewise keeps its original sponsor permissions for direct on-chain calls. Any future competitive escrow needs an explicitly approved revocation and liveness policy before funding.

## Data and migration

`002_marketplace_access.sql` adds credential and reviewer collections to the existing transactional JSONB state. The JSON adapter supplies empty collections for older state files. The migration preserves historical credentials and decisions. A partial unique index keeps one active reservation per account and task without preventing a new reservation after the prior one was released. The pilot escrow projection now supplies one SQL expression per column so historical escrow records do not prevent later account or credential writes. Deploy the new application with the migration. Older binaries expect the pre-M1 payload shape and require a compatible backup if rolled back.

## Verification

Executed with isolated data and Node 25.6.1. The [Phase 1 baseline](PHASE1_TEST_BASELINE.md) remains the comparison point.

| Check | Actual result |
|---|---|
| `npm run check` | Passed ESLint and TypeScript, all 4 Node tests and 413 Vitest tests across 25 files. The seven reconciliation failures from Phase 1 were corrected by giving the relevant test fixture the store fields used by reconciliation. The intermittent Phase 1 descendant-process assertion passed in this run. |
| `npm run test:coverage` | Passed the configured coverage gate with 82.38% statements, 80.78% branches, 85.86% functions and 89.03% lines. The new credential/grant service had 93.06% statement and 85.54% branch coverage. These figures apply to the Vitest coverage configuration. |
| `npm run build` | Passed on the isolated copy. Legacy arena CSS still emitted Autoprefixer warnings. |
| `npm run test:e2e -- tests/e2e/marketplace-access.spec.ts` | 2/2 passed. Chromium desktop and mobile both exercised issuance, non-secret metadata, revocation, CLI guidance and administrator reviewer grants through the mounted workspace. |
| `npm run test:e2e -- tests/e2e/workspace.spec.ts --grep "reference patch runs real verification\|invited operators submit private patches\|no-improvement reference patch" --workers=2` | 6/6 passed. Desktop and mobile both completed real reference verification, private submission and external-report review, and failed verification followed by task closure. |
| `npm run migrate` twice on disposable PostgreSQL 16 with version 001 records, then HTTP-handler checks | Passed. The two new collections initialized, an existing human session remained valid and a retained legacy bearer returned 401. Two concurrent keys for one account shared one slot, a competing account was denied, and re-entry after release succeeded. PostgreSQL accepted the previously invalid escrow projection. A fresh Node process observed persisted revocation, a surviving credential and a reviewer grant. |
| `node scripts/vector-workflow-smoke.mjs` with disposable PostgreSQL, a digest-pinned verifier and loopback Anvil | Passed four existing policy scenarios with 27 confirmed transactions and eight restricted verifier runs. Scoped CLI operations and human-session transaction actions exercised the separate authorization boundaries. Scenarios covered release, failed-check refund, challenged review and the committed timeout. These used synthetic participants on chain ID 31337. |
| `forge test --root contracts -vv` | 31/31 passed on the M1 rerun. Contract source was unchanged. Phase 1 observed a failing legacy conservation invariant under its fuzz inputs. This green run does not establish that the earlier failure was repaired. |

Authorization tests cover cross-account credential management, same-account key rotation, expiry and revocation, scope enforcement, legacy bearer denial, private artifact and evidence denial for rivals, sponsor session access, recovery revocation, reviewer self-grant denial, administrator grant history, conflicting/revoked reviewer denial and transition to the committed backup stage. The original full browser suite had route/selector drift and policy fixture configuration failures in Phase 1. This milestone reran the applicable workspace paths. Public-chain deployment and reviewer revocation on chain remain outside the current application change.

## Files and next approval

- Auth, state and routing changed in `lib/marketplace-access.ts`, `lib/pilot-server/{auth,http,marketplace-access,service,settlement,store}.ts`, `lib/pilot-types.ts`, `lib/vector/{chain,http,reviewer,service}.ts` and `db/migrations/002_marketplace_access.sql`.
- CLI and workspace changes are in `cli/vector.ts`, `components/pilot/{marketplace-view,reviewer-permissions,settlement-panel,task-detail}.tsx` and `components/vector/settings.tsx`.
- Verification changes are in `scripts/vector-workflow-smoke.mjs`, `tests/e2e/marketplace-access.spec.ts` and `tests/unit/{account-lifecycle,api-tokens,challenges,settlement-api,vector-api,vector-chain,vector-cli}.test.ts`.
- Documentation changes are in `AGENTS.md`, `README.md`, the [approved specification](VECTOR_APPROVED_MVP_SPECIFICATION.md), [architecture audit](PHASE1_ARCHITECTURE_AUDIT.md), [implementation roadmap](VECTOR_MVP_IMPLEMENTATION_ROADMAP.md) and this report.

The recommended next milestone is M2, the versioned competitive agreement and artifact contract. It requires owner approval of initial formats, storage and committed rules. Approval is also needed for competitive account entry and renewal rules and, before any competitive escrow is funded, reviewer revocation at the settlement boundary and the terminal fallback. Agent registration, provider integrations, new verification methods, winner selection, competitive escrow and the full workspace redesign remain deferred.
