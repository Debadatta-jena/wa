# ADR 0008 - Stripe webhook drives plan entitlements

Status: accepted (2026-12-16)

## Context

A SaaS needs paid plans, but no card data may ever touch this system, and the
deployment must run without Stripe keys (self-hosting, staging, tests).

## Decision

- Stripe Checkout hosts payment; this app only creates a Checkout Session when
  `STRIPE_SECRET_KEY` + `STRIPE_PRICE_ID` are configured.
- `POST /webhooks/stripe` verifies the `Stripe-Signature` header (HMAC-SHA256 of
  `${t}.${rawBody}`, 5-minute tolerance, constant-time compare) against
  `STRIPE_WEBHOOK_SECRET`. Event ids are deduplicated in `webhook_events`.
- Handled events: `checkout.session.completed`,
  `customer.subscription.created|updated|deleted`, `invoice.paid|failed`. They
  set `businesses.plan`, `subscription_status`, `stripe_customer_id` and
  `stripe_subscription_id`.
- `entitlement(business)` is a pure function (trial window, active/trialing/
  past_due) used by the dashboard to show status. Expired plans do **not** lock
  the owner out of their own data; the UI warns and new paid usage should be
  gated by the operator.

## Consequences

- Without Stripe keys everything still runs; checkout returns 503 and the
  billing page explains why. The webhook returns 503 until a secret is set.
- The webhook verifier and event application are unit-tested locally with
  self-signed payloads; a live Stripe test-mode run is still required before
  selling (documented in `docs/risks.md`).
- No card data, invoices or customer PII beyond Stripe ids are stored.
