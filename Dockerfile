# One image for the web app, the verification worker and one-off commands (migrate, create-admin).
# Build: docker compose build. Runbook: docs/DEPLOYMENT.md.

FROM node:25-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci && npm cache clean --force

FROM dependencies AS builder
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# The compiler and the build cache are only needed for building: 400 MB.
RUN npm run build \
  && node scripts/evaluator-digest.mjs --check \
  && npm prune --omit=dev \
  && rm -r .next/cache node_modules/@next/swc-*

FROM node:25-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN groupadd --system --gid 1001 vector && useradd --system --uid 1001 --gid vector --home-dir /app vector
COPY --from=builder --chown=root:root /app/package.json /app/package-lock.json /app/next.config.mjs ./
COPY --from=builder --chown=root:root /app/node_modules ./node_modules
COPY --from=builder --chown=root:root /app/.next ./.next
COPY --from=builder --chown=root:root /app/public ./public
COPY --from=builder --chown=root:root /app/lib ./lib
COPY --from=builder --chown=root:root /app/worker ./worker
COPY --from=builder --chown=root:root /app/db ./db
COPY --from=builder --chown=root:root /app/scripts ./scripts
# Application files are owned by root and read-only to the service user; Next.js writes only its cache.
# Compose mounts the shared file storage at /var/lib/vector/objects, and the attestor's key, for that service only, at /var/lib/vector/attestor.
RUN mkdir -p .next/cache /var/lib/vector/objects /var/lib/vector/attestor \
  && chown vector:vector .next/cache /var/lib/vector/objects /var/lib/vector/attestor && chmod 700 /var/lib/vector/objects /var/lib/vector/attestor
USER vector
EXPOSE 3000
CMD ["node", "node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", "3000"]
