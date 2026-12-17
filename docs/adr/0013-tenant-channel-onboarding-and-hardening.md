# ADR 0013 - Self-serve tenant channel onboarding and production hardening

## Status
Accepted.

## Context
The operator hosts a multi-tenant SaaS but each client must connect their own Meta
WhatsApp Cloud API app (phone number, WABA, permanent token, app secret). Previously
business credentials could only be entered through the platform admin API, the
token was stored in plaintext, webhook signatures were verified only with a single
global `APP_SECRET`, and the dashboard had no channel screen. Related production
gaps: no device/session management, no response to plan limits, no customer portal,
no email provider without an external command, unbounded operational tables, no
CSP on the dashboard, and no request correlation or latency histogram.

## Decision

### Per-tenant WhatsApp channel
- New columns `businesses.app_secret_enc` and `businesses.webhook_verify_token`.
- Tenant secrets (`wa_token`, `app_secret_enc`, `webhook_verify_token`) are encrypted
  at rest with AES-256-GCM using `DATA_ENCRYPTION_KEY` (32 bytes hex/base64).
  Stored format: `enc:v1:<iv>:<tag>:<ciphertext>` (base64url). Legacy plaintext rows
  are encrypted in place on boot by `db.js`; decryption tolerates plaintext only for
  backward compatibility.
- Secrets are **write-only**: no business read endpoint or export returns them.
  Owners read `GET /admin/businesses/:id/channel`, which exposes booleans, last-4
  hints and webhook URLs. `PUT .../channel` validates through the existing business
  validator; `null` clears a secret or WABA id. `POST .../channel/test` reads the
  phone number/WABA from Graph API with the tenant token; `POST .../channel/subscribe`
  subscribes the platform app to the tenant WABA.
- Decryption failure fails closed: if a tenant has a token row that cannot be
  decrypted, workers never silently fall back to the platform `WA_TOKEN`.
- Webhook verification is tenant-aware: the shared `POST /webhook` resolves the
  business by `phone_number_id` and verifies with that tenant's app secret (falling
  back to `APP_SECRET` only when the tenant has none); a dedicated
  `POST /webhook/:businessId` verifies only with that tenant's apps/secret and
  ignores payloads for other phone numbers. `GET /webhook` and `GET /webhook/:id`
  accept the platform verify token or the tenant's own verify token. Template status
  events (WABA-level, no phone number id) are accepted if signed by the platform or
  any tenant app secret. When no secret is configured at all, non-production behaves
  as before (warned) and production fails closed.
- `demo` phone number ids are refused in production. `/simulate` returns 404 in
  production; `npm run seed` refuses to run with `NODE_ENV=production` unless
  `ALLOW_DEMO_SEED=true`.

### Security & sessions
- Dashboard `next.config.ts` sends a Content-Security-Policy (`default-src 'self'`,
  `frame-ancestors 'none'`, `object-src 'none'`, inline styles/scripts as required by
  Next; `'unsafe-eval'` only in dev).
- API responses carry `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'`,
  the existing hardening headers, and `X-Request-Id` (validated incoming or generated
  UUID) which is included in request logs.
- `GET /auth/sessions`, `DELETE /auth/sessions/:id` and
  `POST /auth/sessions/revoke-others` list and revoke sessions using a non-secret
  public session id (hash of the token hash). Dashboard Settings has an Active
  sessions card with per-device revoke and sign-out-others.
- Logger redacts sensitive keys and bearer-style query parameters.

### Billing & email
- `PLAN_LIMITS` in `billing.js` enforce staff, contact and monthly broadcast limits
  on new resources (HTTP 402 with `code: 'plan_limit'`, `field`, `limit`, `plan`).
  Existing data is never hidden or deleted and exports still work.
- `GET .../billing` reports limits, usage and `portal_available`;
  `POST .../billing/portal` creates a Stripe customer portal session when the
  business has a `stripe_customer_id`. `STRIPE_API_BASE` exists only for tests.
- `src/mail.js` supports Resend (`RESEND_API_KEY`, `MAIL_FROM`, optional
  `RESEND_API_URL`) via `fetch` in addition to `MAIL_CMD`, with timeouts and no shell.

### Observability & retention
- `metrics.observe()` exposes `http_request_duration_ms` as a Prometheus histogram
  (buckets 5ms..10s + Inf); health/metrics probes are excluded from request metrics.
- `src/maintenance.js` runs hourly in the worker: always removes expired sessions,
  password resets and invitations; prunes `webhook_events` (7d), sent/dead `outbox`
  (30d), `messages` + `message_costs` (365d), `audit_log` (730d) and
  `conversation_notes` (730d) using `RETENTION_*_DAYS` (0 = keep forever).
  Pending outbox jobs and contacts are never auto-deleted.

## Consequences
- Operators must set `DATA_ENCRYPTION_KEY` in production; config validation refuses
  to start without it. Losing the key means tenants must re-enter credentials.
- Migration is additive; existing tests/databases that insert plaintext `wa_token`
  keep working, and the row is encrypted on next boot.
- `format_version` of the data export is now 2; business secrets are omitted.
- External verification still required: a live Meta app/WABA for channel test and
  subscribe, live Stripe portal/checkout, Resend sender verification, and a
  Docker/Caddy deploy. These are listed in `docs/risks.md`.
