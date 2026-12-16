// iCalendar feed: escaping, folding, token scoping and event content.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildCalendar,
  calendarToken,
  escapeText,
  foldLine,
  icsUtc,
  verifyCalendarToken,
} from '../src/ics.js';
import { csvCell, isoOrEmpty, toCsv } from '../src/csv.js';

test('escapeText escapes RFC 5545 control characters', () => {
  assert.equal(escapeText('a,b;c\\d\nnext'), 'a\\,b\\;c\\\\d\\nnext');
  assert.equal(escapeText('crlf\r\nline'), 'crlf\\nline');
  assert.equal(escapeText('bell\u0007'), 'bell');
  assert.equal(escapeText(null), '');
});

test('foldLine keeps every line within 75 octets and unfolds losslessly', () => {
  const line = `SUMMARY:${'é'.repeat(80)}`;
  const folded = foldLine(line);
  const lines = folded.split('\r\n');
  assert.ok(lines.length > 1);
  for (const part of lines) {
    assert.ok(Buffer.byteLength(part, 'utf8') <= 75, `line too long: ${part}`);
  }
  // unfolding = drop CRLF and the single continuation space
  assert.equal(lines.map((part, index) => (index === 0 ? part : part.slice(1))).join(''), line);
  // a short line is untouched
  assert.equal(foldLine('SUMMARY:hi'), 'SUMMARY:hi');
});

test('icsUtc formats epoch milliseconds as a compact UTC stamp', () => {
  assert.equal(icsUtc(Date.UTC(2026, 11, 14, 4, 30, 0)), '20261214T043000Z');
});

test('calendar tokens are business-scoped and timing-safe to verify', () => {
  const secret = 'test-secret-0123456789';
  const token = calendarToken(secret, 7);
  assert.equal(verifyCalendarToken(secret, 7, token), true);
  assert.equal(verifyCalendarToken(secret, 8, token), false);
  assert.equal(verifyCalendarToken('other-secret-0123456789', 7, token), false);
  assert.equal(verifyCalendarToken(secret, 7, ''), false);
  assert.equal(calendarToken(secret, 7).includes('='), false);
});

test('buildCalendar emits one VEVENT per booking and skips malformed rows', () => {
  const ics = buildCalendar({
    business: { name: 'Glow, Studio' },
    now: Date.UTC(2026, 11, 14, 0, 0, 0),
    bookings: [
      { id: 1, customer: 'Asha', service: 'Haircut', start_ts: Date.UTC(2026, 11, 15, 4, 30), end_ts: Date.UTC(2026, 11, 15, 5, 0), status: 'confirmed' },
      { id: 2, customer: 'Bad', service: null, start_ts: null, end_ts: null, status: 'confirmed' },
    ],
  });
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.match(ics, /\r\nEND:VCALENDAR\r\n$/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.match(ics, /UID:booking-1@wa-bot/);
  assert.match(ics, /DTSTART:20261215T043000Z/);
  assert.match(ics, /DTEND:20261215T050000Z/);
  assert.match(ics, /SUMMARY:Haircut — Asha/);
  assert.match(ics, /X-WR-CALNAME:Glow\\, Studio/);
  assert.match(ics, /STATUS:CONFIRMED/);
});

test('CSV cells quote commas, quotes and newlines', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell(null), '');
});

test('toCsv writes a header and CRLF-terminated rows', () => {
  const csv = toCsv(['a', 'b'], [[1, 'x,y'], [2, '']]);
  assert.equal(csv, 'a,b\r\n1,"x,y"\r\n2,\r\n');
});

test('isoOrEmpty converts epochs and blanks missing values', () => {
  assert.equal(isoOrEmpty(Date.UTC(2026, 0, 2, 3, 4, 5)), '2026-01-02T03:04:05.000Z');
  assert.equal(isoOrEmpty(null), '');
  assert.equal(isoOrEmpty('nope'), '');
});
