# ADR 0003 — Transactional outbox for every outbound message

**Status:** accepted (2026-12, pre-existing design, recorded)

## Context
Replies and reminders must survive a restart, a Meta outage, or a 5xx from the Graph
API. Sending inline inside the webhook would either lose messages or make Meta wait.

## Options
1. Send inline and retry in memory — loses messages on crash/restart.
2. External queue (Redis/BullMQ/SQS) — another stateful service to operate.
3. Outbox table in the same SQLite transaction, worker polls and sends, records `wamid`.

## Decision
Option 3. Jobs move `pending → sending → sent | dead`; failures use exponential backoff
with `OUTBOX_MAX_ATTEMPTS` then land in `dead` (DLQ) instead of retrying forever.
The webhook acks only after the transaction commits.

## Consequences
- At-least-once delivery; dedupe is via `wamid` on inbound and idempotent job rows on
  outbound. A crash mid-send can duplicate a message in the worst case (accepted).
- Slow Meta sends cannot fail a booking.
- Backlog is observable via `/metrics` (`wa_bot_outbox_pending`,
  `wa_bot_outbox_dead`, `wa_bot_outbox_oldest_pending_seconds`).
