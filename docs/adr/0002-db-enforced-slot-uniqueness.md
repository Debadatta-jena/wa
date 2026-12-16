# ADR 0002 — Database-enforced slot uniqueness

**Status:** accepted (2026-12)

## Context
`createBooking` checks that the chosen resource is free before inserting. Application
checks are not atomic across connections or future replicas: two requests for the same
slot could both pass the check and both insert.

## Options
1. Rely on the pre-check only — works while one synchronous process handles writes.
2. Serialize all bookings through an in-process mutex — breaks with a second process.
3. Partial unique index on `(business_id, resource_id, start_ts)` for confirmed
   bookings with a resource.

## Decision
Option 3 (`idx_bookings_slot_unique`). `createBooking` catches the constraint error and
returns the same `409` + remaining free slots as the pre-check, so the chat retry UX is
identical whether the collision was detected early or at commit.

## Consequences
- Duplicate confirmed bookings are structurally impossible; cancelled rows do not block.
- `resource_id IS NULL` bookings (legacy/business-wide) stay unconstrained.
- The index creation fails startup if existing data contains duplicates; the current
  database was checked and has none (run the duplicate query in `docs/runbook.md`
  before restoring an old snapshot into new code).
