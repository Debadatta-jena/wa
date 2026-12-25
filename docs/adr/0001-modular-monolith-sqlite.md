# ADR 0001 — Modular monolith on SQLite, Postgres when a second replica exists

**Status:** accepted (2026-12)

## Context
One salon today, a possible SaaS path to 10k salons. The only strong consistency
boundary is a booking occupying a resource for a time window. The team is 1–3
engineers. No Postgres or Docker is available on the development machine.

## Options
1. Microservices + Postgres + Redis + queue now — adds network partitions and ops
   burden for a workload of ~0.02 req/s today.
2. Serverless — incompatible with a long-lived outbox worker and SQLite.
3. Modular monolith on SQLite, split/migrate only on measured triggers.

## Decision
Option 3. Keep one Express process (API + bot + outbox worker) and one Next.js
dashboard, both deployable with Docker Compose. SQLite in WAL mode with
`synchronous=FULL` in production. Trigger to migrate to managed Postgres: **more than
one API replica or sustained >30 booking writes/s** (measured SQLite ceiling is ~59/s
with a p95 of 117 ms, which is already too close).

> **Superseded for production storage by ADR 0016.** The modular monolith
> decision is unchanged: one Express process (API + bot + outbox worker) and
> one Next.js dashboard. Production now runs PostgreSQL (selected by
> `DATABASE_URL`); SQLite remains the default for local development and the
> default test run. The single-VPS Compose stack now includes a `postgres:18`
> service.

## Consequences
- Zero extra infrastructure; backups are `VACUUM INTO` snapshots, verified on write.
- No horizontal scaling until Postgres lands; availability is capped by single-VM
  uptime (~99.9%). Acceptable for one salon; documented in `docs/risks.md`.
- Write-path tail latency must be re-measured on the target VM and again after Postgres.
