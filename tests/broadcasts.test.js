// Broadcast campaigns over the real HTTP API: audience filtering, durable
// fan-out through the outbox, consent rechecks and cancellation.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-0123456789';
process.env.VERIFY_TOKEN = 'test-verify-token-0123456789';
process.env.OLLAMA_HOST = 'http://127.0.0.1:1';
process.env.BROADCAST_STAGGER_MS = '1';

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { server } = await import('../src/server.js');
const { default: db } = await import('../src/db-async.js');
const { runOnce } = await import('../src/worker.js');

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

const template = {
  name: 'diwali_offer',
  language: 'en_US',
  params: ['Glow Studio', '20% off'],
};

let businessId = null;

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Broadcast Salon',
    phone_number_id: 'bc_pn_1',
    info: 'Test info',
    services: [{ name: 'Haircut', minutes: 30 }],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    timezone: 'Asia/Kolkata',
  });
  assert.equal(created.status, 201, created.text);
  businessId = created.json.id;
  // The worker only calls the Graph API when the business has a token.
  await db.prepare('update businesses set wa_token=? where id=?').run('test-token', businessId);

  // Two reachable contacts, one contact that later opts out.
  for (const phone of ['919000000001', '919000000002', '919000000003']) {
    const sim = await api('POST', '/simulate', {
      phone_number_id: 'bc_pn_1',
      from: phone,
      text: 'hello',
    });
    assert.equal(sim.status, 200, sim.text);
  }

  const optedOut = await api('POST', `/admin/businesses/${businessId}/contacts/919000000002/opt-out`, {
    opted_out: true,
  });
  assert.equal(optedOut.status, 200, optedOut.text);
});

after(async () => new Promise((resolve) => server.close(resolve)));

test('the audience excludes opted-out contacts', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}/broadcasts/audience`);
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.total, 2);
});

test('a campaign fans out one durable template job per recipient', async () => {
  const res = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    name: 'Diwali 2026',
    template,
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.name, 'Diwali 2026');
  assert.equal(res.json.status, 'queued');
  assert.equal(res.json.total, 2);
  assert.equal(res.json.queued, 2);

  const recipients = await api(
    'GET',
    `/admin/businesses/${businessId}/broadcasts/${res.json.id}/recipients`,
  );
  assert.equal(recipients.status, 200);
  assert.deepEqual(
    recipients.json.map((r) => r.phone).sort(),
    ['919000000001', '919000000003'],
  );
  assert.ok(recipients.json.every((r) => r.status === 'queued' && r.outbox_id));

  for (const recipient of recipients.json) {
    const job = await db.prepare('select * from outbox where id=?').get(recipient.outbox_id);
    assert.equal(job.kind, 'template');
    assert.equal(job.to_phone, recipient.phone);
    const meta = JSON.parse(job.meta);
    assert.equal(meta.broadcastId, res.json.id);
    assert.equal(meta.recipientId, recipient.id);
    const payload = JSON.parse(job.payload);
    assert.equal(payload.template.name, 'diwali_offer');
    assert.equal(payload.template.components[0].parameters[1].text, '20% off');
  }

  const list = await api('GET', `/admin/businesses/${businessId}/broadcasts`);
  assert.equal(list.status, 200);
  assert.equal(list.json[0].id, res.json.id);
  assert.equal(list.json[0].sent, 0);

  // Stop this campaign so later tests start from a clean outbox.
  const stopped = await api(
    'POST',
    `/admin/businesses/${businessId}/broadcasts/${res.json.id}/cancel`,
  );
  assert.equal(stopped.status, 200, stopped.text);
});

test('explicit phones are normalised, deduped and consent-checked', async () => {
  const res = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    phones: ['+91 90000 00001', '919000000001', '919000000002', 'not-a-phone'],
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.total, 1);
  const recipients = await api(
    'GET',
    `/admin/businesses/${businessId}/broadcasts/${res.json.id}/recipients`,
  );
  assert.deepEqual(
    recipients.json.map((r) => r.phone),
    ['919000000001'],
  );

  const stopped = await api(
    'POST',
    `/admin/businesses/${businessId}/broadcasts/${res.json.id}/cancel`,
  );
  assert.equal(stopped.status, 200, stopped.text);
});

test('campaign input is validated and an empty audience is a conflict', async () => {
  const invalid = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template: { name: 'bad name!' },
  });
  assert.equal(invalid.status, 400);

  const none = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    phones: ['919000000002'],
  });
  assert.equal(none.status, 409);
});

test('cancelling stops every pending send for that campaign only', async () => {
  const active = await api('POST', `/admin/businesses/${businessId}/broadcasts`, { template });
  assert.equal(active.status, 201, active.text);

  const cancelled = await api(
    'POST',
    `/admin/businesses/${businessId}/broadcasts/${active.json.id}/cancel`,
  );
  assert.equal(cancelled.status, 200, cancelled.text);
  assert.equal(cancelled.json.status, 'cancelled');
  assert.equal(cancelled.json.queued, 0);
  assert.equal(cancelled.json.skipped, active.json.total);

  const recipients = await api(
    'GET',
    `/admin/businesses/${businessId}/broadcasts/${active.json.id}/recipients`,
  );
  assert.ok(recipients.json.every((r) => r.status === 'skipped'));
  for (const recipient of recipients.json) {
    const job = await db.prepare('select * from outbox where id=?').get(recipient.outbox_id);
    assert.equal(job.status, 'dead');
    assert.equal(job.last_error, 'broadcast cancelled');
  }

  const again = await api(
    'POST',
    `/admin/businesses/${businessId}/broadcasts/${active.json.id}/cancel`,
  );
  assert.equal(again.status, 409);
});

test('the worker marks recipients sent and finishes the campaign', async () => {
  const created = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    phones: ['919000000001', '919000000003'],
  });
  assert.equal(created.status, 201, created.text);

  const sentIds = [];
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.type, 'template');
    sentIds.push(body.to);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ messages: [{ id: `wamid.bc.${sentIds.length}` }] }),
    };
  };

  const processed = await runOnce({ limit: 20, now: Date.now() + 60_000 });
  assert.equal(processed, 2);
  assert.deepEqual(sentIds.sort(), ['919000000001', '919000000003']);

  const recipients = await api(
    'GET',
    `/admin/businesses/${businessId}/broadcasts/${created.json.id}/recipients`,
  );
  assert.ok(recipients.json.every((r) => r.status === 'sent' && r.error === null));

  const broadcast = await api(
    'GET',
    `/admin/businesses/${businessId}/broadcasts/${created.json.id}`,
  );
  assert.equal(broadcast.json.status, 'finished');
  assert.equal(broadcast.json.sent, 2);
  assert.ok(broadcast.json.finished_at);
});

test('a contact who opts out mid-campaign is skipped, not messaged', async () => {
  const created = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    phones: ['919000000001', '919000000003'],
  });
  assert.equal(created.status, 201, created.text);

  const optOut = await api('POST', `/admin/businesses/${businessId}/contacts/919000000003/opt-out`, {
    opted_out: true,
  });
  assert.equal(optOut.status, 200, optOut.text);

  const sentTo = [];
  globalThis.fetch = async (_url, options) => {
    sentTo.push(JSON.parse(options.body).to);
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ messages: [{ id: `wamid.bc2.${sentTo.length}` }] }),
    };
  };

  await runOnce({ limit: 20, now: Date.now() + 60_000 });
  assert.deepEqual(sentTo, ['919000000001']);

  const recipients = await api(
    'GET',
    `/admin/businesses/${businessId}/broadcasts/${created.json.id}/recipients`,
  );
  const byPhone = Object.fromEntries(recipients.json.map((r) => [r.phone, r]));
  assert.equal(byPhone['919000000001'].status, 'sent');
  assert.equal(byPhone['919000000003'].status, 'skipped');
  assert.match(byPhone['919000000003'].error, /opted out/);

  const broadcast = await api(
    'GET',
    `/admin/businesses/${businessId}/broadcasts/${created.json.id}`,
  );
  assert.equal(broadcast.json.status, 'finished');
});

test('a data-driven segment becomes a campaign audience', async () => {
  const segments = await api('GET', `/admin/businesses/${businessId}/segments`);
  assert.equal(segments.status, 200, segments.text);
  const fresh = segments.json.find((row) => row.key === 'new_30');
  assert.ok(fresh && fresh.count >= 1, 'reachable contacts are in the new-contacts segment');

  const res = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    segment: 'new_30',
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.total, fresh.count);
  assert.equal(JSON.parse(res.json.audience).type, 'segment');

  const bad = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    segment: 'not_a_segment',
  });
  assert.equal(bad.status, 400);
});
