# ADR 0007 - Multi-tenant accounts with membership-scoped access

Status: accepted (2026-12-16)

## Context

The first dashboard version authenticated staff with one shared admin key and
assumed a single business. The product is now a SaaS where one deployment serves
many salons, each with its own staff who must never see another salon's data.

## Decision

- `users` (email + scrypt password hash) and `user_sessions` (opaque random token,
  stored only as SHA-256) in SQLite. Node's built-in `crypto.scrypt` is used - no
  new dependency.
- `memberships(user_id, business_id, role)` with `owner` and `staff`. The API
  resolves every `/admin/businesses/:id/...` request against the caller's
  membership and answers **404** for non-members so business ids cannot be
  enumerated.
- The dashboard cookie carries the API session token inside an HMAC-signed
  envelope (`DASHBOARD_SECRET`), `httpOnly`, `sameSite=lax`. Middleware checks the
  signature; server components additionally validate the token against
  `/auth/me`, so revocation takes effect immediately.
- The platform `ADMIN_KEY` still works for every business (operator/support and
  the public chat proxy that creates web-chat bookings).
- Staff see operational data; owners additionally manage settings, staff,
  broadcasts, billing and the audit log. `wa_token` is redacted for staff.
- Public endpoints under `/public/businesses/:slug` expose only the chat
  profile and throttled booking creation - never credentials or internal ids.

## Consequences

- Tenant isolation is enforced by the API, not by dashboard code: a missed UI
  check cannot leak another tenant's data.
- SQLite remains a single writer; many tenants share one database file. The
  migration trigger from ADR 0001 is unchanged.
- Password reset requires an email transport (`MAIL_CMD`); invitations return a
  one-time link that an owner can share when email is not configured.
- The old single-key flow is kept only for `/chat` (legacy) and `/metrics`.
