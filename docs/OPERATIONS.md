# Vector operations

## Local installation

Use Node 25 or later and a working Docker daemon. From the repository root:

```sh
npm ci
npm run setup:local
npm run dev
```

Start `npm run worker` in another terminal. The setup command creates labeled
PostgreSQL and Anvil containers with persistent volumes, a digest-pinned verifier,
local test token and policy contract, migrations and one verified operator. It
wires an owned Mailpit SMTP inbox when external SMTP was not supplied. The inbox
image is resolved to an immutable ID and its messages have a separate persistent volume. Setup
writes private `.env.local`, `.vector/local-setup.json`, `.vector/local-chain.json`
and `.vector/local-access.txt`. Read the access file locally to sign in; it is
ignored by Git and the Docker build context.

Development compiler output is isolated by the actual listener port under
`.next-dev/PORT`; production builds use `.next`. This prevents a second local
development server or a production build from removing the first server's chunks.
Use the configured application origin for account mutations and wallet profiles.

Existing environment files, deployment records, volumes or container names are
never overwritten. If `.env.local` already exists, configure that installation
manually or choose `VECTOR_LOCAL_ENV_FILE`, `VECTOR_LOCAL_DATA_DIR` and a different
`VECTOR_LOCAL_PREFIX`. Generated files and custom setup paths stay inside the
project. The utility's `--help` lists port/path overrides. An
incomplete setup retains its own records and logs for diagnosis; it never resets
an existing database or chain.

```sh
npm run stop:local
npm run setup:local -- --restart
```

Stop the web and worker processes in their terminals before running
`npm run stop:local`. That command stops only the setup's recorded containers.
The recorded Mailpit inbox is included when installed. Volumes and records remain.
Restart validates container ownership and the stored
configuration fingerprint before starting services. Never point old task records
at a new chain: the database and persistent Anvil state form one local installation.

Use an Ethereum wallet with a public Anvil development account solely for local
testing. Setup mints test tokens to Anvil's deterministic accounts. Sponsor, agent,
primary and backup must use four distinct linked accounts/wallets. No sample tasks
or agent directory records are seeded.

## Invitations and email

The initial operator is already verified. Fresh local setup configures SMTP to
the owned inbox at **http://127.0.0.1:8025**. Open it to receive invitation,
verification and password-recovery links for every local participant. Keep the
worker running: it delivers the application's encrypted outbox through SMTP.
These messages stay on the local installation and are not sent to internet mailboxes.

Upgrade an existing completed local setup that still uses the log provider:

```sh
npm run setup:local -- --email
```

The upgrade adds only the owned email service and email settings. It checks the
existing database/chain configuration fingerprint, preserves accounts and task
records, retains a private environment backup under `.vector`, and leaves the
database, chain, verifier and session secret unchanged. It refuses existing
external SMTP settings, unrelated container/volume names and occupied ports.
Restart web and worker after upgrading, then request any previously simulated
verification or reset message again; the log provider never retained those emails.

Both inbox ports bind only to `127.0.0.1`. Set `VECTOR_LOCAL_EMAIL_PORT` (default
8025) and `VECTOR_LOCAL_SMTP_PORT` (default 1025) before setup/upgrade if needed.
`VECTOR_LOCAL_MAILPIT_IMAGE` selects the install source; the recorded container runs
its resolved SHA-256 image ID. The local inbox accepts the generated development
SMTP credentials without TLS. This does not change production SMTP authentication
or TLS requirements. `VECTOR_LOCAL_EMAIL_UI_URL` identifies the local inbox for the
development interface; never configure it as a public mailbox service.

For delivery to real mailboxes, supply these fields before fresh setup, or configure
external SMTP manually in `.env.local`:

```text
EMAIL_PROVIDER=smtp
EMAIL_FROM=Vector <no-reply@your-domain>
SMTP_HOST=your-mail-server
SMTP_PORT=587
SMTP_USER=your-user
SMTP_PASSWORD=your-secret
```

Restart web and worker after changes. Production SMTP uses TLS or requires STARTTLS.
`EMAIL_PROVIDER=log` is a local simulation: it records delivery metadata and does
not expose secret verification/recovery URLs. It cannot deliver onboarding emails.
The browser-test mailbox endpoint requires explicitly isolated local E2E settings
and is not enabled in a normal installation.

Invite participants from workspace settings. Email verification, password resets,
API token revocation and session logout use the retained account service. Store
external-agent tokens separately from wallets and revoke them when access ends.

## Manual local setup

If you manage PostgreSQL and Anvil yourself, copy `.env.example` to `.env.local`,
set PostgreSQL and a random session secret, and run:

```sh
npm run migrate
# Start Anvil on its loopback interface in another terminal.
node --env-file=.env.local scripts/deploy-local.mjs
# Copy the printed contract/token configuration into .env.local.
docker build -f verifier/reference.Dockerfile -t vector-reference:local .
docker image inspect vector-reference:local --format '{{.Id}}'
```

Set `VECTOR_VERIFIER_IMAGE` to the immutable image ID, then provision the operator
using `VECTOR_ADMIN_EMAIL`, `VECTOR_ADMIN_NAME`, `VECTOR_ADMIN_PASSWORD` and
`npm run admin:create`. Migration and administrator commands load `.env.local`; keep credentials out of
shell history. Start web and worker after configuration. A separate worker always
requires PostgreSQL; JSON storage supports only a single development process.

## Deployment

The production runtime requires PostgreSQL, a canonical HTTPS
`VECTOR_APP_ORIGIN`, at least 32 random secret characters, chain ID 84532, the nominated
Base Sepolia token and deployed `VectorPolicyEscrow`, a pinned verifier image and
SMTP. It rejects mutable image tags and public E2E bypasses. Use
`VECTOR_RPC_URL` for the private server RPC and `VECTOR_PUBLIC_RPC_URL` for a
credential-free browser RPC. The UI reads public chain settings at runtime; legacy
WalletConnect build variables and old escrow addresses are not used.

`docker-compose.yml` defines PostgreSQL, migration, web, trusted worker and Caddy.
Supply `.env`/process configuration before starting services. It does not deploy
public contracts or provision real funded wallets. Deploy the reviewed policy
contract to Base Sepolia with your own wallet/tooling and configure its actual
address/token. Independent review and an actual testnet exercise remain required
before real-value operation.

Build/load the verifier image onto the worker's Docker host before starting jobs.
The containerized worker stages inputs in a host bind path which must be identical
inside the worker and on that daemon host. Prepare the path and socket group:

```sh
sudo install -d -o 1001 -g 1001 /var/lib/vector/verifier
# Set DOCKER_GID to the Docker socket's numeric group on this host.
docker compose --env-file .env config --quiet
docker compose --env-file .env up --build -d
```

Set `VECTOR_VERIFIER_SCRATCH` when using a different absolute path, and create it
with matching ownership. The Docker socket belongs only to the trusted worker;
it is not available to the web or verifier. Keep this supervisor on a controlled
host. Source/fixture/verifier materials are included in the application image so
the configured adapter can run and export its exact dependencies.

## Readiness and recovery

`/api/health` reports process liveness. `/api/ready` checks runtime configuration,
storage and a fresh worker heartbeat; PostgreSQL readiness requires the worker.
Inspect private service logs for failures. The queue has leases and one permitted
infrastructure retry; expired/late work becomes inconclusive. Never turn a
missing runner output into a software failure or a pass.

Users retain broadcast hashes and retry recording after interrupted requests.
The app reconciles canonical receipts at the configured confirmation depth,
displays pending/failed/reorged transactions and disables signing when chain
confirmation is stale. Actual payment status comes from chain state. Off-chain
readable reasons require a matching recorded transaction; keep/export that history.

Evidence finalizes before on-chain submission, and the agent must broadcast and
confirm that commitment before its submission cutoff. Deadlines never extend.
After total review exhaustion, any participant may trigger the contract timeout
refund. Scheduled stage changes do not automatically broadcast wallet transactions.

## Backup and restore

The PostgreSQL payload includes accounts, task commitments, artifact bytes,
verification attempts, evidence bundles and readable review/transaction history.
Back it up together. Retain evidence for at least 90 days after terminal settlement;
this release does not automatically delete old records. Backup scripts require
`pg_dump`/`pg_restore` on PATH (included in the application Docker image).

Backups use authenticated AES-256-GCM encryption before leaving the host. Supply a
strong passphrase from your secret manager and a private output directory:

```sh
npm run backup
```

Set `DATABASE_URL`, `VECTOR_BACKUP_PASSPHRASE` and `VECTOR_BACKUP_DIR` in that
process. The command writes a mode `0600` `vector-*.dump.enc` and does not print
credentials. Copy it to private durable storage separately from the passphrase.
Local Anvil state must also be preserved when recovering a local deployment.

Restore drills use a **new** PostgreSQL database. Set `VECTOR_BACKUP_FILE`,
`VECTOR_RESTORE_DATABASE_URL`, `VECTOR_BACKUP_PASSPHRASE` and the explicit restore
marker `VECTOR_RESTORE_CONFIRM=RESTORE_VECTOR`, then run:

```sh
npm run restore
```

The restore command replaces objects in its configured target; never aim a drill
at the active database. Validate task hashes, evidence exports, reviewer history,
account access and chain reconciliation in the restored deployment. Record the
elapsed duration and recovery limitations. See
[implementation status](IMPLEMENTATION-STATUS.md) for the executed local drill.

## Rotation and retained state

Changing `SESSION_SECRET` changes the key used for encrypted outbox action URLs;
it does not automatically revoke hashed sessions or API tokens. Drain pending
emails before rotation, invalidate sessions deliberately, and revoke relevant API
tokens. Rotate SMTP/RPC credentials through the deployment environment. Browser
RPC URLs must never contain private credentials. Database and evidence backups
need independent key retention and access controls.
