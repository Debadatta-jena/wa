// Public calendar feed + admin CSV exports over the real HTTP API.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-0123456789';
process.env.VERIFY_TOKEN = 'test-verify-token-0123456789';
process.env.APP_SECRET = 'test-app-secret-0123456789';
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
  return { status: res.status, headers: res.headers, text };
}

async function raw(path) {
  return realFetch(base() + path);
}

const DAY = 86_400_000;
const now = Date.now();
let businessId = null;

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Calendar Studio',
    phone_number_id: 'cal_pn_1',
    services: [{ name: 'Haircut', minutes: 30, price_cents: 2500 }],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    timezone: 'UTC',
    currency: 'EUR',
  });
  assert.equal(created.status, 201, created.text);
  businessId = JSON.parse(created.text).id;

  const insert = db.prepare(
    `insert into bookings(business_id,customer,service,start_ts,end_ts,status,price_cents)
     values(?,?,?,?,?,?,?)`,
  );
  await insert.run(businessId, '919700000001', 'Haircut', now + 2 * DAY, now + 2 * DAY + 30 * 60_000, 'confirmed', 2500);
  await insert.run(businessId, '919700000002', 'Haircut', now + 3 * DAY, now + 3 * DAY + 30 * 60_000, 'cancelled', 2500);
  await insert.run(businessId, '919700000003', 'Haircut', now - 3 * DAY, now - 3 * DAY + 30 * 60_000, 'confirmed', 2500);

  await db.prepare('insert into contacts(business_id,phone,name,opted_out,created_at) values(?,?,?,?,?)').run(
    businessId,
    '919700000001',
    'Asha, "The Great"',
    0,
    now,
  );
  await db.prepare('insert into contacts(business_id,phone,name,opted_out,created_at) values(?,?,?,?,?)').run(
    businessId,
    '919700000002',
    'Bilal',
    1,
    now,
  );
  await db.prepare('insert into contact_tags(business_id,phone,tag,created_at) values(?,?,?,?)').run(
    businessId,
    '919700000001',
    'vip',
    now,
  );
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('admin calendar endpoint returns a scoped signed feed path', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}/calendar`);
  assert.equal(res.status, 200, res.text);
  const body = JSON.parse(res.text);
  assert.equal(body.business_id, businessId);
  assert.match(body.path, new RegExp(`^/calendar/${businessId}\\.ics\\?token=`));
  assert.ok(body.token.length > 20);

  const other = await api('GET', '/admin/businesses/999999/calendar');
  assert.equal(other.status, 404);
});

test('the public feed serves confirmed upcoming events only', async () => {
  const meta = JSON.parse((await api('GET', `/admin/businesses/${businessId}/calendar`)).text);
  const res = await raw(meta.path);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/calendar/);

  const ics = await res.text();
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 1, 'cancelled and past bookings are excluded');
  assert.match(ics, /SUMMARY:Haircut — 919700000001/);
  assert.match(ics, /STATUS:CONFIRMED/);
  assert.ok(!ics.includes('919700000002'), 'cancelled booking missing');
  assert.ok(!ics.includes('919700000003'), 'past booking missing');
});

test('the feed rejects a wrong token and an unknown business', async () => {
  const meta = JSON.parse((await api('GET', `/admin/businesses/${businessId}/calendar`)).text);
  const bad = await raw(`/calendar/${businessId}.ics?token=not-the-token`);
  assert.equal(bad.status, 401);

  const missing = await raw(`/calendar/${businessId}.ics?token=`);
  assert.equal(missing.status, 401);

  const unknown = await raw(`/calendar/999999.ics?token=${meta.token}`);
  assert.equal(unknown.status, 401, 'token is business-scoped');
});

test('bookings CSV export honours filters and prices', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}/bookings.csv`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
  assert.match(res.headers.get('content-disposition') ?? '', /attachment; filename="bookings-/);

  const lines = res.text.trimEnd().split('\r\n');
  assert.equal(
    lines[0],
    'id,customer,service,status,start_utc,end_utc,duration_minutes,price,currency,reference,source',
  );
  assert.equal(lines.length, 4, 'header + three bookings');
  const rows = lines.slice(1).map((line) => line.split(','));
  assert.ok(rows.some((row) => row[1] === '919700000002' && row[3] === 'cancelled'));
  assert.ok(rows.some((row) => row[1] === '919700000003' && row[3] === 'confirmed'));

  const confirmed = await api('GET', `/admin/businesses/${businessId}/bookings.csv?status=confirmed`);
  const confirmedLines = confirmed.text.trimEnd().split('\r\n');
  assert.equal(confirmedLines.length, 3, 'header + two confirmed bookings');
  assert.ok(!confirmed.text.includes('cancelled'));
  assert.ok(confirmed.text.includes('25.00,EUR'));
});

test('contacts CSV export quotes names and respects the tag filter', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}/contacts.csv`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/csv/);
  const lines = res.text.trimEnd().split('\r\n');
  assert.equal(lines[0], 'phone,name,opted_out,tags,last_inbound_at,automation_paused_until,created_at');
  assert.equal(lines.length, 3);
  assert.ok(res.text.includes('"Asha, ""The Great"""'), 'comma and quotes are escaped');
  assert.ok(res.text.includes('919700000001,') && res.text.includes('vip'));
  assert.ok(res.text.includes('919700000002,Bilal,yes'));

  const vip = await api('GET', `/admin/businesses/${businessId}/contacts.csv?tag=vip`);
  const vipLines = vip.text.trimEnd().split('\r\n');
  assert.equal(vipLines.length, 2, 'header + one tagged contact');
  assert.ok(vip.text.includes('919700000001'));
  assert.ok(!vip.text.includes('919700000002'));
});

test('API responses carry hardening headers', async () => {
  const res = await api('GET', '/healthz');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.headers.get('x-powered-by'), null);
});
