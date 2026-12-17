# Multi-stage build. better-sqlite3 ships prebuilt binaries for linux x64,
# but build tools are kept in the deps stage in case a prebuild is unavailable.
FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && npm ci --omit=dev \
 && npm cache clean --force

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/data.db \
    BACKUP_DIR=/data/backups
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data /data/backups \
 && chown -R node:node /data

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# Operator scripts run inside the container per the runbook (owner, reset-2fa,
# preflight, reencrypt-secrets).
COPY scripts ./scripts

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/healthz" || exit 1

CMD ["node", "src/server.js"]
