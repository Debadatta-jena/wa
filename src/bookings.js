// Booking creation shared by the API (and available to the bot later).
//
// Everything is validated and claimed in one place so a booking made from the
// public web chat obeys exactly the same rules as one made in WhatsApp: the
// service must exist, the slot must be inside opening hours, the resource must
// be free, and the price is snapshotted onto the row.
import db from './db-async.js';
import { svcs } from './bot.js';
import { findSlot, slotEpoch } from './schedule.js';
import { touchContact } from './contacts.js';
import { normalizePhone } from './whatsapp.js';
import { newBookingReference } from './reference.js';

const MIN = 60000;
const MAX_NAME = 120;

const isRealDate = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === m - 1 && probe.getUTCDate() === d;
};

const serialize = (row) => ({
  id: row.id,
  business_id: row.business_id,
  customer: row.customer,
  service: row.service,
  start_ts: row.start_ts,
  end_ts: row.end_ts,
  status: row.status,
  resource_id: row.resource_id,
  price_cents: row.price_cents,
  reference: row.reference,
  source: row.source,
});

/** Start times (minutes from midnight) that are still free on a given date. */
export async function openMinutes(business, service, date, limit = 12) {
  const tz = business.timezone || undefined;
  const open = Number(business.open_hour ?? 9) * 60;
  const close = Number(business.close_hour ?? 18) * 60;
  const step = Math.max(5, Number(business.slot_minutes) || 30);
  const out = [];
  for (let minutes = open; minutes + service.minutes <= close; minutes += step) {
    const start = slotEpoch(tz, date, minutes);
    if (!(start > Date.now())) continue;
    if ((await findSlot(business, service, start, start + service.minutes * MIN)).ok) out.push(minutes);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Create a confirmed booking from untrusted input.
 * @returns {{ok: true, created: boolean, booking: object} | {ok: false, status: number, error: string, slots?: number[]}}
 */
export async function createBooking(business, input = {}) {
  const serviceName = typeof input.service === 'string' ? input.service.trim() : '';
  const service = svcs(business).find(
    (item) => item.name.toLowerCase() === serviceName.toLowerCase(),
  );
  if (!service) return { ok: false, status: 400, error: 'unknown service' };

  const date = typeof input.date === 'string' ? input.date.trim() : '';
  if (!isRealDate(date)) return { ok: false, status: 400, error: 'date must be a real YYYY-MM-DD date' };

  const minutes = Number(input.minutes);
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1439) {
    return { ok: false, status: 400, error: 'minutes must be an integer between 0 and 1439' };
  }

  const name = typeof input.name === 'string' ? input.name.trim().slice(0, MAX_NAME) : '';
  if (!name) return { ok: false, status: 400, error: 'name is required' };

  const phone = normalizePhone(input.phone);
  if (phone.length < 8 || phone.length > 15) {
    return { ok: false, status: 400, error: 'phone must contain 8-15 digits including the country code' };
  }

  const start = slotEpoch(business.timezone || undefined, date, minutes);
  const end = start + service.minutes * MIN;

  // Double-tap / retry: the same customer for the same slot is the same booking.
  const existing = await db
    .prepare(
      "select * from bookings where business_id=? and customer=? and start_ts=? and status='confirmed'",
    )
    .get(business.id, phone, start);
  if (existing) return { ok: true, created: false, booking: serialize(existing) };

  const slot = await findSlot(business, service, start, end);
  if (!slot.ok) {
    return {
      ok: false,
      status: 409,
      error: 'that time is no longer available',
      slots: await openMinutes(business, service, date),
    };
  }

  const price = Number.isInteger(service.price_cents) ? service.price_cents : null;
  const reference = newBookingReference(business);
  const source = input.source === 'whatsapp' ? 'whatsapp' : 'chat';

  const insert = db.transaction(async () => {
    // Serialise per business and re-check inside the transaction: two requests
    // can pass the pre-check above before either inserts. On SQLite the
    // immediate transaction already holds the write lock; on Postgres the
    // advisory lock provides the same guarantee.
    await db.lock(business.id);
    const claimed = await findSlot(business, service, start, end);
    if (!claimed.ok) return null;
    const info = await db
      .prepare(
        `insert into bookings(business_id,customer,service,start_ts,end_ts,resource_id,buffer_minutes,price_cents,reference,source)
         values(?,?,?,?,?,?,?,?,?,?) returning id`,
      )
      .run(
        business.id,
        phone,
        service.name,
        start,
        end,
        claimed.resourceId,
        service.buffer_minutes || 0,
        price,
        reference,
        source,
      );
    await touchContact(business.id, phone, name);
    return db.prepare('select * from bookings where id=?').get(info.lastInsertRowid);
  });

  try {
    const row = await insert();
    if (!row) {
      return {
        ok: false,
        status: 409,
        error: 'that time is no longer available',
        slots: await openMinutes(business, service, date),
      };
    }
    return { ok: true, created: true, booking: serialize(row) };
  } catch (err) {
    // A concurrent request claimed the slot between the check and the insert.
    // The unique index is the real arbiter; report it exactly like a pre-check
    // collision so the caller re-offers the remaining times.
    if (String(err?.code).startsWith('SQLITE_CONSTRAINT') || err?.code === '23505') {
      return {
        ok: false,
        status: 409,
        error: 'that time is no longer available',
        slots: await openMinutes(business, service, date),
      };
    }
    throw err;
  }
}
