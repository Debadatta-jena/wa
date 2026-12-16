// End-to-end HTTP tests against the real Express app (no network calls: ROLE=api disables the worker).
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

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const KEY = 'test-admin-key-0123456789';

async function api(method, path, body, { key = KEY } = {}) {
  const headers = key ? { 'x-api-key': key } : {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base() + path, {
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

let businessId = null;

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'HTTP Test Salon',
    phone_number_id: 'test_pn_1',
    info: 'Test info',
    services: [
      { name: 'Haircut', minutes: 30, aliases: ['trim'] },
      { name: 'Colour', minutes: 60, buffer_minutes: 15 },
    ],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    timezone: 'Asia/Kolkata',
  });
  assert.equal(created.status, 201, created.text);
  businessId = created.json.id;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('admin routes reject a missing or wrong key', async () => {
  assert.equal((await api('GET', '/admin/businesses', undefined, { key: null })).status, 401);
  assert.equal((await api('GET', '/admin/businesses', undefined, { key: 'wrong-key' })).status, 401);
  assert.equal((await api('GET', '/admin/businesses')).status, 200);
});

test('a created business carries its timezone and services', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}`);
  assert.equal(res.status, 200);
  assert.equal(res.json.timezone, 'Asia/Kolkata');
  assert.deepEqual(
    JSON.parse(res.json.services).map((s) => s.name),
    ['Haircut', 'Colour'],
  );
});

test('invalid input is rejected with details', async () => {
  const badTz = await api('PATCH', `/admin/businesses/${businessId}`, { timezone: 'Mars/Olympus' });
  assert.equal(badTz.status, 400);
  assert.ok(badTz.json.details.some((d) => d.includes('timezone')));

  const badDay = await api('PUT', `/admin/businesses/${businessId}/hours`, {
    hours: [{ weekday: 9, opens: 600, closes: 700 }],
  });
  assert.equal(badDay.status, 400);

  const badDate = await api('POST', `/admin/businesses/${businessId}/holidays`, { date: '25-12-2026' });
  assert.equal(badDate.status, 400);
});

test('resources can be created and listed', async () => {
  const a = await api('POST', `/admin/businesses/${businessId}/resources`, { name: 'Priya' });
  const b = await api('POST', `/admin/businesses/${businessId}/resources`, { name: 'Sam' });
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  assert.equal((await api('POST', `/admin/businesses/${businessId}/resources`, { name: '' })).status, 400);

  const list = await api('GET', `/admin/businesses/${businessId}/resources`);
  assert.equal(list.json.length, 2);

  const off = await api('PATCH', `/admin/businesses/${businessId}/resources/${a.json.id}`, { active: false });
  assert.equal(off.json.active, 0);
});

test('opening hours support replace and append', async () => {
  const put = await api('PUT', `/admin/businesses/${businessId}/hours`, {
    hours: [
      { weekday: 1, opens: 540, closes: 1020 },
      { weekday: 2, opens: 540, closes: 1020 },
    ],
  });
  assert.equal(put.status, 200);
  assert.equal(put.json.length, 2);

  const single = await api('POST', `/admin/businesses/${businessId}/hours`, {
    weekday: 3,
    opens: 600,
    closes: 840,
  });
  assert.equal(single.status, 201);

  const list = await api('GET', `/admin/businesses/${businessId}/hours`);
  assert.equal(list.json.length, 3);

  const replace = await api('POST', `/admin/businesses/${businessId}/hours`, {
    hours: [{ weekday: 1, opens: 540, closes: 1080 }],
  });
  assert.equal(replace.status, 200);
  assert.equal(replace.json.length, 1);
});

test('holidays can be added and removed', async () => {
  const created = await api('POST', `/admin/businesses/${businessId}/holidays`, {
    date: '2027-02-08',
    reason: 'Closed',
  });
  assert.equal(created.status, 201);
  assert.equal((await api('GET', `/admin/businesses/${businessId}/holidays`)).json.length, 1);
  assert.equal(
    (await api('DELETE', `/admin/businesses/${businessId}/holidays/${created.json.id}`)).status,
    204,
  );
  assert.equal((await api('GET', `/admin/businesses/${businessId}/holidays`)).json.length, 0);
});

test('holidays reject impossible dates and resources from another business', async () => {
  assert.equal(
    (
      await api('POST', `/admin/businesses/${businessId}/holidays`, {
        date: '2026-02-30',
        reason: 'Never',
      })
    ).status,
    400,
  );

  const other = await api('POST', '/admin/businesses', {
    name: 'Other Salon',
    phone_number_id: 'test_pn_2',
    services: [{ name: 'Trim', minutes: 30 }],
    timezone: 'Asia/Kolkata',
  });
  assert.equal(other.status, 201, other.text);
  const resource = await api('POST', `/admin/businesses/${other.json.id}/resources`, { name: 'Other staff' });
  assert.equal(resource.status, 201);

  const foreign = await api('POST', `/admin/businesses/${businessId}/holidays`, {
    date: '2027-01-01',
    resource_id: resource.json.id,
  });
  assert.equal(foreign.status, 404);
});

test('contacts start empty and can be opted out', async () => {
  assert.deepEqual((await api('GET', `/admin/businesses/${businessId}/contacts`)).json, []);

  const out = await api('POST', `/admin/businesses/${businessId}/contacts/919111111111/opt-out`, {
    opted_out: true,
  });
  assert.equal(out.status, 200);
  assert.equal(out.json.opted_out, 1);

  assert.equal(
    (await api('POST', `/admin/businesses/${businessId}/contacts/919111111111/opt-out`, { opted_out: 'yes' }))
      .status,
    400,
  );
});

test('simulate books, lists and cancels a real booking', async () => {
  const sim = await api('POST', '/simulate', {
    phone_number_id: 'test_pn_1',
    from: '919222222222',
    text: 'book a trim 2027-02-01 at 10:00',
  });
  assert.equal(sim.status, 200, sim.text);
  assert.match(sim.json.reply, /Booked/);

  const bookings = await api('GET', `/admin/businesses/${businessId}/bookings`);
  assert.equal(bookings.json.length, 1);
  assert.equal(bookings.json[0].service, 'Haircut');

  const cancelled = await api('POST', `/admin/bookings/${bookings.json[0].id}/cancel`);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.json.status, 'cancelled');
  assert.equal((await api('POST', `/admin/bookings/${bookings.json[0].id}/cancel`)).status, 409);
  assert.equal((await api('POST', '/admin/bookings/999999/cancel')).status, 404);
});

test('the 24h window blocks an opted-out customer from booking again', async () => {
  const sim = await api('POST', '/simulate', {
    phone_number_id: 'test_pn_1',
    from: '919111111111',
    text: 'book a haircut 2027-02-02 at 11:00',
  });
  assert.equal(sim.status, 200);
  assert.equal(sim.json.reply, null);
  assert.equal(sim.json.ignored, 'opted_out');
});

test('staff replies inside the 24h window go through the durable outbox', async () => {
  const phone = '919333333333';
  const inbound = await api('POST', '/simulate', {
    phone_number_id: 'test_pn_1',
    from: phone,
    text: 'hello there',
  });
  assert.equal(inbound.status, 200);

  const sent = await api('POST', `/admin/businesses/${businessId}/messages`, {
    to: `+${phone}`,
    body: 'Hi, this is Priya from the salon.',
  });
  assert.equal(sent.status, 202, sent.text);
  assert.ok(sent.json.jobId);

  const thread = await api('GET', `/admin/businesses/${businessId}/messages?customer=${phone}`);
  assert.equal(thread.json[0].author, 'human');
  assert.equal(thread.json[0].body, 'Hi, this is Priya from the salon.');

  const outbox = await api('GET', '/admin/outbox?limit=100');
  const job = outbox.json.find((j) => j.to_phone === phone && j.kind === 'reply');
  assert.ok(job, 'a reply job must be queued');
  assert.equal(job.status, 'pending');

  // human takeover: the bot stores but does not answer, until staff resume it
  const during = await api('POST', '/simulate', {
    phone_number_id: 'test_pn_1',
    from: phone,
    text: 'are you a robot?',
  });
  assert.equal(during.json.paused, true);
  assert.equal(during.json.reply, null);

  const resumed = await api('POST', `/admin/businesses/${businessId}/contacts/${phone}/resume-bot`);
  assert.equal(resumed.status, 200);
  assert.equal(resumed.json.automation_paused_until, null);

  const after = await api('POST', '/simulate', {
    phone_number_id: 'test_pn_1',
    from: phone,
    text: 'hello again',
  });
  assert.equal(typeof after.json.reply, 'string');
});

test('staff replies are blocked outside the window, for opt-outs and bad input', async () => {
  const closed = await api('POST', `/admin/businesses/${businessId}/messages`, {
    to: '919444444444',
    body: 'Are you there?',
  });
  assert.equal(closed.status, 409);
  assert.equal(closed.json.code, 'window_closed');

  const optedOut = await api('POST', `/admin/businesses/${businessId}/messages`, {
    to: '919111111111',
    body: 'Please come back',
  });
  assert.equal(optedOut.status, 409);
  assert.equal(optedOut.json.code, 'opted_out');

  assert.equal(
    (await api('POST', `/admin/businesses/${businessId}/messages`, { to: '919333333333', body: '   ' })).status,
    400,
  );
  assert.equal(
    (
      await api('POST', `/admin/businesses/${businessId}/messages`, {
        to: '919333333333',
        body: 'x'.repeat(4097),
      })
    ).status,
    400,
  );
});

test('approved templates can be sent outside the 24h window', async () => {
  const phone = '919666666666';
  const sent = await api('POST', `/admin/businesses/${businessId}/messages`, {
    to: phone,
    template: {
      name: 'appointment_reminder',
      language: 'en_US',
      params: ['Haircut', 'Glow Studio', '10:00'],
    },
  });
  assert.equal(sent.status, 202, sent.text);
  assert.equal(sent.json.kind, 'template');

  const outbox = await api('GET', '/admin/outbox?limit=100');
  const job = outbox.json.find((j) => j.kind === 'template' && j.to_phone === phone);
  assert.ok(job, 'a template job must be queued');
  const payload = JSON.parse(job.payload);
  assert.equal(payload.type, 'template');
  assert.equal(payload.template.name, 'appointment_reminder');
  assert.equal(payload.template.language.code, 'en_US');
  assert.equal(payload.template.components[0].parameters[0].text, 'Haircut');

  const contact = await api('GET', `/admin/businesses/${businessId}/contacts/${phone}`);
  assert.equal(contact.status, 200);
  assert.equal(contact.json.last_inbound_at, null, 'a template must not open the 24h window');
});

test('template sends are validated', async () => {
  const send = (extra) => api('POST', `/admin/businesses/${businessId}/messages`, { to: '919666666666', ...extra });

  assert.equal((await send({ template: { name: 'bad name!' } })).status, 400);
  assert.equal((await send({ template: { name: 'ok_name', language: 'not a lang' } })).status, 400);
  assert.equal((await send({ template: { name: 'ok_name', params: 'x' } })).status, 400);
  assert.equal((await send({ template: { name: 'ok_name', params: [''] } })).status, 400);
  assert.equal((await send({ template: { name: 'ok_name', params: new Array(11).fill('x') } })).status, 400);
  assert.equal((await send({ body: 'hi', template: { name: 'ok_name' } })).status, 400);
  assert.equal((await send({})).status, 400);
});

test('media is allowed inside the window and blocked outside it', async () => {
  // 919333333333 messaged the bot earlier in this file, so its window is open.
  const inside = await api('POST', `/admin/businesses/${businessId}/messages`, {
    to: '919333333333',
    media: { type: 'image', link: 'https://example.com/after.jpg', caption: 'Your new look' },
  });
  assert.equal(inside.status, 202, inside.text);
  assert.equal(inside.json.kind, 'media');

  const outside = await api('POST', `/admin/businesses/${businessId}/messages`, {
    to: '919666666666',
    media: { type: 'image', link: 'https://example.com/x.jpg' },
  });
  assert.equal(outside.status, 409);
  assert.equal(outside.json.code, 'window_closed');

  const send = (media) =>
    api('POST', `/admin/businesses/${businessId}/messages`, { to: '919333333333', media });
  assert.equal((await send({ type: 'gif', link: 'https://example.com/x.gif' })).status, 400);
  assert.equal((await send({ type: 'image', link: 'javascript:alert(1)' })).status, 400);
  assert.equal((await send({ type: 'image', link: 'https://x.test/a.jpg', id: 'abc' })).status, 400);
  assert.equal((await send({ type: 'image' })).status, 400);
  assert.equal((await send({ type: 'audio', link: 'https://x.test/a.mp3', caption: 'hi' })).status, 400);
  assert.equal(
    (await send({ type: 'image', link: 'https://x.test/a.jpg', filename: 'a.pdf' })).status,
    400,
  );
});

test('opted-out contacts cannot receive templates either', async () => {
  const res = await api('POST', `/admin/businesses/${businessId}/messages`, {
    to: '919111111111',
    template: { name: 'come_back', language: 'en_US' },
  });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, 'opted_out');
});

test('bookings expose server-side filters, counts and pagination', async () => {
  const counts = await api('GET', `/admin/businesses/${businessId}/bookings/counts`);
  assert.equal(counts.status, 200);
  assert.ok(counts.json.all >= 1);
  assert.ok(counts.json.cancelled >= 1);
  assert.equal(counts.json.all, counts.json.confirmed + counts.json.cancelled);

  const cancelled = await api('GET', `/admin/businesses/${businessId}/bookings?status=cancelled&limit=50`);
  assert.ok(cancelled.json.length >= 1);
  assert.ok(cancelled.json.every((booking) => booking.status === 'cancelled'));

  const upcoming = await api('GET', `/admin/businesses/${businessId}/bookings?status=confirmed&upcoming=1`);
  assert.ok(upcoming.json.every((booking) => booking.status === 'confirmed' && booking.start_ts >= Date.now()));

  const paged = await api('GET', `/admin/businesses/${businessId}/bookings?limit=1&offset=0`);
  assert.equal(paged.json.length, 1);
});

test('the inbox endpoint groups conversations with totals and pagination', async () => {
  const all = await api('GET', `/admin/businesses/${businessId}/conversations?limit=50`);
  assert.equal(all.status, 200);
  assert.ok(Array.isArray(all.json.items));
  assert.equal(typeof all.json.total, 'number');

  const row = all.json.items.find((conversation) => conversation.customer === '919333333333');
  assert.ok(row, 'the active customer must be present');
  assert.equal(typeof row.last_body, 'string');
  assert.ok(row.message_count >= 1);

  const paged = await api('GET', `/admin/businesses/${businessId}/conversations?limit=1&offset=0`);
  assert.equal(paged.json.items.length, 1);
  assert.ok(paged.json.total >= 1);
});



test('outbox is observable and a missing job is a 404', async () => {
  assert.equal((await api('GET', '/admin/outbox')).status, 200);
  assert.equal((await api('POST', '/admin/outbox/999999/retry')).status, 404);
});

test('webhook verification and delivery receipts', async () => {
  const ok = await fetch(
    `${base()}/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(process.env.VERIFY_TOKEN)}&hub.challenge=42`,
  );
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '42');

  const bad = await fetch(`${base()}/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42`);
  assert.equal(bad.status, 403);

  const receipt = await api(
    'POST',
    '/webhook',
    {
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: 'test_pn_1' },
                statuses: [{ id: 'wamid.unknown', status: 'read' }],
              },
            },
          ],
        },
      ],
    },
    { key: null },
  );
  assert.equal(receipt.status, 200);
});

test('metrics expose counters and scheduling gauges', async () => {
  const res = await api('GET', '/metrics', undefined, { key: null });
  assert.equal(res.status, 200);
  assert.match(res.text, /wa_bot_/);
  assert.match(res.text, /wa_bot_(resources|hours|waitlist|contacts)/);
});

test('unknown routes return JSON 404', async () => {
  const res = await api('GET', '/nope');
  assert.equal(res.status, 404);
  assert.deepEqual(res.json, { error: 'not found' });
});

test('inbound phone numbers are normalised so staff can reply to + prefixed input', async () => {
  // Use its own business so this test cannot leak contacts into the main tenant.
  const created = await api('POST', '/admin/businesses', {
    name: 'Normalise Salon',
    phone_number_id: 'test_pn_normalise',
    services: [{ name: 'Trim', minutes: 30 }],
    timezone: 'Asia/Kolkata',
  });
  assert.equal(created.status, 201, created.text);
  const id = created.json.id;

  const phone = '919555555555';
  const inbound = await api('POST', '/simulate', {
    phone_number_id: 'test_pn_normalise',
    from: `+${phone}`,
    text: 'hi there',
  });
  assert.equal(inbound.status, 200);

  const contacts = await api('GET', `/admin/businesses/${id}/contacts`);
  assert.ok(contacts.json.some((contact) => contact.phone === phone), 'contact must be stored as digits');

  const sent = await api('POST', `/admin/businesses/${id}/messages`, {
    to: `+${phone}`,
    body: 'hello from staff',
  });
  assert.equal(sent.status, 202, sent.text);
});

// ---------------------------------------------------------------------------
// Web-chat bookings: a public chat confirmation becomes a real booking row.
// ---------------------------------------------------------------------------

let chatSeq = 0;

async function chatSalon() {
  chatSeq += 1;
  const created = await api('POST', '/admin/businesses', {
    name: 'Chat Salon',
    phone_number_id: `test_pn_chat_${chatSeq}`,
    services: [
      { name: 'Haircut', minutes: 30, price_cents: 2500 },
      { name: 'Beard trim', minutes: 15, price_cents: 500 },
    ],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    timezone: 'Asia/Kolkata',
  });
  assert.equal(created.status, 201, created.text);
  return created.json.id;
}

test('a web-chat booking becomes a real, priced booking in the dashboard', async () => {
  const id = await chatSalon();
  const body = {
    service: 'Haircut',
    date: '2030-01-07',
    minutes: 10 * 60,
    name: 'Asha Rao',
    phone: '+91 98765 43210',
  };
  const created = await api('POST', `/admin/businesses/${id}/bookings`, body);
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.status, 'confirmed');
  assert.equal(created.json.source, 'chat');
  assert.equal(created.json.customer, '919876543210');
  assert.equal(created.json.price_cents, 2500);
  assert.equal(created.json.end_ts - created.json.start_ts, 30 * 60000);
  assert.match(created.json.reference, /^CS-[A-Z0-9]{6}$/);

  const list = await api('GET', `/admin/businesses/${id}/bookings?limit=50`);
  assert.ok(list.json.some((row) => row.id === created.json.id), 'booking must appear in the dashboard list');

  const contacts = await api('GET', `/admin/businesses/${id}/contacts`);
  assert.ok(
    contacts.json.some((contact) => contact.phone === '919876543210' && contact.name === 'Asha Rao'),
    'the customer becomes a contact with their name',
  );

  // Retrying the same request is the same booking, not a duplicate.
  const retry = await api('POST', `/admin/businesses/${id}/bookings`, body);
  assert.equal(retry.status, 200);
  assert.equal(retry.json.id, created.json.id);

  // The export carries the reference and the channel for reconciliation.
  const csv = await api('GET', `/admin/businesses/${id}/bookings.csv`);
  assert.equal(csv.status, 200);
  assert.match(csv.text.split('\n')[0], /reference,source/);
  assert.ok(csv.text.includes(created.json.reference));
  assert.ok(csv.text.split('\n')[1].includes(',chat'));
});

test('web-chat bookings are validated and never double-book a slot', async () => {
  const id = await chatSalon();
  const base = {
    service: 'Haircut',
    date: '2030-01-08',
    minutes: 10 * 60,
    name: 'Sam',
    phone: '919876500001',
  };

  assert.equal((await api('POST', `/admin/businesses/${id}/bookings`, { ...base, service: 'Nope' })).status, 400);
  assert.equal((await api('POST', `/admin/businesses/${id}/bookings`, { ...base, phone: '123' })).status, 400);
  assert.equal((await api('POST', `/admin/businesses/${id}/bookings`, { ...base, date: '2030-02-30' })).status, 400);
  assert.equal((await api('POST', `/admin/businesses/${id}/bookings`, { ...base, minutes: 2000 })).status, 400);
  assert.equal((await api('POST', `/admin/businesses/${id}/bookings`, { ...base, name: '   ' })).status, 400);
  assert.equal((await api('POST', `/admin/businesses/${id}/bookings`, base, { key: null })).status, 401);

  const first = await api('POST', `/admin/businesses/${id}/bookings`, base);
  assert.equal(first.status, 201, first.text);

  const clash = await api('POST', `/admin/businesses/${id}/bookings`, { ...base, phone: '919876500002' });
  assert.equal(clash.status, 409);
  assert.ok(Array.isArray(clash.json.slots));
  assert.ok(!clash.json.slots.includes(10 * 60), 'the taken time must not be offered again');

  assert.equal((await api('POST', '/admin/businesses/999999/bookings', base)).status, 404);
});
