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

If `anvil` is outside `PATH`, run `VECTOR_ANVIL_BINARY=/absolute/path/to/anvil node scripts/competitive-local.mjs --serve`. Open the printed URL, which has the form `http://127.0.0.1:<port>/workspace`. The script prints the location of a mode-0600 `access.json` with the URL, development accounts, wallet indices, escrow address, token address and local RPC endpoint. It creates a fresh PostgreSQL 16 Docker container and Anvil network on loopback, applies migrations 001–007, deploys and mints fixture test tokens and starts the app and verifier worker. Ctrl+C stops these resources. The demo database is disposable.

For a separately managed installation with current PostgreSQL migrations, use these commands from the repository root. Supply connection secrets through your environment and keep them out of command output.

```sh
export VECTOR_STORAGE=postgres
export VECTOR_APP_ORIGIN=http://127.0.0.1:3001
npm run migrate
npm run start -- --port 3001
```

The managed app also needs `DATABASE_URL` and `SESSION_SECRET`. Use `node worker/competitive.ts` in a separate process with `DATABASE_URL`. The local launcher configures `VECTOR_COMPETITIVE_RPC_URL` and `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE` for the exact chain-31337 deployment. Without that setup, a managed installation can handle drafts and approved M1 access, with competitive funding unavailable. For a managed invite-only instance, the existing `npm run admin:create` reads `VECTOR_ADMIN_EMAIL`, `VECTOR_ADMIN_NAME` and `VECTOR_ADMIN_PASSWORD` and initializes the first account only. Use the established email verification and invitation flow for subsequent accounts.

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
node cli/vector.ts submission upload TASK_ID --request ./upload.json
node cli/vector.ts submission status SUBMISSION_ID
node cli/vector.ts evidence export SUBMISSION_ID --output ./evidence.json
node cli/vector.ts evidence replay-competitive ./evidence.json --expected-root EVIDENCE_SHA256
node cli/vector.ts task history TASK_ID --output ./history.json
```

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

`--check` runs API, CLI, database, verifier and blockchain checks using a newly isolated environment. `--browser-check` also drives Chromium and writes screenshots. Use `VECTOR_COMPETITIVE_SCREENSHOTS=/private/output/directory` to choose where to write them.

| Symptom | What to verify |
|---|---|
| The app exits before printing a URL | Ensure Docker is running, `anvil` is executable, dependencies are installed and the production build exists. Restarting the command creates fresh resources. |
| Wallet prompt is unavailable | Use a browser with an injected EVM wallet, select the indexed demo address and confirm chain 31337. |
| A funded transaction stays pending in Vector | Check the wallet transaction status, mine one more local block and refresh the app. If a chain reorganization removes the deposit, participation closes. |
| The operator cannot reserve a slot | Check the wallet link, credential scopes, deadline and capacity. A sponsor or appointed reviewer cannot enter that competition. |
| The review or settlement button is unavailable | Check the confirmed chain time, active reviewer assignment, open disputes and pending criteria. Refresh after the relevant boundary. |
| No notification email arrived in a managed instance | Check its email configuration and outbox worker. The local launcher seeds verified fixture accounts and requires no SMTP service. |

Base Sepolia requires an approved competitive signer/fallback policy, reviewed contract deployment and authorized test wallets and token resources. [Settlement report](M6_COMPLETION_REPORT.md).
