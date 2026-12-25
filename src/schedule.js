// Availability engine: opening hours (per weekday), holidays, resources (staff/rooms)
// and service buffers. Pure reads + one transactional write helper per booking.
import db from './db-async.js';
import { dateKey, minutesOfDay, sameZonedDay, zonedParts, zonedToEpoch } from './time.js';

const MIN = 60000;

export const businessTz = (b) => b?.timezone || undefined;

/** Active bookable resources; empty array means legacy single-resource mode. */
export async function activeResources(b) {
  return db.prepare('select * from resources where business_id=? and active=1 order by id').all(b.id);
}

const hasOwnHours = async (b, resourceId) =>
  Boolean(await db.prepare('select 1 from hours where business_id=? and resource_id=? limit 1').get(b.id, resourceId));

const hourRows = (b, resourceId, weekday) =>
  db
    .prepare('select opens,closes from hours where business_id=? and resource_id=? and weekday=? order by opens')
    .all(b.id, resourceId, weekday);

/**
 * Opening windows for a weekday as minutes from midnight.
 * Precedence: resource-specific hours -> business hours -> legacy open/close columns.
 */
export async function weekHours(b, weekday, resourceId = null) {
  if (resourceId != null) {
    const own = await hourRows(b, resourceId, weekday);
    if (own.length) return own;
    if (await hasOwnHours(b, resourceId)) return []; // custom schedule, closed that day
  }

  const business = await db
    .prepare('select opens,closes from hours where business_id=? and resource_id is null and weekday=? order by opens')
    .all(b.id, weekday);
  if (business.length) return business;

  const days = new Set(
    String(b.days || '')
      .split(',')
      .map(Number)
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6),
  );
  if (days.size && !days.has(weekday)) return [];

  const clamp = (value, fallback) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  return [{ opens: clamp(b.open_hour, 9) * 60, closes: Math.min(clamp(b.close_hour, 18), 24) * 60 }];
}

/** Business-wide or resource-specific holiday on a YYYY-MM-DD date. */
export async function closedOn(b, day, resourceId = null) {
  return Boolean(
    await db
      .prepare(
        `select 1 from holidays
         where business_id=? and date=? and (resource_id is null or resource_id = ?)
         limit 1`,
      )
      .get(b.id, day, resourceId),
  );
}

/** Does [start, end) fit entirely inside one opening window for that resource? */
export async function fitsHours(b, start, end, resourceId = null) {
  const tz = businessTz(b);
  if (!sameZonedDay(tz, start, end)) return false;

  const day = dateKey(tz, start);
  if (await closedOn(b, day, resourceId)) return false;

  const startMin = minutesOfDay(tz, start);
  const endMin = minutesOfDay(tz, end);
  const windows = await weekHours(b, zonedParts(tz, start).weekday, resourceId);
  return windows.some((window) => startMin >= window.opens && endMin <= window.closes);
}

/**
 * Overlap check including service buffers.
 * A booking with a NULL resource_id (created before resources existed) blocks every resource.
 */
export async function conflicts(b, resourceId, start, end, bufferMinutes = 0, excludeId = null) {
  const endWithBuffer = end + Math.max(0, Number(bufferMinutes) || 0) * MIN;
  return Boolean(
    await db
      .prepare(
        `select 1 from bookings
         where business_id=? and status='confirmed'
           and id <> coalesce(?, -1)
           and (cast(? as bigint) is null or resource_id is null or resource_id = ?)
           and start_ts < ?
           and end_ts + coalesce(buffer_minutes,0) * 60000 > ?
         limit 1`,
      )
      .get(b.id, excludeId, resourceId, resourceId, endWithBuffer, start),
  );
}

export async function isSlotOpen(b, service, start, end, { excludeId = null, resourceId = null } = {}) {
  if (!(start > Date.now())) return false;
  if (!(await fitsHours(b, start, end, resourceId))) return false;
  return !(await conflicts(b, resourceId, start, end, service.buffer_minutes, excludeId));
}

/** Which resources may perform this service (empty resource_ids = any). */
export async function resourcePool(b, service) {
  const all = await activeResources(b);
  if (!all.length) return [null];

  const allowed = Array.isArray(service.resource_ids) ? service.resource_ids.map(Number).filter(Number.isFinite) : [];
  const pool = allowed.length ? all.filter((r) => allowed.includes(r.id)) : all;
  return pool.length ? pool.map((r) => r.id) : [null];
}

/** First resource that can take this slot, or null. */
export async function findSlot(b, service, start, end, { excludeId = null } = {}) {
  for (const resourceId of await resourcePool(b, service)) {
    if (await isSlotOpen(b, service, start, end, { excludeId, resourceId })) return { ok: true, resourceId };
  }
  return { ok: false, resourceId: null };
}

/**
 * Candidate start times for the next `days` days.
 * @returns {Array<{ts: number, resourceId: number|null}>}
 */
export async function nextSlots(b, service, { count = 3, excludeId = null, from = Date.now(), days = 7 } = {}) {
  const stepMin = Number(b.slot_minutes) > 0 ? Number(b.slot_minutes) : 30;
  const step = stepMin * MIN;
  const maxSteps = Math.ceil((days * 24 * 60) / stepMin);
  const out = [];
  let t = Math.ceil(from / step) * step;

  for (let i = 0; i < maxSteps && out.length < count; i++, t += step) {
    const slot = await findSlot(b, service, t, t + service.minutes * MIN, { excludeId });
    if (slot.ok) out.push({ ts: t, resourceId: slot.resourceId });
  }
  return out;
}

/** Human-readable opening hours for messages/admin (minutes -> "09:00-17:00"). */
export function formatWindows(windows) {
  const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  return windows.map((w) => `${hh(w.opens)}-${hh(w.closes)}`).join(', ');
}

/** Build the epoch for a local wall clock on a YYYY-MM-DD date. */
export function slotEpoch(tz, day, minutes) {
  return zonedToEpoch(tz, {
    year: Number(day.slice(0, 4)),
    month: Number(day.slice(5, 7)),
    day: Number(day.slice(8, 10)),
    hour: Math.floor(minutes / 60),
    minute: minutes % 60,
  });
}
