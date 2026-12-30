# Deploying Vector with Docker Compose (EC2 or any Linux host)

One host runs PostgreSQL, the web app, the verification worker, a separate service that runs submitted code in sandboxes, and Caddy (automatic HTTPS). Settlement runs on one
of two chains:

- **Hosted test chain (current default).** A private Anvil chain (31337) runs beside Vector
  (`docker-compose.anvil.yml`), with a test token and the escrow deployed by a one-time setup. Everything works end
  to end, but tokens and payouts have no value, and whoever runs the server controls the chain. Use it for demos and
  evaluation.
- **Base Sepolia (84532).** A public testnet: the escrow is deployed there once, the server uses an https RPC, and
  participants use testnet USDC. Switch to it later (see [Switching to Base Sepolia](#switching-to-base-sepolia)).

For Render instead of your own server, see [RENDER_DEPLOYMENT.md](RENDER_DEPLOYMENT.md).

Nothing here uses mainnet or real funds. The full stack with the hosted test chain is checked end to end by
`node scripts/compose-verify.mjs` and in CI (see [Verifying the stack locally](#verifying-the-stack-locally)).

## What you need

| Item | Notes |
|---|---|
| A Linux host | EC2 `t3.large` (2 vCPU, 8 GiB) recommended; `t3.medium` works if you build the image elsewhere. 30 GiB disk. Ubuntu 24.04 or Amazon Linux 2023. |
| Security group | Inbound 80 and 443 from anywhere, 22 from your IP only. Nothing else: PostgreSQL and the app are not published. |
| A DNS name | An A record (for example `vector.example.com`) pointing at the host's Elastic IP. Caddy obtains the certificate. |
| Base Sepolia only | An https RPC endpoint from a provider, and the escrow deployment (see [Switching to Base Sepolia](#switching-to-base-sepolia)). Not needed for the hosted test chain. |
| Email (optional) | SMTP credentials. Without them, invitations are copied from the app by an admin, password reset is unavailable, and sign-up cannot be opened to everybody. |

## 1. Prepare the host

```sh
# Docker Engine and the Compose plugin (Ubuntu: https://docs.docker.com/engine/install/ubuntu/)
sudo usermod -aG docker "$USER" && newgrp docker
docker compose version                    # v2.24 or later

git clone git@github.com:SudheerKondamuri/vector.git && cd vector

# The digest-pinned sandbox image for code-test criteria.
docker pull node:25-bookworm-slim
docker image inspect --format '{{index .RepoDigests 0}}' node:25-bookworm-slim   # use as VECTOR_SANDBOX_IMAGE (node@sha256:…)
# Optional, for repositories in other languages. Repeat for each image and join them with commas:
docker pull python:3.12-slim
docker image inspect --format '{{index .RepoDigests 0}}' python:3.12-slim         # VECTOR_CHECK_ENVIRONMENTS=python-3.12=python@sha256:…
```

## 2. Configure

```sh
cp .env.production.example .env && chmod 600 .env
openssl rand -hex 32    # once for POSTGRES_PASSWORD, once for SESSION_SECRET
nano .env               # domain, origin, secrets, sandbox image, DOCKER_GID, ANVIL_MNEMONIC
```

The example file is set up for the hosted test chain: `COMPOSE_FILE` adds `docker-compose.anvil.yml`, and the RPC is
`http://anvil:8545`. The next step creates `ANVIL_MNEMONIC`, the chain's private phrase. Never use the public
`test test … junk` phrase on a server: anyone could sign as the chain's accounts, so the chain refuses to start with it.

## 3. Set up the hosted test chain (once)

```sh
docker compose build web
docker compose run --rm --no-deps attestor --new-key /var/lib/vector/attestor/key    # prints the attestor's address
nano .env                                                                            # VECTOR_ATTESTOR_ADDRESS=0x…

docker build -f Dockerfile.chain -t vector-chain:local .
docker run --rm -e VECTOR_ATTESTOR_ADDRESS=0x… vector-chain:local node scripts/anvil-chain.mjs new
# ANVIL_MNEMONIC='…'
# VECTOR_COMPETITIVE_SETTLEMENT_PROFILE='{"id":"local-competitive","version":4,...}'
```

Put both printed lines into `.env`; they belong together. On its first start the chain deploys the test token and
escrow generation 4 at exactly those addresses (`docker compose run --rm chain setup` prints the profile again).

The attestor signs settled outcomes and sends the payments, so that a winner is paid when no reviewer responds. It pays the network fees; the chain's setup gives it test ether for
them. Without ether it still signs, and somebody else has to send the transactions. Its key stays in the volume `vector-attestor`, which no other service mounts, and it is never printed. Read [what the key can do](VECTOR_SETTLEMENT_DESIGN.md#the-evaluation-attestor) before you use one. To run without it,
leave out the first step and remove `COMPOSE_PROFILES` and `VECTOR_ATTESTOR_ADDRESS` from `.env`. Every task then needs two reviewers.
Agreements name the attestor's address, so a lost key cannot be replaced for tasks that are already funded: their reviewers settle them, or the sponsor is refunded.

A transaction is mined at once and confirmed about 2 seconds later; otherwise the chain adds one block a minute, because
Anvil keeps every block in memory. The state is saved in the `vector-anvil` volume every minute and on shutdown, so
tasks and payouts survive restarts. Deleting that volume resets the chain; the database would then refer to contracts
that no longer exist, so reset both together.

## 4. Start

```sh
scripts/deploy-host.sh "$(git rev-parse HEAD)"   # builds the image, migrates, starts everything
docker compose ps                       # web and sandbox healthy, worker and attestor running, migrate and sandbox-image exited 0
curl -s https://vector.example.com/api/ready
# {"status":"ready","checks":{"configuration":true,"database":true,"storage":true,"worker":true},...}
```

If `ready` is false, `checks` names the failing part. `docker compose logs worker` prints configuration problems
by setting name, never their values. If `sandbox` stays unhealthy, `docker compose exec sandbox node worker/sandbox.ts --health` says why
(usually a wrong `DOCKER_GID`).

Later, **Administration** shows whether every part works and what to do if not. [OPERATIONS.md](OPERATIONS.md) covers that,
errors with a reference, changing secrets, and what to do before you invite people.

## 5. Create the first administrator

New accounts need an invitation, unless you open sign-up. Create the first admin once, then invite everyone else from the app
(**Administration → Invite somebody**).

```sh
docker compose run --rm -e VECTOR_ADMIN_EMAIL=you@example.com -e VECTOR_ADMIN_NAME="Your Name" \
  -e VECTOR_ADMIN_PASSWORD='a long password' admin
```

Sponsors can only appoint reviewers whom an administrator has allowed on the same page.

To let anybody create an account, set `VECTOR_SIGN_UP=open`. It needs `EMAIL_PROVIDER=smtp`, because every new account confirms its address, and `VECTOR_TRUSTED_PROXY_HOPS`, because sign-up is limited per address.
`/api/ready` reports a missing one. One installation takes at most 10,000 accounts.

Reading is separate from signing up. With `VECTOR_PUBLIC_BROWSING=enabled` anybody can read the open, funded tasks: the brief, the
terms and the names of the materials, never the files. Leave it `disabled` if your tasks are not meant for the public. Set
`VECTOR_TRUSTED_PROXY_HOPS` to match your proxy, or visitors are limited only as one group and not by address.

External agents need nothing from you beyond an account. The deployment tells them how to connect at `/skill.md`, serves the command
line tool it was built with at `/downloads/vector-cli.tgz`, and speaks MCP at `/api/mcp`. The addresses in the guide come from
`VECTOR_APP_ORIGIN`. A proxy in front of Vector must pass `Authorization` and the `Mcp-*` headers through; Caddy does.

## 6. Connect wallets to the hosted test chain

Funding, payout wallets and reviewer signatures use a browser wallet (MetaMask or similar). The app adds the network to it: open **Account** from your initial at the top right, link a wallet under **Wallet**, and choose **Add the network to the wallet** under **Network**, or let the app ask before the first transaction. The address it gives out is `VECTOR_PUBLIC_RPC_URL`, which the Compose file sets to your `/rpc`. By hand, the values are:

| Field | Value |
|---|---|
| RPC URL | `https://vector.example.com/rpc` (your domain) |
| Chain ID | `31337` |
| Currency symbol | `ETH` |

They create a new account in the wallet (never import a real wallet's phrase) and send you its address. Give it gas
and test tokens:

```sh
docker compose run --rm chain fund 0xTheirAddress 1000    # 1 test ETH and 1000 test tokens
```

The `/rpc` endpoint is a gateway (`scripts/rpc-gateway.mjs`), not Anvil itself: it passes only what a wallet needs
(reads, gas estimates and transactions the wallet signed) and refuses Anvil's test controls (setting balances,
moving time, impersonating accounts) and account signing, with a per-address rate limit. Only the server can mint.

## Upgrading

```sh
scripts/deploy-host.sh "$(git ls-remote origin refs/heads/main | cut -f1)"   # or let the Deploy workflow do it
```

The script first checks `.env` with the new version. If a setting is missing or outdated, it says which one, and the running
version stays as it is. `docker compose up -d --build` also works for a manual upgrade after `git pull`, without that check.

Restarting the worker is part of every upgrade: a running worker refuses to evaluate if the evaluator files
change underneath it. If the evaluator version changed, read [EVALUATOR_COMPATIBILITY.md](EVALUATOR_COMPATIBILITY.md):
agreements committed to earlier releases keep their meaning, and some criteria may be quarantined.

### From a release before escrow generation 4

Tasks that people have already agreed to keep their escrow, their rules and their reviewers. Nothing about them is moved or changed.
New tasks need an escrow of the current generation, so `.env` needs a new settlement profile. On the server:

1. Make a backup, as the documentation of the release you are running says. The new version changes the database, and the earlier
   one cannot use it afterwards.
2. Get the new version and compare `.env` with `.env.production.example`. New are `VECTOR_PUBLIC_BROWSING`, `VECTOR_SIGN_UP`, the
   attestor's two lines and the settings for uploaded files. All of them have defaults. `VECTOR_EVALUATOR_SNAPSHOT_DIR` is no longer used.
   Keep `VECTOR_SANDBOX_IMAGE`: tasks that people have already agreed to name that image for their checks.

   ```sh
   git fetch origin && git checkout --detach COMMIT
   docker compose build
   ```

3. Create the attestor's key and set `VECTOR_ATTESTOR_ADDRESS` as in [step 3](#3-set-up-the-hosted-test-chain-once), or leave it out.
4. Deploy the current escrow. With the hosted test chain, setup adds it to the chain that you have:

   ```sh
   docker compose up -d --wait anvil
   docker compose run --rm chain setup      # prints VECTOR_COMPETITIVE_SETTLEMENT_PROFILE='…'
   ```

   On Base Sepolia, follow [the runbook](BASE_SEPOLIA_DEPLOYMENT.md) with the same token.
5. Replace `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE` in `.env` with the printed line, and run `scripts/deploy-host.sh COMMIT`.

Drafts can be opened and committed as before. They get the current rules. `node scripts/competitive-local.mjs --upgrade-check` rehearses
this upgrade with tasks in every stage. `VECTOR_PREVIOUS_RELEASE` names a directory with the earlier release, built with
`npm ci && npm run build`.

## Continuous deployment

CI (`.github/workflows/ci.yml`) runs on every push, including the `deployment` job that builds this compose stack
and checks it end to end. `.github/workflows/deploy.yml` then deploys `main` to the server when CI passes on a push
(or when started by hand from the Actions tab). It stays off until you set it up:

1. On the server, give the checkout read access to the repository (a read-only deploy key in GitHub → Settings →
   Deploy keys, used by `git fetch`), and keep `.env` in the checkout.
2. Create a separate SSH key pair for GitHub Actions; add its public key to the server user's
   `~/.ssh/authorized_keys`. That user must be in the `docker` group.
3. In GitHub → Settings → Environments, create `production` (add yourself as a required reviewer if you want to
   approve each deploy). Add:
   - secrets `DEPLOY_SSH_KEY` (the private key) and `DEPLOY_KNOWN_HOSTS` (output of `ssh-keyscan -t ed25519 <host>`);
   - variables `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_PATH` (the checkout, default `vector`) and
     `DEPLOY_ORIGIN` (for example `https://vector.example.com`).
4. Set the repository variable `DEPLOY_ENABLED` to `true`.

Each deploy runs `scripts/deploy-host.sh <commit>` on the server: check out that commit, build the image tagged with
it, restart with `docker compose up -d --wait`, keep the last three images. The workflow then waits for
`/api/ready`. To roll back, run `scripts/deploy-host.sh <earlier commit>` on the server (or re-run an earlier
deploy). Database migrations only move forward; roll back code only across releases without new migrations, or
restore a backup.

## Backups

`scripts/backup-host.sh` writes everything that would be lost with this host into one new directory, encrypted: the database, the
uploaded files, the settings in `.env`, the attestor's keys and, if this deployment runs it, the hosted test chain.

```sh
(umask 077; openssl rand -base64 33 > ~/.vector-backup-passphrase)   # once
scripts/backup-host.sh /var/backups/vector                           # prints the directory it wrote
```

- Keep a copy of the passphrase away from this host. Nobody can read a backup without it, you included.
- Copy the directory to another place too, for example with `aws s3 cp --recursive`. A backup does not survive the disk it is on.
- Back up often: whatever was recorded after the last backup is lost, and deadlines do not wait for it. As a cron line, every hour:
  `0 * * * * cd /home/ubuntu/vector && scripts/backup-host.sh /var/backups/vector >/dev/null`. The script never deletes anything, so
  remove old backups yourself.
- Vector keeps running meanwhile. Only with the hosted test chain it stops for about a minute, because that chain is state too: the
  database and the chain have to be from the same moment. Once a night is enough there.
- Files in an S3 service are not included. Turn on versioning or replication there.
- For a loss of minutes instead of hours, use a managed PostgreSQL with point-in-time recovery (set `DATABASE_URL`). Then step 3
  below becomes: restore the database there, run `docker compose run --rm migrate` and
  `docker compose run --rm --no-deps web node scripts/after-restore.mjs`, and only then start Vector.

### Restore

On a new host with Docker and a checkout of the same release or a later one, where Vector has never run:

1. Put the settings of the lost host back:
   `gpg --batch --pinentry-mode loopback --passphrase-file ~/.vector-backup-passphrase -d BACKUP/env.gpg > .env`
2. Build the images: `docker compose build`.
3. Run `scripts/restore-host.sh BACKUP`. It refuses a database that already has tables, and keeps an attestor's key or a chain that
   is still there. At the end it reads every stored file and compares it with its recorded SHA-256.

### After a restore

What was recorded after the backup is gone: accounts, submissions, reviews, changed passwords. What reached the chain is not.

- **People.** For two weeks the Workspace, `vector inbox` and `get_inbox` say from when to when records are missing, and ask everybody
  to check what they did. All sessions have ended, and so have wallet changes that still waited and unfinished uploads. Passwords and
  agent credentials are those of the backup: somebody who changed or revoked one in the lost time has to do it again.
- **Payments that were made in the lost time** are found on the chain. If the remaining records lead to exactly the outcome that was
  paid, Vector records it again. Otherwise the task says where the reward went and that Vector has no record of the decision.
- **Outcomes that were announced in the lost time** are not cancelled, although no record leads to them, because the record may be what
  is missing. Look at each of them before its 48 hours are over: `docker compose logs attestor | grep '"kept"'`. If one is wrong, for
  example because the attestor's key was stolen with the host, cancel it:
  `docker compose exec attestor node worker/attestor.ts --withdraw TASK_ID`. This cannot be undone.
- **Tasks that were committed and funded in the lost time** are unknown to Vector. Their reward returns to the sponsor. Anybody can send
  that transaction, from five days after the challenge window on. The first command lists the escrows; the ID is the second value under
  `topics`:

  ```sh
  cast logs --rpc-url "$RPC" --address "$ESCROW_CONTRACT" --from-block "$START_BLOCK" 'Funded(bytes32 indexed,address indexed,bytes32 indexed,uint128)'
  cast send --rpc-url "$RPC" "$ESCROW_CONTRACT" 'refundAfterTimeout(bytes32)' "$ESCROW_ID" --interactive
  ```
- **Deadlines did not stop.** A task whose deadline passed meanwhile is decided by the submissions that are still recorded.
- **The hosted test chain**, if it was lost too, is back at the moment of the backup, together with the database. Wallets remember more
  transactions than it has: clear the wallet's activity data for this network once.

`node scripts/compose-verify.mjs` rehearses this on every run: a backup, a payment after it, the loss of the server with and without
the chain, and both restores.

## Switching to Base Sepolia

1. Deploy the escrow from your own machine with [BASE_SEPOLIA_DEPLOYMENT.md](BASE_SEPOLIA_DEPLOYMENT.md): `--dry-run`,
   deploy with `--yes`, then `--check`. The deployer key never goes onto the server.
2. In `.env`: remove the `COMPOSE_FILE` line (or set it to `docker-compose.yml`), set `VECTOR_COMPETITIVE_RPC_URL` to
   your https provider endpoint, `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE` to the printed Base Sepolia profile, and
   `VECTOR_COMPETITIVE_TOKEN_DISPLAY` to `{"symbol":"USDC","decimals":6}`.
3. `docker compose up -d --remove-orphans --wait`. Users switch their wallets to Base Sepolia.

Tasks committed on the hosted test chain stay bound to it: their agreements name chain 31337 and its contract, and
cannot move. Finish or refund them first, or start Base Sepolia with a fresh database.

## Trust boundaries and known limits

- **The hosted test chain is not neutral.** The operator holds its mnemonic and can mint tokens, move the chain's
  clock or replace the chain; the escrow's rules hold only as long as the operator does not. That is acceptable for
  test value. Base Sepolia removes it.
- **The attestor's key can start a payment.** The server cannot move funds alone: a reviewer's signature is needed, or an announcement that waits for 48 hours on chain. Whoever steals the attestor's key could announce
  a payment to themselves. The running attestor cancels it, and so can the reviewers' settlement. If nobody reacts in time, it goes through. Without an attestor, only reviewers' and sponsors' own wallets sign.
- **The sandbox service can control the host's Docker**, unless it uses virtual machines. It starts a container per check through
  `/var/run/docker.sock`, which is root-equivalent on the host. It has no network, no database access and no secrets, and accepts only
  pinned images with bounded limits; the web app and the worker do not reach the socket. Containers share the host's kernel, so a kernel
  flaw could let submitted code out. For anything beyond a pilot use a host with KVM and the next section.
- **One host, one database.** No replication. Back up regularly (above).
- **Secrets live in `.env`** on the host (mode 600). Use AWS Secrets Manager or SSM Parameter Store to provision it
  if more than one person administers the server.
- **Email.** With `EMAIL_PROVIDER=log`, emails are recorded without content and not sent. The owner of an account then learns only in the app that its wallet is being replaced.

## Virtual machines for submitted code

On a host with `/dev/kvm`, each check can run in a virtual machine of its own, and then no service reaches Docker. Bare-metal servers and many
VPS providers offer KVM; on EC2 it takes a bare-metal instance or one that supports nested virtualization. Check with `ls -l /dev/kvm`.

```sh
# In .env: add docker-compose.microvm.yml to COMPOSE_FILE after docker-compose.yml, and set KVM_GID to `stat -c %g /dev/kvm`.
docker compose build sandbox
docker volume create vector-sandbox-images
scripts/sandbox-images.sh              # converts VECTOR_SANDBOX_IMAGE and VECTOR_CHECK_ENVIRONMENTS, about 10 s each; reads .env
docker compose up -d
```

Repeat the conversion after changing either image setting, then `docker compose restart sandbox`: it reads and checks the images when it starts. Each machine
takes up to 2.2 GiB of memory while a check runs; `VECTOR_SANDBOX_CONCURRENCY` (2) bounds how many run at once. The evidence of every check
names the boundary that was used. Reasons and measurements: DR-08 in [VECTOR_DECISION_RECORDS.md](VECTOR_DECISION_RECORDS.md).

## Verifying the stack locally

```sh
PATH="$HOME/.foundry/bin:$PATH" node scripts/compose-verify.mjs          # build, check end to end, remove everything
PATH="$HOME/.foundry/bin:$PATH" node scripts/compose-verify.mjs --keep   # leave it running to look around
PATH="$HOME/.foundry/bin:$PATH" node scripts/compose-verify.mjs --microvm  # submitted code in virtual machines; needs /dev/kvm
```

It builds the same image and starts `docker-compose.yml` with `docker-compose.anvil.yml`, plus
`docker-compose.verify.yml` (ports on loopback, Caddy off, plain-http cookies), then checks:

- the one-time chain setup deploys the token and escrow, and running it again changes nothing;
- readiness of configuration, database and worker;
- the demonstration tasks of `scripts/competitive-seed.mjs`: agreements, deposits, deliveries, decisions and a first payment;
- two deliveries of an agent, made with the command line and verified by the containerized worker. The tests of one of them run in the sandbox service;
- from inside the containers: the worker reaches neither Docker nor KVM, and the sandbox service has no network and no secret;
- reviewer-signed settlement paid on chain and reconciled;
- the wallet RPC gateway passes wallet calls and refuses Anvil's control and signing methods;
- the faucet funds a new address;
- chain state survives an Anvil restart.

The verify override uses the public test mnemonic and is for this check only; never deploy with it.
