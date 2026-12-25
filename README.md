# WhatsApp Booking Bot

Customers message a business on WhatsApp. The bot books / reschedules / cancels appointments with
deterministic code (no double bookings) and answers free-form questions with a local LLM (Ollama).

> Single business, cloud-hosted. All outbound messages go through a durable outbox, so an API outage
> or a restart never loses a reply. A Next.js staff dashboard lives in `dashboard/`.

## 1. Install

1. Install Node **20.6+** (Node 22/24 recommended) and [Ollama](https://ollama.com).
   Local development and `npm test` use SQLite by default (no database server needed);
   production runs PostgreSQL (see section 8).
2. Pull a model: `ollama pull llama3.2:3b`.
3. ```
   cd wa-bot
   npm install
   cp .env.example .env      # then edit .env (DATABASE_URL stays commented for local SQLite)
   npm run seed
   npm start
   ```
   `npm run seed` creates a demo business with `phone_number_id=demo` so you can test without WhatsApp.

Run the test suite (no network, no Ollama needed): `npm test`

Against PostgreSQL (throwaway schema per test file, dropped afterwards):

```bash
TEST_DATABASE_URL=postgres://wa_bot:password@127.0.0.1:5432/wa_bot npm run test:postgres
```

CI runs both suites. The PostgreSQL run fails closed when `TEST_DATABASE_URL` is missing.

## 2. Test without WhatsApp

```bash
curl -s localhost:3000/simulate -H 'Content-Type: application/json' -d '{"text":"book"}'
curl -s localhost:3000/simulate -H 'Content-Type: application/json' -d '{"text":"book a haircut tomorrow at 3pm"}'
curl -s localhost:3000/simulate -H 'Content-Type: application/json' -d '{"text":"reschedule my booking"}'
curl -s localhost:3000/simulate -H 'Content-Type: application/json' -d '{"text":"my bookings"}'
curl -s localhost:3000/simulate -H 'Content-Type: application/json' -d '{"text":"stop"}'
```

`/simulate` also returns `quickReplies` - the tappable buttons/list rows the bot would send.

**Client showcase chat window:** with the dashboard running, open `/demo` (for
example `http://localhost:3100/demo` in the Docker stack, or
`https://<your-domain>/demo` in production). It is the real
customer chat window rendered with a sample business ("Glow Studio") entirely in
the browser: booking, prices, hours and location all work, but a confirmed booking
is never sent to the API. Free-text questions the scripted engine cannot answer are
answered by the local AI model through the read-only public chat endpoint. Use it
when showing a client how the product feels without touching their data. Real
customer chats live at `/chat/<business-slug>` and get the same AI fallback.

Run the full pipeline (webhook -> bot -> outbox -> sender) against the demo number:

```bash
curl -s localhost:3000/webhook -H 'Content-Type: application/json' -d '{
  "entry":[{"changes":[{"value":{
    "metadata":{"phone_number_id":"demo"},
    "contacts":[{"wa_id":"919900000001","profile":{"name":"Test"}}],
    "messages":[{"id":"wamid.test.1","from":"919900000001","type":"text","text":{"body":"book a haircut tomorrow at 3pm"}}]
  }}]}]
}'
curl -s localhost:3000/admin/outbox -H "x-api-key: $ADMIN_KEY"
```

## 3. Configuration & security

`src/config.js` validates the environment at boot.

| Setting | Development | Production |
|---|---|---|
| `ADMIN_KEY` | warning | **required**, min 16 chars, no placeholders |
| `VERIFY_TOKEN` | warning | **required**, min 16 chars |
| `APP_SECRET` | signatures optional (warned) | **required** - webhook signatures verified |
| `WA_TOKEN` | optional (demo mode) | required for real sends |
| `DATA_ENCRYPTION_KEY` | dev fallback (warned) | **required** - 32-byte AES-256-GCM key that encrypts tenant WhatsApp credentials at rest |
| `DATABASE_URL` | optional - SQLite at `DB_PATH` when unset | **required** - PostgreSQL connection string; SQLite is for local development and tests only |
| `DASHBOARD_SECRET` | dev fallback (warned) | **required** in the dashboard - signs the session cookie |
| AI provider | optional (defaults to local Ollama) | `LLM_PROVIDER=ollama` or `openai` + `LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` - one owner-level model shared by all tenants; the key is never exposed to tenants |

With invalid production config the process **exits instead of starting**.
`/admin/*` returns `503` when `ADMIN_KEY` is not configured - it never silently opens up.
`/simulate` is disabled (404) in production and `/metrics` requires the admin key. Business data also accepts
a signed-in user's bearer session (`Authorization: Bearer <token>` from `POST /auth/login`);
membership is checked per business (ADR 0007).

Other settings: `ROLE` (`all` | `api` | `worker`), `LOG_LEVEL`, `WORKER_INTERVAL_MS`,
`OUTBOX_MAX_ATTEMPTS`, `HUMAN_TAKEOVER_MINUTES`, `BROADCAST_MAX_RECIPIENTS` (default 5000),
`BROADCAST_STAGGER_MS` (default 250), `BACKUP_DIR`, `BACKUP_KEEP`, `BACKUP_UPLOAD_CMD`,
`PG_BIN` / `PG_DUMP` / `PG_RESTORE` (PostgreSQL client tools for backups),
`BACKUP_VERIFY_DATABASE_URL`, `BACKUP_VERIFY_MAINTENANCE_URL`, `BACKUP_RESTORE_DRILL`,
`PG_POOL_MAX` (default 10), `DATABASE_URL` (PostgreSQL in production; unset = SQLite),
`TEST_DATABASE_URL` (only for `npm run test:postgres`),
`MAX_INFLIGHT` (default 400; requests above it get `503` + `Retry-After`, health/metrics
are never shed), `SQLITE_SYNCHRONOUS` (SQLite dev/test only; default `FULL` in production mode, `NORMAL` in dev),
`RESEND_API_KEY` + `MAIL_FROM` (recommended email provider) or `MAIL_CMD` (email command),
`PUBLIC_APP_URL` (origin used in emailed links),
`STRIPE_SECRET_KEY`, `STRIPE_PRICE_ID`, `STRIPE_WEBHOOK_SECRET` (optional billing),
`LLM_PROVIDER` (`ollama` default, or `openai` for any OpenAI-compatible cloud API),
`LLM_API_KEY`, `LLM_BASE_URL` (default `https://api.openai.com/v1`), `LLM_MODEL`,
`LLM_TIMEOUT_MS` (owner-level AI; tenants never see the key),
`RETENTION_WEBHOOK_EVENTS_DAYS` (7), `RETENTION_OUTBOX_DAYS` (30),
`RETENTION_MESSAGES_DAYS` (365), `RETENTION_AUDIT_DAYS` (730),
`RETENTION_CONVERSATION_NOTES_DAYS` (730) (set any to `0` to keep forever),
`RAG_CONFIDENCE_THRESHOLD` (0-1, default `0.45`, knowledge-base match needed to answer without an LLM),
and `META_RATE_MARKETING_USD`, `META_RATE_UTILITY_USD`, `META_RATE_AUTHENTICATION_USD`,
`META_RATE_SERVICE_USD` (per-message rates used only for the usage/cost estimate; unset = 0 -
set them from Meta's current rate card for your country, they are not hard-coded).

## 3a. Accounts and tenancy

The first time you run a deployment there are no users. Either sign up in the
dashboard (`/signup`, creates the owner account and a business) or attach an owner
to an existing business:

```powershell
npm run owner -- --email owner@salon.com --password "a long password" --business 1
```

- Sign in at `/login`; staff join through an invitation link from **Staff**.
- Owners manage settings, staff, broadcasts, billing and the audit log; staff see
  bookings, conversations, contacts and the outbox.
- **Platform console (SaaS operator)**: a standalone operator product at `/ops`
  with its own login (`/ops/login`), its own cookie scoped to `/ops`, and a dark
  console layout - it never renders the tenant dashboard shell. Addresses listed in
  `PLATFORM_ADMIN_EMAILS` (comma separated, exact email) can sign in. Pages: Overview,
  Tenants (per-tenant activity, message usage/cost, billing and team), Accounts,
  Billing (plans, statuses, Stripe invoice events) and System health. It is not a
  tenant role: owning one business grants nothing in another. The console calls the
  API with the platform admin key (`DASHBOARD_KEY`), and the API's
  `/admin/platform/*` endpoints reject non-admin sessions (403).
- Every business has a public chat at `/chat/<slug>` (the slug is shown in Settings).
- Sessions are opaque tokens (stored hashed) and can be revoked by a password reset
  or sign-out. **Settings → Active sessions** lists every signed-in device and can
  revoke one or all other sessions; revoked tokens stop working immediately.
  Passwords are hashed with scrypt.
- **Two-factor authentication (TOTP)**: **Settings → Two-factor authentication** enrolls
  an authenticator app and returns 10 single-use recovery codes (shown once). Accounts
  with 2FA get `{ two_factor_required: true, challenge, expires_at }` from `/auth/login`
  instead of a session and complete sign-in through `/auth/2fa/verify`. TOTP steps
  cannot be replayed; challenges expire in 5 minutes and lock after 5 wrong codes.
  Enabling/disabling 2FA signs out other sessions. If a user loses both their
  authenticator and recovery codes, an operator with shell access runs
  `npm run reset-2fa -- --email user@example.com` (revokes sessions and disables 2FA).
- **Refresh tokens**: signup, login, 2FA verification, invitation acceptance and
  `/auth/refresh` return a 30-day single-use `refresh_token`. `POST /auth/refresh`
  rotates both the bearer session and refresh token; replaying an already-used refresh
  token revokes that entire login family. Refresh tokens and MFA secrets are stored
  hashed/encrypted (TOTP secrets use `DATA_ENCRYPTION_KEY`). The dashboard currently
  keeps its 7-day bearer cookie with server-side session revocation; API clients can
  use refresh tokens for longer-lived sessions.
- Password reset uses `RESEND_API_KEY`/`MAIL_FROM` or `MAIL_CMD` in production; in
  development the link is shown instead.
- Stripe checkout is disabled until `STRIPE_SECRET_KEY` and a Stripe price are set;
  `/webhooks/stripe` needs `STRIPE_WEBHOOK_SECRET`. Owners can open the Stripe customer
  portal from Billing after their first checkout. Plan limits (staff, contacts,
  broadcasts per month) are enforced server-side on new resources; existing data stays
  readable and exportable.
- **Data portability and closure**: an owner can download a JSON export of the
  business (`GET /admin/businesses/:id/export`, or Settings in the dashboard) and
  delete it after typing the business name (`DELETE /admin/businesses/:id`). Deletion
  removes every business-scoped table (including lifecycle emails, billing events and
  audit entries) and closes the login of any user who has no remaining business
  membership; users who still belong to another business keep their account.
- **Legal pages**: `/terms`, `/privacy` and `/refund` are public dashboard pages
  linked from signup, login and pricing. They are templates that read the operator
  identity from `LEGAL_ENTITY_NAME`, `LEGAL_CONTACT_EMAIL`, `LEGAL_ADDRESS` and
  `LEGAL_JURISDICTION`; have counsel review them for your jurisdiction before selling.

## 3b. Plans and selling

The sales model is **hybrid**: signup and the 14-day trial are self-serve, a
salesperson can close the deal, and the operator can override the plan.

- **Public pricing page**: `/pricing` on the dashboard. It reads `GET /public/plans`
  (limits from `PLAN_LIMITS`, checkout availability, optional display labels) and
  links to `/signup`, `/demo` and the `SALES_EMAIL` contact.
- **Per-plan checkout**: set `STRIPE_PRICE_STARTER` and `STRIPE_PRICE_PRO` (plus the
  optional `STRIPE_PRICE_LABEL_*` display labels). The Billing page shows each plan;
  the API sends the matching price and `metadata[plan]`, and copies it to the
  subscription so later webhook events keep the right plan. The legacy
  `STRIPE_PRICE_ID` still works as the default price.
- **Operator override**: the tenant page in `/ops` has a *Plan controls* card -
  set plan/status (comp an account), or extend a trial. Each change is written to
  the audit log with the previous values and an optional reason.
- **Trial reminders**: the worker's hourly housekeeping emails the owner 3 days
  before, 1 day before and when the trial ends (via Resend or `MAIL_CMD`). Each
  reminder is recorded once in `lifecycle_emails`; extending a trial resets them.
  Nothing is deleted when a trial ends - only growth is blocked by plan limits.
- **Free plan**: `free` stays the fallback when a subscription is cancelled.

## 4. Connect real WhatsApp

1. developers.facebook.com → create app → add WhatsApp → note the Phone Number ID,
   WABA id and a **permanent System User token** (the 24h test token expires) with
   `whatsapp_business_messaging` and `whatsapp_business_management`.
2. Expose the server over HTTPS (`ngrok http 3000` locally, Caddy/Nginx in the cloud).
3. Meta dashboard → WhatsApp → Configuration: callback URL `https://<host>/webhook`
   (or the tenant URL `https://<host>/webhook/<business_id>`), verify token =
   `VERIFY_TOKEN` or the tenant's own verify token, and subscribe to `messages` and
   `message_template_status_update`. Put the Meta App Secret in `APP_SECRET`, or in
   the tenant's channel settings so signatures are verified with that app's secret.
4. **Self-serve (recommended)**: sign in as the owner → **WhatsApp channel** → paste
   Phone Number ID, WABA id, access token, app secret and optional verify token →
   Save → **Test connection** → **Subscribe app to WABA**. Secrets are encrypted with
   AES-256-GCM at rest, never returned by the API, and only the last four characters
   are shown as a hint.
5. Creating a business through the platform API (for scripted migrations; the
   owner can still finish the channel setup in the dashboard):
   ```bash
   curl -X POST localhost:3000/admin/businesses \
     -H "x-api-key: $ADMIN_KEY" -H 'Content-Type: application/json' -d '{
       "name":"My Clinic","phone_number_id":"<PHONE_NUMBER_ID>","wa_token":"<TOKEN>",
       "wa_waba_id":"<WABA_ID>",
       "info":"Address, prices, policies...",
       "services":[{"name":"Consultation","minutes":30,"aliases":["checkup"]}],
       "open_hour":9,"close_hour":17,"slot_minutes":30,"days":"1,2,3,4,5,6",
       "reminder_template_name":"appointment_reminder","reminder_template_lang":"en_US"
     }'
   ```
6. Message the number from your phone.

Storing `wa_waba_id` also enables **Templates** in the dashboard: create a draft, submit it to
Meta (`POST /{waba_id}/message_templates`) and track approval through the status webhook or
**Sync from Meta**. Without a WABA id + token, submission is simulated in development and fails
with `503` in production.

### Reminder templates (required by Meta)

Business-initiated messages outside the 24h customer window **must** use an approved template.
Create one in WhatsApp Manager with a body like:

```
Reminder: your {{1}} at {{2}} is on {{3}}. Reply "cancel" if you can't make it.
```

then set `reminder_template_name` / `reminder_template_lang` on the business.
Without a template the bot skips the reminder and logs a warning instead of failing silently.

## 5. Admin API

Business routes accept either `x-api-key: $ADMIN_KEY` (platform operator) or
`Authorization: Bearer <token>` from `POST /auth/login` (scoped to the user's memberships).

| Method | Route | Notes |
|---|---|---|
| `GET` | `/healthz` | liveness + DB check (public) |
| `GET` | `/metrics` | Prometheus text (public in dev) |
| `GET` | `/admin/businesses` | `?limit=&offset=` |
| `GET` | `/admin/businesses/:id` | |
| `POST` | `/admin/businesses` | validated, `409` on duplicate `phone_number_id` |
| `PATCH` | `/admin/businesses/:id` | partial update, validated |
| `GET` | `/admin/businesses/:id/bookings` | `?status=&upcoming=1&limit=&offset=`; newest first (upcoming: soonest first) |
| `POST` | `/admin/businesses/:id/bookings` | create a confirmed booking from `{ service, date, minutes, name, phone }`; re-checks the slot, `409` + free `slots[]` when taken, idempotent per customer/slot |
| `GET` | `/admin/businesses/:id/bookings/counts` | `{ all, confirmed, cancelled, upcoming }` |
| `GET` | `/admin/businesses/:id/bookings.csv` | CSV export of the filtered list (`?status=&upcoming=1`), includes price, currency, reference + source |
| `GET` | `/admin/businesses/:id/analytics` | `?days=7\|30\|90` (default 30, max 365): KPIs, daily series, revenue by service, campaigns, outbox |
| `GET` | `/admin/businesses/:id/messages` | `?customer=&limit=&offset=` |
| `GET` | `/admin/businesses/:id/conversations` | paginated inbox: `{ items, total, limit, offset }`, one row per customer; filters `?status=open\|pending\|resolved&assigned=me\|unassigned\|<user id>`; rows include assignment, note count and CSW expiry |
| `GET` | `/admin/businesses/:id/conversations/:customer` | one thread's inbox state, assignee, CSW expiry and internal notes |
| `PATCH` | `/admin/businesses/:id/conversations/:customer` | `{ status?, assigned_user_id? }`; assignee must be a member, `null` unassigns |
| `GET` | `/admin/businesses/:id/conversations/:customer/notes` | internal notes, newest first |
| `POST` | `/admin/businesses/:id/conversations/:customer/notes` | `{ body }` - private team note, never sent on WhatsApp |
| `GET` | `/admin/businesses/:id/team` | members for the assignment picker (no secrets) |
| `GET` | `/admin/businesses/:id/canned-responses` | reusable team replies |
| `POST` | `/admin/businesses/:id/canned-responses` | `{ title, body }` |
| `PATCH` | `/admin/businesses/:id/canned-responses/:cannedId` | partial update |
| `DELETE` | `/admin/businesses/:id/canned-responses/:cannedId` | |
| `GET` | `/admin/businesses/:id/contacts` | `?tag=&limit=&offset=`, newest activity first; each row includes `tags[]` and `attributes{}` |
| `POST` | `/admin/businesses/:id/contacts/import` | `{ csv }` up to 2 MB: header row with `phone` required; `name`, `tags` (`;`-separated), `opt_in`; every other column becomes a contact attribute usable as `{{column}}` in campaigns. Existing opt-outs are never cleared |
| `GET` | `/admin/businesses/:id/contacts.csv` | CSV export (`?tag=`), one row per contact incl. tags |
| `GET` | `/admin/businesses/:id/calendar` | `{ business_id, token, path }` - signed, read-only feed link |
| `GET` | `/admin/businesses/:id/contacts/:phone` | one contact incl. `tags[]`, `404` if unknown |
| `GET` | `/admin/businesses/:id/tags` | `[{ tag, contacts, reachable }]` for segmentation |
| `PUT` | `/admin/businesses/:id/contacts/:phone/tags` | replace tags: `{ "tags": ["vip", "repeat customer"] }` |
| `POST` | `/admin/businesses/:id/contacts/:phone/opt-out` | body `{ "opted_out": true \| false }` |
| `POST` | `/admin/businesses/:id/contacts/:phone/resume-bot` | hand the conversation back to the bot |
| `POST` | `/admin/businesses/:id/messages` | staff message: `{ to, body }`, `{ to, template: { name, language?, params? } }`, or `{ to, media: { type, link \| id, caption?, filename? } }` |
| `GET` | `/admin/businesses/:id/broadcasts` | `?limit=&offset=`; template campaigns with live sent/failed/skipped/queued counts |
| `GET` | `/admin/businesses/:id/broadcasts/audience` | `{ total }` reachable contacts (opted in + messaged before) |
| `POST` | `/admin/businesses/:id/broadcasts` | `{ name?, template, phones? \| tags? \| segment?, scheduled_at? }`; omit all audience fields to target the whole audience. `segment` is one of `lapsed_60`, `new_30`, `upcoming`, `top_spenders`, `waitlist`. `template.params` may contain `{{name}}`, `{{phone}}` or imported CSV columns resolved per recipient. `scheduled_at` (epoch ms or ISO, future, max 30 days) delays every outbox job |
| `GET` | `/admin/businesses/:id/segments` | Data-driven audiences with counts (lapsed, new, upcoming, top spenders, waitlist) |
| `GET` | `/admin/businesses/:id/broadcasts/:broadcastId` | one campaign with counts |
| `GET` | `/admin/businesses/:id/broadcasts/:broadcastId/recipients` | `?status=&limit=&offset=` |
| `POST` | `/admin/businesses/:id/broadcasts/:broadcastId/cancel` | stop every send still waiting in the outbox (including scheduled ones) |
| `GET` | `/admin/businesses/:id/templates` | template studio rows: drafts, pending/approved/rejected status, components, Meta id, rejection reason |
| `POST` | `/admin/businesses/:id/templates` | create a draft `{ name, language, category, header?, body, footer?, buttons?, examples? }` |
| `PATCH` | `/admin/businesses/:id/templates/:templateId` | edit a draft or rejected template (resets status to draft) |
| `DELETE` | `/admin/businesses/:id/templates/:templateId` | delete a draft or rejected template |
| `POST` | `/admin/businesses/:id/templates/:templateId/submit` | submit to Meta; simulated in dev without `wa_waba_id`+token, `503` in production |
| `POST` | `/admin/businesses/:id/templates/sync` | pull approval statuses from Meta for the WABA |
| `GET` | `/admin/businesses/:id/usage` | `?from=&to=` epoch ms (default last 30 days): messages and estimated cost by category (`marketing`, `utility`, `authentication`, `service`) and configured rates |
| `GET` | `/admin/businesses/:id/knowledge` | curated Q&A entries answered by the bot without an LLM |
| `POST` | `/admin/businesses/:id/knowledge` | `{ question, answer, keywords? }` |
| `PATCH` | `/admin/businesses/:id/knowledge/:entryId` | partial update |
| `DELETE` | `/admin/businesses/:id/knowledge/:entryId` | |
| `GET` | `/admin/businesses/:id/flows` | keyword auto-reply flows |
| `POST` | `/admin/businesses/:id/flows` | `{ name, keywords[], steps: [{ body, buttons? }] }` - 1-5 steps, up to 3 quick-reply buttons per step (titles max 20 chars) |
| `PATCH` | `/admin/businesses/:id/flows/:flowId` | partial update, including `{ active: true \| false }` |
| `DELETE` | `/admin/businesses/:id/flows/:flowId` | |
| `GET` | `/admin/businesses/:id/resources` | staff / chairs / rooms |
| `POST` | `/admin/businesses/:id/resources` | `{ name, active? }` |
| `PATCH` | `/admin/businesses/:id/resources/:resourceId` | rename or deactivate |
| `GET` | `/admin/businesses/:id/hours` | per-weekday windows in minutes |
| `PUT` | `/admin/businesses/:id/hours` | replace a scope: `{ resource_id?, hours: [{ weekday, opens, closes }] }` |
| `POST` | `/admin/businesses/:id/hours` | append one window, or replace a scope when `hours[]` is sent |
| `GET` | `/admin/businesses/:id/holidays` | |
| `POST` | `/admin/businesses/:id/holidays` | `{ date: "YYYY-MM-DD", reason?, resource_id? }` |
| `DELETE` | `/admin/businesses/:id/holidays/:holidayId` | |
| `GET` | `/admin/businesses/:id/waitlist` | `?status=waiting` |
| `POST` | `/admin/bookings/:id/cancel` | staff cancellation (`409` if already cancelled); waiting customers are offered the freed slot when they are inside the 24h window |
| `GET` | `/admin/outbox` | `?status=pending\|sending\|sent\|dead` |
| `POST` | `/admin/outbox/:id/retry` | requeue a `dead` job |
| `GET` | `/calendar/:id.ics` | public read-only iCalendar feed; requires the signed `?token=` from the admin route above |

Accounts, public chat and billing:

| Method | Route | Notes |
|---|---|---|
| `POST` | `/auth/signup` | `{ email, password, name?, business_name? }` → `{ token, expires_at, user, businesses }` |
| `POST` | `/auth/login` | `{ email, password }` → same payload (rate-limited per email and IP) |
| `POST` | `/auth/logout` | revokes the bearer token |
| `GET` | `/auth/me` | current user + businesses (bearer) |
| `POST` | `/auth/password` | `{ current_password, new_password }`; revokes other sessions |
| `POST` | `/auth/password/reset-request` | `{ email }` → always generic; emails a link when an email provider is set |
| `POST` | `/auth/password/reset` | `{ token, password }`; single use, revokes all sessions |
| `GET` | `/auth/sessions` | signed-in device list with a public session id (never the token hash) |
| `DELETE` | `/auth/sessions/:sessionId` | revoke one of your sessions |
| `POST` | `/auth/sessions/revoke-others` | revoke every session except the current one |
| `POST` | `/auth/refresh` | `{ refresh_token }` -> rotates bearer + refresh token; replay revokes the login family |
| `POST` | `/auth/2fa/verify` | `{ challenge, code }` -> completes a 2FA login (TOTP or recovery code) |
| `GET` | `/auth/2fa/status` | `{ enabled, recovery_codes_remaining }` |
| `POST` | `/auth/2fa/setup` | starts TOTP enrollment; returns `secret` + `otpauth_url` |
| `POST` | `/auth/2fa/enable` | `{ code }` -> enables 2FA and returns one-time `recovery_codes` |
| `POST` | `/auth/2fa/disable` | `{ code }` -> disables 2FA |
| `POST` | `/auth/2fa/recovery-codes` | `{ code }` -> regenerates recovery codes |
| `GET` | `/admin/businesses/:id/staff` | members + pending invitations (owner) |
| `POST` | `/admin/businesses/:id/staff` | `{ email, role: owner\|staff }`; returns a one-time `invite_path` for new users |
| `POST` | `/admin/businesses/:id/staff/:userId/remove` | owner; the last owner cannot be removed |
| `GET` | `/admin/businesses/:id/audit` | owner-only audit trail |
| `GET` | `/admin/businesses/:id/billing` | plan, subscription status, trial, entitlement, limits and usage |
| `POST` | `/admin/businesses/:id/billing/checkout` | `{ origin, plan? }` → Stripe Checkout URL (per-plan prices when configured) |
| `POST` | `/admin/businesses/:id/billing/portal` | `{ origin }` → Stripe customer portal URL (needs a Stripe customer) |
| `PATCH` | `/admin/platform/tenants/:id/subscription` | operator only: set plan/status, comp access or extend a trial (audited) |
| `GET` | `/public/plans` | public plan catalogue for the pricing page (limits only, no Stripe ids) |
| `GET` | `/admin/businesses/:id/channel` | owner-only channel status: connection, last-4 hints, webhook URLs |
| `PUT` | `/admin/businesses/:id/channel` | owner-only; `{ phone_number_id, wa_waba_id, wa_token, app_secret, webhook_verify_token }` (null clears a secret) |
| `POST` | `/admin/businesses/:id/channel/test` | read the phone number/WABA from Graph API with the tenant token |
| `POST` | `/admin/businesses/:id/channel/subscribe` | subscribe the platform app to the tenant WABA |
| `POST` | `/webhooks/stripe` | signature-verified Stripe events (plan entitlements) |
| `GET` | `/public/businesses/:slug` | public chat profile (no credentials, cacheable) |
| `POST` | `/public/businesses/:slug/bookings` | public booking from `{ service, date, minutes, name, phone }`; rate-limited |
| `POST` | `/public/businesses/:slug/chat` | stateless assistant answer `{ text }` for the public web chat: same flows/KB/LLM as WhatsApp, no messages or handoffs written; rate-limited |

## 6. Scheduling model

- **Timezone**: each business stores an IANA zone (`timezone`, e.g. `Asia/Kolkata`). Customer text is
  parsed against the business wall clock and rendered back in it, including across DST.
- **Resources**: `resources` are staff/chairs/rooms. A service can list `resource_ids` to restrict who
  performs it; with no restriction the bot assigns the first free resource.
- **Opening hours**: `hours` rows are minutes from midnight per weekday. Precedence is
  resource-specific → business-wide → legacy `open_hour`/`close_hour` + `days`. A resource that has
  any custom hours is considered closed on days it has none.
- **Holidays**: business-wide (`resource_id` null) or per-resource, matched on `YYYY-MM-DD`.
- **Buffers**: a service's `buffer_minutes` keeps the resource blocked after the appointment
  (cleanup / travel time) without lengthening the customer-facing slot.
- **Parallel capacity**: with two resources, two customers can book the same time; the third gets
  the nearest real openings or joins the waitlist. Claiming still happens in one immediate
  transaction, so a race cannot double-book a resource.
- **Waitlist**: when no slot exists in the next 7 days the customer is added to `waitlist` instead of
  being told to try later.

## 7. Behaviour notes

- **Intent routing** is regex-first, LLM only as a fallback. Priority is
  `cancel → reschedule → list → book → classify`, so "cancel my appointment" can never open a booking flow.
- **No double bookings**: slot check + insert run in one database transaction against the assigned resource.
- **Reschedule** moves the existing booking in place (and re-arms the reminder).
- **Durable outbox**: replies are persisted and sent by the worker with exponential backoff
  (5s → 1h), up to `OUTBOX_MAX_ATTEMPTS`. 4xx errors fail fast; 5xx/429/timeouts retry.
  Dead jobs are visible at `/admin/outbox` and can be retried.
- **Delivery statuses**: `sent` / `delivered` / `read` / `failed` are written back onto the message
  row via `wamid` (with Meta error codes).
- **Opt-out compliance**: `stop`, `unsubscribe`, `opt out`, `remove me` set `contacts.opted_out`;
  the bot then stops replying and never sends reminders. `start` / `subscribe` re-subscribes.
  `stop` is handled before the bot, so it is no longer treated as "abort this booking".
- **Interactive replies**: when the bot asks which service or offers alternative slots it sends
  tappable buttons/list rows; the reply is mapped back to `svc:<name>` / `time:<epoch>`.
- **Sessions** expire after 30 minutes; a pending booking can be abandoned with `cancel` / `never mind`.
- **Concurrency**: messages from one customer are serialised, so two quick texts cannot corrupt the session.
- **Webhook dedupe** is durable (`webhook_events` table), survives restarts.
- **Human takeover**: a staff message from the dashboard is written as a message, queued in the
  outbox, and pauses bot automation for that contact (`HUMAN_TAKEOVER_MINUTES`, default 60).
  Incoming messages are stored but not answered until the pause expires or staff resume the bot.
  Text and media are only accepted inside the 24h window; approved templates may be sent at any
  time. Opted-out contacts are never messaged.
- **Broadcasts**: one approved template fanned out to many contacts. Each recipient is a row with
  its own durable outbox job (staggered by `BROADCAST_STAGGER_MS`, capped by
  `BROADCAST_MAX_RECIPIENTS`), consent is re-checked at send time, and cancelling only stops jobs
  still waiting in the outbox. Campaign parameters containing `{{name}}`, `{{phone}}` or an
  imported CSV column are resolved per recipient when the campaign is queued (`recipients.vars`
  keeps the snapshot). Optional `scheduled_at` delays jobs; they stay cancellable until sent.
- **Contacts CSV import**: a bounded RFC 4180 parser (10k rows, 40 columns, 2 MB) creates or
  updates contacts, merges custom attributes into `contacts.attributes` and adds tags. Rows with
  `opt_in` false, invalid phones or duplicate phones in the same file are skipped and reported.
- **Template studio**: drafts are validated locally (sequential `{{1}}..{{n}}`, header/footer and
  button limits), submitted to Meta with example values and synced back through
  `message_template_status_update` webhooks or **Sync from Meta**. Only drafts and rejected
  templates can be edited or deleted. See ADR 0010.
- **Knowledge base (RAG)**: the bot scores each inbound question against curated entries with a
  deterministic token scorer. A match at or above `RAG_CONFIDENCE_THRESHOLD` (default 0.45) is
  answered directly without an LLM. Below it, matching entries are passed to the LLM as context;
  if the LLM is unavailable or asks to follow up, the conversation is set to `pending` and an
  internal note `Bot handoff: ...` is added for the team (assignee preserved, customer never sees
  the note). See ADR 0011.
- **Keyword flows**: owner-configured trigger keywords match when every keyword word is in the
  message; the flow returns its combined steps and quick-reply buttons. Booking, cancel,
  reschedule and list requests always win over flows. Button taps arrive as text, so a button
  label can be another flow's keyword. Deterministic and LLM-free.
- **Usage & cost tracking**: every successful non-demo send inserts one `message_costs` row
  (idempotent per outbox job) with its category: campaign templates use the studio template's
  category (default `marketing`), reminders `utility`, replies `service`. Rates are read from
  `META_RATE_*` environment variables at send time; unset rates count messages at zero cost and
  the dashboard says so. This is an estimate, not a Meta invoice.
- **Segmentation**: contacts can carry business-scoped tags (normalised, max 20 per contact, max 40
  chars each). Campaigns target the whole reachable audience, explicit numbers, or any of one or
  more tags; opt-outs and non-reachable contacts are always excluded and the chosen audience is
  stored on the campaign for audit.
- **Revenue reporting**: services can carry a `price_cents` and the business a 3-letter `currency`.
  Every confirmed booking snapshots the price at booking time, so later price changes do not rewrite
  history. `GET /analytics` aggregates revenue, bookings, average ticket, customers, messages and
  campaign delivery server-side in the business timezone.
- **LLM calls** have a 30s timeout, one retry, explicit `num_ctx`, and hand the conversation to a
  human on failure instead of leaving the customer without an answer. The SaaS owner picks the
  model once for the whole platform: `LLM_PROVIDER=ollama` (local) or `LLM_PROVIDER=openai` with
  `LLM_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL` (any OpenAI-compatible cloud API). Tenants
  cannot see or change the key or the model. Note that a cloud provider receives the customer
  messages and business context needed to answer - review its data-retention terms and cover
  it in your tenant agreement before enabling it; Ollama keeps everything on the box.

## 8. Backups, deployment & operations

PostgreSQL is the production database (`DATABASE_URL`). `docker compose` starts a bundled
`postgres:18` service (schema from `db/postgres/schema.sql`, applied on first boot), and the
app container connects to it over the compose network. Any reachable PostgreSQL 16+ database
works the same way. To move an existing SQLite database into PostgreSQL, set `DATABASE_URL`
and run `npm run db:postgres` (schema + rows + legacy repairs; idempotent, prints counts
only). In production `src/config.js` refuses to start without `DATABASE_URL`; local
development and the default `npm test` run use SQLite at `DB_PATH` when it is unset.

```bash
npm run backup        # PostgreSQL: pg_dump custom archive, pg_restore --list check, restore drill into a throwaway DB
                      # SQLite (DATABASE_URL unset): VACUUM INTO backups/, re-opens + integrity-checks the snapshot
npm run reencrypt-secrets -- --from-fallback   # re-encrypt tenant secrets when you start using a real DATA_ENCRYPTION_KEY
```

A PostgreSQL backup is reported as verified only after the archive is restored into a
throwaway database and the core tables are row-counted. The app role needs `CREATEDB` for the
drill; without it the drill is reported as skipped while the archive listing is still checked.
`PG_BIN` (and optionally `PG_DUMP` / `PG_RESTORE`) points at PostgreSQL client tools at least
as new as the server; the Docker image installs `postgresql-client-18` and sets
`PG_BIN=/usr/lib/postgresql/18/bin`. `BACKUP_VERIFY_DATABASE_URL`,
`BACKUP_VERIFY_MAINTENANCE_URL` and `BACKUP_RESTORE_DRILL=0` cover hosted PostgreSQL setups.

Set `BACKUP_UPLOAD_CMD` (for example `rclone copy {file} remote:wa-bot-backups/`) to copy
every verified snapshot off the machine, and schedule `npm run backup` daily (the cron
line and the quarterly restore drill are in [`docs/runbook.md`](docs/runbook.md)).

```bash
docker compose up -d --build                          # app on 127.0.0.1:3000, dashboard on 127.0.0.1:3100
DOMAIN=bot.example.com docker compose --profile proxy up -d   # Caddy + TLS for both
```

Before the first deploy (and after changing secrets), check the environment:

```bash
NODE_ENV=production npm run preflight   # Windows: $env:NODE_ENV='production'; npm run preflight
```

It exits non-zero when a production deployment would start badly or half-work: missing or
placeholder `ADMIN_KEY`/`VERIFY_TOKEN`/`APP_SECRET`, an invalid `DATA_ENCRYPTION_KEY`,
a missing `DASHBOARD_SECRET`, a missing `DATABASE_URL` (production storage is
PostgreSQL), or `DASHBOARD_KEY` not matching `ADMIN_KEY` (the `/ops`
console uses it as the platform admin key). Warnings cover non-fatal gaps such as no
email provider, no Stripe prices, or an empty `PLATFORM_ADMIN_EMAILS` (which locks `/ops`).

The compose file builds two images: the API/worker (`Dockerfile`) and the Next.js dashboard
(`dashboard/Dockerfile`, standalone output). Both services define healthchecks. Set `DOMAIN`,
`ADMIN_KEY`, `DASHBOARD_SECRET` and the WhatsApp/AI variables in `.env`. Caddy serves the
dashboard at `/` and routes `/webhook*`, `/calendar/*`, `/healthz`, `/metrics` and
`/simulate` to the API, so the calendar feed URL shown in Settings is browser-reachable
without extra configuration.

Storage is PostgreSQL (`src/db-pg.js` over `pg.Pool`), with every query going through the
async data layer (`src/db-async.js`). It rewrites `?` placeholders to `$n`, routes nested
transactions over one connection via `AsyncLocalStorage` (nested calls become savepoints) and
parses `bigint`/`numeric` results to numbers like SQLite did. Booking slot uniqueness is
enforced by a partial unique index in PostgreSQL too, so a race between requests becomes a
normal `409` instead of a double booking. SQLite (`src/db.js`, WAL, `synchronous=FULL` in
production mode) remains the zero-config backend for local development and the default test
run. For HA or read replicas, point `DATABASE_URL` at managed PostgreSQL and run multiple app
replicas (add shared rate limiting when you add a second API replica). See ADR 0016.

**Reference docs:** [`docs/architecture.md`](docs/architecture.md) (workload, capacity
math, diagrams, SLOs, failure modes), [`docs/runbook.md`](docs/runbook.md) (deploy,
rollback, restore drill, incidents, secret rotation), [`docs/risks.md`](docs/risks.md)
(assumptions, accepted advisories, open questions), [`docs/adr/`](docs/adr/) (decision
records), [`docs/loadtest-report.md`](docs/loadtest-report.md) (measured load and chaos
results, including the unmet targets), [`deploy/prometheus/alerts.yml`](deploy/prometheus/alerts.yml)
(alert rules).

After a deploy, check the running service without touching any data:

```bash
npm run smoke                                   # local API on :3000
SMOKE_URL=https://bot.example.com npm run smoke  # deployed instance
```

It verifies the health check, the Meta webhook handshake, admin auth, analytics, both CSV exports,
the signed calendar feed and the hardening headers, then exits non-zero if anything is wrong.

Local performance checks (real measurements, no cloud claims):

```bash
node scripts/bench.js                           # read-path rps + p50/p95/p99 against the local API
k6 run -e BASE_URL=https://bot.example.com -e API_KEY=... loadtest/k6.js   # full traffic mix
```

## 9. Dashboard

`dashboard/` is a Next.js 16 staff dashboard. It calls this API **server-side** with the
signed-in user's session, so no API key ever reaches the browser; the cookie is an
HMAC-signed `httpOnly` envelope around an opaque API token (7-day TTL, revocable).

```powershell
# terminal 1, repository root
npm start

# terminal 2
cd dashboard
npm run dev -- -p 3100
```

Open <http://localhost:3100> and sign in (or create an account at `/signup`). Production:
`npm run build` then `npm start -- -p 3100`, with `API_URL` and a strong
`DASHBOARD_SECRET` (16+ chars) configured - see `dashboard/README.md`.

Implemented: overview revenue dashboard (7/30/90-day range: revenue, bookings, average ticket,
upcoming, new/active customers, messages, campaign delivery, outbox health, revenue and booking
charts, top services by revenue, recent campaigns), shared team inbox (status/assignee filters,
assignment picker, internal notes, canned replies page + composer picker, live 24h CSW countdown),
conversations with staff replies (durable queue, bot pause/resume), delivery status, bookings with
staff cancel, schedule (staff/resources, business and per-resource hours, holidays, waitlist),
broadcast campaigns (all reachable, tags, segments or specific numbers; per-recipient `{{name}}` /
CSV variables; optional scheduled send; live progress and cancel), contacts with opt-out toggle,
tags and CSV import, **Templates** studio (draft, submit, sync), **Knowledge** base editor,
**Flows** builder (pause/enable/delete), **Usage & costs** report, outbox with dead-job retry,
staff invitations and roles, billing status, audit log, business switcher for users with several
businesses, and settings (services with prices, currency, hours, template, timezone). Messages can
be sent as text or media inside the 24h window, or as an approved template at any time. All list
pages are paginated, bookings and contacts export to CSV, Settings shows a signed read-only
calendar feed and a JSON export / delete-business control (account closure), and the public
`/terms`, `/privacy` and `/refund` pages carry your configured business identity. A separate
operator console at `/ops` (same Next app, own login and cookie) gives the SaaS owner cross-tenant activity, usage
and billing views for addresses in `PLATFORM_ADMIN_EMAILS`. A public chat window per business (`/chat/<slug>`,
plus `/chat` for the first business) shows the booking conversation with a WhatsApp-style
interface and saves confirmed bookings (source `chat`) so they appear in Bookings, Schedule and
revenue.

`npm run seed` now also fills a small, realistic demo history (contacts, tags, conversations,
bookings with prices, one finished campaign, canned replies, approved/draft templates, knowledge
entries and flows) so the dashboard shows real numbers on first run.

## 10. Roadmap

Blueprint status (see ADR 0009-0011):

- **Shipped**: multi-agent shared team inbox; campaign upgrades (CSV import, per-recipient
  variables, scheduled sends); template studio (drafts, Meta submit, status sync + webhook);
  Meta usage/cost tracking; keyword flow builder; knowledge base (RAG) with confidence handoff;
  self-serve per-tenant WhatsApp onboarding (encrypted credentials, tenant webhook signatures,
  Graph connection test/subscribe); device session management; plan limits; Stripe customer
  portal; Resend email; retention pruning; CSP on the dashboard; request ids and latency
  histograms (ADR 0013); TOTP two-factor authentication with recovery codes and rotating
  refresh tokens (ADR 0014); hybrid sales with public pricing (ADR 0015); PostgreSQL data layer
  with parity tests on both backends, verified PostgreSQL backups with a restore drill, legal
  pages (`/terms`, `/privacy`, `/refund`) and complete export/account closure (ADR 0016).
- **Requires Meta Tech Provider / app review (not buildable in this environment)**: Embedded
  Signup onboarding flow (needs a Meta Tech Provider app, config id and OAuth redirect), WhatsApp
  Flows (needs Meta Flow JSON approval), native WhatsApp payments (needs Meta payment
  configuration and a supported country). The template studio, webhook verification and
  per-business token fields are the integration points these will use.
- **Deferred until measured triggers** (ADR 0001, 0009, 0016): Redis/BullMQ and shared rate
  limiters (trigger: more than one API replica), SSE/WebSocket live inbox (trigger: several
  agents working one queue continuously), read replicas (trigger: sustained read load on one
  PostgreSQL primary), two-way Google Calendar sync, Playwright e2e.
- **Operational validation still needed on your side**: real Meta credentials (`WA_TOKEN`,
  `APP_SECRET`, `VERIFY_TOKEN`, WABA id) for live sends/template submission, live Stripe
  test-mode run, email delivery (`RESEND_API_KEY` or `MAIL_CMD`), a real Docker/Caddy
  deploy, running the CI workflow on a GitHub remote, and legal review of the legal page
  templates with your business details (`LEGAL_*` variables).
