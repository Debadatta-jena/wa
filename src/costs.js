// Meta messaging cost tracking. Rates are configuration, not hard-coded
// benchmarks: Meta's rate card depends on country, category and date, so the
// operator supplies per-message USD rates via environment variables. Unset
// rates are 0 and the dashboard says so explicitly.
import db from './db-async.js';

export const COST_CATEGORIES = ['marketing', 'utility', 'authentication', 'service'];
const ENV_NAMES = {
  marketing: 'META_RATE_MARKETING_USD',
  utility: 'META_RATE_UTILITY_USD',
  authentication: 'META_RATE_AUTHENTICATION_USD',
  service: 'META_RATE_SERVICE_USD',
};

export function configuredRates(env = process.env) {
  const rates = {};
  for (const category of COST_CATEGORIES) {
    const raw = env[ENV_NAMES[category]];
    const value = raw === undefined || raw === '' ? 0 : Number(raw);
    rates[category] = Number.isFinite(value) && value >= 0 ? value : 0;
  }
  return rates;
}

export function rateMicros(category, env = process.env) {
  const rate = configuredRates(env)[category] ?? 0;
  return Math.round(rate * 1_000_000);
}

/** Map a successful outbox job to a Meta pricing category. */
export async function categoryForJob(job, business) {
  if (job.kind === 'reminder') return 'utility';
  if (job.kind === 'template') {
    const meta = (() => {
      try {
        return typeof job.meta === 'string' ? JSON.parse(job.meta) : (job.meta ?? {});
      } catch {
        return {};
      }
    })();
    if (meta.broadcastId) {
      const row = await db
        .prepare(
          `select t.category from broadcasts b
           left join message_templates t
             on t.business_id=b.business_id and t.name=b.template_name and t.language=b.template_lang
           where b.id=? and b.business_id=?`,
        )
        .get(meta.broadcastId, business.id);
      const category = String(row?.category ?? '').toLowerCase();
      if (COST_CATEGORIES.includes(category)) return category;
    }
    return 'marketing';
  }
  return 'service';
}

/**
 * Record the cost of one successfully sent message. Idempotent per outbox job
 * via the unique index on outbox_id, so a retried completion cannot double count.
 */
export async function recordMessageCost({ businessId, outboxId = null, category, phone = null, env = process.env }) {
  const rate = rateMicros(category, env);
  const result = await db
    .prepare(
      `insert into message_costs(business_id,outbox_id,category,phone,rate_micros,cost_micros,created_at)
       values(?,?,?,?,?,?,?) on conflict do nothing`,
    )
    .run(businessId, outboxId, category, phone, rate, rate, Date.now());
  return { recorded: result.changes > 0, category, rate_micros: rate };
}

/** Usage + cost summary for a time window (defaults to the last 30 days). */
export async function usageSummary(businessId, { from, to, env = process.env } = {}) {
  const now = Date.now();
  const start = Number.isFinite(Number(from)) && from !== undefined && from !== null && from !== ''
    ? Number(from)
    : now - 30 * 24 * 3600 * 1000;
  const end = Number.isFinite(Number(to)) && to !== undefined && to !== null && to !== ''
    ? Number(to)
    : now + 60_000;
  const rows = await db
    .prepare(
      `select category, count(*) as messages, coalesce(sum(cost_micros),0) as cost_micros
       from message_costs
       where business_id=? and created_at>=? and created_at<=?
       group by category`,
    )
    .all(businessId, start, end);
  const byCategory = new Map(rows.map((row) => [row.category, row]));
  const rates = configuredRates(env);
  const categories = COST_CATEGORIES.map((category) => {
    const row = byCategory.get(category);
    return {
      category,
      messages: Number(row?.messages) || 0,
      cost_micros: Number(row?.cost_micros) || 0,
      rate_usd: rates[category],
    };
  });
  const totalMessages = categories.reduce((sum, item) => sum + item.messages, 0);
  const totalMicros = categories.reduce((sum, item) => sum + item.cost_micros, 0);
  return {
    from: start,
    to: end,
    currency: 'USD',
    rates,
    rates_configured: COST_CATEGORIES.some((category) => rates[category] > 0),
    categories,
    total_messages: totalMessages,
    total_cost_micros: totalMicros,
    total_cost_usd: totalMicros / 1_000_000,
    note:
      'Estimated from configured per-message USD rates. Verify current Meta pricing for your country and category before invoicing; free-form replies inside the 24h window are usually not charged.',
  };
}
