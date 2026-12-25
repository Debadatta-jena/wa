// Owner-facing analytics: revenue, bookings, customer and campaign KPIs.
// Rows are inserted directly so timestamps are deterministic.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-0123456789';
process.env.VERIFY_TOKEN = 'test-verify-token-0123456789';
process.env.OLLAMA_HOST = 'http://127.0.0.1:1';

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { server } = await import('../src/server.js');
const { default: db } = await import('../src/db-async.js');

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const KEY = 'test-admin-key-0123456789';
const realFetch = globalThis.fetch;

async function api(method, path, body) {
  const headers = { 'x-api-key': KEY };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await realFetch(base() + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

const DAY = 86_400_000;
let businessId = null;
const now = Date.now();
const todayStart = new Date(now);
todayStart.setUTCHours(0, 0, 0, 0);
const todayNoon = todayStart.getTime() + 12 * 3600_000;
const yesterdayNoon = todayNoon - DAY;

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Analytics Studio',
    phone_number_id: 'an_pn_1',
    info: 'Test info',
    services: [
      { name: 'Haircut', minutes: 30, price_cents: 2500 },
      { name: 'Shave', minutes: 15, price_cents: 1000 },
      { name: 'Consult', minutes: 20 },
    ],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    timezone: 'UTC',
    currency: 'INR',
  });
  assert.equal(created.status, 201, created.text);
  businessId = created.json.id;

  const booking = db.prepare(
    `insert into bookings(business_id,customer,service,start_ts,end_ts,status,price_cents)
     values(?,?,?,?,?,?,?)`,
  );
  // confirmed today at the snapshot price
  await booking.run(businessId, '919000000001', 'Haircut', todayNoon, todayNoon + 30 * 60_000, 'confirmed', 2500);
  // confirmed yesterday, priced from the live service list (no snapshot)
  await booking.run(businessId, '919000000002', 'Shave', yesterdayNoon, yesterdayNoon + 15 * 60_000, 'confirmed', null);
  // cancelled today - counted, but no revenue
  await booking.run(businessId, '919000000003', 'Haircut', todayNoon + 3600_000, todayNoon + 3600_000 + 30 * 60_000, 'cancelled', 2500);

  const message = db.prepare('insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?)');
  await message.run(businessId, '919000000001', 'user', 'hi', todayNoon - 3600_000);
  await message.run(businessId, '919000000001', 'assistant', 'hello', todayNoon - 3500_000);
  await message.run(businessId, '919000000002', 'user', 'yo', yesterdayNoon);

  await db.prepare('insert into contacts(business_id,phone,name,opted_out,created_at) values(?,?,?,?,?)').run(
    businessId,
    '919000000001',
    'Asha',
    1,
    todayNoon - 7200_000,
  );
  await db.prepare('insert into contacts(business_id,phone,name,opted_out,created_at) values(?,?,?,?,?)').run(
    businessId,
    '919000000002',
    'Bilal',
    0,
    yesterdayNoon,
  );

  await db.prepare(
    `insert into outbox(business_id,to_phone,kind,payload,status,attempts,next_attempt_at,created_at)
     values(?,?,?,?,?,?,?,?)`,
  ).run(businessId, '919000000001', 'text', '{}', 'dead', 5, now, now);
  await db.prepare(
    `insert into outbox(business_id,to_phone,kind,payload,status,attempts,next_attempt_at,created_at)
     values(?,?,?,?,?,?,?,?)`,
  ).run(businessId, '919000000001', 'text', '{}', 'sent', 1, now, now);

  const campaign = await db.prepare(
    'insert into broadcasts(business_id,name,template_name,template_lang,status,total,created_at) values(?,?,?,?,?,?,?) returning id',
  ).run(businessId, 'Diwali', 'diwali_offer', 'en_US', 'finished', 3, now);
  const recipient = db.prepare(
    'insert into broadcast_recipients(broadcast_id,business_id,phone,status,created_at) values(?,?,?,?,?)',
  );
  await recipient.run(campaign.lastInsertRowid, businessId, '919000000001', 'sent', now);
  await recipient.run(campaign.lastInsertRowid, businessId, '919000000002', 'failed', now);
  await recipient.run(campaign.lastInsertRowid, businessId, '919000000003', 'skipped', now);

  // A campaign outside the window must not leak into the range totals.
  const old = await db.prepare(
    'insert into broadcasts(business_id,name,template_name,template_lang,status,total,created_at) values(?,?,?,?,?,?,?) returning id',
  ).run(businessId, 'Old', 'old_offer', 'en_US', 'finished', 1, now - 120 * DAY);
  await db.prepare(
    'insert into broadcast_recipients(broadcast_id,business_id,phone,status,created_at) values(?,?,?,?,?)',
  ).run(old.lastInsertRowid, businessId, '919000000009', 'sent', now - 120 * DAY);
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('analytics returns revenue, booking and customer KPIs', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}/analytics?days=7`);
  assert.equal(res.status, 200, res.text);
  const data = res.json;

  assert.equal(data.days, 7);
  assert.equal(data.currency, 'INR');
  assert.equal(data.timezone, 'UTC');
  assert.equal(data.series.length, 7);
  assert.equal(data.range.to_date, new Date(todayNoon).toISOString().slice(0, 10));

  assert.equal(data.kpis.bookings, 2);
  assert.equal(data.kpis.bookings_cancelled, 1);
  assert.equal(data.kpis.revenue_cents, 3500, 'snapshot + live service price');
  assert.equal(data.kpis.avg_ticket_cents, 1750);
  assert.equal(data.kpis.bookings_today, 1);
  assert.equal(data.kpis.revenue_today_cents, 2500);

  assert.equal(data.kpis.messages_in, 2);
  assert.equal(data.kpis.messages_out, 1);
  assert.equal(data.kpis.active_customers, 2);
  assert.equal(data.kpis.new_contacts, 2);
  assert.equal(data.kpis.total_contacts, 2);
  assert.equal(data.kpis.opted_out, 1);

  assert.equal(data.kpis.campaigns, 1, 'only campaigns inside the range');
  assert.equal(data.kpis.campaign_sent, 1);
  assert.equal(data.kpis.campaign_failed, 1);
  assert.equal(data.kpis.campaign_skipped, 1);
  assert.equal(data.kpis.outbox_dead, 1);

  assert.equal(data.outbox.dead, 1);
  assert.equal(data.outbox.sent, 1);
});

test('analytics ranks services by revenue and computes share', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}/analytics?days=7`);
  assert.equal(res.status, 200, res.text);
  const services = res.json.services;
  assert.deepEqual(
    services.map((row) => [row.service, row.bookings, row.revenue_cents]),
    [
      ['Haircut', 1, 2500],
      ['Shave', 1, 1000],
    ],
  );
  assert.equal(services[0].share, 71.4);
  assert.equal(services[1].share, 28.6);
  const haircut = services.find((row) => row.service === 'Haircut');
  assert.equal(haircut.cancelled, 1, 'cancellations are reported per service');
});

test('analytics series buckets each day and totals match', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}/analytics?days=7`);
  const series = res.json.series;
  const revenue = series.reduce((sum, day) => sum + day.revenue_cents, 0);
  const bookings = series.reduce((sum, day) => sum + day.bookings, 0);
  const messages = series.reduce((sum, day) => sum + day.messages_in + day.messages_out, 0);
  assert.equal(revenue, 3500);
  assert.equal(bookings, 2);
  assert.equal(messages, 3);
  assert.ok(series.every((day) => /^\d{4}-\d{2}-\d{2}$/.test(day.date)));
});

test('analytics clamps and defaults the days parameter', async () => {
  const huge = await api('GET', `/admin/businesses/${businessId}/analytics?days=9999`);
  assert.equal(huge.json.days, 365);

  const zero = await api('GET', `/admin/businesses/${businessId}/analytics?days=0`);
  assert.equal(zero.json.days, 30);

  const junk = await api('GET', `/admin/businesses/${businessId}/analytics?days=abc`);
  assert.equal(junk.json.days, 30);
});

test('analytics rejects unknown or invalid businesses', async () => {
  const missing = await api('GET', '/admin/businesses/999999/analytics');
  assert.equal(missing.status, 404);

  const invalid = await api('GET', '/admin/businesses/not-a-number/analytics');
  assert.equal(invalid.status, 400);
});

test('businesses accept a currency and per-service price', async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Priced Studio',
    phone_number_id: 'an_pn_2',
    services: [{ name: 'Fade', minutes: 45, price_cents: 4000 }],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5',
    timezone: 'Europe/London',
    currency: 'gbp',
  });
  assert.equal(created.status, 201, created.text);

  const fetched = await api('GET', `/admin/businesses/${created.json.id}`);
  assert.equal(fetched.json.currency, 'GBP');
  assert.deepEqual(JSON.parse(fetched.json.services), [
    { name: 'Fade', minutes: 45, price_cents: 4000 },
  ]);

  const badCurrency = await api('POST', '/admin/businesses', {
    name: 'Bad Currency',
    phone_number_id: 'an_pn_3',
    services: [{ name: 'Fade', minutes: 45 }],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1',
    currency: 'dollars',
  });
  assert.equal(badCurrency.status, 400, badCurrency.text);
});

test('the analytics cache reuses a result inside the window and rebuilds after it', async () => {
  const { createAnalyticsCache } = await import('../src/analytics.js');
  const business = await db.prepare('select * from businesses limit 1').get();
  assert.ok(business, 'a business exists from earlier tests');
  const cache = createAnalyticsCache({ ttlMs: 60_000 });
  const t = Date.now();

  const first = await cache.get(business, { days: 30, now: t });
  const again = await cache.get(business, { days: 30, now: t + 1_000 });
  assert.equal(again, first, 'the same result is served inside the window');

  const later = await cache.get(business, { days: 30, now: t + 61_000 });
  assert.notEqual(later, first, 'the entry is rebuilt after the TTL');
  assert.equal(cache.size, 1);

  await cache.get(business, { days: 7, now: t });
  assert.equal(cache.size, 2, 'each window has its own key');
  cache.clear();
  assert.equal(cache.size, 0);
});
