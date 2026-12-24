#!/usr/bin/env bash
# Runs on the server: writes everything that would be lost with this host into one new directory, encrypted. That is the database, the
# uploaded files, the settings in .env, the attestor's keys and, if this deployment runs one, the hosted test chain.
# scripts/restore-host.sh puts it back.
# Runbook: docs/DEPLOYMENT.md.
#
#   scripts/backup-host.sh /var/backups/vector     writes /var/backups/vector/<time>, and prints that path
#
# The passphrase is in the file VECTOR_BACKUP_PASSPHRASE_FILE (default: ~/.vector-backup-passphrase). Nobody can read a backup without
# it, so keep a copy of it away from this host.
#
# Vector keeps running. Only with the hosted test chain it stops for about a minute, because the chain and the database have to be from
# the same moment. A public chain remembers by itself what happened after the backup.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

parent="${1:?usage: scripts/backup-host.sh DIRECTORY}"
passphrase="${VECTOR_BACKUP_PASSPHRASE_FILE:-$HOME/.vector-backup-passphrase}"
if [ ! -s "$passphrase" ]; then
  echo "There is no passphrase in $passphrase. Create one, and keep a copy away from this host:" >&2
  echo "  (umask 077; openssl rand -base64 33 > \"$passphrase\")" >&2
  exit 1
fi
services="$(docker compose config --services)"
has() { grep -qx "$1" <<<"$services"; }
once() { docker compose run --rm --no-deps -T "$@"; }
secret() { gpg --batch --quiet --no-symkey-cache --pinentry-mode loopback --passphrase-file "$passphrase" "$@"; }
encrypt() { secret --symmetric --cipher-algo AES256 --output "$work/$1"; }

time="$(date -u +%Y%m%dT%H%M%SZ)"
work="$parent/$time.unfinished"
mkdir -p "$parent"
mkdir "$work"

if has anvil; then
  stopped=()
  for service in web worker attestor rpc-gateway anvil; do if has "$service"; then stopped+=("$service"); fi; done
  # Whatever happens from here on, Vector starts again.
  trap 'docker compose up -d --no-build --quiet-pull >&2' EXIT
  docker compose stop "${stopped[@]}" >&2
fi

# The database first: every file that it names is then still there for the second step.
docker compose exec -T db sh -c 'exec pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' | encrypt database.dump.gpg
secret --decrypt "$work/database.dump.gpg" | docker compose exec -T db pg_restore --list >/dev/null

store="$(once web printenv VECTOR_OBJECT_STORE_DIR || true)"
if [ -n "$store" ]; then
  # New files may arrive meanwhile. tar reports that with exit code 1, and they are not needed.
  once web sh -c 'mkdir -p "$0/objects"; tar -C "$0" -cf - objects || [ $? -eq 1 ]' "$store" | encrypt files.tar.gpg
  files="$(secret --decrypt "$work/files.tar.gpg" | tar -tf - | grep -vc '/$' || true) files"
else
  files="no files: they are in the S3 service, which needs a backup of its own"
fi
if [ -f .env ]; then encrypt env.gpg < .env; fi
if has attestor; then once --entrypoint tar attestor -C /var/lib/vector/attestor -cf - . | encrypt attestor.tar.gpg; fi
if has anvil; then once --entrypoint tar anvil -C /data -cf - . | encrypt chain.tar.gpg; fi

printf 'time %s\ncommit %s\ncontains %s\n' "$time" "$(git rev-parse HEAD 2>/dev/null || echo unknown)" "$files" > "$work/contents.txt"
mv "$work" "$parent/$time"
docker compose exec -T db sh -c 'exec psql -qX -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" "$POSTGRES_DB" -c "INSERT INTO vector_backups DEFAULT VALUES"' </dev/null \
  || echo "The backup is complete, but the administration page does not know about it." >&2
echo "$parent/$time"
