#!/usr/bin/env bash
# Runs on the server: puts a backup of scripts/backup-host.sh into an empty deployment, starts Vector and checks every file.
# Runbook: docs/DEPLOYMENT.md.
#
#   scripts/restore-host.sh /var/backups/vector/<time>
#
# Needs the .env of the lost host (it is in the backup), images of the same release or a later one, and the passphrase of the backup.
# It never replaces anything. If the database already has tables, it stops. An attestor key or a test chain that is still there is kept.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

backup="${1:?usage: scripts/restore-host.sh BACKUP_DIRECTORY}"
passphrase="${VECTOR_BACKUP_PASSPHRASE_FILE:-$HOME/.vector-backup-passphrase}"
[ -f "$backup/database.dump.gpg" ] || { echo "$backup is not a finished backup: it has no database.dump.gpg." >&2; exit 1; }
[ -s "$passphrase" ] || { echo "There is no passphrase in $passphrase." >&2; exit 1; }
services="$(docker compose config --services)"
has() { grep -qx "$1" <<<"$services"; }
once() { docker compose run --rm --no-deps -T "$@"; }
decrypt() { gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-file "$passphrase" --decrypt "$backup/$1"; }

docker compose up -d --no-build --wait db >&2
tables="$(docker compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT count(*) FROM pg_tables WHERE schemaname = '"'public'"'"')"
if [ "$tables" != 0 ]; then
  echo "This database is not empty, so nothing was changed. Restore into a deployment whose database volume is new." >&2
  exit 1
fi

if [ -f "$backup/files.tar.gpg" ]; then
  store="$(once web printenv VECTOR_OBJECT_STORE_DIR)"
  decrypt files.tar.gpg | once web tar -C "$store" --skip-old-files -xf -
fi
if [ -f "$backup/attestor.tar.gpg" ] && has attestor; then
  decrypt attestor.tar.gpg | once --entrypoint sh attestor -c 'cd /var/lib/vector/attestor; [ -z "$(ls -A)" ] || echo "The attestor already has a key. It was kept." >&2; tar --skip-old-files -xf -'
fi
if [ -f "$backup/chain.tar.gpg" ] && has anvil; then
  decrypt chain.tar.gpg | once --entrypoint sh anvil -c 'if [ -e /data/anvil-state.json ]; then echo "The test chain still has its state. It was kept." >&2; cat >/dev/null; else tar -C /data -xf -; fi'
fi

# The database last, and in one transaction: if anything fails until here, this script can simply run again.
decrypt database.dump.gpg | docker compose exec -T db sh -c 'exec pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --single-transaction --exit-on-error'
trap 'echo "The database is restored, but not everything after it is done. Run the rest of this script by hand." >&2' ERR
once migrate >&2
once web node scripts/after-restore.mjs

docker compose up -d --no-build --wait --wait-timeout 300 >&2
docker compose exec -T worker node scripts/files-check.mjs
echo "Restored $backup. Now read \"After a restore\" in docs/DEPLOYMENT.md."
