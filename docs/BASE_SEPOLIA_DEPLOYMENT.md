# Base Sepolia deployment runbook

This runbook deploys `VectorCompetitionEscrow` (`vector-competition-escrow/4`, settlement profile `base-sepolia-competitive` v4) to Base Sepolia (chain 84532) and connects Vector to it. It is for the testnet only. Do not use it with mainnet (Base 8453, Ethereum 1) or real funds. The deploy script refuses every chain except 31337 (local Anvil) and 84532, and the contract constructor reverts on any other chain.

**Status:** nothing has been deployed to Base Sepolia. The tooling was tested against a local Anvil chain that reports chain ID 84532 (see [What was verified](#what-was-verified)). A real deployment needs credentials only the owner can provide, and the owner's go-ahead.

## Prerequisites

- **Base Sepolia RPC endpoint.** An `https` URL from a provider (Alchemy, Infura, QuickNode, Coinbase Developer Platform) or the public `https://sepolia.base.org`, which is rate limited. Provider URLs often contain an API key. Keep the URL in a private environment file. The script never prints it, only its scheme and host.
- **Testnet-only deployer wallet.** Create a fresh key used for nothing else. Fund it with Base Sepolia ETH from a faucet (for example the Coinbase Developer Platform faucet, or bridge Sepolia ETH). The deployment costs about 1.36M gas plus a small L1 data fee, so 0.01 test ETH is plenty. The deployer has no role in the contract after deployment: the contract has no owner and no admin functions.
- **Token.** Circle's USDC on Base Sepolia: `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (6 decimals). Verified on 2026-12-05 against Circle's [USDC contract addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses) page. Check it again before deploying. The token address is fixed in the escrow at deployment and cannot be changed.
- **Testnet USDC for sponsors** from [Circle's faucet](https://faucet.circle.com/) (Base Sepolia, 20 USDC per address every 2 hours). Sponsors also need a little Base Sepolia ETH for the approval and funding transactions.
- **Reviewer wallets.** Each primary and backup reviewer controls their own external wallet (browser wallet or hardware wallet). Reviewers sign settlement authorizations. Whoever submits the signed settlement transaction pays its gas, so at least one party needs some Base Sepolia ETH.
- **The attestor's key (optional, needs the owner's decision).** The attestor signs settled outcomes, so that a winner is paid when no reviewer responds. This is a new trusted authority: read [what it can do](VECTOR_SETTLEMENT_DESIGN.md#the-evaluation-attestor) first. Create a key used for nothing else with `node worker/attestor.ts --new-key FILE`, give its address a little Base Sepolia ETH, and add `--attestor 0xADDRESS` to the commands below. Without it every task needs two reviewers, and the sponsor announces payments that a person decided.
- **Build artifact.** `contracts/out/` is not committed. Build it from the repository root:

  ```sh
  PATH="$HOME/.foundry/bin:$PATH" forge build --root contracts
  ```

  This rewrites `contracts/cache/solidity-files-cache.json`; do not commit that change. (The owner's private `.vector/forge.sh` runs `forge test`, which also builds the artifacts, and restores the cache file afterwards.) The script refuses an artifact whose recorded source hash does not match `contracts/src/VectorCompetitionEscrow.sol`.

## Commands

Export the two inputs once. Use a private file and `set -a; . ./file; set +a`, so neither value lands in shell history.

```sh
export VECTOR_DEPLOY_RPC_URL='https://…'          # Base Sepolia RPC (or pass --rpc)
export VECTOR_DEPLOYER_PRIVATE_KEY='0x…'          # testnet-only key; never pass it as a flag
USDC=0x036CbD53842c5426634e7929541eC2318f3dCF7e
```

**1. Dry run.** Runs the preflight and prints the unsigned deployment transaction (chain ID, calldata size and hash, gas estimate, fees, maximum cost). Nothing is signed or sent. The dry run does not need the key. If the key is set, it also checks the deployer's balance.

```sh
node scripts/competitive-deploy.mjs --token $USDC --dry-run
```

**2. Deploy.** Runs the same preflight, then broadcasts. On 84532, `--yes` is required. Without it, the script stops after the preflight and sends nothing.

```sh
node scripts/competitive-deploy.mjs --token $USDC --yes
```

**3. Check.** Verifies a deployment without sending anything or needing a key. Run it again whenever you change the environment.

```sh
node scripts/competitive-deploy.mjs --check 0xESCROW --token $USDC
```

Options: `--rpc URL` overrides `VECTOR_DEPLOY_RPC_URL`. `--confirmations N` (1 to 64) sets how many blocks to wait after the deployment transaction. The default is the settlement profile's depth: 10 on Base Sepolia, or `VECTOR_COMPETITIVE_CONFIRMATIONS` if set. Exit codes: 0 success, 1 preflight, deployment or verification failure, 2 usage error. `--help` prints usage.

### What the script checks

Before broadcasting:

- The RPC URL is `https`, or `http` on a loopback host, with no embedded credentials. Chain 31337 is only accepted from loopback.
- The RPC answers, and `eth_chainId` is 31337 or 84532. It refuses 8453, 1 and everything else before building a transaction.
- Exactly one settlement profile in `lib/competitive/policies.ts` matches the chain, and it is version 4: `base-sepolia-competitive` for 84532, `local-competitive` for 31337.
- The build artifact matches the current Solidity source.
- The token address has code and answers `decimals()`. On 84532 the script warns if the token does not have 6 decimals or is not Circle's USDC.
- The deployment gas estimate succeeds, which means the constructor would not revert.
- The deployer's balance exceeds the maximum cost (gas limit × max fee + estimated L1 data fee).
- It prints the deployer address and the planned action.

After broadcasting, it waits for the configured confirmations, then checks on chain:

- Code exists at the new address.
- `VERSION()` is `vector-competition-escrow/4`.
- `token()` is the given token.
- The deployed runtime code is byte-identical to the artifact's, with the token address in the immutable slots. This shows that the deployed contract is this source built with these settings (solc 0.8.30, optimizer 200 runs, EVM shanghai). The script prints the compiler settings and the source hash.

It prints the contract address, transaction hash, block number and hash, then the settings below. Finally it runs the app's own `configurationReport` on the current environment plus those settings. It prints only the names of settings with problems, never values or messages. Problems in settings it does not manage (for example `DATABASE_URL`) are marked as such. Problems with the chain settings make it exit 1.

Optional: to publish the source on Basescan, use `forge verify-contract` with a Basescan API key and constructor argument `$(cast abi-encode "constructor(address)" $USDC)`. Vector does not depend on this.

## Resulting settings

Put these in the private environment of both the web app and the worker (`worker/competitive.ts`). With Docker Compose that is the server's `.env` ([DEPLOYMENT.md](DEPLOYMENT.md)); single-quote the JSON values there:

```sh
VECTOR_COMPETITIVE_SETTLEMENT_PROFILE={"id":"base-sepolia-competitive","version":4,"chainId":84532,"contractAddress":"0xESCROW","tokenAddress":"0x036CbD53842c5426634e7929541eC2318f3dCF7e"}
VECTOR_COMPETITIVE_RPC_URL=https://…        # your Base Sepolia RPC; the script prints a placeholder, not the URL
VECTOR_COMPETITIVE_TOKEN_DISPLAY={"symbol":"USDC","decimals":6}
```

Copy the profile line exactly as the script prints it. The profile has those five keys, and `attestor` if you named one. The settlement rule texts shown to participants come from the code registry, not from the environment. Then validate the full environment, which prints no values:

```sh
node worker/competitive.ts --check-config
```

Optional settings: `VECTOR_COMPETITIVE_CONFIRMATIONS` (it can only raise the profile's depth: 10 to 64 on Base Sepolia, and values below 10 are rejected; leave it unset to use 10), `VECTOR_COMPETITIVE_SCAN_RANGE` (default 2000 blocks per `getLogs` call; lower it if your provider limits log ranges) and `VECTOR_COMPETITIVE_SCAN_LOOKBACK` (default 50,000 blocks, about 28 hours at Base Sepolia's 2-second blocks).

## What the app does with it

- **Confirmation depth 10.** Every chain-dependent request reads the head, then reads the escrow at the block 9 below it (the head counts as the first confirmation). That is roughly 20 seconds on Base Sepolia. Funding counts as confirmed only once the escrow is `Funded` at that block. The app also checks that the RPC's chain ID is the profile's, that the contract's `token()` is the configured token, and that the observed block is still canonical after the reads. Since 2026-12-09 it also checks the contract's identity: the deployed runtime code must match the registered code of the agreement's escrow generation in `lib/competitive/escrow-code.json` (metadata trailer and immutable token slots aside; the slots must hold the configured token) and `VERSION()` must be that generation's version (`vector-competition-escrow/4` for new agreements). A mismatch refuses funding, reconciliation and settlement with `503 escrow-mismatch`. Still run `--check` (step 3) after every change to the settings, because it reports the problem before the app is started. If the contract source or compiler settings change, regenerate the registry with `node scripts/escrow-code.mjs` and commit it with a new contract `VERSION` and settlement profile version; CI runs `node scripts/escrow-code.mjs --check`.
- **No locks during RPC.** Chain reads happen before the short database transaction that uses them. If an observation recorded concurrently disagrees, the request fails closed with `503` and `Retry-After: 1`. Reads never record chain state. Funding transitions and receipts are recorded by writes that depend on them, by the worker, and by `POST /api/marketplace/v2/settlements/:taskId/reconcile` (see "Chain I/O and concurrency" in [the architecture notes](VECTOR_COMPETITIVE_ARCHITECTURE.md)).
- **Bounded reconciliation.** About every 15 seconds the worker runs one pass over at most 25 funded tasks. Each task has a persisted cursor. A new cursor starts `SCAN_LOOKBACK` blocks before the head at funding time. A pass scans at most 8 × `SCAN_RANGE` blocks per task, up to the confirmed block, and records `Funded`/`Settled` receipts.
- **Reorganizations.** The cursor stores the hash of the last block it scanned. If that block is no longer canonical, the cursor stops with `reorg-detected`, nothing is deleted or rescanned automatically, and reconcile returns `503` without `Retry-After`. If the RPC's chain ends below that block, the cursor waits with `chain-behind`, reconcile returns `503` with `Retry-After`, and reading goes on by itself once the node has caught up. An operator reviews it and can restart with `scripts/competitive-cursor.mjs --rewind`. The rewind is refused while a receipt exists at or above the rewind point, because receipts are immutable evidence. A reorganization deeper than 10 blocks after an observation is not prevented. The next request detects it and closes intake.
- **Settlement windows** (from the contract and `reviewer-authorization-lanes@1` / `sponsor-refund-after-authorization-timeout@1`). A 48-hour authorization period follows the challenge window, then a 72-hour recovery period. Objective-lane tasks: either reviewer may authorize the frozen resolution throughout. Judgment-lane tasks: primary 24 h, backup 24 h, primary 36 h, backup 36 h. From challenge end + 120 hours, anyone can call `refundAfterAuthorizationTimeout`, which returns the reward to the sponsor and makes no ruling on eligibility. Tasks funded on generation 2 keep their 24 h + 24 h windows and `refundAfterReviewerTimeout` from + 48 hours.

  Agreements funded on generation 4 follow [the settlement design](VECTOR_SETTLEMENT_DESIGN.md) instead: the outcome is announced on chain, executable after 48 hours, and a reviewer can settle at once in between.

## Linking wallets

Every sponsor, reviewer and operator links their own wallet under their own account, through a human session (an API credential gets `403`). Use **Profile → Competitive wallet** in the workspace, or the API:

1. `POST /api/marketplace/v2/wallet/challenge` with `{ "address": "0x…" }` returns `{ message, expiresAt }`. The challenge is valid for 5 minutes.
2. Sign `message` with the wallet as a plain personal message (EIP-191 `personal_sign`). The signature only proves ownership.
3. `POST /api/marketplace/v2/wallet/link` with `{ "signature": "0x…" }` returns `{ address }`.
4. `GET /api/marketplace/v2/wallet` shows the linked address.

Each account gets one wallet and each wallet one account, and a link cannot be changed through the API (`409`). An administrator also has to allow them as reviewers (**Workspace → Administration**, or `POST /api/pilot/admin/reviewers` with `{ "email": … }`; accounts with a confirmed email address only). They need a linked wallet before they can accept an appointment. The reviewer wallets are written into the escrow at funding time. Revoking a grant later does not change a funded escrow.

## Post-deploy smoke test

Use small amounts (for example a reward of 1 USDC, `rewardAtomic` 1000000) and the shortest windows the contract allows (review and challenge windows of at least 1 hour each).

1. `node scripts/competitive-deploy.mjs --check 0xESCROW --token $USDC` passes.
2. `node worker/competitive.ts --check-config` reports a valid configuration. Start the app and the worker. `GET /api/health` responds.
3. An administrator allows two separate accounts as reviewers (**Workspace → Administration**).
4. The sponsor, both reviewers and one operator each link their own wallet.
5. The sponsor creates a draft naming the two reviewers and commits it. `GET /api/marketplace/v2/tasks` shows `settlementReady: true`. Both reviewers accept the appointment for the exact manifest hash.
6. The sponsor requests `POST /tasks/:id/funding` and signs the returned approval and funding transactions in their wallet. Within about 10 blocks, the task moves from `funding-unconfirmed` to `open`.
7. The operator reserves and submits ([agent quickstart](VECTOR_AGENT_QUICKSTART.md)). Verification runs.
8. After the challenge window, the worker records the outcome if automatic checks and the rule decide it; otherwise a reviewer does. `POST /settlements/:id/plan` returns EIP-712 typed data. The reviewer signs it, and the same call with the signature returns the unsigned settlement transaction. Any party submits it.
9. `POST /settlements/:id/reconcile` and `GET /settlements/:id` show `paid`. The `Settled` event is visible on [Basescan](https://sepolia.basescan.org).
10. With an attestor: on a second task no reviewer acts. `node worker/attestor.ts --once` signs and announces the outcome. 48 hours later the next pass sends the payment, and the winner is paid. If the attestor has no ether, anybody can send `standing.transactions.execute` instead.
11. Optional: on a third task, stop the attestor and let nobody settle. Before challenge end + 120 hours, `POST /settlements/:id/fallback` returns `409 fallback-not-available`. After it, the same call (or `node cli/vector.ts settlement fallback TASK_ID`) returns the `refundAfterTimeout` transaction. Any party sends it. After reconciliation, `GET /settlements/:id` shows `timeout-refunded` and the sponsor has the reward back.

## What was verified

These checks ran on 2026-12-05 with Node v26.8.1, viem 2.57.3 and Anvil 1.5.1, all on loopback. No public network was contacted, apart from reading Circle's pages to confirm the USDC address and the faucet.

- An Anvil chain started with `--chain-id 84532 --block-time 1`, with a scratch 6-decimal ERC-20 deployed on it. The dry run printed the unsigned transaction: 6,337 bytes of calldata, about 1,356,103 gas. The L1 fee estimate was skipped with a warning because Anvil has no OP Stack gas oracle.
- Deployment with `--yes` waited 10 confirmations. All four on-chain checks passed, including the runtime-code match. The script printed the profile, the RPC placeholder and the `{"symbol":"USDC","decimals":6}` display setting. `configurationReport` flagged only `DATABASE_URL`, which was not set. With a placeholder `DATABASE_URL`, `--check` reported no problems: the app accepts loopback `http` for chain 84532 as a local simulation.
- `--check` on the deployed address passed. It failed, with exit 1, for a wrong `--token`, for an address that is not an escrow, and for an address with no code.
- Refusals, with nothing sent: an Anvil chain with `--chain-id 8453` (exit 1, block number still 0), no key (exit 2), 84532 without `--yes` (exit 1 after the preflight), a token address with no code (exit 1), a token without `decimals()` (exit 1), a key passed as a flag or argument (exit 2), and non-loopback `http` (exit 2). An unreachable RPC whose URL had a key in the path printed only `https://127.0.0.1:1/[redacted]`.
- A local 31337 deployment, with the RPC set through `VECTOR_DEPLOY_RPC_URL`, used the `local-competitive` profile and 2 confirmations.

**Not verified, pending owner action:** a real Base Sepolia deployment (it needs the owner's RPC endpoint, a funded testnet deployer and the go-ahead), the L1 data fee estimate against a real OP Stack node, provider-specific `getLogs` limits, the smoke test above on Base Sepolia, and Basescan source verification.
