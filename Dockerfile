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
# PostgreSQL client tools for verified backups and restore drills. Keep the
# major version >= the PostgreSQL server major (compose runs postgres:18).
ENV NODE_ENV=production \
    PORT=3000 \
    DB_PATH=/data/data.db \
    BACKUP_DIR=/data/backups \
    PG_BIN=/usr/lib/postgresql/18/bin
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl ca-certificates gnupg \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-18 \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /data /data/backups \
 && chown -R node:node /data

COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# Operator scripts run inside the container per the runbook (owner, reset-2fa,
# preflight, reencrypt-secrets), and `npm run db:postgres` needs the PostgreSQL
# schema in db/postgres.
COPY scripts ./scripts
COPY db ./db

USER node
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/healthz" || exit 1

CMD ["node", "src/server.js"]
