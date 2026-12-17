// Business analytics for the dashboard overview. Aggregation is server-side so
// the numbers stay correct past the first page of any list endpoint. Revenue is
// booked revenue: confirmed appointments whose start time falls inside the
// range, priced from the booking snapshot (falling back to the current service
// price for rows created before price snapshots existed).
import db from './db-async.js';
import { dateKey, zonedParts, zonedToEpoch } from './time.js';

const DAY_MS = 86_400_000;
const MAX_DAYS = 365;
export const DEFAULT_DAYS = 30;

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (n) => String(n).padStart(2, '0');

function shiftDate(parts, deltaDays) {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + deltaDays));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

function keyOf(parts) {
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

function servicePriceMap(business) {
  const prices = new Map();
  let services = [];
  try {
    services = JSON.parse(business?.services ?? '[]');
  } catch {
    services = [];
  }
  if (!Array.isArray(services)) return prices;
  for (const service of services) {
    if (!service || typeof service.name !== 'string') continue;
    const cents = Number(service.price_cents);
    if (Number.isInteger(cents) && cents >= 0) prices.set(service.name, cents);
  }
  return prices;
}

/** Clamp an untrusted `days` value to a sane range. */
export function normalizeDays(value) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_DAYS;
  return Math.min(parsed, MAX_DAYS);
}

/**
 * Short TTL cache for the dashboard analytics endpoint. Measured at ~19 rps
 * per API process for a small demo tenant (aggregates over bookings and
 * messages), while owners only need a near-real-time view. The window is
 * configurable (ANALYTICS_CACHE_MS, 0 disables) and is a deliberate
 * eventual-consistency trade-off: a new booking can take up to that long to
 * appear in the summary, never in Bookings itself.
 */
export function createAnalyticsCache({
  ttlMs = Number(process.env.ANALYTICS_CACHE_MS ?? 60_000),
  max = 5000,
} = {}) {
  const entries = new Map();
  return {
    async get(business, { days = DEFAULT_DAYS, now = Date.now() } = {}) {
      if (!(ttlMs > 0)) return buildAnalytics(business, { days, now });
      const key = `${business.id}:${normalizeDays(days)}`;
      const hit = entries.get(key);
      if (hit && now - hit.at < ttlMs) return hit.value;

      const value = await buildAnalytics(business, { days, now });
      entries.set(key, { at: now, value });
      if (entries.size > max) {
        for (const [entryKey, entry] of entries) {
          if (now - entry.at >= ttlMs) entries.delete(entryKey);
        }
        while (entries.size > max) entries.delete(entries.keys().next().value);
      }
      return value;
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}

export async function buildAnalytics(business, { days = DEFAULT_DAYS, now = Date.now() } = {}) {
  const span = normalizeDays(days);
  const tz = business.timezone || undefined;
  const todayParts = zonedParts(tz, now);
  const todayKey = keyOf(todayParts);

  const calendar = [];
  for (let i = span - 1; i >= 0; i -= 1) {
    const parts = shiftDate(todayParts, -i);
    const utc = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
    calendar.push({
      key: keyOf(parts),
      weekday: WEEKDAY[utc.getUTCDay()],
      label: `${MONTH[parts.month - 1]} ${parts.day}`,
      parts,
    });
  }

  const from = zonedToEpoch(tz, calendar[0].parts);
  const until = zonedToEpoch(tz, shiftDate(todayParts, 1)); // start of tomorrow
  const prices = servicePriceMap(business);

  const bookings = await db
    .prepare(
      'select id, customer, service, start_ts, status, price_cents from bookings where business_id=? and start_ts>=? and start_ts<?',
    )
    .all(business.id, from, until);

  const messages = await db
    .prepare('select customer, role, ts from messages where business_id=? and ts>=? and ts<?')
    .all(business.id, from, until);

  const contactsAdded = await db
    .prepare('select created_at from contacts where business_id=? and created_at>=? and created_at<?')
    .all(business.id, from, until);

  const contacts = await db
    .prepare(
      'select count(*) as total, coalesce(sum(case when opted_out=1 then 1 else 0 end),0) as opted_out from contacts where business_id=?',
    )
    .get(business.id);

  const upcoming = await db
    .prepare("select count(*) as c from bookings where business_id=? and status='confirmed' and start_ts>=?")
    .get(business.id, now).c;

  const campaigns = await db
    .prepare(
      `select b.id, b.name, b.template_name, b.status, b.total, b.created_at, b.finished_at,
              (select count(*) from broadcast_recipients r where r.broadcast_id=b.id and r.status='sent') as sent,
              (select count(*) from broadcast_recipients r where r.broadcast_id=b.id and r.status='failed') as failed,
              (select count(*) from broadcast_recipients r where r.broadcast_id=b.id and r.status='skipped') as skipped,
              (select count(*) from broadcast_recipients r where r.broadcast_id=b.id and r.status='queued') as queued
       from broadcasts b
       where b.business_id=? and b.created_at>=?
       order by b.id desc limit 5`,
    )
    .all(business.id, from);

  const campaignTotals = await db
    .prepare(
      `select count(distinct b.id) as campaigns,
              coalesce(sum(case when r.status='sent' then 1 else 0 end),0) as sent,
              coalesce(sum(case when r.status='failed' then 1 else 0 end),0) as failed,
              coalesce(sum(case when r.status='skipped' then 1 else 0 end),0) as skipped
       from broadcasts b
       left join broadcast_recipients r on r.broadcast_id=b.id
       where b.business_id=? and b.created_at>=?`,
    )
    .get(business.id, from);

  const outbox = { pending: 0, sending: 0, sent: 0, dead: 0 };
  for (const row of await db
    .prepare('select status, count(*) as c from outbox where business_id=? group by status')
    .all(business.id)) {
    if (row.status in outbox) outbox[row.status] = Number(row.c) || 0;
  }

  const series = new Map(
    calendar.map((day) => [
      day.key,
      {
        date: day.key,
        label: day.weekday,
        date_label: day.label,
        bookings: 0,
        cancelled: 0,
        revenue_cents: 0,
        messages_in: 0,
        messages_out: 0,
        new_contacts: 0,
      },
    ]),
  );

  const byService = new Map();
  const bumpService = (name, field, amount = 1) => {
    const label = name || 'Unspecified';
    const entry = byService.get(label) ?? { service: label, bookings: 0, cancelled: 0, revenue_cents: 0 };
    entry[field] += amount;
    byService.set(label, entry);
  };

  let revenueCents = 0;
  let confirmed = 0;
  let cancelled = 0;
  let bookingsToday = 0;
  let revenueTodayCents = 0;

  for (const booking of bookings) {
    const date = dateKey(tz, booking.start_ts);
    const bucket = series.get(date);
    const cents = Number.isInteger(booking.price_cents)
      ? booking.price_cents
      : (prices.get(booking.service) ?? 0);

    if (booking.status === 'confirmed') {
      confirmed += 1;
      revenueCents += cents;
      if (bucket) {
        bucket.bookings += 1;
        bucket.revenue_cents += cents;
      }
      if (date === todayKey) {
        bookingsToday += 1;
        revenueTodayCents += cents;
      }
      bumpService(booking.service, 'bookings');
      bumpService(booking.service, 'revenue_cents', cents);
    } else {
      cancelled += 1;
      if (bucket) bucket.cancelled += 1;
      bumpService(booking.service, 'cancelled');
    }
  }

  let messagesIn = 0;
  let messagesOut = 0;
  let messagesToday = 0;
  for (const message of messages) {
    const date = dateKey(tz, message.ts);
    const inbound = message.role === 'user';
    if (inbound) messagesIn += 1;
    else messagesOut += 1;
    const bucket = series.get(date);
    if (bucket) {
      if (inbound) bucket.messages_in += 1;
      else bucket.messages_out += 1;
    }
    if (date === todayKey) messagesToday += 1;
  }

  let newContacts = 0;
  let newContactsToday = 0;
  for (const contact of contactsAdded) {
    const date = dateKey(tz, contact.created_at);
    if (date === todayKey) newContactsToday += 1;
    newContacts += 1;
    const bucket = series.get(date);
    if (bucket) bucket.new_contacts += 1;
  }

  const activeCustomers = (
    await db
      .prepare('select count(distinct customer) as c from messages where business_id=? and ts>=? and ts<?')
      .get(business.id, from, until)
  ).c;

  const services = [...byService.values()]
    .sort((a, b) => b.revenue_cents - a.revenue_cents || b.bookings - a.bookings)
    .map((entry) => ({
      ...entry,
      share:
        revenueCents > 0 ? Math.round((entry.revenue_cents / revenueCents) * 1000) / 10 : 0,
    }));

  return {
    days: span,
    timezone: business.timezone || null,
    currency: business.currency || 'USD',
    range: {
      from,
      to: until,
      from_date: calendar[0].key,
      to_date: todayKey,
    },
    kpis: {
      bookings: confirmed,
      bookings_cancelled: cancelled,
      revenue_cents: revenueCents,
      avg_ticket_cents: confirmed > 0 ? Math.round(revenueCents / confirmed) : 0,
      bookings_today: bookingsToday,
      revenue_today_cents: revenueTodayCents,
      upcoming: Number(upcoming) || 0,
      messages_in: messagesIn,
      messages_out: messagesOut,
      messages_today: messagesToday,
      active_customers: Number(activeCustomers) || 0,
      new_contacts: newContacts,
      new_contacts_today: newContactsToday,
      total_contacts: Number(contacts?.total) || 0,
      opted_out: Number(contacts?.opted_out) || 0,
      campaigns: Number(campaignTotals?.campaigns) || 0,
      campaign_sent: Number(campaignTotals?.sent) || 0,
      campaign_failed: Number(campaignTotals?.failed) || 0,
      campaign_skipped: Number(campaignTotals?.skipped) || 0,
      outbox_dead: outbox.dead,
    },
    series: [...series.values()],
    services,
    campaigns,
    outbox,
  };
}
