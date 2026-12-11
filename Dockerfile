# One image for the web app, the verification worker and one-off commands (migrate, create-admin).
# Build: docker compose build. Runbook: docs/DEPLOYMENT.md.

FROM node:25-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:25-bookworm-slim AS builder
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build \
  && node scripts/evaluator-digest.mjs --check \
  && npm prune --omit=dev

# Only the Docker command-line client: the worker starts verification sandboxes through the host's daemon.
FROM docker:27-cli AS docker-cli

FROM node:25-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
RUN groupadd --system --gid 1001 vector && useradd --system --uid 1001 --gid vector --home-dir /app vector
COPY --from=builder --chown=root:root /app/package.json /app/package-lock.json /app/next.config.mjs ./
COPY --from=builder --chown=root:root /app/node_modules ./node_modules
COPY --from=builder --chown=root:root /app/.next ./.next
COPY --from=builder --chown=root:root /app/public ./public
COPY --from=builder --chown=root:root /app/lib ./lib
COPY --from=builder --chown=root:root /app/worker ./worker
COPY --from=builder --chown=root:root /app/db ./db
COPY --from=builder --chown=root:root /app/scripts ./scripts
# Contract sources for the hosted test chain's one-time setup (scripts/anvil-chain.mjs compiles them with solc).
COPY --from=builder --chown=root:root /app/contracts/src ./contracts/src
COPY --from=builder --chown=root:root /app/contracts/legacy ./contracts/legacy
COPY --from=builder --chown=root:root /app/contracts/test/VectorCompetitionEscrowV2.t.sol ./contracts/test/
# Application files are owned by root and read-only to the service user; Next.js writes only its cache.
RUN mkdir -p .next/cache && chown vector:vector .next/cache
USER vector
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
