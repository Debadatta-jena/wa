process.env.DB_PATH = ':memory:';
process.env.OUTBOX_MAX_ATTEMPTS = '2';
process.env.LOG_LEVEL = 'silent';

const { test, beforeEach } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { default: db } = await import('../src/db-async.js');
const { enqueue } = await import('../src/outbox.js');
const { textPayload, templatePayload } = await import('../src/whatsapp.js');
const { touchContact, setOptOut } = await import('../src/contacts.js');
const worker = await import('../src/worker.js');

let fetchCalls = [];
let fetchQueue = [];

globalThis.fetch = async (url, options) => {
  fetchCalls.push({ url: String(url), body: JSON.parse(options.body) });
  const next = fetchQueue.shift();
  if (next) {
    return { ok: next.ok, status: next.status ?? (next.ok ? 200 : 500), text: async () => next.body ?? '' };
  }
  const id = `wamid.auto.${fetchCalls.length}`;
  return { ok: true, status: 200, text: async () => JSON.stringify({ messages: [{ id }] }) };
};

let seq = 0;
async function makeBusiness(overrides = {}) {
  seq += 1;
  const row = {
    name: `B ${seq}`,
    phone_number_id: `pn_${seq}`,
    wa_token: 'test-token',
    info: '',
    services: '[]',
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    ...overrides,
  };
  const result = await db
    .prepare(
      'insert into businesses(name,phone_number_id,wa_token,info,services,open_hour,close_hour,slot_minutes,days) values(?,?,?,?,?,?,?,?,?) returning id',
    )
    .run(row.name, row.phone_number_id, row.wa_token, row.info, row.services, row.open_hour, row.close_hour, row.slot_minutes, row.days);

  const extra = ['reminder_template_name', 'reminder_template_lang', 'wa_waba_id'].filter((k) => overrides[k] !== undefined);
  if (extra.length) {
    await db.prepare(`update businesses set ${extra.map((k) => `${k}=?`).join(', ')} where id=?`).run(
      ...extra.map((k) => overrides[k]),
      result.lastInsertRowid,
    );
  }

  return await db.prepare('select * from businesses where id=?').get(result.lastInsertRowid);
}

async function makeBooking(business, customer, offsetMs = 2 * 3600_000) {
  const start = Date.now() + offsetMs;
  const result = await db
    .prepare('insert into bookings(business_id,customer,service,start_ts,end_ts,status) values(?,?,?,?,?,?) returning id')
    .run(business.id, customer, 'Haircut', start, start + 1800_000, 'confirmed');
  return Number(result.lastInsertRowid);
}

const lastJob = async () => await db.prepare('select * from outbox order by id desc limit 1').get();

beforeEach(async () => {
  await db.exec('delete from outbox; delete from bookings; delete from contacts; delete from messages;');
  fetchCalls = [];
  fetchQueue = [];
});

test('sends a queued reply, links the wamid and marks it sent', async () => {
  const business = await makeBusiness();
  const message = await db
    .prepare('insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?) returning id')
    .run(business.id, '911', 'assistant', 'hi', Date.now());

  await enqueue({
    businessId: business.id,
    to: '911',
    kind: 'reply',
    payload: textPayload('911', 'hi'),
    meta: { messageId: Number(message.lastInsertRowid) },
  });

  assert.equal(await worker.runOnce(), 1);
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].url, 'https://graph.facebook.com/v21.0/pn_1/messages');
  assert.equal(fetchCalls[0].body.type, 'text');

  const job = await lastJob();
  assert.equal(job.status, 'sent');
  assert.ok(job.sent_at);

  const row = await db.prepare('select * from messages where id=?').get(Number(message.lastInsertRowid));
  assert.equal(row.status, 'sent');
  assert.match(row.wamid, /^wamid\.auto\./);
});

test('retries a 5xx with backoff instead of losing the reply', async () => {
  const business = await makeBusiness();
  fetchQueue.push({ ok: false, status: 500, body: 'upstream boom' });
  await enqueue({ businessId: business.id, to: '912', kind: 'reply', payload: textPayload('912', 'x') });

  await worker.runOnce();
  const job = await lastJob();
  assert.equal(job.status, 'pending');
  assert.equal(job.attempts, 1);
  assert.ok(job.next_attempt_at > Date.now());
  assert.match(job.last_error, /500/);
});

test('does not retry a 4xx (bad request / invalid template)', async () => {
  const business = await makeBusiness();
  fetchQueue.push({ ok: false, status: 400, body: 'invalid template name' });
  await enqueue({ businessId: business.id, to: '913', kind: 'reply', payload: textPayload('913', 'x') });

  await worker.runOnce();
  const job = await lastJob();
  assert.equal(job.status, 'dead');
  assert.equal(job.attempts, 1);
  assert.match(job.last_error, /invalid template/);
});

test('gives up after OUTBOX_MAX_ATTEMPTS and marks the message failed', async () => {
  const business = await makeBusiness();
  const message = await db
    .prepare('insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?) returning id')
    .run(business.id, '914', 'assistant', 'x', Date.now());

  fetchQueue.push({ ok: false, status: 500, body: 'one' }, { ok: false, status: 500, body: 'two' });
  await enqueue({
    businessId: business.id,
    to: '914',
    kind: 'reply',
    payload: textPayload('914', 'x'),
    meta: { messageId: Number(message.lastInsertRowid) },
  });

  await worker.runOnce();
  assert.equal((await lastJob()).status, 'pending');
  await worker.runOnce({ now: Date.now() + 60 * 60 * 1000 });

  assert.equal((await lastJob()).status, 'dead');
  assert.equal((await db.prepare('select status from messages where id=?').get(Number(message.lastInsertRowid))).status, 'failed');
});

test('a reminder inside the 24h window is queued as text', async () => {
  const business = await makeBusiness();
  const bookingId = await makeBooking(business, '915');
  await touchContact(business.id, '915', 'Ali');

  const result = (await worker.runReminders());
  assert.equal(result.queued, 1);

  const job = await lastJob();
  assert.equal(job.kind, 'reminder');
  assert.equal(JSON.parse(job.payload).type, 'text');
  assert.ok((await db.prepare('select reminder_queued_at from bookings where id=?').get(bookingId)).reminder_queued_at);

  await worker.runOnce();
  assert.ok((await db.prepare('select reminded_at from bookings where id=?').get(bookingId)).reminded_at);
});

test('a reminder outside the window is skipped when no template is configured', async () => {
  const business = await makeBusiness();
  const bookingId = await makeBooking(business, '916');
  await touchContact(business.id, '916');
  await db.prepare('update contacts set last_inbound_at=? where business_id=? and phone=?').run(
    Date.now() - 3 * 24 * 3600_000,
    business.id,
    '916',
  );

  const result = (await worker.runReminders());
  assert.equal(result.queued, 0);
  assert.equal(result.skipped, 1);
  assert.equal(await lastJob(), undefined, 'nothing must be queued without an approved template');
  assert.equal((await db.prepare('select remind_attempts from bookings where id=?').get(bookingId)).remind_attempts, 3);
});

test('a reminder outside the window uses the approved template', async () => {
  const business = await makeBusiness({ reminder_template_name: 'appointment_reminder', reminder_template_lang: 'en_US' });
  await makeBooking(business, '917');
  await touchContact(business.id, '917');
  await db.prepare('update contacts set last_inbound_at=? where business_id=? and phone=?').run(
    Date.now() - 3 * 24 * 3600_000,
    business.id,
    '917',
  );

  assert.equal((await worker.runReminders()).queued, 1);
  const payload = JSON.parse((await lastJob()).payload);
  assert.equal(payload.type, 'template');
  assert.equal(payload.template.name, 'appointment_reminder');
  assert.equal(payload.template.components[0].parameters.length, 3);
});

test('opted-out contacts never receive reminders', async () => {
  const business = await makeBusiness({ reminder_template_name: 'appointment_reminder' });
  const bookingId = await makeBooking(business, '918');
  await touchContact(business.id, '918');
  await setOptOut(business.id, '918', true);

  const result = (await worker.runReminders());
  assert.equal(result.queued, 0);
  assert.equal((await db.prepare('select remind_attempts from bookings where id=?').get(bookingId)).remind_attempts, 3);
  assert.equal((await db.prepare('select count(*) c from outbox').get()).c, 0);
});

test('a booking whose business disappeared is cancelled, not retried forever', async () => {
  const business = await makeBusiness();
  const bookingId = await makeBooking(business, '919', 3600_000);
  await db.exec(`delete from businesses where id=${business.id}`);

  assert.equal((await worker.runReminders()).queued, 0);
  assert.equal((await db.prepare('select status from bookings where id=?').get(bookingId)).status, 'cancelled');
});

test('a reminder for a cancelled booking is dropped instead of sent', async () => {
  const business = await makeBusiness();
  const bookingId = await makeBooking(business, '920');
  await touchContact(business.id, '920');

  assert.equal((await worker.runReminders()).queued, 1);
  await db.prepare("update bookings set status='cancelled' where id=?").run(bookingId);

  assert.equal(await worker.runOnce(), 1);
  assert.equal(fetchCalls.length, 0, 'no Graph call for a cancelled booking');
  assert.equal((await lastJob()).status, 'sent');
  assert.equal((await lastJob()).kind, 'reminder');
});

test('a reminder is dropped when the booking moved to another time', async () => {
  const business = await makeBusiness();
  const bookingId = await makeBooking(business, '921');
  await touchContact(business.id, '921');

  assert.equal((await worker.runReminders()).queued, 1);
  await db.prepare('update bookings set start_ts=start_ts+3600000 where id=?').run(bookingId);

  assert.equal(await worker.runOnce(), 1);
  assert.equal(fetchCalls.length, 0, 'the old reminder must not fire for the new time');
});

test('a reminder is dropped once the appointment has already started', async () => {
  const business = await makeBusiness();
  const start = Date.now() - 60_000;
  const booking = await db
    .prepare(
      "insert into bookings(business_id,customer,service,start_ts,end_ts,status) values(?,?,?,?,?,'confirmed') returning id",
    )
    .run(business.id, '922', 'Haircut', start, start + 1800_000);
  const bookingId = Number(booking.lastInsertRowid);

  await enqueue({
    businessId: business.id,
    to: '922',
    kind: 'reminder',
    payload: textPayload('922', 'your appointment is soon'),
    meta: { bookingId, startTs: start },
  });

  assert.equal(await worker.runOnce(), 1);
  assert.equal(fetchCalls.length, 0, 'a late reminder must not be delivered');
  assert.equal((await lastJob()).status, 'sent');
});
