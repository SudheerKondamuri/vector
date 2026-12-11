# Deploying Vector with Docker Compose (EC2 or any Linux host)

One host runs PostgreSQL, the web app, the verification worker and Caddy (automatic HTTPS). Settlement runs on
**Base Sepolia only**: the escrow contract must be deployed there first. Nothing here uses mainnet or real funds.

The same `docker-compose.yml` is verified locally against a disposable chain by `node scripts/compose-verify.mjs`
(see [Verifying the stack locally](#verifying-the-stack-locally)).

## What you need

| Item | Notes |
|---|---|
| A Linux host | EC2 `t3.large` (2 vCPU, 8 GiB) recommended; `t3.medium` works if you build the image elsewhere. 30 GiB disk. Ubuntu 24.04 or Amazon Linux 2023. |
| Security group | Inbound 80 and 443 from anywhere, 22 from your IP only. Nothing else: PostgreSQL and the app are not published. |
| A DNS name | An A record (for example `vector.example.com`) pointing at the host's Elastic IP. Caddy obtains the certificate. |
| Base Sepolia RPC | An https endpoint from a provider (Alchemy, Infura, QuickNode…). The public `https://sepolia.base.org` is rate limited. |
| The escrow deployment | Address printed by `scripts/competitive-deploy.mjs`; see [BASE_SEPOLIA_DEPLOYMENT.md](BASE_SEPOLIA_DEPLOYMENT.md). Needs a testnet-only deployer key funded with Base Sepolia ETH. |
| Email (optional) | SMTP credentials. Without them, invitations are copied from the app by an admin and password reset is unavailable. |

## 1. Prepare the host

```sh
# Docker Engine and the Compose plugin (Ubuntu: https://docs.docker.com/engine/install/ubuntu/)
sudo usermod -aG docker "$USER" && newgrp docker
docker compose version                    # v2.24 or later

git clone git@github.com:SudheerKondamuri/vector.git && cd vector

# Evaluator snapshot directory: written by the worker (uid 1001), mounted into sandboxes by the host's Docker.
sudo install -d -m 0750 -o 1001 -g "$(getent group docker | cut -d: -f3)" /var/lib/vector/evaluator-snapshots

# The digest-pinned sandbox image for code-test criteria.
docker pull node:25-bookworm-slim
docker image inspect --format '{{index .RepoDigests 0}}' node:25-bookworm-slim   # use as VECTOR_SANDBOX_IMAGE (node@sha256:…)
```

## 2. Deploy the escrow (once, from your own machine)

Follow [BASE_SEPOLIA_DEPLOYMENT.md](BASE_SEPOLIA_DEPLOYMENT.md): `--dry-run`, then deploy with `--yes`, then `--check`.
Copy the printed `VECTOR_COMPETITIVE_SETTLEMENT_PROFILE` value. The deployer key never goes onto the server.

## 3. Configure

```sh
cp .env.production.example .env && chmod 600 .env
openssl rand -hex 32    # once for POSTGRES_PASSWORD, once for SESSION_SECRET
nano .env               # domain, origin, secrets, RPC, settlement profile, sandbox image, DOCKER_GID
```

## 4. Start

```sh
scripts/deploy-host.sh "$(git rev-parse HEAD)"   # builds the image, migrates, starts web, worker and Caddy
docker compose ps                       # web healthy, worker running, migrate and sandbox-image exited 0
curl -s https://vector.example.com/api/ready
# {"status":"ready","checks":{"configuration":true,"database":true,"worker":true},...}
```

If `ready` is false, `checks` names the failing part. `docker compose logs worker` prints configuration problems
by setting name, never their values.

## 5. Create the first administrator

The site is invitation-only. Create the first admin once, then invite everyone else from the app
(profile menu → Account & wallet → Create member invitation).

```sh
docker compose run --rm -e VECTOR_ADMIN_EMAIL=you@example.com -e VECTOR_ADMIN_NAME="Your Name" \
  -e VECTOR_ADMIN_PASSWORD='a long password' admin
```

Reviewers need a reviewer grant from an admin in the same panel before sponsors can appoint them.

## Upgrading

```sh
scripts/deploy-host.sh "$(git ls-remote origin refs/heads/main | cut -f1)"   # or let the Deploy workflow do it
```

`docker compose up -d --build` also works for a manual upgrade after `git pull`.

Restarting the worker is part of every upgrade: a running worker refuses to evaluate if the evaluator files
change underneath it. If the evaluator version changed, read [EVALUATOR_COMPATIBILITY.md](EVALUATOR_COMPATIBILITY.md):
agreements committed to earlier releases keep their meaning, and some criteria may be quarantined.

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

PostgreSQL holds all application state. The chain holds the funds.

```sh
docker compose exec -T db pg_dump -U vector -Fc vector | gpg --symmetric --cipher-algo AES256 -o "vector-$(date +%F).dump.gpg"
```

Copy the encrypted file off the host (for example to S3 with a retention policy). Restore into a fresh stack with
`gpg -d … | docker compose exec -T db pg_restore -U vector -d vector --clean --if-exists`. Also snapshot the EBS
volume (Data Lifecycle Manager) for whole-host recovery.

## Trust boundaries and known limits

- **The worker can control the host's Docker.** It starts verification sandboxes through `/var/run/docker.sock`,
  which is root-equivalent on the host. Sandboxes themselves run without network, read-only, non-root, with
  CPU, memory and process limits. For anything beyond a testnet pilot, run the worker on a separate host, or use a
  rootless Docker daemon or a dedicated sandbox host for the socket.
- **One host, one database.** No replication. Back up regularly (above).
- **Secrets live in `.env`** on the host (mode 600). Use AWS Secrets Manager or SSM Parameter Store to provision it
  if more than one person administers the server.
- **Email.** With `EMAIL_PROVIDER=log`, emails are recorded without content and not sent.
- **No platform signing key.** Settlement is signed by appointed reviewers in their own wallets; the server cannot
  move funds.

## Verifying the stack locally

```sh
PATH="$HOME/.foundry/bin:$PATH" node scripts/compose-verify.mjs          # build, check end to end, remove everything
PATH="$HOME/.foundry/bin:$PATH" node scripts/compose-verify.mjs --keep   # leave it running to look around
```

It builds the same images, starts them with `docker-compose.verify.yml` (local Anvil chain on loopback, Caddy off,
plain-http cookies) and checks: readiness of configuration, database and worker; sponsor commitment and funding
through the API; an agent submission verified by the containerized worker; a `node-test@1` submission run in a
sandbox started from the worker container through the host's Docker; reviewer-signed settlement paid on chain and
reconciled. The override is for verification only and refuses to be useful on a public host (local chain profile,
loopback-only RPC).
