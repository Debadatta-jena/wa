# Risks & open questions

Living list. Updated at the end of Phase 4.

## Accepted decisions and their limits

| Topic | Current position | Trigger to revisit |
|---|---|---|
| Scale target | 100k **cached chat views/s** at the edge; 42 booking writes/s at 10k salons. 100k *writes*/s rejected as demandless. | Real traffic proves 10× average or >30 booking writes/s sustained |
| Storage | SQLite WAL, `synchronous=FULL` in production. Single writer, single VM. | Second API replica, or write p95 >150 ms on target VM → managed Postgres (multi-AZ + read replica) |
| Availability | ~99.9% (single VM + Docker restart + verified backups). 99.95% requires the Postgres/2-replica phase. | SLA commitment to a paying customer |
| Chat page | ISR 60 s; live availability and bookings still server-validated. | >60 s stale settings unacceptable to staff → on-demand revalidation |
| Dependency advisory | Next 15 bundles `postcss ≤8.5.22` (high, build-time only; unreachable from runtime user input). Fix requires Next 16. CI blocks on critical only. | Next 16 upgrade window; re-check with `npm audit` monthly |
| Load shedding | `MAX_INFLIGHT=400` default is a safety valve, not a tuned value. | Run `loadtest/k6.js` on the target VM and tune |
| HTTP metrics | `/metrics` exposes counters (`http_requests_total`, `http_5xx_total`, `http_shed_total`) and DB gauges, but no latency histogram. Latency SLO is verified via k6 / external probe. | Prometheus adoption → add histogram buckets or scrape blackbox probe |
| Auth sessions | Opaque bearer tokens in SQLite, 7-day expiry, hourly pruning. No refresh rotation or device list yet. | Revocation/rotation requirements from customers → add refresh tokens + "signed-in devices" UI |
| Password reset email | Needs `MAIL_CMD`; without it no email can be sent in production (dev returns the link). | Configure an email provider command |
| Stripe billing | Webhook verifier and entitlement transitions are unit-tested, checkout creation is not run against live Stripe. | Stripe test-mode run before selling |
| Audit log | Written for signup, logins that change data, bookings, staff, invites and billing; not every admin mutation yet. No retention policy. | Add actions coverage; prune with backups |
| Trial enforcement | Trial/plan status is shown but does not lock the owner out of their data. | Decide the dunning policy (block new sends, never block exports) |

## Unverified in this environment (no fabricated results)

| Item | Why not verified | How to verify |
|---|---|---|
| Real WhatsApp/Meta usage | No Meta credentials / phone number | Staging with `WA_TOKEN`, `APP_SECRET`, real webhook |
| Docker build / compose / Caddy | Docker not installed on the dev machine | `docker compose up -d --build` on the VPS, then `SMOKE_URL=... npm run smoke` |
| Cloud disk write latency | Benchmarks ran on a Windows laptop loopback | Re-run `scripts/bench.js` and k6 writes on the target VM |
| 100k views/s CDN burst | No CDN account / staging domain | Point a CDN at staging, run k6 against the edge, confirm hit ratio ≥99.95% |
| Postgres migration | No Postgres available | When trigger is hit: port schema, add exclusion constraint + idempotency key, dual-read test |
| CI pipeline execution | Workflow committed, not yet run on GitHub | Push to a GitHub repo and confirm both jobs are green |
| Off-site backup upload | No object storage credentials | Set `BACKUP_UPLOAD_CMD` (e.g. rclone) and run the quarterly restore drill |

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

- Add CSP to the dashboard (`script-src 'self'` needs nonce handling in Next).
- WAF/rate limits at the CDN in front of `/webhook`, `/chat`, `/auth/*` and dashboard login.
- Invitation and password-reset links are bearer secrets: keep them out of logs
  (the reset link is logged only in development) and expire them (7 days / 30 minutes).
- Passwords use scrypt with per-user salts; consider breach-list checks on signup.
