// Scheduled retention and cleanup. Keeps the database bounded and enforces a
// documented retention policy for PII (messages, webhook payload ids, audit log).
// Every window is configurable in days; 0 disables that prune (keep forever).
import db from './db-async.js';
import { pruneMfa } from './mfa.js';

const DAY_MS = 24 * 3600 * 1000;

function days(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return fallback;
  return value;
}

/**
 * Run every retention prune once. Returns the number of removed rows per table.
 * Safe to call repeatedly; the worker runs it hourly (cheap indexed deletes).
 */
export async function runMaintenance({
  now = Date.now(),
  env = process.env,
  db: database = db,
} = {}) {
  const removed = {};
  const prune = async (key, sql, cutoff) => {
    const result = await database.prepare(sql).run(cutoff);
    removed[key] = result.changes;
  };

  // Always safe to remove expired credentials/tokens.
  await prune('expired_sessions', 'delete from user_sessions where expires_at <= ?', now);
  await prune('expired_refresh_tokens', 'delete from refresh_tokens where expires_at <= ?', now);
  await prune('expired_password_resets', 'delete from password_resets where expires_at <= ?', now);
  await prune('expired_invitations', 'delete from invitations where expires_at <= ?', now);
  Object.assign(removed, await pruneMfa(database, { now }));

  const webhookDays = days(env, 'RETENTION_WEBHOOK_EVENTS_DAYS', 7);
  removed.webhook_events = 0;
  if (webhookDays > 0) await prune('webhook_events', 'delete from webhook_events where ts < ?', now - webhookDays * DAY_MS);

  const outboxDays = days(env, 'RETENTION_OUTBOX_DAYS', 30);
  removed.outbox = 0;
  if (outboxDays > 0) {
    removed.outbox = (
      await database
        .prepare("delete from outbox where status in ('sent','dead') and coalesce(sent_at, created_at) < ?")
        .run(now - outboxDays * DAY_MS)
    ).changes;
  }

  const messageDays = days(env, 'RETENTION_MESSAGES_DAYS', 365);
  removed.messages = 0;
  removed.message_costs = 0;
  if (messageDays > 0) {
    await prune('messages', 'delete from messages where ts < ?', now - messageDays * DAY_MS);
    await prune('message_costs', 'delete from message_costs where created_at < ?', now - messageDays * DAY_MS);
  }

  const auditDays = days(env, 'RETENTION_AUDIT_DAYS', 730);
  removed.audit_log = 0;
  if (auditDays > 0) await prune('audit_log', 'delete from audit_log where ts < ?', now - auditDays * DAY_MS);

  const noteDays = days(env, 'RETENTION_CONVERSATION_NOTES_DAYS', 730);
  removed.conversation_notes = 0;
  if (noteDays > 0) {
    await prune('conversation_notes', 'delete from conversation_notes where created_at < ?', now - noteDays * DAY_MS);
  }

  return removed;
}

/** Human-readable summary for the runbook / boot log. */
export function retentionPolicy(env = process.env) {
  return {
    sessions: 'on expiry',
    refresh_tokens: 'on expiry',
    mfa_challenges: 'on expiry',
    password_resets: 'on expiry',
    invitations: 'on expiry',
    webhook_events_days: days(env, 'RETENTION_WEBHOOK_EVENTS_DAYS', 7),
    outbox_days: days(env, 'RETENTION_OUTBOX_DAYS', 30),
    messages_days: days(env, 'RETENTION_MESSAGES_DAYS', 365),
    message_costs_days: days(env, 'RETENTION_MESSAGES_DAYS', 365),
    audit_log_days: days(env, 'RETENTION_AUDIT_DAYS', 730),
    conversation_notes_days: days(env, 'RETENTION_CONVERSATION_NOTES_DAYS', 730),
  };
}
