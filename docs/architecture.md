# Architecture & capacity

This document records the architecture for `wa-bot`: a multi-tenant WhatsApp
booking SaaS with per-business staff dashboards and a public web chat per
business. It is written so a new engineer can understand the system in under an
hour.

## 1. What the system is (and is not)

- **Is:** a booking + customer-messaging app and staff dashboard. The consistency
  boundary is one booking occupying one resource for one time window.
- **Is not:** a social feed, media pipeline, payment system, or LLM product. The web
  chat engine is deterministic and runs in the browser; there is no model serving.
- **Scale reality:** 100,000 *writes* per second is rejected (8.64 billion bookings/day
  ≈ 240 million salons at 36 slots/day). The accepted 100k target is **100k cached chat
  page views per second**, which the CDN absorbs; the origin only sees booking writes
  and dashboard traffic. See `docs/risks.md` for the assumptions and triggers.

## 2. Workload profile (assumptions explicitly labelled ESTIMATE)

| Workload | Avg/s | Peak/s (10× avg) | Formula |
|---|---|---|---|
| Bookings created (10k salons) | 4.17 | 42 | 10,000 × 36/day ÷ 86,400 × 10 |
| WhatsApp messages in+out | 41.7 | 417 | 10 per booking |
| Dashboard pages | 10.4 | 104 | 3 staff × 30 views/day |
| Dashboard API calls | 73 | 728 | 7 calls/page |
| Web chat page views | burst | **100,000/s** | marketing/viral event, CDN-cached |

- Read:write ≈ 2:1 at API level. Payloads: booking JSON ≈ 300 B, chat HTML 11.2 KB
  (measured), chat JS 112 KB (hashed, CDN-cached).
- Geography: India first, single region. Data: 1k salons ≈ 44 GB/year, 10k ≈ 440 GB/year
  (ESTIMATE: 350 B/booking × 36/day × 365; 300 B/message × 360/day × 365).
- Consistency: **strong** only for the booking insert (unique resource/time slot);
  contacts/messages read-your-writes; analytics eventual.

## 3. Architecture

Modular monolith, two deployables (API + worker in one container, dashboard) and one
PostgreSQL database (selected by `DATABASE_URL`; SQLite remains the local dev/test
backend), fronted by Caddy in production.

```mermaid
flowchart LR
  subgraph Edge
    CDN["CDN / WAF / TLS / rate limits"]
  end
  subgraph VM["Single VPS (2 vCPU / 4 GB)"]
    Caddy[Caddy reverse proxy]
    API["API + bot + outbox worker\nExpress, Node 22+"]
    Dash["Next.js dashboard\nSSR + ISR /chat"]
  end
  DB[("PostgreSQL 16+ (selected by DATABASE_URL)\nSQLite is the dev/test backend")]
  S3[("Off-site backups\nrclone/object storage")]
  Meta["Meta WhatsApp Cloud API"]
  Cust[WhatsApp customer]
  Web[Web chat browser]

  Cust --> Meta --> CDN --> Caddy --> API
  Staff[Staff browser] --> CDN --> Caddy --> Dash
  Dash -->|"user session (Bearer)"| API
  Web --> CDN
  CDN -->|cached HTML| Dash
  Web -->|POST /api/chat/booking| Dash --> API
  API --> DB
  API -->|backup| S3
  API -->|outbox send| Meta
```

Why this shape:

| Alternative | Rejected because | Revisit when |
|---|---|---|
| Microservices | One transactional boundary (booking + contact + outbox), 1–3 engineers | Messaging/broadcast traffic decouples >10× from bookings |
| Serverless | SQLite impossible; long-lived outbox worker awkward | Static chat page (already a CDN concern) |
| Kafka/streams | No replay consumers, no stream volume | Analytics becomes an event product |
| CQRS/read models | Reads are cheap and paginated | 10k tenants → read replica + daily rollups |
| Postgres now | Deferred until measured triggers; shipped in production (ADR 0016) | >1 API replica or sustained read load on one primary |
| Redis | HMAC-stateless sessions, single instance rate limits | >1 API replica (shared limiter) |
| WebSocket/SSE | No live-inbox requirement | Staff need real-time updates |

### Data model notes

- `bookings` carries `reference` (`GS-XXXXXX`), `source` (`whatsapp` | `chat`) and a
  price snapshot (`price_cents`) so revenue history does not change with prices.
- `idx_bookings_slot_unique` is a partial unique index on
  `(business_id, resource_id, start_ts) WHERE status='confirmed' AND resource_id IS NOT NULL`.
  It is the database-level arbiter: a race between two requests becomes a normal `409`
  with the remaining free times, never a double booking.
- Outbox rows are written in the same transaction as the booking/message; the worker
  sends with exponential backoff, then marks `dead` (DLQ) after `OUTBOX_MAX_ATTEMPTS`.
- Messages are deduplicated by unique `wamid`; webhooks are recorded in `webhook_events`.
- Outreach is data-driven: broadcast segments are computed from bookings/contacts
  (`src/segments.js`), and a cancellation notifies waiting customers through the
  outbox when consent and the 24-hour window allow it (`src/waitlist.js`).
- Multi-tenancy: `users`, `user_sessions` (SHA-256 of opaque tokens),
  `memberships(user_id, business_id, role)`, `invitations` (hashed one-time
  tokens) and `audit_log`. `businesses.slug` is the public chat identifier and is
  backfilled for old rows. See ADR 0007.
- Team inbox state lives beside the history, not inside it: `conversation_state`
  (`business_id`, `customer`, `assigned_user_id`, `status`) is created lazily, so
  existing threads need no migration. An inbound message reopens the thread; a
  staff reply claims it when unassigned and marks it `pending`. Internal notes
  (`conversation_notes`) and canned replies (`canned_responses`) are business-scoped
  and never enter the WhatsApp outbox. CSW expiry is derived from
  `contacts.last_inbound_at`, so it cannot drift from what the API enforces. See
  ADR 0009.
- Campaign upgrades reuse the outbox: `contacts.attributes` stores imported CSV
  columns, `broadcast_recipients.vars` snapshots the resolved per-recipient values
  and `broadcasts.scheduled_at` only shifts the first `next_attempt_at`. Template
  drafts and approval state live in `message_templates` and are updated by the
  status webhook or Sync from Meta. See ADR 0010.
- The deterministic assistant uses `knowledge_entries` (lexical confidence scorer,
  `RAG_CONFIDENCE_THRESHOLD`) and `bot_flows` (keyword triggers, steps, quick
  replies). Low-confidence/failed LLM replies call `handoffToHuman`, which sets
  `conversation_state.status='pending'` and adds an internal note. Usage is
  recorded per successful non-demo send in `message_costs` with rates from
  `META_RATE_*` environment variables. See ADR 0011.
- The SaaS operator console is a separate surface, not a tenant role: `/ops` has its
  own signed cookie scoped to `/ops`, an email allow-list (`PLATFORM_ADMIN_EMAILS`) and
  read-only `/admin/platform/*` API endpoints that accept only the platform admin key.
  `billing_events` stores deduplicated Stripe webhook events so invoice history is
  visible without calling Stripe. See ADR 0012.

### Authorization matrix

| Capability | Owner | Staff | Platform key |
|---|---|---|---|
| Bookings, conversations, contacts, outbox retry | yes | yes | yes |
| Assign conversations, internal notes, canned replies | yes | yes | yes |
| Schedule (hours, resources, holidays) | yes | yes | yes |
| Business settings, broadcasts | yes | no | yes |
| Staff, billing, audit log | yes | no | yes |
| `wa_token` visible | yes | no (redacted) | yes |
| Other tenants' data | no | no | yes (operator) |

### Critical request flows

1. **Dashboard page:** Browser → CDN → Next SSR → API reads with the signed-in
   user's Bearer session (membership-checked) → PostgreSQL in production (SQLite for dev) → HTML. Mutations revalidate
   the path; data reads are never cached.
2. **WhatsApp inbound:** Meta → Caddy → HMAC → transaction (message + contact + booking
   + outbox) → 200 → worker sends reply. Meta retries if we do not ack.
3. **Web chat:** `/chat/<slug>` is ISR-cached for 60 s (CDN can serve it without the
   origin) → the deterministic engine runs in the browser → final confirm
   `POST /api/chat/booking` → per-IP proxy limit → `POST /public/businesses/:slug/bookings`
   (API-level per-IP and per-business limits) → unique index decides `201` or
   `409 + free slots`. Nothing is shown as confirmed until the API commits.
4. **Sign-in:** `/login` → server action → `POST /auth/login` (scrypt verify,
   per-email/per-IP limits) → opaque token → signed `httpOnly` cookie. The API stores
   only the token's SHA-256; `/auth/me` re-validates it on every dashboard request.
5. **Inbox action:** Browser → server action → `PATCH /admin/businesses/:id/conversations/:customer`
   or `POST .../notes` with the user's Bearer session (membership-checked) → one row
   upsert in `conversation_state` / insert in `conversation_notes` → revalidate
   `/conversations`. Assignment never touches the outbox, so an internal action can
   never message a customer. Pages are server-rendered on demand; live push is not
   required until several agents work the same queue (see ADR 0009).

## 4. Capacity (measured on the development laptop, loopback, no TLS)

| Path | Measured | Planning number |
|---|---|---|
| API reads (`/bookings`) | 1,058 rps, p50 30 ms, p95 34 ms, p99 35 ms | 500 rps per 2 vCPU |
| `/healthz` | 1,475 rps, p95 33 ms | 800 rps |
| Analytics | 354 rps, p95 60 ms | 150 rps |
| Booking writes (single process, DB copy) | 59/s, p50 1.6 ms, p95 117 ms | 35/s safe |
| Dashboard TTFB | bookings 47 ms, schedule 28 ms, settings 22 ms, conversations 22 ms | +60–100 ms for TLS/WAN |

- One 2 vCPU/4 GB VM covers a single salon with ~99.9% availability. At 10k salons a
  peak of ~950 req/s needs **4 API replicas** (2,000 rps capacity) and **3 web
  replicas**; production already runs PostgreSQL (ADR 0016); further scale needs a
  second replica or managed Postgres (multi-AZ + read replica).
- **Chat burst:** 100k views/s × 11.2 KB = 1.12 GB/s (~9 Gbps) at the edge. Required CDN
  hit ratio = 1 − origin/100,000. With origin capacity of 50 renders/s that is 99.95%.
- **Latency budget (p95):** edge 30 ms + proxy 10 ms + API 50 ms + DB 5 ms → API target
  <150 ms; dashboard TTFB target <400 ms; booking commit target <250 ms.

### Bottlenecks, in order

1. **Database single writer** — the active database backend (PostgreSQL in
   production, SQLite for local dev) has one writer. Scale trigger: **>1 API replica
   or sustained >30 writes/s** (roughly 300–400 salons at peak).
2. **Dashboard SSR fan-out** — 7 API calls per page; fix with parallel calls and a 5 s
   profile cache before scale.
3. **Chat page origin rendering** — fixed in Phase 4: `/chat` and its profile fetch are
   cached for 60 s (ISR); a CDN in front makes 100k views/s an edge problem.

## 5. Resilience and degradation

| Failure | Detection | Behaviour | RPO / RTO |
|---|---|---|---|
| API process dies | container healthcheck | Docker restarts; brief 5xx | 0 / <30 s |
| Host loses power | on reboot | `synchronous=FULL` keeps every acknowledged commit | 0 / minutes |
| Disk/database lost | backup alarm | restore latest verified snapshot from `npm run backup` | ≤ backup interval / <1 h |
| Slow client / hung socket | server timeouts | `headersTimeout 15 s`, `requestTimeout 20 s` | — |
| Overload | `http_shed_total` | `503 + Retry-After: 1` before the queue grows; health/metrics never shed | — |
| Meta outage / 429 | outbox backlog | exponential backoff, DLQ after 6 attempts, bookings unaffected | 0 |
| Web chat slot race | unique index | `409` + remaining free times, customer keeps name/phone | 0 |
| API unreachable from dashboard | error cards | pages render an explicit error state, never cached | — |
| Chat traffic spike | CDN hit ratio | ISR page served from cache; only confirmations hit origin | — |

## 6. SLOs and alerts

| SLO | Target | Alert source |
|---|---|---|
| API availability | 99.9% (single VM), 99.95% (HA phase) | uptime probe on `/healthz` |
| API read latency | p95 < 150 ms, p99 < 300 ms | k6 / external probe |
| API error rate | < 0.1% at peak | `wa_bot_http_5xx_total` rate |
| Outbox health | 0 dead jobs, oldest pending < 5 min | `wa_bot_outbox_dead`, `wa_bot_outbox_oldest_pending_seconds` |
| Backup freshness | snapshot every 24 h, verified | backup cron exit code |
| Booking integrity | 0 duplicate confirmed slots | unique index (structural) |

Ready-made Prometheus rules are in `deploy/prometheus/alerts.yml`.

## 7. Security and compliance

- Admin API key and dashboard signing secret are server-side only; the browser holds an
  HMAC-signed `httpOnly` session cookie (12 h). Production startup refuses placeholder
  secrets (`src/config.js`).
- Webhook signatures verified when `APP_SECRET` is set (required in production).
- Public booking route: per-IP throttle (8 / 10 min) in the dashboard proxy plus input
  validation and slot authorization on the API.
- Security headers on both apps; 256 KB JSON body limit; constant-time key compare;
  parameterised SQL throughout.
- Privacy (India DPDP): collect only name + phone; contacts have opt-out and automation
  pause; messages retained per business policy (see `docs/risks.md` for retention work).
- Not in scope: PCI (no online payments), HIPAA, multi-region data residency.

## 8. Decisions (ADRs)

Short ADRs live in [`docs/adr/`](adr/):

- [0001](adr/0001-modular-monolith-sqlite.md) - modular monolith on SQLite
- [0016](adr/0016-postgres-data-layer.md) - PostgreSQL data layer and the production cutover
- [0002](adr/0002-db-enforced-slot-uniqueness.md) - database-enforced slot uniqueness
- [0003](adr/0003-durable-outbox.md) - transactional outbox for all outbound messages
- [0004](adr/0004-load-shedding-and-timeouts.md) - admission control and socket timeouts
- [0005](adr/0005-isr-chat-page.md) - ISR-cached public chat page
- [0006](adr/0006-signed-stateless-session.md) - signed dashboard session envelope
- [0007](adr/0007-multi-tenant-accounts.md) - multi-tenant accounts, memberships and roles
- [0008](adr/0008-stripe-entitlements.md) - Stripe webhook drives plan entitlements
- [0009](adr/0009-shared-team-inbox.md) - shared team inbox as workflow state beside message history
- [0010](adr/0010-campaign-upgrades-and-template-studio.md) - CSV import, per-recipient variables, scheduling and template studio
- [0011](adr/0011-deterministic-assistant-and-cost-tracking.md) - lexical RAG, keyword flows, handoff and configurable cost tracking
- [0012](adr/0012-platform-operator-console.md) - standalone operator console, admin-key aggregation and stored billing events
