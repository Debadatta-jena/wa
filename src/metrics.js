// In-memory counters + DB-derived gauges, exposed in Prometheus text format.
// Counters reset on restart; gauges are always read live from SQLite.
import db from './db-async.js';

const counters = new Map();
// Histograms: name -> { buckets: number[], counts: number[], sum, count }
const HISTOGRAM_BUCKETS = [5, 10, 25, 50, 100, 200, 500, 1000, 2500, 5000, 10000];
const histograms = new Map();

const sanitize = (name) => String(name).replace(/[^a-zA-Z0-9_]/g, '_');

export const metrics = {
  inc(name, by = 1) {
    const key = sanitize(name);
    counters.set(key, (counters.get(key) || 0) + by);
  },
  /** Record a millisecond observation in a Prometheus-style histogram. */
  observe(name, valueMs, buckets = HISTOGRAM_BUCKETS) {
    const key = sanitize(name);
    let hist = histograms.get(key);
    if (!hist) {
      hist = { buckets: [...buckets], counts: new Array(buckets.length + 1).fill(0), sum: 0, count: 0 };
      histograms.set(key, hist);
    }
    const value = Number.isFinite(valueMs) && valueMs >= 0 ? valueMs : 0;
    hist.sum += value;
    hist.count += 1;
    const index = hist.buckets.findIndex((bound) => value <= bound);
    const slot = index === -1 ? hist.counts.length - 1 : index;
    // Prometheus buckets are cumulative; only the matching slot is incremented here
    // and rendered cumulatively below.
    hist.counts[slot] += 1;
  },
  histogram(name) {
    const hist = histograms.get(sanitize(name));
    if (!hist) return null;
    let cumulative = 0;
    const buckets = hist.buckets.map((bound, i) => {
      cumulative += hist.counts[i];
      return { le: bound, count: cumulative };
    });
    return {
      buckets,
      count: hist.count,
      sum: hist.sum,
      values: [...hist.counts, hist.count - cumulative],
    };
  },
  snapshot() {
    return Object.fromEntries(counters);
  },
  reset() {
    counters.clear();
    histograms.clear();
  },
};

export async function renderMetrics() {
  const lines = ['# bot metrics (Prometheus text exposition)'];

  for (const [name, value] of [...counters.entries()].sort()) {
    lines.push(`# TYPE wa_bot_${name} counter`);
    lines.push(`wa_bot_${name} ${value}`);
  }

  for (const [name, hist] of [...histograms.entries()].sort()) {
    let cumulative = 0;
    const counts = [...hist.counts];
    for (let i = 0; i < hist.buckets.length; i += 1) {
      cumulative += counts[i];
      lines.push(`wa_bot_${name}_bucket{le="${hist.buckets[i]}"} ${cumulative}`);
    }
    lines.push(`wa_bot_${name}_bucket{le="+Inf"} ${hist.count}`);
    lines.push(`wa_bot_${name}_sum ${Number(hist.sum.toFixed(3))}`);
    lines.push(`wa_bot_${name}_count ${hist.count}`);
  }

  lines.push('# outbox jobs by status');
  for (const row of await db.prepare('select status, count(*) as c from outbox group by status').all()) {
    lines.push(`wa_bot_outbox_${String(row.status).replace(/[^a-z_]/gi, '_')} ${row.c}`);
  }

  const scalar = async (name, sql, ...params) => {
    try {
      lines.push(`wa_bot_${name} ${(await db.prepare(sql).get(...params))?.value ?? 0}`);
    } catch {
      lines.push(`wa_bot_${name} 0`);
    }
  };

  await scalar('bookings_confirmed_upcoming', "select count(*) as value from bookings where status='confirmed' and start_ts>?", Date.now());
  await scalar('contacts_total', 'select count(*) as value from contacts');
  await scalar('contacts_opted_out', 'select count(*) as value from contacts where opted_out=1');
  await scalar(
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
