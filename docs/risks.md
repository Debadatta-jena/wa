# Risks & open questions

Living list. Updated after the PostgreSQL data-layer cutover (ADR 0016).

## Accepted decisions and their limits

| Topic | Current position | Trigger to revisit |
|---|---|---|
| Scale target | 100k **cached chat views/s** at the edge; 42 booking writes/s at 10k salons. 100k *writes*/s rejected as demandless. | Real traffic proves 10× average or >30 booking writes/s sustained |
| Storage | PostgreSQL in production (SQLite is the dev/test backend). Single writer, single VM; the data layer is identical on both backends (ADR 0016). | Second API replica, or write p95 >150 ms on target VM - managed Postgres (multi-AZ + read replica) |
| Availability | ~99.9% (single VM + Docker restart + verified backups). | SLA commitment to a paying customer |
| Chat page | ISR 60 s; live availability and bookings still server-validated. | >60 s stale settings unacceptable to staff → on-demand revalidation |
| Dependency advisory | Dashboard upgraded to Next 16.5.3 (was the only source: a bundled `postcss` advisory in Next 15); `npm audit` is now clean for both packages. CI still blocks on critical. | Re-check with `npm audit` monthly; keep the framework current |
| Load shedding | `MAX_INFLIGHT=400` default is a safety valve, not a tuned value. | Run `loadtest/k6.js` on the target VM and tune |
| HTTP metrics | /metrics exposes counters (http_requests_total, http_5xx_total, http_shed_total), a Prometheus latency histogram (http_request_duration_ms) and DB gauges. Health/metrics probes are excluded from request metrics. | Scrape and alert on p95; tune buckets if needed |
| Auth sessions | Opaque bearer tokens (SQLite in dev/tests, PostgreSQL in production), 7-day expiry, hourly pruning, per-device list and individual/all-other revocation from Settings. Rotating 30-day refresh tokens (single-use, reuse revokes the login family after a 30 s race grace) and TOTP 2FA + recovery codes are implemented, with challenge lockout and operator `npm run reset-2fa`. | Live authenticator-app check in staging; adjust TOTP issuer via `MFA_ISSUER` |
| Password reset email | Needs `RESEND_API_KEY` + `MAIL_FROM` or `MAIL_CMD`; without either no email can be sent in production (dev returns the link). | Verify the sender domain in Resend and test delivery before launch |
| Stripe billing | Webhook verifier and entitlement transitions are unit-tested, checkout creation is not run against live Stripe. `billing_events` (the operator console's invoice history) only contains events actually received; no live reconciliation. | Stripe test-mode run before selling; reconcile stored events with Stripe invoices |
| Operator console | `/ops` is gated by `PLATFORM_ADMIN_EMAILS` + the platform admin key; read-only. It shows tenant data across businesses by design, so the allow-list is the security boundary. | Review the allow-list each deploy; audit-log operator reads if required by policy |
| Audit log | Written for signup, logins that change data, bookings, staff, invites, billing, channel updates, session revocations and portal opens. Retention defaults to 730 days (`RETENTION_AUDIT_DAYS`). | Review coverage per release; adjust retention to customer DPAs |
| Trial enforcement | Trial/plan status is shown but does not lock the owner out of their data. `past_due` keeps access for a 7-day grace window (`past_due_since`), then entitlement ends while data stays readable. | Confirm the dunning policy (block new sends, never block exports) with real Stripe test-mode runs |
| Meta cost estimate | Rates are configured via `META_RATE_*_USD` (default 0) because Meta pricing varies by country/category and must be verified. Usage page is an estimate, not an invoice. | Configure rates from the current Meta rate card; reconcile against Meta billing monthly |
| Template submission | Submitted to Meta only with `wa_waba_id` + token; simulated in development, `503` in production. Approval status is eventually consistent (webhook or Sync from Meta). | Live Meta app review and template submission test in staging |
| RAG / flows | Lexical retrieval and keyword matching are deterministic and dependency-free, weaker than embeddings for paraphrases; flows are keyword graphs, not a drag-and-drop canvas. | Knowledge base beyond lexical quality, or >20 flows with branching → evaluate embeddings / canvas over `bot_flows` |
| Unmatched WhatsApp questions | Without an LLM, low-confidence questions hand off (`pending` + internal note); with no staff working the inbox they wait until someone replies. | Staff notification/SLA alerts when inbox pending grows |
| Tenant secret encryption | WhatsApp tokens, app secrets and verify tokens are AES-256-GCM encrypted at rest with `DATA_ENCRYPTION_KEY`. Losing or rotating the key makes existing tenant credentials unreadable (fail closed, no silent fallback to the platform token); owners re-enter them in WhatsApp channel. | Store the key in a secret manager, back it up, and include it in restore drills |
| Retention | Expired sessions, resets and invitations are removed automatically; webhook events, outbox, messages, message costs, audit and conversation notes prune on configurable `RETENTION_*` windows (0 keeps forever). Contacts are never auto-deleted. | Confirm retention windows against each customer DPA; adjust env |
| Self-serve WhatsApp onboarding | Owners paste Meta Phone Number ID, WABA id, permanent token, app secret and optional verify token in WhatsApp channel; Graph test/subscribe and tenant-scoped webhook signatures are verified with mocked Graph/fetch tests. | Live run with a real Meta app/WABA in staging before onboarding customers |

## Unverified in this environment (no fabricated results)

No result below has been measured or run in this environment; each row says how to verify it.

| Item | Why not verified | How to verify |
|---|---|---|---|
|  CI pipeline execution | Workflow committed, not yet run on GitHub | Push to a GitHub repo and confirm both jobs (SQLite + PostgreSQL suites, backup drills) are green |
|  Legal page templates | Templates drafted in the dashboard; operator identity is env-configured | Have counsel review the templates for the target jurisdiction before selling |
|  Real WhatsApp/Meta usage | No Meta credentials / phone number | Staging with `WA_TOKEN`, `APP_SECRET`, real webhook |
|  Docker build / compose / Caddy | Docker not installed on the dev machine | `docker compose up -d --build` on the VPS, then `SMOKE_URL=... npm run smoke` |
|  Cloud disk write latency | Benchmarks ran on a Windows laptop loopback | Re-run `scripts/bench.js` and k6 writes on the target VM |
|  100k views/s CDN burst | No CDN account / staging domain | Point a CDN at staging, run k6 against the edge, confirm hit ratio ≥99.95% |
|  Off-site backup upload | No object storage credentials | Set `BACKUP_UPLOAD_CMD` (e.g. rclone) and run the quarterly restore drill |
|  Meta template submit / status sync | No real WABA id/token; tested with mocked Graph responses and webhook payloads | Staging with a Meta test WABA: submit a template, approve/reject it, confirm Sync and webhook update the studio |
|  Embedded Signup, WhatsApp Flows, native payments | Require Meta Tech Provider app, Flow JSON / payment approval and supported country; credentials and policy approval are external | Apply for Meta Tech Provider access; integrate OAuth/Flow JSON/payment config on top of existing `wa_waba_id`/token fields |
## Open product questions (owner input needed)

1. **Traffic expectations:** any planned campaign or WhatsApp broadcast to thousands?
   That sets the real peak for `MAX_INFLIGHT`, worker concurrency, and Meta tier limits.
2. **Online payments/deposits:** would add hosted checkout only (never store card data)
   and a payment state on bookings.
3. **Data retention:** how long should messages/contacts be kept (DPDP export/delete
   requests currently need manual SQL)?
4. **Budget:** ~$15–25/mo for the current single VM; ~$400–600/mo at 10k salons
   (ESTIMATE) with Postgres HA, replicas and CDN.
5. **Pricing:** the Stripe plan id is configured by `STRIPE_PRICE_ID`; the actual
   price/trial policy is a product decision.

## Security follow-ups (not blocking)

- Dashboard CSP is set in `next.config.ts` (`script-src` still allows inline for Next hydration; add a nonce via middleware if strict CSP is required).
- WAF/rate limits at the CDN in front of `/webhook`, `/chat`, `/auth/*` and dashboard login.
- Invitation and password-reset links are bearer secrets: keep them out of logs
  (the reset link is logged only in development) and expire them (7 days / 30 minutes).
- Passwords use scrypt with per-user salts; consider breach-list checks on signup.
