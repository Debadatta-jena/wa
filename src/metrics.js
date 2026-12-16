// In-memory counters + DB-derived gauges, exposed in Prometheus text format.
// Counters reset on restart; gauges are always read live from SQLite.
import db from './db.js';

const counters = new Map();

export const metrics = {
  inc(name, by = 1) {
    const key = String(name).replace(/[^a-zA-Z0-9_]/g, '_');
    counters.set(key, (counters.get(key) || 0) + by);
  },
  snapshot() {
    return Object.fromEntries(counters);
  },
  reset() {
    counters.clear();
  },
};

export function renderMetrics() {
  const lines = ['# bot metrics (untyped text format)'];

  for (const [name, value] of [...counters.entries()].sort()) {
    lines.push(`wa_bot_${name} ${value}`);
  }

  lines.push('# outbox jobs by status');
  for (const row of db.prepare('select status, count(*) as c from outbox group by status').all()) {
    lines.push(`wa_bot_outbox_${String(row.status).replace(/[^a-z_]/gi, '_')} ${row.c}`);
  }

  const scalar = (name, sql, ...params) => {
    try {
      lines.push(`wa_bot_${name} ${db.prepare(sql).get(...params)?.value ?? 0}`);
    } catch {
      lines.push(`wa_bot_${name} 0`);
    }
  };

  scalar('bookings_confirmed_upcoming', "select count(*) as value from bookings where status='confirmed' and start_ts>?", Date.now());
  scalar('contacts_total', 'select count(*) as value from contacts');
  scalar('contacts_opted_out', 'select count(*) as value from contacts where opted_out=1');
  scalar(
    'outbox_oldest_pending_seconds',
    "select cast((? - min(next_attempt_at)) / 1000 as integer) as value from outbox where status='pending'",
    Date.now(),
  );
  lines.push(`wa_bot_uptime_seconds ${Math.round(process.uptime())}`);
  scalar('resources_active', 'select count(*) as value from resources where active=1');
  scalar('hours_windows', 'select count(*) as value from hours');
  scalar('waitlist_waiting', "select count(*) as value from waitlist where status='waiting'");
  scalar('broadcasts_total', 'select count(*) as value from broadcasts');
  scalar('broadcasts_running', "select count(*) as value from broadcasts where status='queued'");
  scalar(
    'broadcast_recipients_pending',
    "select count(*) as value from broadcast_recipients where status='queued'",
  );

  return lines.join('\n') + '\n';
}
