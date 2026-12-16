# ADR 0004 — Admission control and request timeouts

**Status:** accepted (2026-12)

## Context
`better-sqlite3` is synchronous. Under overload every additional request lengthens the
event-loop queue instead of being served; one stuck socket can hold resources
indefinitely. A process that accepts unlimited work fails completely rather than
degrading. Health checks must still answer when busy or the orchestrator restarts a
healthy instance.

## Options
1. No limits — tail latency explodes and health checks time out.
2. Queue requests above a threshold — adds latency to work that cannot finish in time.
3. Reject at the door with `503 + Retry-After: 1`, never shed `/healthz` or `/metrics`;
   bound socket timeouts.

## Decision
Option 3 (`src/limits.js`, `MAX_INFLIGHT` default 400). `server.headersTimeout = 15s`,
`requestTimeout = 20s`, `keepAliveTimeout = 65s` (longer than Caddy's 60s so the proxy
closes idle connections, avoiding 502 races). Rejections are counted as
`wa_bot_http_shed_total`.

## Consequences
- Load spikes produce fast, retryable 503s instead of timeouts and crash loops.
- Clients must honour `Retry-After`; the web-chat client already treats a 503 as a
  retryable "reply yes and I'll try again".
- 400 is a safety valve, not a tuned throughput limit; tune per VM size with k6.
