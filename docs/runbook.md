# Runbook

Operational procedures for the single-VPS deployment (`docker compose`). Commands are
run from the repository root on the server unless stated otherwise.

## 0. Quick reference

| What | Command |
|---|---|
| Deploy / upgrade | `git pull && docker compose up -d --build` |
| Status | `docker compose ps` (all services have healthchecks) |
| Logs | `docker compose logs -f --tail=200 app dashboard` |
| Health | `curl -fsS http://127.0.0.1:3000/healthz` |
| Smoke test | `npm run smoke` or `SMOKE_URL=https://DOMAIN npm run smoke` |
| Go-live config check | `NODE_ENV=production npm run preflight` (or `docker compose exec app npm run preflight`) |
| Metrics | `curl -fsS -H "x-api-key: $ADMIN_KEY" http://127.0.0.1:3000/metrics` |
| Backup now | `docker compose exec app npm run backup` |
| Restore | see §3 |
| Rollback | see §2 |

## 1. Deploy and upgrade

1. `git pull` (CI must be green on the commit).
2. `docker compose up -d --build` ? the bundled `postgres:18` service creates
the schema from `db/postgres/schema.sql` on first boot (the file is mounted into
`/docker-entrypoint-initdb.d/`); on server start the PostgreSQL path also runs
the legacy repairs (encrypt legacy tenant secrets, backfill public slugs,
carry the old booking reminder flag). Migrations are additive
(`addColumn`, `create index if not exists`).
3. Watch `docker compose ps` until both services are `healthy`.
4. `SMOKE_URL=https://DOMAIN npm run smoke` must pass (health, webhook handshake,
   auth, analytics, CSV exports, calendar feed, security headers).
5. On the first deploy create the owner account (no users exist in a fresh install):
   `docker compose exec app npm run owner -- --email owner@example.com --password "..."`
   (or sign up at `/signup`). Open the dashboard on `/` and `/bookings` and confirm
   data renders.

Because there is one instance, deploys have a short (seconds) gap. Schedule them outside
opening hours.

## 2. Rollback

```bash
git checkout <last-good-sha>
docker compose up -d --build
SMOKE_URL=https://DOMAIN npm run smoke
```

Migrations are additive, so older code runs against the newer schema. If a release
changed data semantics (none currently), restore the pre-deploy backup before starting
the old image.

## 3. Backup and restore drill

Backups are produced by `npm run backup` (`src/backup.js`). Backend depends on
`DATABASE_URL`: with PostgreSQL set, the script runs `pg_dump --format=custom`,
checks the archive with `pg_restore --list` (the core tables must be listed), then
restores into a throwaway database and row-counts the core tables; without it, the
script runs `VACUUM INTO` a snapshot, re-opens it read-only and runs
`pragma integrity_check`. In both cases `BACKUP_KEEP` prunes old files and
`BACKUP_UPLOAD_CMD` can copy each verified file off-site (for example
`rclone copy {file} remote:wa-bot-backups/`).

Schedule it daily (host cron):

```cron
15 2 * * * cd /srv/wa-bot && docker compose exec -T app npm run backup >> /var/log/wa-bot-backup.log 2>&1
```

A backup only counts if a restore has been tested. Quarterly (and after any schema
change):

1. Copy the latest snapshot from object storage to a scratch host: the `.dump`
   file (PostgreSQL) or the `.db` file (SQLite).
2. Restore it into a throwaway database on the scratch host and start a
   throwaway stack against it:
   - PostgreSQL: `pg_restore --no-owner --no-privileges --dbname=<scratch>
     wa-bot-<stamp>.dump`, then run the app with
     `DATABASE_URL=postgres://wa_bot:<pw>@<host>:5432/<scratch>` (the dump
     already contains the schema).
   - SQLite: `DB_PATH=/tmp/restore.db ADMIN_KEY=... VERIFY_TOKEN=...
     DASHBOARD_SECRET=... PORT=3999 npm start`
     (Windows: `$env:DB_PATH='C:\\temp\\restore.db'; npm start`).
3. `SMOKE_URL=http://127.0.0.1:3999 npm run smoke` must pass and `/analytics`
   must show sensible numbers.
4. Record the date, snapshot name and result in the ops log.

**Restoring into production (SQLite/dev deployment only):** this procedure is for the
SQLite backend; for the PostgreSQL deployment use the backup script's restore drill or
`pg_restore --no-owner --no-privileges --dbname=<scratch> wa-bot-<stamp>.dump`.

```bash
docker compose stop app
docker compose run --rm --no-deps -v "$PWD:/restore" app \
  node -e "const D=require('better-sqlite3');const db=new D('/data/data.db');db.exec(\"vacuum into '/restore/pre-restore.db'\");db.close()"
cp /restore/wa-bot-<stamp>.db /path/to/volume/data.db   # locate via docker volume inspect
rm -f data.db-wal data.db-shm
docker compose start app && curl -fsS http://127.0.0.1:3000/healthz
```

Before restoring an old snapshot into newer code, check for duplicate confirmed slots
(the unique index refuses to build otherwise):

```sql
select business_id, resource_id, start_ts, count(*) c
from bookings where status='confirmed' and resource_id is not null
group by 1,2,3 having c>1;
```

## 4. Incidents

| Symptom | Likely cause | Action |
|---|---|---|
| `/healthz` fails, container restarting | DB locked/corrupt, bad config | `docker compose logs app`; config errors from `assertConfig` name the variable; if `integrity_check` fails, restore §3 |
| Dashboard shows "Could not reach the API server" | API down or wrong `API_URL` | check app health and `API_URL`; pages show an error state, never stale data |
| Everyone is signed out / login loops | `DASHBOARD_SECRET` changed or API session table cleared | sign in again; check `docker compose logs dashboard app` for 401s |
| Owner locked out | forgotten password | `docker compose exec app node scripts/create-owner.js --email ... --password ... --business <id>` (or `npm run owner -- ...` on the host) |
| User lost their authenticator and all recovery codes | no usable second factor | operator with shell access: `docker compose exec app node scripts/reset-2fa.js --email user@example.com` (disables 2FA, clears recovery codes, revokes all sessions); the user signs in with their password and re-enrolls |
| Login says "too many incorrect codes; sign in again" | 2FA challenge hit the 5-attempt limit | sign in again with a fresh challenge; if the code keeps failing, check the server clock (TOTP allows +/-30 seconds) and `MFA_ISSUER` |
| Web chat confirm says "Something went wrong" | API 5xx/503 or public throttle | API logs; the customer can reply "yes" to retry; no booking was recorded unless the API returned 201/200 |
| `wa_bot_http_shed_total` rising | overload / stuck DB | check the slow query / `docker stats`; restart app if the DB is wedged; raise `MAX_INFLIGHT` only after CPU headroom is verified |
| `wa_bot_outbox_dead` > 0 | Meta 4xx (template/token), invalid number | inspect `select id, kind, last_error from outbox where status='dead'`; fix the cause, then retry from the dashboard or `update outbox set status='pending', attempts=0, next_attempt_at=0 where status='dead' and id=?` |
| Messages delayed | Meta 429/5xx, backlog | outbox retries with backoff; pause broadcasts if the backlog competes with replies |
| `wa_bot_outbox_oldest_pending_seconds` > 300 | worker down or Meta slow | ensure `ROLE=all` includes the worker; check logs for fetch errors |
| Chat page shows old prices/hours | ISR 60 s window | wait up to 60 s; booking validation always uses live data |
| Stripe webhook returns 401 | wrong `STRIPE_WEBHOOK_SECRET` | copy the endpoint secret from the Stripe dashboard; events are retried automatically |
| Stripe webhook returns 503 | secret not configured | set `STRIPE_WEBHOOK_SECRET` and restart app |
| Password-reset or invite email never arrives | no email provider configured or provider rejected the request | check `docker compose logs app` for "could not be emailed" / the provider error; verify `RESEND_API_KEY` + verified `MAIL_FROM` (or `MAIL_CMD`); logs redact tokens. Reset via the owner CLI as fallback |
| Webhook verify handshake returns 403 | token mismatch between Meta and server | use the platform `VERIFY_TOKEN` or the tenant token set in WhatsApp channel; tenant callback URL is `/webhook/<business_id>` |
| Webhook POST returns 401 | app secret mismatch | in WhatsApp channel enter the Meta app secret of the app that owns that WABA; a tenant with its own app secret rejects payloads signed only with the platform `APP_SECRET` |
| WhatsApp channel shows "Token unreadable" | `DATA_ENCRYPTION_KEY` changed/lost after credentials were saved | restore the original key from the secret manager, or clear and re-enter the tenant access token in WhatsApp channel. If you still have the old key: `npm run reencrypt-secrets -- --from-key <old key>` re-encrypts everything under the new one |
| Switching from the dev fallback to a real key | local secrets were encrypted with the development fallback key | set `DATA_ENCRYPTION_KEY` in `.env`, then `npm run reencrypt-secrets -- --from-fallback` (counts only, no secret values printed) and restart |
| "plan limit reached" (402) | owner hit staff/contacts/monthly broadcast limit on the current plan | upgrade in Billing (or let the operator change the plan); existing data stays readable and exportable; no data is deleted |
| Tenant cannot open the Stripe portal | no Stripe customer yet | complete a checkout once; afterwards Billing shows "Manage billing in Stripe" |
| Client wants a plan without Stripe (invoice, pilot) | assisted sale | `/ops/tenants/<id>` -> Plan controls: set the plan and (optionally) subscription status, add a reason. The change is audited. Extend a trial there too |
| Trial reminder email never arrives | no mail provider or owner has no email | configure `RESEND_API_KEY` + `MAIL_FROM` (or `MAIL_CMD`) on the app; reminders are recorded in `lifecycle_emails`, so delete the row for that business/kind if you need to resend |
| Pricing page shows no plans | API unreachable or `/public/plans` blocked | check `docker compose logs app dashboard`; the pricing page renders a fallback instead of failing |
| 502 from Caddy | origin sockets stale/closed | keepAliveTimeout (65 s) must stay longer than Caddy's; restart app and check `docker compose logs caddy` |
| Template submit returns 503 | business has no `wa_waba_id` or token in production | set both on the business (or `WA_TOKEN`), confirm the token can manage templates, retry Submit |
| Template stuck on pending | webhook not subscribed or Meta still reviewing | subscribe to `message_template_status_update`, use Sync from Meta; rejection reason appears on the template card |
| Scheduled campaign not sending | worker down or scheduled time not reached | check campaign `scheduled_at` and outbox `next_attempt_at`; ensure worker is running |
| Usage page shows $0 cost | `META_RATE_*_USD` not configured | set the per-message rates from the current Meta rate card and restart; counts are still accurate |
| Questions marked "Bot handoff" in pending | unmatched question / LLM unavailable | staff reply from Conversations (claims the thread and sets pending/paused); add the answer to Knowledge to avoid repeats |

## 5. Secret rotation

- `ADMIN_KEY`: generate a new 32+ char random value, update `.env` `ADMIN_KEY` and the
  dashboard's `DASHBOARD_KEY` (compose maps `ADMIN_KEY` to it), `docker compose up -d`.
  No data change. Staff sessions are unaffected (they are separate user sessions),
  so revoke them in the DB if access should be lost: `delete from user_sessions;`.
- `DASHBOARD_SECRET`: change and restart the dashboard; the cookie envelope is
  invalidated (staff sign in again; API sessions stay valid until expiry).
- `STRIPE_WEBHOOK_SECRET` / `STRIPE_SECRET_KEY`: rotate in Stripe, update `.env`, restart app.
- `VERIFY_TOKEN` / `APP_SECRET` / `WA_TOKEN`: rotate in Meta Business Manager first,
  then in `.env`, then `docker compose up -d app`. Never commit `.env`.
- `DATA_ENCRYPTION_KEY`: encrypts tenant WhatsApp tokens, app secrets and verify tokens at rest.
  Rotating it does NOT re-encrypt existing rows automatically: back up first, then run
  `npm run reencrypt-secrets -- --from-key <old key>` (with the new key in `.env`) to migrate
  them, or accept that tenant credentials become unreadable and must be re-entered in
  Dashboard ? WhatsApp channel. Restoring a backup requires the same key that was active when
  the snapshot was taken. Never change it without updating the secret store.
  The same key encrypts user TOTP secrets at rest; if it is lost, existing 2FA users need
  `npm run reset-2fa -- --email ...` and must re-enroll their authenticator.
- Retention: `RETENTION_*_DAYS` controls pruning (`0` keeps forever). Changes apply on the next
  hourly worker run; take a backup first when shortening windows, because pruned rows are gone.
- `RESEND_API_KEY` / `MAIL_FROM`: rotate the API key in Resend, update `.env`, restart; verify
  the sender domain stays verified. Email links never appear in production logs.
- Stripe plan prices (`STRIPE_PRICE_*`, `STRIPE_PRICE_LABEL_*`): safe to change; restart the
  app and dashboard. Existing subscriptions keep their Stripe price until changed in Stripe;
  the operator can realign the internal plan from `/ops` if a webhook does not.
- `META_RATE_*_USD`, `RAG_CONFIDENCE_THRESHOLD`: safe config changes; update `.env` and
  restart the app. Usage cost is recalculated at send time, so historical rows keep the
  rate that was configured when each message was sent.

## 6. Local development

```bash
npm install
npm run seed
npm start                       # API on :3000
cd dashboard && npm install && npm run build && npm start -- -p 3100   # dashboard on :3100
npm test
npm run smoke
```

Sign in at `http://localhost:3100/login`. There are no users after `npm run seed`; create
one with `npm run owner -- --email owner@example.com --password "local password" --business 1`
(or sign up at `/signup`, which also creates a business).

