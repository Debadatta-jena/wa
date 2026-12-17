# ADR 0012 - Standalone operator console and stored billing events

Status: accepted (2026-12-17)

## Context

The platform owner needs one place to see every client business: activity
(messages received and sent), bookings, revenue, Meta usage/cost, plan and
billing state. The existing dashboard is the tenant product - one business at a
time, with its own sidebar, business switcher and customer-facing links. Adding
operator pages there mixes two audiences and two authorization models, and the
first attempt (`/platform` inside the tenant shell) did exactly that.

Operator access must also not be a tenant role: owning one business must grant
nothing in another, and a tenant session must never satisfy the operator
console.

## Decision

- **Separate product surface.** The console lives at `/ops` in the same Next.js
  app but outside the `(dash)` route group: its own dark layout, its own login at
  `/ops/login`, and its own signed cookie (`ops_sid`, path `/ops`). The
  middleware checks that cookie for `/ops/*`; the tenant `sid` cookie is ignored
  there (and vice versa). One deployment, two surfaces.
- **Allow-list, not a role.** `PLATFORM_ADMIN_EMAILS` on the dashboard server
  lists operator emails. Login authenticates against the normal user table, then
  grants the console cookie only when the email is listed. No tenant role,
  membership or invitation can produce operator access.
- **Read-only aggregation API, admin key only.** `/admin/platform/overview`,
  `/tenants/:id`, `/accounts` and `/billing` run in `src/platform.js`. They
  accept only the platform admin key (`x-api-key`), return 403 for user
  sessions, and select business columns explicitly so WhatsApp credentials
  (`wa_token`, `wa_waba_id`, reminder template config) and Stripe ids never
  leave the API. The console authenticates server-side with `DASHBOARD_KEY`.
- **Billing history is stored, not inferred.** `billing_events` keeps one row
  per handled Stripe event (unique event id, tenant, type, object id, amount,
  currency, status). `applyStripeEvent` writes it after applying the
  entitlement change. Invoice totals shown to the operator are sums of real
  Stripe amounts; when Stripe is not configured the console shows plan/trial
  status and says that no revenue is inferred.
- **Usage is the existing cost model.** Per-tenant usage reuses
  `message_costs` and `META_RATE_*_USD` rates: message counts are real, cost is
  an explicitly labelled estimate.

## Alternatives considered

- **Operator page inside the tenant dashboard:** rejected - shared shell was
  confusing, and it blurred the tenant/operator boundary.
- **Separate Next app or subdomain:** a second deployable for one internal
  audience; the route-group split already isolates layout, login and cookie.
  Revisit if the console grows its own release cadence.
- **Calling Stripe's API live for invoices:** needs keys and network in every
  environment; storing webhook events keeps the console working offline and
  testable. Add live reconciliation later if needed.
- **Management actions (change plan, suspend tenant) in this slice:**
  deliberately read-only first; write actions need audit and confirmation
  design.

## Consequences

- Operators get a single cross-tenant view with per-tenant drill-down, without
  weakening tenant isolation or exposing credentials.
- Two logins exist by design: a user can be a tenant owner and an operator, but
  each surface has its own cookie and can be signed out separately.
- Invoice figures are only as complete as the Stripe webhooks received; the UI
  states this instead of inventing MRR.
- The console is internal tooling: no self-service signup, no password reset
  flow of its own (operators use the normal account reset), and access is
  controlled by an environment allow-list that must be managed at deploy time.
