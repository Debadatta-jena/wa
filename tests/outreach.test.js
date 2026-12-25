// Data-driven outreach: broadcast segments and waitlist notifications.
process.env.DB_PATH = ':memory:';
process.env.LOG_LEVEL = 'silent';

const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const db = (await import('../src/db-async.js')).default;
const { segmentCounts, segmentPhones, isSegment } = await import('../src/segments.js');
const { notifyWaitlist } = await import('../src/waitlist.js');

const DAY = 86_400_000;
const now = Date.now();

const businessId = Number(
  (await db
    .prepare("insert into businesses(name, phone_number_id, slug, timezone, created_at) values('Outreach Salon','out_pn','outreach-salon','Asia/Kolkata',?) returning id")
    .run(now)).lastInsertRowid,
);

async function contact(phone, { inbound = now, optedOut = 0, created = now - 90 * DAY } = {}) {
  await db.prepare('insert into contacts(business_id, phone, name, opted_out, last_inbound_at, created_at) values(?,?,?,?,?,?)').run(
    businessId,
    phone,
    `C${phone}`,
    optedOut,
    inbound,
    created,
  );
}

async function booking(phone, startTs, price = 2000) {
  await db.prepare(
    "insert into bookings(business_id, customer, service, start_ts, end_ts, status, price_cents) values(?,?,?,?,?,'confirmed',?)",
  ).run(businessId, phone, 'Haircut', startTs, startTs + 30 * 60_000, price);
}

await contact('910000000001'); // lapsed: old booking, nothing recent
await booking('910000000001', now - 90 * DAY, 5000);
await contact('910000000002'); // active: booked 10 days ago
await booking('910000000002', now - 10 * DAY, 2000);
await contact('910000000003', { created: now - 2 * DAY }); // new
await contact('910000000004', { optedOut: 1 }); // must never be targeted
await booking('910000000004', now - 100 * DAY, 9000);
await contact('910000000005', { inbound: now - 3 * DAY }); // outside the 24h window

test('segments only include reachable, consented contacts', async () => {
  assert.ok(isSegment('lapsed_60'));
  assert.equal(isSegment('nope'), false);

  const lapsed = await segmentPhones(businessId, 'lapsed_60', { now });
  assert.ok(lapsed.includes('910000000001'));
  assert.ok(!lapsed.includes('910000000002'), 'recent customers are not lapsed');
  assert.ok(!lapsed.includes('910000000004'), 'opted-out contacts are excluded');

  const fresh = await segmentPhones(businessId, 'new_30', { now });
  assert.deepEqual(fresh, ['910000000003']);

  const top = await segmentPhones(businessId, 'top_spenders', { now });
  assert.equal(top[0], '910000000001'); // 5000 cents beats 2000
  assert.ok(!top.includes('910000000004'));

  assert.equal(await segmentPhones(businessId, 'unknown'), null);
  assert.equal((await segmentPhones(999999, 'new_30', { now })).length, 0);
});

test('segment counts are returned for the dashboard', async () => {
  const counts = await segmentCounts(businessId, { now });
  const byKey = Object.fromEntries(counts.map((row) => [row.key, row.count]));
  assert.ok(byKey.lapsed_60 >= 1);
  assert.equal(byKey.new_30, 1);
  assert.ok(counts.every((row) => typeof row.label === 'string'));
});

test('a cancellation offers the slot to waiting customers', async () => {
  await contact('910000000006');
  await contact('910000000007', { optedOut: 1 });
  await db.prepare("insert into waitlist(business_id, customer, service, status, created_at) values(?,?,?,'waiting',?)").run(
    businessId,
    '910000000006',
    'Haircut',
    now,
  );
  await db.prepare("insert into waitlist(business_id, customer, service, status, created_at) values(?,?,?,'waiting',?)").run(
    businessId,
    '910000000007',
    'Haircut',
    now,
  );

  const business = await db.prepare('select * from businesses where id=?').get(businessId);
  const result = await notifyWaitlist(business, { service: 'Haircut', freedTs: now + DAY, now });
  assert.equal(result.notified, 1);
  assert.ok(result.skipped >= 1);

  const jobs = await db.prepare("select * from outbox where business_id=? and kind='waitlist'").all(businessId);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].to_phone, '910000000006');
  assert.match(JSON.parse(jobs[0].payload).text.body, /slot just opened/);
  assert.equal((await db.prepare("select status from waitlist where customer='910000000006'").get()).status, 'notified');
  assert.equal((await db.prepare("select status from waitlist where customer='910000000007'").get()).status, 'waiting');
});

test('contacts outside the 24h window are not messaged', async () => {
  await db.prepare("insert into waitlist(business_id, customer, service, status, created_at) values(?,?,?,'waiting',?)").run(
    businessId,
    '910000000005',
    'Facial',
    now,
  );
  const business = await db.prepare('select * from businesses where id=?').get(businessId);
  const before = (await db.prepare("select count(*) as c from outbox where business_id=?").get(businessId)).c;
  const result = await notifyWaitlist(business, { service: 'Facial', freedTs: now + DAY, now });
  assert.equal(result.notified, 0);
  assert.equal((await db.prepare("select count(*) as c from outbox where business_id=?").get(businessId)).c, before);
  assert.equal((await db.prepare("select status from waitlist where customer='910000000005'").get()).status, 'waiting');
});
