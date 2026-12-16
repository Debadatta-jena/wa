// Read-only calendar feed (iCalendar / RFC 5545) for staff calendars.
// Anyone with the signed business token can subscribe; the admin key is never
// part of the URL. Rotating the signing secret invalidates every feed link.
import crypto from 'node:crypto';

const PRODID = '-//wa-bot//Booking Calendar//EN';
const MAX_EVENTS = 2000;

export function calendarToken(secret, businessId) {
  return crypto
    .createHmac('sha256', String(secret ?? ''))
    .update(`calendar:${businessId}`)
    .digest('base64url');
}

/** Timing-safe comparison; false for empty/missing values. */
export function verifyCalendarToken(secret, businessId, token) {
  const expected = calendarToken(secret, businessId);
  const given = String(token ?? '');
  if (!expected || !given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Escape a TEXT value per RFC 5545 (backslash, semicolon, comma, newline). */
export function escapeText(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    // strip other control characters that would corrupt the feed
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

/** Fold a content line at 75 octets without splitting a UTF-8 sequence. */
export function foldLine(line) {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;

  const parts = [];
  let start = 0;
  let limit = 75;
  while (start < bytes.length) {
    let end = Math.min(start + limit, bytes.length);
    // back up to the start of a multi-byte character
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end -= 1;
    const prefix = start === 0 ? '' : ' ';
    parts.push(prefix + bytes.subarray(start, end).toString('utf8'));
    start = end;
    limit = 74; // the leading space counts toward the 75-octet limit
  }
  return parts.join('\r\n');
}

/** UTC timestamp in the compact iCalendar form, e.g. 20261214T043000Z. */
export function icsUtc(epoch) {
  return new Date(epoch).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/**
 * Build a VCALENDAR with one VEVENT per booking.
 * @param {{ business?: object, bookings?: object[], now?: number, host?: string }} input
 */
export function buildCalendar({ business, bookings = [], now = Date.now(), host = 'wa-bot' }) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    `PRODID:${PRODID}`,
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(business?.name || 'Bookings')}`,
    `X-WR-TIMEZONE:UTC`,
  ];

  for (const booking of bookings.slice(0, MAX_EVENTS)) {
    const start = Number(booking?.start_ts);
    const end = Number(booking?.end_ts);
    if (
      !booking ||
      booking.id == null ||
      booking.start_ts == null ||
      booking.end_ts == null ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      end <= start
    ) {
      continue;
    }
    lines.push(
      'BEGIN:VEVENT',
      `UID:booking-${booking.id}@${host}`,
      `DTSTAMP:${icsUtc(now)}`,
      `DTSTART:${icsUtc(booking.start_ts)}`,
      `DTEND:${icsUtc(booking.end_ts)}`,
      `SUMMARY:${escapeText(`${booking.service} — ${booking.customer}`)}`,
      `DESCRIPTION:${escapeText(
        booking.status === 'cancelled'
          ? 'Cancelled appointment'
          : `Confirmed appointment · booking #${booking.id}`,
      )}`,
      `LOCATION:${escapeText(business?.name || '')}`,
      `STATUS:${booking.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`,
      'TRANSP:OPAQUE',
      'END:VEVENT',
    );
  }

  lines.push('END:VCALENDAR');
  return `${lines.map(foldLine).join('\r\n')}\r\n`;
}

/** Export window: upcoming appointments, at most one year ahead. */
export const CALENDAR_LOOKAHEAD_MS = 365 * 24 * 3600 * 1000;
