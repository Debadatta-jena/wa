# PLAN - project state and local data handling

This file records the current plan and, explicitly, which data stays local instead of
being pushed to git. It is a snapshot, not a live configuration source: the code is the
source of truth, and `.env.example` lists every supported setting.

## 1. Current state

- **Product**: WhatsApp booking platform for appointment businesses - Express API +
  worker on PostgreSQL in production (the async data layer is identical on both backends; SQLite remains the local dev/test default), Next.js 16 staff dashboard, and a standalone SaaS operator
  console at `/ops`.
- **Shipped**: booking bot (WhatsApp + public web chat), durable outbox, multi-tenant
  accounts and roles, shared team inbox, campaign upgrades (CSV import, template
  variables, scheduling), template studio, Meta usage/cost tracking, knowledge base
  (RAG) and keyword flows, platform operator console with tenant activity, usage and
  billing views, self-serve per-tenant WhatsApp onboarding (encrypted credentials,
  tenant webhook signatures, Graph test/subscribe, dashboard WhatsApp channel page),
  device session management, plan limits, Stripe customer portal, Resend email,
  retention pruning, dashboard CSP, request ids and latency histograms (ADR 0013),
  TOTP two-factor authentication with recovery codes and rotating refresh tokens (ADR 0014),
  hybrid sales flow: public pricing page, per-plan Stripe checkout, operator plan
  overrides in `/ops` and trial reminder emails (ADR 0015), a public interactive
  chat demo at `/demo` for client showcases (same chat window, sample business,
  no data written), AI-assisted web chat (the tenant's flows/KB/LLM answer
  free-text questions through a stateless, rate-limited public endpoint), and a
  persisted day/night mode across the dashboard and operator console.
- **Verified locally**: 327 tests on SQLite (324 pass, 3 skipped) and the same suite against PostgreSQL (326 pass, 1 skipped), smoke checks, dashboard typecheck and production
  build, and a production-mode boot check (valid config serves while `/simulate` is 404 and
  `/metrics` requires the admin key; missing secrets exit before listening).
  CI runs both suites plus the SQLite and PostgreSQL backup drills.
- **Docs**: `README.md`, `docs/architecture.md`, ADRs `0001`-`0016` (ADR 0016 is the PostgreSQL data layer and production cutover), `docs/risks.md`,
  `docs/runbook.md`.
- **Branch**: `main` tracks `origin/main`; every commit is pushed. The PostgreSQL data layer and cutover work is developed on `postgres-port` and pushed there. The PostgreSQL data
layer and cutover work is developed on `postgres-port` and pushed there.

## 2. What is deliberately NOT in git

| Path | What it holds | Why it is excluded |
|---|---|---|
| `data.db` (+ `-wal`, `-shm`) | Live SQLite database | Customer PII, password hashes, session tokens, API-adjacent data |
| `.env` | API configuration and secrets | `ADMIN_KEY`, `APP_SECRET`, `WA_TOKEN`, `VERIFY_TOKEN` |
| `dashboard/.env.local` | Dashboard configuration and secrets | `DASHBOARD_KEY`, `DASHBOARD_SECRET` |
| `backups/` | Verified database snapshots | Copies of `data.db` |

These are listed in `.gitignore` and must never be committed. The demo database can be
recreated at any time with `npm run seed`.

## 3. Local database contents (snapshot)

Taken from the local `data.db` (~348 KB) when this file was written; row counts for the
non-empty tables:

| Table | Rows | Table | Rows |
|---|---|---|---|
| businesses | 2 | messages | 15 |
| users | 3 | bookings | 12 |
| memberships | 2 | broadcasts | 1 |
| user_sessions | 13 | broadcast_recipients | 4 |
| contacts | 6 | message_templates | 2 |
| contact_tags | 6 | knowledge_entries | 4 |
| resources | 2 | bot_flows | 2 |
| hours | 6 | canned_responses | 3 |
| outbox | 2 | audit_log | 2 |
| webhook_events | 1 | | |

The live database also has many empty tables (conversation notes/state, billing
events, invitations, waitlist, ...) - see `src/db.js` for the full schema. No rows
from this database are needed to deploy the application.

## 4. Environment variables (names only, values omitted)

- **API** (`.env`): `PORT`, `NODE_ENV`, `TZ`, `DB_PATH`, `ADMIN_KEY`,
  `VERIFY_TOKEN`, `APP_SECRET`, `WA_TOKEN`, `OLLAMA_HOST`,
  `OLLAMA_MODEL`, `DATABASE_URL` (PostgreSQL in production; unset = SQLite),
  `TEST_DATABASE_URL`, `PG_POOL_MAX`, `PG_BIN`, `PG_DUMP`, `PG_RESTORE`,
  `BACKUP_DIR`, `BACKUP_KEEP`, `BACKUP_UPLOAD_CMD`, `BACKUP_VERIFY_DATABASE_URL`,
  `BACKUP_VERIFY_MAINTENANCE_URL`, `BACKUP_RESTORE_DRILL`, `LEGAL_*`, `POSTGRES_PASSWORD`
  (docker compose) - plus the optional `STRIPE_*`, `META_RATE_*_USD`,
  `RAG_CONFIDENCE_THRESHOLD` and mail settings documented in `.env.example`.
- **Dashboard** (`dashboard/.env.local`): `API_URL`, `DASHBOARD_KEY`, `DASHBOARD_SECRET`,
  `PLATFORM_ADMIN_EMAILS`.

No secret values belong in this file, the README, or any commit.

## 5. Plan for moving local state safely

1. **New machine / fresh checkout**: `npm ci` (and `npm ci` in `dashboard/`), copy
   `.env.example` to `.env`, fill in values, then `npm run seed` for demo data or
   `npm run owner` to attach the first real owner.
2. **Copying the database**: run `npm run backup`, stop the app, copy the verified
   snapshot (never the live file while writing), start the app on the target. Keep
   `data.db` and `backups/` out of git and out of shared drives.
3. **Secrets**: generate fresh values on the target host. Never reuse local dev keys
   (`ADMIN_KEY`, `DASHBOARD_SECRET`, `APP_SECRET`, `WA_TOKEN`) in production. In
   production, inject them from the host environment or a secret manager - the app
   validates config at boot and exits on invalid production settings.
4. **Deployment**: `docker compose` starts the bundled `postgres:18` service (schema
   from `db/postgres/schema.sql`, applied on first boot), passes env into the API and
   dashboard containers, and points the app at the postgres service via `DATABASE_URL`.
   The dashboard additionally needs `DASHBOARD_SECRET` and `PLATFORM_ADMIN_EMAILS`;
   compose also needs `POSTGRES_PASSWORD` (URL-safe, it is embedded in the app's
   `DATABASE_URL`) and the `LEGAL_*` values for the legal pages.
5. **Operator access**: `PLATFORM_ADMIN_EMAILS` is the only gate for `/ops`; review it
   on every deploy, and keep `DASHBOARD_KEY` equal to the API `ADMIN_KEY`.

## 6. If a secret or the database leaks

1. Rotate `ADMIN_KEY`, `DASHBOARD_SECRET`, `APP_SECRET`, `VERIFY_TOKEN`, the Meta
   `WA_TOKEN`, Stripe keys and the webhook secret.
2. Revoke all sessions (they are opaque tokens stored hashed; deleting
   `user_sessions` rows logs everyone out).
3. Reset affected passwords and re-check `PLATFORM_ADMIN_EMAILS`.
4. Restore the service, then follow `docs/runbook.md` for the incident record.

## 7. Checklist

- [x] Code, tests and docs pushed to `origin/main`
- [x] This plan pushed (contains no secrets or personal data)
- [ ] Production credentials configured on the deployment host (not in this repo)
- [ ] Legal page templates reviewed with counsel for the target jurisdiction
- [ ] Live Meta sending/template approval verified with real credentials
- [ ] Scheduled backups with an off-site copy (`BACKUP_UPLOAD_CMD`)
- [ ] Stripe test-mode checkout run before selling
- [ ] Live Meta sending/template approval verified with real credentials
