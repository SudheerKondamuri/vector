# Deploying Vector on Render

`render.yaml` creates everything: the web app, the verification worker, PostgreSQL, a private Anvil test chain (31337,
test value only) and the wallet RPC gateway.

| Service | Type | Plan | About |
|---|---|---|---|
| `vector-web` | Web service | 0.5c-512mb | $7/month |
| `vector-worker` | Background worker | 0.5c-512mb | $7/month |
| `vector-chain` | Private service, 1 GB disk | 0.5c-512mb | $7.25/month |
| `vector-db` | PostgreSQL 16 | 0.1c-256mb, plus storage | $6/month and up |
| `vector-rpc` | Web service | free | $0; sleeps after 15 idle minutes |

Prices were read from render.com/pricing on 2026-12-13; Render shows the current total before you confirm. Workers,
private services and disks have no free plan.

**Not available on Render:** tasks whose criteria run submitted code or commands (`node-test@1`, `repository-tests@1`, `program-output@1`, `score@1`). They need a Docker daemon, which
Render does not offer; the app refuses to commit such a task. Use [a Linux server](DEPLOYMENT.md) if you need them.

## 1. Create the chain's private values

On your own computer, in the repository (after `npm ci`):

```sh
node scripts/anvil-chain.mjs new
```

It prints `ANVIL_MNEMONIC` and the matching `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE`. Keep both somewhere private; they
belong together.

## 2. Create the services

1. In Render: **New → Blueprint**, connect the GitHub repository, branch `main`.
2. Render asks for the two values. Paste them **without the surrounding single quotes**.
3. Confirm. The first build takes several minutes. The worker may log errors until the web service has run the
   database migrations.
4. Open `https://<your vector-web address>/api/ready`. It should say `"status":"ready"`.

## 3. Create the first administrator

Render dashboard → `vector-web` → **Shell**:

```sh
VECTOR_ADMIN_EMAIL=you@example.com VECTOR_ADMIN_NAME="Your Name" VECTOR_ADMIN_PASSWORD='a long password' node scripts/create-admin.mjs
```

Sign in at `https://<your vector-web address>/workspace` and invite everyone else from **Workspace → Administration**. Emails are
not sent (`EMAIL_PROVIDER=log`); copy the invitation links from the app. Sign-up stays by invitation (`VECTOR_SIGN_UP`), because opening it needs email.

## 4. Wallets

Each tester adds a custom network to a **new** wallet account: RPC URL `https://<your vector-rpc address>`, chain ID
`31337`, currency `ETH`. If the gateway was asleep, the first request takes about a minute. Then give them funds:
`vector-chain` → **Shell**:

```sh
node scripts/anvil-chain.mjs fund 0xTheirAddress 1000
```

## Updates

Render redeploys the web app, worker and gateway from `main` after the CI checks pass. `vector-chain` is redeployed only
by hand, because that restarts the chain (its state is on the disk and survives).

## Known limits

- **The operator controls the test chain.** Payouts have no value and the rules hold only as long as the operator
  leaves the chain alone.
- **No attestor.** The blueprint does not start one, so every task needs two reviewers, and a winner is paid only when a reviewer or the
  sponsor signs. To add one, run `worker/attestor.ts` as a separate background worker with its key as a secret file and its address in the profile.
- **Chain history grows** by one block a minute plus activity. 15,000 blocks (about 10 idle days) used under 180 MB of
  memory in a test. Watch `vector-chain` memory and move it to a larger plan if it nears 512 MB.
- **A crash can lose up to a minute of chain activity**; a normal restart or redeploy loses none.
- **Per-address sign-in throttling is off** (`VECTOR_TRUSTED_PROXY_HOPS` unset), because Render's forwarding headers
  have not been checked yet; per-account throttling still applies. For the same
  reason all wallet gateway callers share one limit of 3,000 calls a minute, so one heavy caller can slow the others.
- **Custom domain:** change `VECTOR_APP_ORIGIN` on `vector-web` to exactly that origin, or the app refuses all writes.
- **Base Sepolia later:** remove `VECTOR_CHAIN_HOST` from web and worker, set `VECTOR_COMPETITIVE_RPC_URL`, the Base
  Sepolia settlement profile and token display, and delete `vector-chain` and `vector-rpc`. See
  [DEPLOYMENT.md](DEPLOYMENT.md#switching-to-base-sepolia).
