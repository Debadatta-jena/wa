# ADR 0009 - Shared team inbox as workflow state beside message history

Status: accepted (2026-12-17)

## Context

Staff already share one inbox per business (thread view, staff replies, bot
pause/resume, 24-hour badge), but the first version had no way to say who owns a
conversation, whether it still needs attention, what the team already knows about
the customer, or to reuse common answers. Several agents working the same queue
need that workflow state. The inbox must also work before any real-time transport
exists, and it must never risk sending an internal action to a customer.

## Decision

- **Separate state table, lazy rows.** `conversation_state(business_id, customer)`
  holds `assigned_user_id`, `status` (`open` | `pending` | `resolved`) and
  timestamps. Rows are created on first touch, so existing message history needs
  no backfill and old conversations default to `open`.
- **Status follows work, with manual override.** An inbound message reopens the
  thread and keeps the assignee. A staff reply (text, media or template) claims the
  thread only when unassigned and sets `pending`. Staff can set any status or
  reassign/unassign explicitly. An assignee must be a member of the business.
- **Internal notes are a separate table.** `conversation_notes` is scoped to
  `(business_id, customer)` and is never read by the outbox or bot, so a note
  cannot leak onto WhatsApp. Canned replies (`canned_responses`) are business-scoped
  templates that the composer inserts as editable text; they are not sent
  automatically.
- **CSW is derived, not stored.** The 24-hour customer service window is computed
  from `contacts.last_inbound_at` (the same source the send path enforces), so a
  countdown in the dashboard cannot disagree with the API.
- **No new real-time stack.** The dashboard stays server-rendered with on-demand
  pages and revalidated paths. This is enough for a handful of agents refreshing a
  queue. Live push (SSE or WebSocket) becomes worthwhile when several agents work
  the same queue continuously, at which point the state table is already the single
  source of truth.

## Alternatives considered

- **Columns on `messages` or `contacts`:** duplicates state per message, mixes
  contact preferences with conversation workflow and makes "latest status" queries
  awkward.
- **Deriving ownership from the last human message author:** cannot represent
  unassigned queues, explicit reassignment, or resolved threads.
- **Redis/BullMQ and Socket.io now:** adds two services for a feature that does
  not need them at current volume; revisit together with the Postgres migration
  triggers in ADR 0001.

## Consequences

- Assignment/status changes are single-row writes and are written to `audit_log`.
- Last write wins on assignment; acceptable for one API process, and the existing
  "single API replica" trigger applies before horizontal scaling.
- The inbox list keeps recency ordering; filters (`status`, `assigned`) are applied
  server-side before pagination so totals stay exact.
- Follow-ups that fit the same tables: SLA/response timers, note search, and
  optional SSE notifications.
