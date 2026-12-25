// The bot imports the DB at module load, so the test DB must be configured first.
process.env.DB_PATH = ':memory:';
process.env.OLLAMA_HOST = 'http://127.0.0.1:1'; // refuse instantly, no real model needed
process.env.OLLAMA_MODEL = 'test-model';

const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { default: db } = await import('../src/db-async.js');
const bot = await import('../src/bot.js');

let seq = 0;
async function makeBusiness(overrides = {}) {
  seq += 1;
  const row = {
    name: `Test Business ${seq}`,
    phone_number_id: `phone_${seq}`,
    info: 'Haircut costs 20 USD. Open Monday to Saturday.',
    services: JSON.stringify([
      { name: 'Haircut', minutes: 30, aliases: ['trim'] },
      { name: 'Massage', minutes: 60 },
    ]),
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    ...overrides,
  };
  const result = await db
    .prepare(
      'insert into businesses(name,phone_number_id,info,services,open_hour,close_hour,slot_minutes,days) values(?,?,?,?,?,?,?,?) returning id',
    )
    .run(row.name, row.phone_number_id, row.info, row.services, row.open_hour, row.close_hour, row.slot_minutes, row.days);
  return await db.prepare('select * from businesses where id=?').get(result.lastInsertRowid);
}

/** A future date the business is open on (skips Sunday). */
function openDate(daysAhead = 1, hour = 15) {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  while (d.getDay() === 0) d.setDate(d.getDate() + 1);
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return `${iso} at ${String(hour).padStart(2, '0')}:00`;
}

test('intent detection never routes "cancel my appointment" to booking', async () => {
  const b = await makeBusiness();
  assert.equal(await bot.detect(b, 'cancel my appointment'), 'cancel');
  assert.equal(await bot.detect(b, 'reschedule my booking'), 'reschedule');
  assert.equal(await bot.detect(b, 'my appointments'), 'list');
  assert.notEqual(await bot.detect(b, 'what is your schedule?'), 'book');
});

test('books an appointment end to end (alias matching)', async () => {
  const b = await makeBusiness();
  const reply = await bot.handle(b, '919000000001', `book a trim ${openDate(1, 15)}`);
  assert.match(reply, /Booked/);
  const row = await db.prepare('select * from bookings where business_id=?').get(b.id);
  assert.equal(row.status, 'confirmed');
  assert.equal(row.service, 'Haircut');
  assert.equal(new Date(row.start_ts).getHours(), 15);
  assert.match(row.reference, /^TB-[2-9A-HJ-NP-Z]{6}$/, 'WhatsApp bookings get the same quotable reference as web chat');
  assert.equal(row.source, 'whatsapp');
});

test('stores the service price on the booking for revenue reporting', async () => {
  const b = await makeBusiness({
    services: JSON.stringify([{ name: 'Haircut', minutes: 30, price_cents: 2500 }]),
  });
  await bot.handle(b, '919000000020', `book a haircut ${openDate(1, 12)}`);
  const row = await db
    .prepare('select * from bookings where business_id=? and customer=?')
    .get(b.id, '919000000020');
  assert.equal(row.service, 'Haircut');
  assert.equal(row.price_cents, 2500, 'price is snapshotted at booking time');
});

test('a booking for an unpriced service stores a null price', async () => {
  const b = await makeBusiness();
  await bot.handle(b, '919000000021', `book a haircut ${openDate(1, 13)}`);
  const row = await db
    .prepare('select * from bookings where business_id=? and customer=?')
    .get(b.id, '919000000021');
  assert.equal(row.price_cents, null);
});

test('a second customer cannot take the same slot', async () => {
  const b = await makeBusiness();
  const slot = openDate(1, 11);
  await bot.handle(b, '919000000002', `book a haircut ${slot}`);
  const reply = await bot.handle(b, '919000000003', `book a haircut ${slot}`);
  assert.match(reply, /isn't available/);
  assert.equal((await db.prepare('select count(*) c from bookings where business_id=?').get(b.id)).c, 1);
});

test('"cancel my appointment" cancels the real booking', async () => {
  const b = await makeBusiness();
  const phone = '919000000004';
  await bot.handle(b, phone, `book a haircut ${openDate(1, 10)}`);
  const reply = await bot.handle(b, phone, 'cancel my appointment');
  assert.match(reply, /Cancelled/);
  const row = await db.prepare('select * from bookings where business_id=? and customer=?').get(b.id, phone);
  assert.equal(row.status, 'cancelled');
});

test('reschedules an existing booking in place', async () => {
  const b = await makeBusiness();
  const phone = '919000000005';
  await bot.handle(b, phone, `book a haircut ${openDate(1, 11)}`);
  const started = await bot.handle(b, phone, 'reschedule my booking');
  assert.match(started, /moving your Haircut/i);

  const reply = await bot.handle(b, phone, openDate(2, 14));
  assert.match(reply, /Moved/);

  const rows = await db.prepare('select * from bookings where business_id=?').all(b.id);
  assert.equal(rows.length, 1, 'must update, not duplicate');
  assert.equal(new Date(rows[0].start_ts).getHours(), 14);
  assert.equal(rows[0].reminded_at, null, 'reminder must be re-armed');
});

test('a business with no services does not loop', async () => {
  const b = await makeBusiness({ services: '[]' });
  const reply = await bot.handle(b, '919000000006', 'book a haircut tomorrow at 3pm');
  assert.match(reply, /hasn't set up/);
});

test('inHours rejects Sundays and times outside opening hours', async () => {
  const b = await makeBusiness();

  const sunday = new Date();
  sunday.setDate(sunday.getDate() + ((7 - sunday.getDay()) % 7 || 7));
  sunday.setHours(10, 0, 0, 0);
  assert.equal(await bot.inHours(b, sunday.getTime(), sunday.getTime() + 30 * 60000), false);

  const early = new Date();
  early.setDate(early.getDate() + 1);
  while (early.getDay() === 0) early.setDate(early.getDate() + 1);
  early.setHours(8, 0, 0, 0);
  assert.equal(await bot.inHours(b, early.getTime(), early.getTime() + 30 * 60000), false);
});

test('a pending booking can be abandoned', async () => {
  const b = await makeBusiness();
  const phone = '919000000007';
  assert.match(await bot.handle(b, phone, 'book a haircut'), /Which day/);
  assert.match(await bot.handle(b, phone, 'never mind'), /stopped/);
  assert.match(await bot.handle(b, phone, 'my bookings'), /don't have any upcoming/);
});

test('a question mid-flow is answered, not parsed as a date', async () => {
  const b = await makeBusiness();
  const phone = '919000000008';
  await bot.handle(b, phone, 'book a haircut');
  const reply = await bot.handle(b, phone, 'what are your prices?');
  assert.doesNotMatch(reply, /Which day/);
  assert.match(reply, /trouble replying|20 USD|team member/);
});

test('long sessions expire', async () => {
  const b = await makeBusiness();
  const phone = '919000000009';
  await bot.setS(b, phone, { pending: { service: { name: 'Haircut', minutes: 30 } } });
  await db.prepare('update sessions set updated=? where business_id=? and customer=?').run(Date.now() - 31 * 60000, b.id, phone);
  assert.deepEqual(await bot.getS(b, phone), {});
});

test('booking times are interpreted in the business timezone, not the server', async () => {
  const { zonedParts } = await import('../src/time.js');
  const b = await makeBusiness();
  await db.prepare("update businesses set timezone='America/New_York' where id=?").run(b.id);
  const fresh = await db.prepare('select * from businesses where id=?').get(b.id);

  const phone = '919000000010';
  const reply = await bot.handle(fresh, phone, 'book a haircut 2027-01-05 at 15:00');
  assert.match(reply, /Booked/);

  const row = await db.prepare('select * from bookings where business_id=? and customer=?').get(b.id, phone);
  const p = zonedParts('America/New_York', row.start_ts);
  assert.deepEqual([p.year, p.month, p.day, p.hour, p.minute], [2027, 1, 5, 15, 0]);
});

test('a holiday blocks booking that day', async () => {
  const b = await makeBusiness();
  await db.prepare('insert into holidays(business_id,resource_id,date,reason) values(?,?,?,?)').run(
    b.id,
    null,
    '2027-01-06',
    'Closed',
  );
  const reply = await bot.handle(b, '919000000011', 'book a haircut 2027-01-06 at 10:00');
  assert.doesNotMatch(reply, /Booked/);
  assert.match(reply, /isn't available/);
  assert.equal((await db.prepare('select count(*) c from bookings where business_id=?').get(b.id)).c, 0);
});

test('two resources allow two simultaneous bookings, a third gets alternatives', async () => {
  const b = await makeBusiness();
  const insert = db.prepare('insert into resources(business_id,name,active,created_at) values(?,?,1,?)');
  await insert.run(b.id, 'A', Date.now());
  await insert.run(b.id, 'B', Date.now());

  const slot = '2027-01-07 at 11:00'; // Thursday
  assert.match(await bot.handle(b, '919000000012', `book a haircut ${slot}`), /Booked/);
  assert.match(await bot.handle(b, '919000000013', `book a haircut ${slot}`), /Booked/);
  const third = await bot.handle(b, '919000000014', `book a haircut ${slot}`);
  assert.match(third, /isn't available/);

  const rows = await db.prepare('select resource_id from bookings where business_id=?').all(b.id);
  assert.equal(rows.length, 2);
  assert.equal(new Set(rows.map((r) => r.resource_id)).size, 2, 'both resources were used');
});
