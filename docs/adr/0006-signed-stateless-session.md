# ADR 0006 — Signed stateless dashboard session

**Status:** accepted (2026-12, pre-existing design, recorded)

## Context
The dashboard needs staff authentication without a user database. The admin API key
must never reach the browser.

## Options
1. Store the admin key in a cookie or localStorage — exposed to XSS, no expiry control.
2. Server-side session store in SQLite — adds a table, cleanup, and shared-state needs
   if the dashboard ever scales out.
3. `sid` cookie = `<expiryMs>.<HMAC-SHA256(expiryMs, DASHBOARD_SECRET)>`, `httpOnly`,
   `SameSite=Lax`, `Secure` in production, 12 h TTL; verified in middleware for every
   dashboard route.

## Decision
Option 3. The admin key lives only in the dashboard server's environment and is sent
server-side to the API. Production refuses to start with a weak or missing secret.
Middleware protects all dashboard routes; only `/login`, static assets, and
`/api/chat/*` (the throttled public booking proxy) are public.

## Consequences
- No session table to operate; rotating `DASHBOARD_SECRET` logs everyone out.
- No per-session revocation before TTL; acceptable for a small staff team, revisit if
  individual accounts/roles are added (multi-tenant SaaS workstream).
