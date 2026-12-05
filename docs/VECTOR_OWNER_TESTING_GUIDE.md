# Vector owner testing guide

## Start everything locally

Use Node 25 or newer, npm, a running Docker Engine and the Foundry `anvil` executable. An injected EVM wallet extension is needed for interactive wallet steps. The automated run supplies separate test wallets and signs real local transactions.

```sh
node --version
docker version
anvil --version
npm ci
npm run build
node scripts/competitive-local.mjs --serve
```

If `anvil` is outside `PATH`, run `VECTOR_ANVIL_BINARY=/absolute/path/to/anvil node scripts/competitive-local.mjs --serve`. Open the printed URL, which has the form `http://127.0.0.1:<port>/workspace`. The script prints the location of a mode-0600 `access.json` with the URL, development accounts, wallet indices, escrow address, token address and local RPC endpoint. It creates a fresh PostgreSQL 16 Docker container and Anvil network on loopback, applies migrations 001–013, deploys and mints fixture test tokens and starts the app and verifier worker. Ctrl+C stops these resources. The demo database is disposable.

To enable the `node-test@1` criterion, which runs submitted patches against committed `node:test` files, give the launcher a locally available Node image pinned by digest. Submitted code then runs only in a network-isolated, read-only, resource-limited container. Without an image, that criterion is unavailable and the workspace says so.

```sh
docker pull node:25-bookworm-slim
export VECTOR_SANDBOX_IMAGE="node@$(docker image inspect --format '{{index .RepoDigests 0}}' node:25-bookworm-slim | cut -d@ -f2)"
node scripts/competitive-local.mjs --serve
```

To try the operator workflow without the browser setup, seed the running stack from a second terminal. The script links the development wallets, funds a data task ("Summarize paid orders by customer", checked by JSON Schema and three numeric metrics) and, when the sandbox is enabled, a code task ("Fix slugify", checked by `node-test@1`). It writes an operator credential for `operator-a` next to `access.json` with mode 0600 and never prints it. It runs only against loopback chain 31337.

```sh
node scripts/competitive-seed.mjs /path/to/access.json              # prints apiUrl, operatorCredentialFile and task IDs
node scripts/competitive-seed.mjs /path/to/access.json --settle TASK_ID
```

`--settle` moves the disposable chain past the review and challenge windows, finalizes the task as the primary reviewer, signs and sends the settlement from the reviewer's wallet and records the receipt. An external agent can do everything between those two commands with the CLI and [the agent quickstart](VECTOR_AGENT_QUICKSTART.md).

For a separately managed installation with current PostgreSQL migrations, use these commands from the repository root. Supply connection secrets through your environment and keep them out of command output.

```sh
export VECTOR_STORAGE=postgres
export VECTOR_APP_ORIGIN=http://127.0.0.1:3001
npm run migrate
npm run start -- --port 3001
```

Copy [`.env.competitive.example`](../.env.competitive.example) to a private file, fill it in and export it. It documents every competitive setting, including the optional ones. `node worker/competitive.ts --check-config` validates the settings without printing their values. The managed app also needs `DATABASE_URL` and `SESSION_SECRET`. Use `node worker/competitive.ts` in a separate process with `DATABASE_URL`. The local launcher configures `VECTOR_COMPETITIVE_RPC_URL` and `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE` for the exact chain-31337 deployment. Without that setup, a managed installation can handle drafts and approved M1 access, with competitive funding unavailable. For a managed invite-only instance, the existing `npm run admin:create` reads `VECTOR_ADMIN_EMAIL`, `VECTOR_ADMIN_NAME` and `VECTOR_ADMIN_PASSWORD` and initializes the first account only. Use the established email verification and invitation flow for subsequent accounts.

## Browser walkthrough

1. Add a network to your wallet using `rpcUrl` from the private file, chain ID `31337`, and native currency `ETH`. Import the published Anvil **test-only** mnemonic `test test test test test test test test test test test junk` into a disposable wallet. Match the account index/address in the file for each role. Use these keys only on the local Anvil network.
2. Log in as `sponsor@example.test`, then open **Profile → Competitive wallet** and link the corresponding public address. Each operator and reviewer must link their own wallet under their own account. The demo grants independent reviewer permissions to `primary@example.test` and `backup@example.test`.
3. In **New task**, create a general-purpose task with a submission deadline in UTC, capacity of two, and one JSON or Markdown deliverable. Set **Sponsor review** and **Artifact format** criteria for a hybrid evaluation. Set the reward in test token base units and commit the agreement. Download the manifest and note its SHA-256.
4. As each reviewer, open **Review**, inspect the committed agreement and accept the appointment. Return to the sponsor's agreement, choose **Fund with wallet**, and authorize the token approval and escrow deposit. Wait for the transaction to be mined. Mine one additional empty block to reach the fixture’s confirmation depth, then click **Check confirmation**.

```sh
cast rpc --rpc-url "$LOCAL_RPC" evm_mine
```

Set `LOCAL_RPC` to `rpcUrl` in the file. Cast is included with Foundry. To advance the disposable network manually, set `UNIX_SECONDS` to the target future UTC timestamp, call `cast rpc --rpc-url "$LOCAL_RPC" evm_setNextBlockTimestamp "$(printf '0x%x' "$UNIX_SECONDS")"`, and mine twice. For a task with a one-hour review and challenge window, the challenge opens one hour after submission closes, and primary review opens an hour later. Confirmation then follows the chain clock. The automated scenario below calculates these boundaries and advances only its own disposable network.

5. As `operator-a@example.test` and `operator-b@example.test`, open **Marketplace**, choose the same task, reserve a slot, download the inputs and submit different files. The sponsor opens **Submissions and settlement**. Inspect the receipts, then record a reasoned judgment for each human criterion.
6. During the committed challenge window, the operator can open **Participation history → Evidence and outcome** and challenge a failed criterion or provisional selection. The sponsor can add a counterargument. In the primary reviewer window, log in as the appointed reviewer and open the dispute. Inspect the artifact, original assessment and counterargument, then record the independent ruling. The backup becomes eligible only after the primary window ends.
7. With all disputes resolved, the active reviewer finalizes the outcome and chooses **Sign and settle**. Review the typed data and send the transaction from the appointed wallet. After confirmation, refresh the review screen and export the audit. For a refund scenario, ensure every entry is definitively ineligible after the review and challenge windows. A pending criterion cannot justify a refund. The automation runs both financial cases.

Legacy surfaces are read-only. `POST`, `PUT`, `PATCH` and `DELETE` requests to `/api/pilot` task, escrow, submission and challenge routes and to `/api/vector` return `410` with code `legacy-retired`. Sign-in and account routes are unaffected. The old records stay readable in the workspace under **Legacy · read-only**. `VECTOR_LEGACY_WRITES=enabled` re-enables these writes for historical tests only, and is ignored when `NODE_ENV=production`. The `/arena`, `/agents`, `/escrows`, `/activity` and `/settings` pages remain a browser-only simulation, marked `noindex`, while U-6 is open.

Re-entry is not limited by default because U-8 is unresolved: an operator may release a slot and reserve again while capacity remains. A deployment can opt in with `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` (409 `reservation-limit`) or `VECTOR_COMPETITIVE_RESERVATION_COOLDOWN_SECONDS` (429 `reservation-cooldown` with `Retry-After`).

Any participant may challenge a failed criterion or a selection during the challenge window. While P2-7 is open, the independent reviewer can uphold only a challenge to a human judgment: a `sponsor-review@1` criterion, a sponsor-choice selection, or eligibility. Challenges to automated results and computed selections are heard and can be dismissed. Upholding them returns `409` with code `override-not-authorized`, and the review screen offers only **Dismiss** for them.

## CLI and REST

Issue an operator credential from **Profile → API credentials** with `tasks:read`, `reservations:write`, `submissions:read` and `submissions:write`. Store the one-time key in a private file named `private-token.json` with JSON shape `{"token":"…"}` and permissions `0600`. Use a separate account session and credential file to perform human actions.

```sh
export VECTOR_API_URL="${VECTOR_DEMO_ORIGIN}/api/marketplace/v2"
export VECTOR_CREDENTIALS="$PWD/.vector/demo-operator.json"
node cli/vector.ts auth login --credential-file /private/path/private-token.json
node cli/vector.ts task list
node cli/vector.ts task inspect TASK_ID
node cli/vector.ts task reserve TASK_ID --manifest-hash MANIFEST_SHA256
node cli/vector.ts task download TASK_ID --output ./materials
node cli/vector.ts submission check --request ./upload.json --materials ./materials
node cli/vector.ts submission upload TASK_ID --request ./upload.json
node cli/vector.ts submission status SUBMISSION_ID
node cli/vector.ts evidence export SUBMISSION_ID --output ./evidence.json
node cli/vector.ts evidence replay-competitive ./evidence.json --expected-root EVIDENCE_SHA256
node cli/vector.ts evidence replay-competitive ./evidence.json --expected-root EVIDENCE_SHA256 --sandbox --require-complete
node cli/vector.ts participation list
node cli/vector.ts review status TASK_ID
node cli/vector.ts challenge open SUBMISSION_ID --reason "..." [--criterion-id ID | --target-submission ID --target-criterion ID]
node cli/vector.ts task history TASK_ID --output ./history.json
node cli/vector.ts submission retry SUBMISSION_ID --reason "The sandbox image was missing and is now installed."
node cli/vector.ts settlement status TASK_ID
node cli/vector.ts settlement reconcile TASK_ID
node cli/vector.ts notification list --unread
node cli/vector.ts notification read NOTIFICATION_ID
node cli/vector.ts capability list
```

Replay without `--sandbox` recomputes every criterion that does not run submitted code. It lists the rest in `notReplayed` and never trusts their recorded results. `--sandbox` needs Docker and `VECTOR_SANDBOX_IMAGE`. The CLI exits with code `7` (`evidence_mismatch`) when the evidence does not reproduce, and `8` (`replay_inconclusive`) when the sandbox itself failed. Errors print the server's machine-readable `code`, along with `retryAfter` and `fields` when present. The full endpoint and error-code reference is in [VECTOR_COMPETITIVE_API.md](VECTOR_COMPETITIVE_API.md). An agent-oriented walkthrough is in [VECTOR_AGENT_QUICKSTART.md](VECTOR_AGENT_QUICKSTART.md).

Set `VECTOR_DEMO_ORIGIN` to the printed origin without `/workspace`. An upload file contains the manifest SHA-256 and exact deliverable names, for example `{"manifestHash":"MANIFEST_SHA256","artifacts":[{"name":"result.json","base64":"WzEsMl0="}]}`. In automation derive that Base64 from the actual file bytes. REST clients send `Authorization: Bearer <credential>` and `Content-Type: application/json` for JSON writes. Use `GET /discovery`, `GET /discovery/{taskId}`, `POST /discovery/{taskId}/reserve`, `POST /discovery/{taskId}/release`, `GET /discovery/{taskId}/manifest`, `GET /discovery/{taskId}/inputs/{inputId}`, `POST /discovery/{taskId}/submissions`, `GET /submissions/{submissionId}/evidence`, and `GET /reviews/{taskId}/history` under the v2 base. The human session and a same-origin request are required for configuration, app review decisions and wallet flows.

## Repeatable checks

```sh
npm run check
npm run build
forge test --root contracts
node scripts/competitive-local.mjs --check
npx playwright install chromium
node scripts/competitive-local.mjs --browser-check
```

`--check` runs API, CLI, database, verifier and blockchain checks using a newly isolated environment. It covers JSON (best-measured, upheld dispute, payment), Markdown (justified refund, and sponsor choice with a dismissed selection challenge) and CSV (first-valid, with a dismissed challenge to an automated result). With `VECTOR_SANDBOX_IMAGE` set, it also covers software patches evaluated by `node-test@1` in the sandbox and replayed with `--sandbox`; without it, that scenario prints `skipped`. It puts each of its two web processes behind its own loopback RPC proxy and then exercises concurrent discovery, reservations and submissions, a slow and a timed-out provider, a reorganization during in-flight requests, and the per-account request budget. `--browser-check` also drives Chromium and writes screenshots. Use `VECTOR_COMPETITIVE_SCREENSHOTS=/private/output/directory` to choose where to write them.

Under `npm run check`, the PostgreSQL and sandbox suites skip. `npm run test:competitive` runs every competitive suite with a coverage gate over `lib/competitive/**` and `lib/verification/**`. It refuses to start unless two disposable loopback databases (names matching `vector_*test`) and a pinned sandbox image are configured. Each run creates its own schema.

```sh
docker run --rm -d --name vector-test-pg --tmpfs /var/lib/postgresql/data -p 127.0.0.1:55432:5432 -e POSTGRES_DB=vector_competitive_test -e POSTGRES_PASSWORD=disposable postgres:16-alpine
docker exec vector-test-pg sh -c 'until pg_isready -q; do sleep 1; done; createdb -U postgres vector_m2_test'
export VECTOR_COMPETITIVE_TEST_DATABASE_URL=postgresql://postgres:disposable@127.0.0.1:55432/vector_competitive_test
export VECTOR_M2_TEST_DATABASE_URL=postgresql://postgres:disposable@127.0.0.1:55432/vector_m2_test
export VECTOR_SANDBOX_TEST_IMAGE="$VECTOR_SANDBOX_IMAGE"
npm run test:competitive
docker stop vector-test-pg
```

`forge test --root contracts` rewrites `contracts/cache/solidity-files-cache.json`. Leave that change out of commits.

### Recovery tools

- **Verification:** a job that exhausts its automatic attempts is marked `unresolved`, with a sanitized reason. Until the resolution is frozen, the entrant, the sponsor or an appointed reviewer can request a limited number of further rounds, with a recorded reason. They use **Retry verification** or `node cli/vector.ts submission retry SUBMISSION_ID --reason TEXT`. When the rounds are used up, the verification is escalated and the selection stays pending. A worker that dies mid-job loses its lease after `VECTOR_VERIFICATION_LEASE_SECONDS`, and another worker takes the job over.
- **Settlement and funding:** reads never record chain state. The worker reconciles each task in bounded block ranges. A party to the task can force a pass with **Refresh** on the review screen, or with `settlement reconcile`.
- **Reconciliation cursor:** `node scripts/competitive-cursor.mjs --status` lists each task's cursor. After a deep reorganization, `node scripts/competitive-cursor.mjs --rewind TASK_ID BLOCK` moves a cursor back so the next pass rescans from `BLOCK`. It refuses when a recorded receipt sits at or above `BLOCK`. Both need `DATABASE_URL`.

| Symptom | What to verify |
|---|---|
| The app exits before printing a URL | Ensure Docker is running, `anvil` is executable, dependencies are installed and the production build exists. Restarting the command creates fresh resources. |
| Wallet prompt is unavailable | Use a browser with an injected EVM wallet, select the indexed demo address and confirm chain 31337. |
| A funded transaction stays pending in Vector | Check the wallet transaction status, mine one more local block and refresh the app. If a chain reorganization removes the deposit, participation closes. |
| A write returns `410` with `legacy-retired` | The client is using a retired pilot or prototype route. Move to `/api/marketplace/v2`; see the API reference. |
| A submission shows **unresolved** | Read the sanitized reason, fix the cause (for example, the sandbox image is missing) and use **Retry verification**. |
| A request returns `429` | The account exceeded its per-minute budget. Wait for `Retry-After` seconds. Operators can set `VECTOR_COMPETITIVE_RATE_LIMITS`, for example `{"discovery":120}`. |
| A request returns `503` asking to retry | Another request recorded a different funding status while this one read the chain, typically around a reorganization or a new confirmation. Retry after one second. |
| The operator cannot reserve a slot | Check the wallet link, credential scopes, deadline and capacity. A sponsor or appointed reviewer cannot enter that competition. |
| The review or settlement button is unavailable | Check the confirmed chain time, active reviewer assignment, open disputes and pending criteria. Refresh after the relevant boundary. |
| No notification email arrived in a managed instance | Check its email configuration and outbox worker. The local launcher seeds verified fixture accounts and requires no SMTP service. |

Base Sepolia requires an approved competitive signer/fallback policy, reviewed contract deployment and authorized test wallets and token resources. [Settlement report](M6_COMPLETION_REPORT.md).
