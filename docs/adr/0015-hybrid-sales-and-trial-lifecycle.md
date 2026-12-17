# ADR 0015 - Hybrid sales: self-serve trial, per-plan checkout, operator overrides

## Status
Accepted.

## Context
The SaaS sells WhatsApp automation to appointment businesses. Two models were
possible: fully self-serve checkout, or fully assisted sales. In practice the
operator wants clients to be able to sign up and try the product alone, while a
salesperson may still close the deal and grant a plan manually (comped pilots,
invoice payments, extended trials). Before this ADR there was one public signup,
a single `STRIPE_PRICE_ID`, no pricing page, no way for an operator to change a
plan without Stripe or direct database access, and no trial reminders.

## Decision

### Public plan catalogue
- `GET /public/plans` (no auth) returns the plan ids, names, `PLAN_LIMITS`, whether
  checkout is configured for that plan and an optional display price label. It
  never returns Stripe price ids, keys or customer data.
- The dashboard `/pricing` page renders this catalogue (`.env.example` documents
  the variables) and links to `/signup`, `/demo` and `SALES_EMAIL`.

### Per-plan checkout
- `STRIPE_PRICE_STARTER` and `STRIPE_PRICE_PRO` (falling back to the legacy
  `STRIPE_PRICE_ID` for the default plan); `STRIPE_PRICE_LABEL_*` are display-only.
- `POST /admin/businesses/:id/billing/checkout` accepts `{ plan }`, validates it,
  uses the matching price and sends `metadata[plan]` plus
  `subscription_data[metadata][plan]` so subscription events keep the plan.
- `applyStripeEvent` no longer forces `plan = 'pro'` on subscription updates: it
  uses the subscription metadata when present and otherwise leaves the plan as it
  is. Cancellation still moves the business to `free`.
- The Stripe API base is configurable (`STRIPE_API_BASE`) for checkout as well as
  the portal, so the flow is testable with mocked HTTP.

### Operator overrides (assisted sales)
- `PATCH /admin/platform/tenants/:id/subscription` is available only to the
  platform admin key (`/admin/platform/*` reject tenant sessions with 403).
  It can set `plan`, `subscription_status`, `trial_ends_at` or
  `extend_trial_days`, with an optional reason. The previous values, the new
  values and the reason are written to the audit log as
  `tenant_subscription_updated`.
- The `/ops` tenant page has a "Plan controls" card for the same operations.
- Extending a future trial on a non-paid account puts it back on the `trial`
  plan and clears trial-reminder history so the emails can be sent again.

### Trial lifecycle emails
- `lifecycle_emails(business_id, kind)` records each sent reminder once.
- The worker's hourly housekeeping calls `runTrialEmails()`: owners of
  trial/free businesses get a reminder 3 days before, 1 day before and after the
  trial ends. Paying subscriptions, disabled owner accounts and businesses
  without an owner email are skipped; without a mail provider the run is a no-op.
- Nothing is deleted when a trial ends. Plan limits only block new growth.

## Consequences
- Clients can start alone; the operator can still close deals and grant access
  from `/ops` without touching Stripe or the database.
- Stripe remains the source of truth for paying customers: the next webhook can
  overwrite a manual status/plan, which the UI warns about.
- Prices and labels live in Stripe/env, not in code; the pricing page degrades to
  "Contact us" when no label is configured.
- Live verification with real Stripe prices and a real mail provider is still
  required (documented in `docs/risks.md`).
