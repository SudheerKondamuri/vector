#!/usr/bin/env bash
# Runs on the server: deploys one commit with Docker Compose. Called by .github/workflows/deploy.yml over SSH,
# or by hand: scripts/deploy-host.sh <commit-sha>. Rollback: run it again with an earlier commit.
# The image is tagged with the commit and as vector-app:local (what docker-compose.yml runs by default), so plain
# `docker compose` commands keep using the deployed image.
set -euo pipefail

# The whole script is read before the checkout below replaces this file.
main() {
  local sha="${1:-}"
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || { echo "usage: scripts/deploy-host.sh <40-hex commit sha>" >&2; return 2; }
  cd "$(dirname "$0")/.."
  [ -f .env ] || { echo ".env is missing (see .env.production.example)" >&2; return 1; }
  git fetch --quiet origin
  git checkout --quiet --detach "$sha"
  docker build --quiet -t "vector-app:$sha" -t vector-app:local .
  # A rollback may reach a commit from before the sandbox service.
  if [ -f Dockerfile.sandbox ]; then
    docker build --quiet -f Dockerfile.sandbox -t vector-sandbox:local .
    if grep -q '^COMPOSE_FILE=.*docker-compose.microvm.yml' .env; then
      docker volume create vector-sandbox-images >/dev/null
      scripts/sandbox-images.sh
    fi
  fi
  if grep -q '^COMPOSE_FILE=.*docker-compose.anvil.yml' .env; then docker build --quiet -f Dockerfile.chain -t vector-chain:local .; fi
  docker compose up -d --no-build --remove-orphans --wait --wait-timeout 300
  # Keep the three most recent commit images for rollback.
  docker image ls vector-app --format '{{.CreatedAt}}\t{{.Repository}}:{{.Tag}}' | grep -v ':local$' | sort -r | tail -n +4 | cut -f2 \
    | xargs -r docker image rm >/dev/null 2>&1 || true
  echo "deployed $sha"
}
main "$@"
exit
