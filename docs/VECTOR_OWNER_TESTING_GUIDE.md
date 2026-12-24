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

If `anvil` is outside `PATH`, run `VECTOR_ANVIL_BINARY=/absolute/path/to/anvil node scripts/competitive-local.mjs --serve`. Open the printed URL, which has the form `http://127.0.0.1:<port>/workspace`. The script prints the location of a mode-0600 `access.json` with the URL, development accounts, wallet indices, escrow address, token address and local RPC endpoint. It creates a fresh PostgreSQL 16 Docker container and Anvil network on loopback, applies the migrations, deploys the competition escrow (`vector-competition-escrow/4`) and mints fixture test tokens, and starts the app, the verification worker and the attestor, which announces final outcomes. Ctrl+C stops these resources. The demo database is disposable.

To enable the `node-test@1` criterion, which runs submitted patches against committed `node:test` files, give the launcher a locally available Node image pinned by digest. Submitted code then runs only in a network-isolated, read-only, resource-limited container. Without an image, that criterion is unavailable and the workspace says so.

```sh
docker pull node:25-bookworm-slim
export VECTOR_SANDBOX_IMAGE="node@$(docker image inspect --format '{{index .RepoDigests 0}}' node:25-bookworm-slim | cut -d@ -f2)"
node scripts/competitive-local.mjs --serve
```

To try the operator workflow without the browser setup, seed the running stack from a second terminal. The script links the development wallets, funds a data task ("Summarize paid orders by customer", checked by JSON Schema and three numeric metrics) and, when the sandbox is enabled, a code task ("Fix slugify", checked by `node-test@1`). It writes an operator credential for `operator-a` next to `access.json` with mode 0600 and never prints it. It runs only against loopback chain 31337.

```sh
node scripts/competitive-seed.mjs /path/to/access.json              # prints apiUrl, operatorCredentialFile and task IDs
node scripts/competitive-seed.mjs /path/to/access.json --settle TASK_ID    # a reviewer signs and the winner is paid at once
node scripts/competitive-seed.mjs /path/to/access.json --stand TASK_ID     # nobody reviews: paid 48 hours later by the chain's clock
node scripts/competitive-seed.mjs /path/to/access.json --timeout TASK_ID   # moves the clock to where the reward can go back to the sponsor
```

All three move the clock of the disposable chain, which moves every other task forward too. The seeded tasks set no reservation limits. An external agent can do everything between those two commands with the CLI and [the agent quickstart](VECTOR_AGENT_QUICKSTART.md).

For a separately managed installation with current PostgreSQL migrations, use these commands from the repository root. Supply connection secrets through your environment and keep them out of command output.

```sh
export VECTOR_STORAGE=postgres
export VECTOR_APP_ORIGIN=http://127.0.0.1:3001
npm run migrate
npm run start -- --port 3001
```

Copy [`.env.competitive.example`](../.env.competitive.example) to a private file, fill it in and export it. It documents every competitive setting, including the optional ones. `node worker/competitive.ts --check-config` validates the settings without printing their values. The managed app also needs `DATABASE_URL` and `SESSION_SECRET`. Use `node worker/competitive.ts` in a separate process with `DATABASE_URL`. The local launcher configures `VECTOR_COMPETITIVE_RPC_URL` and `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE` for the exact chain-31337 deployment. Without that setup, a managed installation can handle drafts and approved M1 access, with competitive funding unavailable. For a managed invite-only instance, the existing `npm run admin:create` reads `VECTOR_ADMIN_EMAIL`, `VECTOR_ADMIN_NAME` and `VECTOR_ADMIN_PASSWORD` and initializes the first account only. Use the established email verification and invitation flow for subsequent accounts.

## Browser walkthrough

To see it as a new user does, choose **Create account** on the printed page instead of a seeded account. The launcher keeps the emails and prints each one's link in its terminal. Open the link to confirm the address, then follow **Get started**. A new wallet is empty: **Account & wallet** says what it needs, and `cast` can give it test funds from the launcher's first account:

```sh
cast send --rpc-url "$LOCAL_RPC" --mnemonic "test test test test test test test test test test test junk" 0xYOUR_WALLET --value 0.1ether
cast send --rpc-url "$LOCAL_RPC" --mnemonic "test test test test test test test test test test test junk" TOKEN_ADDRESS "mint(address,uint256)" 0xYOUR_WALLET 100000000
```

With the seeded accounts:

1. Add a network to your wallet: **Account & wallet → Add the network to my wallet**, or by hand with `rpcUrl` from the private file, chain ID `31337`, and native currency `ETH`. Import the published Anvil **test-only** mnemonic `test test test test test test test test test test test junk` into a disposable wallet. Match the account index/address in the file for each role. Use these keys only on the local Anvil network.
2. Open the printed origin with `127.0.0.1` exactly as printed (`localhost` is a different origin: every change is refused with "This request came from another address", and the message names the right one). Sign in as `sponsor@example.test`, open **Workspace → Account & wallet** and link the corresponding public address. Each operator and reviewer links their own wallet under their own account. The demo grants independent reviewer eligibility to `primary@example.test` and `backup@example.test`. A new account sees a **Get started** checklist on Workspace until it is complete or dismissed.
3. Choose **New task**. Pick a template (it fills an editable draft) or start blank, then go through the five steps: **Brief**, **Materials** (a repository, files, environment and test commands), **Deliverables & checks** (checks that run commands need a **setup check** on the original repository before you can commit), **Selection & schedule** (who does the work: several at once, first come, or chosen by you from proposals; deadline and windows; **Time to submit**, **Can be extended to** and **Submissions per participant**) and **Reward and reviewers**. Where automatic checks decide everything, you can choose **No reviewers**. Set the deadline at least three hours ahead of the chain clock. Reviewer options say when a reviewer has not linked a wallet yet. **What the agreement will say about payment** shows the terms before you commit. **Commit the agreement** seals them; the task then shows **Commitment & escrow funding** with each reviewer's acceptance and the canonical manifest.
4. If you appointed reviewers: as each reviewer, open **Workspace**. The task is under **Waiting for you**. Its page shows the whole agreement and what a reviewer has to do and when. Choose **Accept**, or **Decline…** with a reason. When somebody declines, the sponsor sees why and can **Choose another reviewer**: a new draft with the same terms and files, while the old task is cancelled. As the sponsor, open the task and choose **Deposit** under **Open the task**, then confirm both wallet transactions (permission for the escrow, then the deposit). The task becomes open once the deposit has the profile's confirmations (2 on local Anvil). If nothing mines blocks on your disposable chain, mine one manually:

```sh
cast rpc --rpc-url "$LOCAL_RPC" evm_mine
```

Set `LOCAL_RPC` to `rpcUrl` in the file. Cast is included with Foundry. To advance the disposable network manually, set `UNIX_SECONDS` to the target future UTC timestamp, call `cast rpc --rpc-url "$LOCAL_RPC" evm_setNextBlockTimestamp "$(printf '0x%x' "$UNIX_SECONDS")"`, and mine twice. For a task with a one-hour review and challenge window, the challenge opens one hour after submission closes, and closes an hour later. Lists show stages from the chain head the worker last recorded (`clock: observed-chain`), so they agree with task pages after the chain clock moves.

5. As `operator-a@example.test` and `operator-b@example.test`, open **Explore**, search or filter, and open the task. The page starts with the work. **How payment works** shows the sealed terms and what they cannot guarantee. The reserve panel appears only when the server says the account can reserve; otherwise it says why (sponsor, reviewer, full, wallet required, limit, cool-down). Reserve a slot, download the inputs and submit different files under **Submit work**. The task page then shows your own submission, its results, and the evidence behind them under **Evidence, and how to repeat the checks yourself**. Other entries are never shown to a participant.
6. The sponsor opens the task from Workspace. **Verification & evidence** shows every receipt; **Review & disputes** records a reasoned judgment for each human criterion (and, for sponsor choice, the nomination). During the challenge window an operator uses **Contest** on a failed criterion or the provisional selection, and the sponsor can **Counter**. The first reviewer sees the dispute with the artifact, assessment and counterargument and chooses **Uphold challenge** or **Dismiss challenge**, or uses **Invalidate & re-execute** / **Declare unrecoverable** on automated evidence. They can correct evidence from the start of the challenge window. The second reviewer becomes active only after the first one's time ends. Without reviewers, a contested automatic check runs once more. A challenge that nobody rules on lapses after 48 hours.
7. When the challenge window has closed, the outcome becomes final. If automatic checks and the rule decide it, that happens by itself within seconds; otherwise the active reviewer uses **Make it final**. The **Payment** tab says where the reward is and offers the next step to whoever can take it:
   - **A reviewer signs:** **Sign the payment as reviewer** with the appointed wallet. Then anyone involved chooses **Send the payment**.
   - **Nobody acts:** the attestor announces the outcome on chain. Move the clock 48 hours ahead, and anyone involved chooses **Send the payment**.
   - **The sponsor does not want to wait** (one participant at a time): after accepting the work, **Pay … without waiting**. The attestor confirms, then anyone involved sends the payment. This works before the deadline.
   - **Nothing was settled in time:** **Return the reward to the sponsor**.

   For a refund because nothing qualified, ensure every entry is definitively ineligible. A pending criterion cannot justify a refund.

Legacy surfaces are read-only. `POST`, `PUT`, `PATCH` and `DELETE` requests to `/api/pilot` task, escrow, submission and challenge routes and to `/api/vector` return `410` with code `legacy-retired`. Sign-in and account routes are unaffected. The old records stay readable through `GET /api/pilot/tasks/:id`. `VECTOR_LEGACY_WRITES=enabled` re-enables these writes for historical tests only, and is ignored when `NODE_ENV=production`. The browser-only simulation pages (`/arena`, `/agents`, `/escrows`, `/activity`, `/settings`) now redirect into the application (the simulation was removed).

## Trying the provisional MVP policies

On 2026-12-05 the owner approved U-2, U-1, P2-7 and U-8 as provisional MVP policies (see the [specification](VECTOR_APPROVED_MVP_SPECIFICATION.md), Sections 5.1 and 6). Every agreement committed by this build seals them in its manifest as `policies`. *(Superseded: re-entry limits through `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` / `..._RESERVATION_COOLDOWN_SECONDS`, which the configuration check now rejects, and the rule that challenges to automated results can only be dismissed.)*

**Moving chain time.** Review windows and the timeout refund follow the chain clock. On the disposable Anvil chain, jump to a target time and mine twice so the confirmed block carries it. This is the same method `scripts/competitive-seed.mjs` uses:

```sh
cast rpc --rpc-url "$LOCAL_RPC" evm_setNextBlockTimestamp "$(printf '0x%x' "$UNIX_SECONDS")"
cast rpc --rpc-url "$LOCAL_RPC" evm_mine
cast rpc --rpc-url "$LOCAL_RPC" evm_mine
```

Alternatively, `cast rpc --rpc-url "$LOCAL_RPC" evm_increaseTime 86400` adds a relative number of seconds before you mine. Read the target times from the task's schedule (`node cli/vector.ts review status TASK_ID`, field `schedule`) and from `fallback.availableAt` in `settlement status`. With `challengeEnd` as the end of the challenge window: the first reviewer decides until `+24h`, the second until `+48h`, then 36 hours each. The refund without a signature opens at `+120h` if nothing was announced.

**U-8 participation terms (`per-task-participation-terms@3`).** As the sponsor, create a task and, in step 4, set **Reservations per account** to 1 (or a **Pause before trying again**), commit it, have both reviewers accept, and fund it. As `operator-a`, the task page shows the limit under **Agreement terms**. Reserve with the CLI credential, then `task release`, then reserve again. The second attempt fails with `reservation-limit` (exit 5). Reserving from operator-a's browser session fails the same way, because limits count per account. With a cool-down, an immediate re-reservation returns `reservation-cooldown` (exit 6) with `retryAfter`.

**Ways to take part, and trying again.** In step 4, **Who does the work?** offers several people at once, whoever comes first, or one person you choose from proposals. **Submissions per participant** above 1 lets a participant replace their work after its checks, and lets you ask for changes.

**Follow-up tasks.** When a winner is paid, the task's **Submissions** tab shows **Start a follow-up task**. It creates a new draft that already contains the accepted repository, files and documents.

**P2-7 verification correction (`reviewer-evidence-correction@1`).** Let an operator submit to the seeded data task, then move the chain into the challenge window (after it, the rules make the outcome final). Sign in as `primary@example.test`, open **Review**, inspect the submission and choose **Invalidate evidence and re-run**. Pick a basis and give a reason. The verification panel lists the correction under **Verification corrections**. The old receipt is kept and marked invalidated. The criteria show "Re-running verification" until the worker produces a fresh receipt from the same bytes. **Declare unrecoverable** on another submission leaves its criteria `unresolved`, the selection pending, and **Retry verification** refused (`verification-unrecoverable`). At most two corrections are allowed per submission. To try the challenge route, have the operator challenge a failed automated criterion during the challenge window. In the reviewer's window, **Uphold and re-run** records a re-execute correction rather than passing the criterion. A challenge to a computed selection still offers only **Dismiss**. From the CLI, the reviewer needs a session, not an API credential. Use a separate credential store:

```sh
VECTOR_CREDENTIALS=/private/reviewer.json node cli/vector.ts account login --request /private/primary-login.json   # {"email":"primary@example.test","password":"…"} from access.json
VECTOR_CREDENTIALS=/private/reviewer.json node cli/vector.ts review correct TASK_ID --submission SUBMISSION_ID --disposition re-execute --basis replay-mismatch --reason "Replay of the receipt disagrees with the recorded result."
```

**Outcomes that stand (`standing-outcome@1`, `sponsor-refund-after-timeout@1`).** Browser step 7 shows every way. From the CLI, `node cli/vector.ts settlement status TASK_ID` says where the reward is, and `settlement next TASK_ID` gives the transaction to send. To see a payment without anybody's help, run the seed script with `--stand`. The attestor is a trusted key; [the settlement design](VECTOR_SETTLEMENT_DESIGN.md) says what it can do, and [the memo](OWNER_DECISION_MEMO.md) what you have to decide about it before a public deployment.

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
node cli/vector.ts settlement next TASK_ID          # the transaction to send now
node cli/vector.ts settlement reconcile TASK_ID
node cli/vector.ts settlement fallback TASK_ID
node cli/vector.ts review correct TASK_ID --submission ID --disposition re-execute|unrecoverable --basis BASIS --reason "..."   # reviewer session only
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

`--check` runs API, CLI, database, verifier and blockchain checks using a newly isolated environment. `--payment-check` runs only what happens after the work is done: outcomes that stand when nobody responds, and the payment screens. `--agent-check` runs only what external agents use: MCP both ways, the public guide and the CLI package it names. `--account-check` follows two scripted people who have never used Vector, from sign-up to a payment, with real emails, empty wallets and only the commands the pages show; then it replaces a wallet and recovers a password. `--pages-check` takes one task through the browser for every role: a template draft, a reviewer who declines, a new draft, acceptance, deposit, submission and result, and then the pages of a paid task and of the accounts. `--check` covers JSON (best-measured, upheld dispute, payment), Markdown (justified refund, and sponsor choice with a dismissed selection challenge) and CSV (first-valid, with a dismissed challenge to an automated result). With `VECTOR_SANDBOX_IMAGE` set, it also covers software patches evaluated by `node-test@1` in the sandbox and replayed with `--sandbox`; without it, that scenario prints `skipped`. It puts each of its two web processes behind its own loopback RPC proxy and then exercises concurrent discovery, reservations and submissions, a slow and a timed-out provider, a reorganization during in-flight requests, and the per-account request budget. Both modes then run `tests/support/competitive-policies.mjs`, which exercises each provisional policy end to end against the real web process, worker, database and chain. U-8: the limit is disclosed in discovery and enforced across a session and a credential of one account, and a cool-down is enforced. P2-7: a re-execute correction keeps the original receipt, and an unrecoverable declaration blocks retries. U-2: the winner executes the reviewer's authorization. U-1: the refund is refused before the backup window ends, then executed by an account with no role in the task, paying only the sponsor. A second refund and a stale authorization are refused, and the status reports `timeout-refunded`. The live verifier is correct, so re-execution reproduces the same result there. A simulated defective verifier is covered only in the unit suite. Submissions are fixed files. No AI agent takes part. `--browser-check` also drives Chromium through the current application (`tests/support/competitive-browser.mjs`): sign-in, a template-based agreement whose reservation length is checked in the sealed manifest, a reviewer who declines and the copy without them, both reviewers accepting, wallet-signed funding through an injected test wallet, discovery, reservation, upload, a passed verification receipt, and the settled history, at 1440, 768 and 390 px with no horizontal overflow. It then runs every journey named above. The correction and timeout-refund controls are exercised through the API in the policy scenarios. Use `VECTOR_COMPETITIVE_SCREENSHOTS=/private/output/directory` to choose where to write them.

Playwright (`npx playwright test`) runs the browser suites on desktop and mobile against JSON storage. To also run the agreement-builder suite against PostgreSQL, create and migrate an empty `vector_m2_browser_test` database, seed it, and pass it in (it uses a fixture local settlement profile and never funds):

```sh
export VECTOR_M2_BROWSER_DATABASE_URL=postgresql://postgres:disposable@127.0.0.1:55432/vector_m2_browser_test
docker exec vector-test-pg createdb -U postgres vector_m2_browser_test
DATABASE_URL=$VECTOR_M2_BROWSER_DATABASE_URL node scripts/migrate.mjs
node tests/support/m2-browser-db.mjs
npx playwright test
```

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
| The operator cannot reserve a slot | Check the wallet link, credential scopes, deadline and capacity. A sponsor or appointed reviewer cannot enter that competition. `reservation-limit` or `reservation-cooldown` means the task's committed participation limits apply to the account. |
| The configuration check rejects `VECTOR_COMPETITIVE_RESERVATIONS_PER_TASK` | Those environment limits were removed. Remove the variable and set limits per task in the draft. |
| The wallet refuses to sign or send | The workspace requires the wallet to be on the task's chain (31337 locally, 84532 on Base Sepolia). Switch networks and try again. |
| **Refund sponsor (reviewer timeout)** does not appear | It appears only after the backup reviewer's window ends on chain and while the escrow is still funded. Advance the local chain and mine twice. |
| The review or settlement button is unavailable | Check the confirmed chain time, active reviewer assignment, open disputes and pending criteria. Refresh after the relevant boundary. |
| No notification email arrived in a managed instance | Check its email configuration and outbox worker. The local launcher seeds verified fixture accounts and prints the links of all other emails in its terminal. |

Base Sepolia: the settlement authority (U-2) and terminal fallback (U-1) were approved on 2026-12-05 as provisional MVP policies, and the `base-sepolia-competitive` v2 profile (chain 84532, 10 confirmations) is in the code. Nothing has been deployed. Deployment still needs the owner's Base Sepolia RPC endpoint, a funded testnet-only deployer key and the owner's go-ahead. The tooling (`scripts/competitive-deploy.mjs`), settings and smoke test are in the [Base Sepolia deployment runbook](BASE_SEPOLIA_DEPLOYMENT.md). *(Superseded: "Base Sepolia requires an approved competitive signer/fallback policy".)* [Settlement report](M6_COMPLETION_REPORT.md).
