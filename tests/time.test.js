import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dateKey, formatInZone, isValidTimeZone, minutesOfDay, zonedParts, zonedToEpoch } from '../src/time.js';

const IST = 'Asia/Kolkata';

test('zonedParts reads wall clock in the requested zone', () => {
  // 2026-01-15T10:00:00Z = 15:30 in Kolkata (UTC+5:30)
  const ts = Date.UTC(2026, 0, 15, 10, 0, 0);
  const p = zonedParts(IST, ts);
  assert.equal(p.year, 2026);
  assert.equal(p.month, 1);
  assert.equal(p.day, 15);
  assert.equal(p.hour, 15);
  assert.equal(p.minute, 30);
  assert.equal(p.weekday, 4); // Thursday
});

test('dateKey and minutesOfDay follow the zone, not the server', () => {
  const ts = Date.UTC(2026, 0, 15, 20, 0, 0); // 01:30 next day in IST
  assert.equal(dateKey(IST, ts), '2026-01-16');
  assert.equal(minutesOfDay(IST, ts), 90);
});

test('zonedToEpoch inverts zonedParts', () => {
  const epoch = zonedToEpoch(IST, { year: 2026, month: 3, day: 10, hour: 9, minute: 15 });
  const p = zonedParts(IST, epoch);
  assert.deepEqual([p.year, p.month, p.day, p.hour, p.minute], [2026, 3, 10, 9, 15]);
});

test('zonedToEpoch survives a DST transition', () => {
  const NY = 'America/New_York';
  // 2026-03-08 01:59 local is EST; 03:00 is EDT.
  const before = zonedToEpoch(NY, { year: 2026, month: 3, day: 8, hour: 1, minute: 59 });
  const after = zonedToEpoch(NY, { year: 2026, month: 3, day: 8, hour: 3, minute: 0 });
  assert.equal(after - before, 60_000);
  assert.equal(zonedParts(NY, before).hour, 1);
  assert.equal(zonedParts(NY, after).hour, 3);
});

test('formatInZone renders business-local time', () => {
  const ts = Date.UTC(2026, 0, 15, 10, 0, 0);
  const text = formatInZone(IST, ts, { hour: '2-digit', minute: '2-digit', hour12: false });
  assert.equal(text, '15:30');
});

test('isValidTimeZone accepts IANA names and rejects junk', () => {
  assert.equal(isValidTimeZone(IST), true);
  assert.equal(isValidTimeZone('UTC'), true);
  assert.equal(isValidTimeZone(undefined), true);
  assert.equal(isValidTimeZone('Not/AZone'), false);
});
