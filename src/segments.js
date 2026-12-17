// Data-driven outreach segments for broadcast campaigns.
//
// Every segment is resolved on the server from the business's own data and
// only returns contacts that may legally receive a marketing template:
// opted in and known to have messaged the business before. Counts are cheap;
// the phone list is only materialised when a campaign is created.
import db from './db-async.js';

const DAY = 86_400_000;

export const SEGMENTS = {
  lapsed_60: {
    label: 'Lapsed customers (60+ days)',
    description: 'Had a booking, nothing booked in the last 60 days and no upcoming appointment.',
  },
  new_30: {
    label: 'New contacts (30 days)',
    description: 'First seen in the last 30 days - good for a welcome offer.',
  },
  upcoming: {
    label: 'Upcoming appointment',
    description: 'Has a confirmed future booking - use for preparation notes, not discounts.',
  },
  top_spenders: {
    label: 'Top spenders (12 months)',
    description: 'The 50 customers with the highest confirmed revenue in the last year.',
  },
  waitlist: {
    label: 'Waitlist waiting',
    description: 'Asked for a slot that was not available yet.',
  },
};

export const SEGMENT_KEYS = Object.keys(SEGMENTS);

export function isSegment(key) {
  return Object.prototype.hasOwnProperty.call(SEGMENTS, key);
}

/** SQL returning one `phone` column per segment (all parameters business-scoped). */
function segmentQuery(key, now = Date.now()) {
  const reachable = 'c.business_id=? and c.opted_out=0 and c.last_inbound_at is not null';
  switch (key) {
    case 'lapsed_60':
      return {
        sql: `select c.phone from contacts c
              where ${reachable}
                and exists (select 1 from bookings b where b.business_id=c.business_id and b.customer=c.phone and b.status='confirmed' and b.start_ts < ?)
                and not exists (select 1 from bookings b where b.business_id=c.business_id and b.customer=c.phone and b.status='confirmed' and b.start_ts >= ?)
              order by c.last_inbound_at desc`,
        args: [now - 60 * DAY, now],
      };
    case 'new_30':
      return {
        sql: `select c.phone from contacts c where ${reachable} and c.created_at >= ? order by c.created_at desc`,
        args: [now - 30 * DAY],
      };
    case 'upcoming':
      return {
        sql: `select distinct c.phone from contacts c
              join bookings b on b.business_id=c.business_id and b.customer=c.phone
              where ${reachable} and b.status='confirmed' and b.start_ts >= ?
              order by c.phone`,
        args: [now],
      };
    case 'top_spenders':
      return {
        sql: `select c.phone, sum(coalesce(b.price_cents,0)) as spend
              from contacts c
              join bookings b on b.business_id=c.business_id and b.customer=c.phone
              where ${reachable} and b.status='confirmed' and b.start_ts >= ?
              group by c.phone
              having sum(coalesce(b.price_cents,0)) > 0
              order by sum(coalesce(b.price_cents,0)) desc, c.phone
              limit 50`,
        args: [now - 365 * DAY],
      };
    case 'waitlist':
      return {
        sql: `select distinct c.phone from contacts c
              join waitlist w on w.business_id=c.business_id and w.customer=c.phone
              where ${reachable} and w.status='waiting'
              order by c.phone`,
        args: [],
      };
    default:
      return null;
  }
}

/** Phone numbers for a segment, capped so one campaign cannot fan out forever. */
export async function segmentPhones(businessId, key, { limit = 5000, now = Date.now() } = {}) {
  const query = segmentQuery(key, now);
  if (!query) return null;
  const rows = await db
    .prepare(`select phone from (${query.sql}) as seg limit ?`)
    .all(businessId, ...query.args, limit);
  return rows.map((row) => row.phone);
}

/** Counts for the dashboard, one row per segment. */
export async function segmentCounts(businessId, { now = Date.now() } = {}) {
  const counts = [];
  for (const key of SEGMENT_KEYS) {
    const query = segmentQuery(key, now);
    const row = query
      ? await db.prepare(`select count(*) as c from (${query.sql}) as seg`).get(businessId, ...query.args)
      : { c: 0 };
    counts.push({ key, ...SEGMENTS[key], count: Number(row?.c) || 0 });
  }
  return counts;
}
