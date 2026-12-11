# Vector operations runbook

## Backup

For the Docker Compose deployment, use the `pg_dump` inside the `db` container (see [DEPLOYMENT.md](DEPLOYMENT.md#backups)); the image has no PostgreSQL client. On a host with a PostgreSQL 16 client:

Backups are encrypted locally before they leave the host. Keep the passphrase in a secret manager;
do not place it in the repository or a checked-in `.env` file.

```bash
DATABASE_URL='postgresql://…' \
VECTOR_BACKUP_PASSPHRASE='from-secret-manager' \
VECTOR_BACKUP_DIR='/srv/vector/backups' \
npm run backup
```

The command writes a mode-0600 `vector-*.dump.enc` file and never prints the database URL or
passphrase. Copy the encrypted file to private durable storage with a retention policy.

## Restore drill

Restore into a new PostgreSQL database, never over the active database during a drill:

```bash
VECTOR_BACKUP_FILE='/srv/vector/backups/vector-…dump.enc' \
VECTOR_RESTORE_DATABASE_URL='postgresql://…/vector_restore' \
VECTOR_BACKUP_PASSPHRASE='from-secret-manager' \
VECTOR_RESTORE_CONFIRM=RESTORE_VECTOR \
npm run restore
```

Run migrations/readiness against the restored database, sign in with a test account, open a task,
verify that audit events and escrow records remain present, and record the restore duration. Rotate
the backup passphrase if it was exposed during the drill.

## Deployment checks

Deployment itself: [DEPLOYMENT.md](DEPLOYMENT.md) (Docker Compose on one host, Base Sepolia).

1. `docker compose up -d --build` runs migrations before web and worker start.
2. `/api/health` is process liveness. `/api/ready` returns `checks.configuration`, `checks.database` and
   `checks.worker` (a marketplace worker heartbeat within 2 minutes); all three must be true.
3. `docker compose run --rm worker node worker/competitive.ts --check-config` validates the settlement profile,
   RPC URL, sandbox image digest and other settings without printing values.
4. Exercise one funded task end to end on Base Sepolia before inviting real participants.
5. Confirm `VECTOR_TRUSTED_PROXY_HOPS` matches the proxies in front of web: `1` behind the shipped Caddy
   service, which replaces any client-supplied `X-Forwarded-For` with the connecting address. Use `0` if web is
   reachable directly, because a client could then forge the header.

## Sign-in throttling

Failed sign-ins and registrations are counted in PostgreSQL before any password hashing. With a trusted proxy:
8 attempts per source and account, 40 per account across all sources, and 60 per source across all accounts, each
per 15 minutes. Without one, the per-account limit is 8 per 15 minutes. A flood backstop (300 sign-ins or 120
registrations per minute site-wide) bounds hashing work. No limit that a single source can reach cheaply blocks everyone.
One targeted account can still be locked for a window (8 failures without a proxy; 40 from 5 or more sources behind one). A blocked client receives `429` with `Retry-After`.

## Secret rotation

Rotate `SESSION_SECRET`, SMTP credentials and RPC
credentials through a staged deployment. Session-secret rotation intentionally invalidates existing
sessions; API tokens remain separately revocable and should be rotated when worker/tool credentials
change.
