# Dependencies are prepared separately; execution always uses an immutable image ID/digest.
FROM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370
WORKDIR /opt/vector
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
USER 10001:10001
WORKDIR /work
ENTRYPOINT ["node", "--max-old-space-size=512", "--disable-proto=throw", "--no-warnings", "/work/scripts/reference-worker.mjs"]
