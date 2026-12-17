# ADR 0010 - Campaign upgrades and template studio

Status: accepted (2026-12-17)

## Context

Campaigns could only send one identical parameter list to an audience computed at
creation time. Owners also had to create Meta templates in WhatsApp Manager and
copy `reminder_template_name` by hand, with no visibility into approval status.
The blueprint asks for CSV audiences, scheduled sends, per-recipient variables and
a template studio.

## Decision

- **CSV import and attributes.** `POST .../contacts/import` parses a bounded CSV
  (10k rows, 40 columns, 2 MB, RFC 4180 quotes, UTF-8 BOM tolerated). `phone` is
  required; `name`, `tags` and `opt_in` are reserved; every other column is stored
  in `contacts.attributes` (JSON, merged on update, capped at 30 keys/500 chars).
  Existing opt-outs are never cleared by an import. Invalid, non-opted-in and
  duplicate rows are skipped with row-level reasons.
- **Per-recipient variables.** Template params may contain `{{column}}`. At
  campaign creation each recipient's `name`, `phone` and imported attributes are
  resolved into the outbox payload and snapshotted in `broadcast_recipients.vars`.
  Unknown variables resolve to an empty string rather than leaking a placeholder.
- **Scheduled sends without a scheduler service.** `scheduled_at` (future, max 30
  days) is stored on the broadcast and added as an initial delay to every outbox
  `next_attempt_at`. The existing worker drains jobs when due; cancel and opt-out
  checks work unchanged.
- **Template studio.** `message_templates` stores drafts and approval state
  (`draft` | `pending` | `approved` | `rejected` | `paused` | `disabled`), with
  local validation for names, sequential `{{1}}..{{n}}` variables, header/footer
  lengths and button rules (quick replies alone or up to 2 URLs + 1 phone).
  Submission calls `POST /{waba_id}/message_templates` with example values only
  when the business has `wa_waba_id` and a token. Without credentials, development
  simulates pending status and production returns `503` - the same fail-loudly
  rule as WhatsApp delivery. Approval state arrives through the
  `message_template_status_update` webhook or **Sync from Meta**.

## Alternatives considered

- **Separate cron/scheduler process:** another moving part for a feature the
  delayed-outbox mechanism already supports.
- **Free-form `{{js}}` expressions in params:** needless injection surface; only
  contact attribute substitution is allowed.
- **Storing templates only in Meta:** loses drafts, validation feedback and a
  local UI, and makes offline/dev work impossible.

## Consequences

- Scheduled campaigns stay `queued` with `scheduled_at`; the UI labels them
  "scheduled" and cancel still applies.
- Per-recipient payloads increase outbox payload size slightly (one row per
  recipient already exists).
- Template status is eventually consistent: a missed webhook is fixed by Sync.
- Broadcast form offers approved studio templates as suggestions, but Meta remains
  the source of truth for what can actually be sent.
