# Vector operations runbook

## Backup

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

1. Run migrations before starting web and worker services.
2. Confirm `/api/health` returns process liveness and `/api/ready` returns database and worker readiness.
3. Confirm the worker has a fresh heartbeat and the Base Sepolia reconciler has RPC, contract, start-block,
   confirmation, and overlap settings.
4. Confirm `VERIFIER_IMAGE` is an immutable digest and `NEXT_PUBLIC_*` settlement values were supplied
   as Docker build arguments.
5. Exercise one reference task in staging before accepting real invited work.
6. Confirm `VECTOR_TRUSTED_PROXY_HOPS` matches the proxies in front of web: `1` behind the shipped Caddy
   service, which replaces any client-supplied `X-Forwarded-For` with the connecting address. Use `0` if web is
   reachable directly, because a client could then forge the header.

## Sign-in throttling

Failed sign-ins and registrations are counted in PostgreSQL before any password hashing. With a trusted proxy:
8 attempts per source and account, 40 per account across all sources, and 60 per source across all accounts, each
per 15 minutes. Without one, the per-account limit is 8 per 15 minutes. A flood backstop (300 sign-ins or 120
registrations per minute site-wide) bounds hashing work. No limit that a single source can reach cheaply blocks everyone.
One targeted account can still be locked for a window (8 failures without a proxy; 40 from 5 or more sources behind one). A blocked client receives `429` with `Retry-After`.

## Secret rotation

Rotate `SESSION_SECRET`, `WORKER_AUTH_SECRET`, SMTP credentials, WalletConnect credentials, and RPC
credentials through a staged deployment. Session-secret rotation intentionally invalidates existing
sessions; API tokens remain separately revocable and should be rotated when worker/tool credentials
change.
