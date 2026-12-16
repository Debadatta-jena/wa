// Durable outbox: every outbound message is a row, so a crash or Graph API outage
// never loses a reply. The worker claims rows, sends, and schedules retries.
import db from './db.js';

const MAX_BACKOFF_MS = 3600_000;

export function enqueue({ businessId, to, kind = 'reply', payload, meta = null, delayMs = 0 }) {
  const now = Date.now();
  const result = db
    .prepare(
      `insert into outbox(business_id, to_phone, kind, payload, meta, status, attempts, next_attempt_at, created_at)
       values(?,?,?,?,?, 'pending', 0, ?, ?)`,
    )
    .run(businessId, String(to), kind, JSON.stringify(payload), meta ? JSON.stringify(meta) : null, now + Math.max(0, delayMs), now);
  return Number(result.lastInsertRowid);
}

/** Atomically move due jobs to 'sending' and return them. */
export function claimDue(limit = 5, now = Date.now()) {
  return db
    .prepare(
      `update outbox set status='sending', attempts=attempts+1
       where id in (select id from outbox where status='pending' and next_attempt_at<=? order by next_attempt_at, id limit ?)
       returning *`,
    )
    .all(now, limit);
}

/** After a crash, jobs left in 'sending' must become claimable again. */
export function recoverStuck() {
  return db.prepare("update outbox set status='pending' where status='sending'").run().changes;
}

export function complete(id, { wamid = null } = {}) {
  db.prepare("update outbox set status='sent', sent_at=?, last_error=null where id=?").run(Date.now(), id);
  return wamid;
}

export function backoffMs(attempts) {
  return Math.min(5000 * 2 ** Math.max(0, attempts - 1), MAX_BACKOFF_MS);
}

/**
 * @param {{dead: boolean, error: string, nextAttemptAt?: number}} outcome
 */
export function fail(id, { dead = false, error = '', nextAttemptAt = 0 } = {}) {
  // Only a claimed job ('sending') may be failed. Without this guard a late
  // error after a successful send would re-queue an already delivered message.
  if (dead)
    db.prepare(
      "update outbox set status='dead', last_error=? where id=? and status in ('pending','sending')",
    ).run(String(error).slice(0, 500), id);
  else
    db.prepare(
      "update outbox set status='pending', next_attempt_at=?, last_error=? where id=? and status in ('pending','sending')",
    ).run(nextAttemptAt, String(error).slice(0, 500), id);
}

export function getJob(id) {
  return db.prepare('select * from outbox where id=?').get(id);
}

export function depth() {
  return Object.fromEntries(db.prepare('select status, count(*) as c from outbox group by status').all().map((r) => [r.status, r.c]));
}

/** Remove finished jobs older than the retention window. */
export function pruneOutbox(retentionMs = 30 * 24 * 3600 * 1000) {
  return db
    .prepare("delete from outbox where status in ('sent','dead') and coalesce(sent_at, created_at) < ?")
    .run(Date.now() - retentionMs).changes;
}
