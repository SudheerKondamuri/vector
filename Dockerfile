FROM postgres:16-bookworm AS postgres-tools

FROM node:25-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:25-bookworm-slim AS builder
WORKDIR /app
COPY --from=dependencies /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build
RUN rm -rf .next/cache

FROM node:25-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
RUN apt-get update \
  && apt-get install -y --no-install-recommends git docker.io postgresql-client \
  && rm -rf /var/lib/apt/lists/* \
  && groupadd --system --gid 1001 vector \
  && useradd --system --uid 1001 --gid vector vector
COPY --from=builder --chown=vector:vector /app/package.json /app/package-lock.json ./
COPY --from=builder /app/node_modules ./node_modules
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund --package-lock=false
COPY --from=postgres-tools /usr/lib/postgresql/16/bin/pg_dump /usr/local/bin/pg_dump
COPY --from=postgres-tools /usr/lib/postgresql/16/bin/pg_restore /usr/local/bin/pg_restore
COPY --from=postgres-tools /usr/lib/x86_64-linux-gnu/libpq.so.5* /usr/lib/x86_64-linux-gnu/
COPY --from=builder /app/.next ./.next
RUN mkdir -p .next/cache && chown vector:vector .next/cache
COPY --from=builder --chown=vector:vector /app/public ./public
COPY --from=builder --chown=vector:vector /app/app ./app
COPY --from=builder --chown=vector:vector /app/components ./components
COPY --from=builder --chown=vector:vector /app/lib ./lib
COPY --from=builder --chown=vector:vector /app/scripts ./scripts
COPY --from=builder --chown=vector:vector /app/db ./db
COPY --from=builder --chown=vector:vector /app/worker ./worker
COPY --from=builder --chown=vector:vector /app/fixtures ./fixtures
COPY --from=builder --chown=vector:vector /app/verifier ./verifier
COPY --from=builder --chown=vector:vector /app/cli ./cli
USER vector
EXPOSE 3000
CMD ["npm", "run", "start:container"]
