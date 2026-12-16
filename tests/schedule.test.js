process.env.DB_PATH = ':memory:';

const { test, beforeEach } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { default: db } = await import('../src/db.js');
const { zonedToEpoch, zonedParts } = await import('../src/time.js');
const {
  activeResources,
  closedOn,
  conflicts,
  findSlot,
  fitsHours,
  formatWindows,
  nextSlots,
  slotEpoch,
  weekHours,
} = await import('../src/schedule.js');

const TZ = 'Asia/Kolkata';
const MIN = 60_000;

let seq = 0;

function makeBusiness(overrides = {}) {
  seq += 1;
  const b = {
    name: `Salon ${seq}`,
    phone_number_id: `sched_${seq}`,
    services: '[]',
    open_hour: 9,
    close_hour: 17,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    timezone: TZ,
    ...overrides,
  };
  const result = db
    .prepare(
      'insert into businesses(name,phone_number_id,services,open_hour,close_hour,slot_minutes,days,timezone) values(?,?,?,?,?,?,?,?)',
    )
    .run(b.name, b.phone_number_id, b.services, b.open_hour, b.close_hour, b.slot_minutes, b.days, b.timezone);
  return db.prepare('select * from businesses where id=?').get(result.lastInsertRowid);
}

function at(business, day, hour, minute = 0) {
  const [y, m, d] = day.split('-').map(Number);
  return zonedToEpoch(business.timezone, { year: y, month: m, day: d, hour, minute });
}

function addResource(business, name, active = 1) {
  const r = db
    .prepare('insert into resources(business_id,name,active,created_at) values(?,?,?,?)')
    .run(business.id, name, active, Date.now());
  return Number(r.lastInsertRowid);
}

function addHours(business, weekday, opens, closes, resourceId = null) {
  db.prepare('insert into hours(business_id,resource_id,weekday,opens,closes) values(?,?,?,?,?)').run(
    business.id,
    resourceId,
    weekday,
    opens,
    closes,
  );
}

const service = { name: 'Haircut', minutes: 30, buffer_minutes: 0, resource_ids: [] };

beforeEach(() => {
  db.exec('delete from bookings; delete from hours; delete from resources; delete from holidays; delete from businesses;');
});

test('weekHours falls back to legacy open/close columns', () => {
  const b = makeBusiness();
  // 2027-01-04 is a Monday (weekday 1)
  assert.deepEqual(weekHours(b, 1), [{ opens: 540, closes: 1020 }]);
  // Sunday is not in days=1..6
  assert.deepEqual(weekHours(b, 0), []);
});

test('per-weekday hours override the legacy columns for that weekday only', () => {
  const b = makeBusiness();
  addHours(b, 2, 600, 900); // Tuesday 10:00-15:00
  assert.deepEqual(weekHours(b, 2), [{ opens: 600, closes: 900 }]);
  assert.deepEqual(weekHours(b, 1), [{ opens: 540, closes: 1020 }]);
});

test('a resource with its own hours is closed on days it has none', () => {
  const b = makeBusiness();
  const r = addResource(b, 'Priya');
  addHours(b, 1, 660, 780, r); // Monday only, 11:00-13:00
  assert.deepEqual(weekHours(b, 1, r), [{ opens: 660, closes: 780 }]);
  assert.deepEqual(weekHours(b, 2, r), []);
  // The business itself is still open on Tuesday.
  assert.deepEqual(weekHours(b, 2), [{ opens: 540, closes: 1020 }]);
});

test('fitsHours rejects closed days, holidays and out-of-hours slots', () => {
  const b = makeBusiness();
  const start = at(b, '2027-01-04', 10);
  const end = start + 30 * MIN;
  assert.equal(fitsHours(b, start, end), true);
  assert.equal(fitsHours(b, at(b, '2027-01-04', 8), at(b, '2027-01-04', 8) + 30 * MIN), false);
  assert.equal(fitsHours(b, at(b, '2027-01-04', 16, 45), at(b, '2027-01-04', 16, 45) + 30 * MIN), false);
  assert.equal(fitsHours(b, at(b, '2027-01-03', 10), at(b, '2027-01-03', 10) + 30 * MIN), false);

  db.prepare('insert into holidays(business_id,resource_id,date,reason) values(?,?,?,?)').run(
    b.id,
    null,
    '2027-01-04',
    'Holiday',
  );
  assert.equal(fitsHours(b, start, end), false);
  assert.equal(closedOn(b, '2027-01-04'), true);
});

test('a slot spanning midnight or two windows is rejected', () => {
  const b = makeBusiness();
  addHours(b, 3, 540, 720);
  addHours(b, 3, 780, 1020); // gap 12:00-13:00
  const startsInsideGap = at(b, '2027-01-06', 11, 45);
  assert.equal(fitsHours(b, startsInsideGap, startsInsideGap + 30 * MIN), false);
  assert.equal(fitsHours(b, at(b, '2027-01-06', 13, 0), at(b, '2027-01-06', 13, 30)), true);
});

test('conflicts detects overlap and ignores cancelled bookings', () => {
  const b = makeBusiness();
  const start = at(b, '2027-01-04', 10);
  const end = start + 30 * MIN;
  const insert = db.prepare(
    "insert into bookings(business_id,customer,service,start_ts,end_ts,resource_id,status) values(?,?,?,?,?,?,?)",
  );
  insert.run(b.id, '911', 'Haircut', start, end, null, 'confirmed');
  assert.equal(conflicts(b, null, start, end), true);
  assert.equal(conflicts(b, null, end, end + 30 * MIN), false, 'back-to-back is allowed');

  db.prepare("update bookings set status='cancelled' where business_id=?").run(b.id);
  assert.equal(conflicts(b, null, start, end), false);
});

test('buffers extend the blocked time after a booking', () => {
  const b = makeBusiness();
  const start = at(b, '2027-01-04', 10);
  db.prepare(
    "insert into bookings(business_id,customer,service,start_ts,end_ts,buffer_minutes,status) values(?,?,?,?,?,?,?)",
  ).run(b.id, '911', 'Facial', start, start + 30 * MIN, 15, 'confirmed');

  assert.equal(conflicts(b, null, start + 30 * MIN, start + 60 * MIN), true);
  assert.equal(conflicts(b, null, start + 45 * MIN, start + 75 * MIN), false);
});

test('resources are independent but legacy NULL bookings block everyone', () => {
  const b = makeBusiness();
  const a = addResource(b, 'A');
  const c = addResource(b, 'C');
  const start = at(b, '2027-01-04', 10);

  db.prepare(
    "insert into bookings(business_id,customer,service,start_ts,end_ts,resource_id,status) values(?,?,?,?,?,?,'confirmed')",
  ).run(b.id, '911', 'Haircut', start, start + 30 * MIN, a);

  assert.equal(conflicts(b, a, start, start + 30 * MIN), true);
  assert.equal(conflicts(b, c, start, start + 30 * MIN), false);

  db.prepare(
    "insert into bookings(business_id,customer,service,start_ts,end_ts,resource_id,status) values(?,?,?,?,?,?,'confirmed')",
  ).run(b.id, '912', 'Haircut', start, start + 30 * MIN, null);
  assert.equal(conflicts(b, c, start, start + 30 * MIN), true);
});

test('findSlot assigns a free resource and respects service.resource_ids', () => {
  const b = makeBusiness();
  const a = addResource(b, 'A');
  const c = addResource(b, 'C');
  const start = at(b, '2027-01-04', 10);
  const end = start + 30 * MIN;

  db.prepare(
    "insert into bookings(business_id,customer,service,start_ts,end_ts,resource_id,status) values(?,?,?,?,?,?,'confirmed')",
  ).run(b.id, '911', 'Haircut', start, end, a);

  const any = findSlot(b, service, start, end);
  assert.equal(any.ok, true);
  assert.equal(any.resourceId, c);

  const onlyA = findSlot(b, { ...service, resource_ids: [a] }, start, end);
  assert.equal(onlyA.ok, false);
});

test('inactive resources are ignored', () => {
  const b = makeBusiness();
  addResource(b, 'A', 0);
  assert.equal(activeResources(b).length, 0);
  const start = at(b, '2027-01-04', 10);
  assert.equal(findSlot(b, service, start, start + 30 * MIN).resourceId, null);
});

test('nextSlots returns future, open, non-overlapping options', () => {
  const b = makeBusiness({ open_hour: 9, close_hour: 12 });
  const from = at(b, '2027-01-04', 9); // Monday 09:00
  const slots = nextSlots(b, service, { count: 3, from });
  assert.equal(slots.length, 3);
  assert.deepEqual(
    slots.map((s) => zonedParts(TZ, s.ts).minute + zonedParts(TZ, s.ts).hour * 60),
    [540, 570, 600],
  );
  for (const slot of slots) assert.ok(slot.ts > from - 1);
});

test('nextSlots skips conflicts and returns the next free times', () => {
  const b = makeBusiness({ open_hour: 9, close_hour: 12 });
  const start = at(b, '2027-01-04', 9);
  db.prepare(
    "insert into bookings(business_id,customer,service,start_ts,end_ts,status) values(?,?,?,?,?,'confirmed')",
  ).run(b.id, '911', 'Haircut', start, start + 30 * MIN);

  const slots = nextSlots(b, service, { count: 2, from: start });
  assert.equal(slots[0].ts, start + 30 * MIN);
  assert.equal(slots[1].ts, start + 60 * MIN);
});

test('slotEpoch converts a date key plus minutes to an instant', () => {
  const b = makeBusiness();
  const epoch = slotEpoch(b.timezone, '2027-01-04', 9 * 60 + 30);
  const p = zonedParts(TZ, epoch);
  assert.deepEqual([p.year, p.month, p.day, p.hour, p.minute], [2027, 1, 4, 9, 30]);
});

test('formatWindows renders minute offsets as HH:MM-HH:MM', () => {
  assert.equal(formatWindows([{ opens: 540, closes: 1020 }, { opens: 780, closes: 1080 }]), '09:00-17:00, 13:00-18:00');
});
