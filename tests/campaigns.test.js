// Campaign upgrades: CSV contact import, per-recipient template variables and
// scheduled sends. Exercises the real HTTP API and the outbox rows it creates.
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
const { parseCsvTable } = await import('../src/csv.js');
const { resolveTemplateParams, hasTemplateVariables } = await import('../src/contacts-import.js');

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

let businessId = null;
let phoneNumberId = 'camp_pn_1';

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Campaign Salon',
    phone_number_id: phoneNumberId,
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
  await db.prepare('update businesses set wa_token=? where id=?').run('test-token', businessId);
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise((resolve) => server.close(resolve));
});

test('parseCsvTable handles quotes, BOM and blank lines', async () => {
  const table = parseCsvTable('\uFEFFPhone, Name ,City\r\n919000000010,"Doe, Jane",Pune\r\n\r\n919000000011,Sam,"Mumbai""West"""\r\n');
  assert.deepEqual(table.headers, ['phone', 'name', 'city']);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].name, 'Doe, Jane');
  assert.equal(table.rows[1].city, 'Mumbai"West"');
  assert.throws(() => parseCsvTable('phone\n"unterminated'), /unterminated/);
  assert.throws(() => parseCsvTable('phone,phone\n1,2'), /duplicate/);
});

test('template variable helpers resolve known and unknown placeholders', async () => {
  assert.equal(hasTemplateVariables(['Hello {{name}}']), true);
  assert.equal(hasTemplateVariables(['Glow Studio']), false);
  assert.deepEqual(resolveTemplateParams(['Hi {{name}}', '{{city}} only', 'static'], { name: 'Asha', city: ' Pune ' }), [
    'Hi Asha',
    'Pune only',
    'static',
  ]);
  assert.deepEqual(resolveTemplateParams(['Hi {{missing}}'], {}), ['Hi']);
});

test('CSV import creates and updates contacts with tags and attributes', async () => {
  const csv = [
    'phone,name,tags,opt_in,city,birthday',
    '919000000010,Asha,"vip;repeat",yes,Pune,1990-04-12',
    '919000000011,Ravi,new,yes,Delhi,',
    '123,Short,yes,yes,Nowhere,',
    '919000000010,Duplicate,yes,yes,Pune,',
    '919000000012,Not Opted,yes,no,Mumbai,',
  ].join('\n');
  const imported = await api('POST', `/admin/businesses/${businessId}/contacts/import`, { csv });
  assert.equal(imported.status, 201, imported.text);
  assert.equal(imported.json.total, 5);
  assert.equal(imported.json.created, 2);
  assert.equal(imported.json.updated, 0);
  assert.equal(imported.json.skipped, 3);
  assert.deepEqual(imported.json.attribute_columns, ['city', 'birthday']);
  assert.equal(imported.json.tags_added, 3);

  const asha = await api('GET', `/admin/businesses/${businessId}/contacts/919000000010`);
  assert.equal(asha.status, 200);
  assert.equal(asha.json.name, 'Asha');
  assert.deepEqual(asha.json.attributes, { city: 'Pune', birthday: '1990-04-12' });
  assert.deepEqual(asha.json.tags.sort(), ['repeat', 'vip']);

  // Re-import updates name and merges attributes, keeping existing tags.
  const second = await api('POST', `/admin/businesses/${businessId}/contacts/import`, {
    csv: 'phone,name,tags,opt_in,city,plan\n919000000010,Asha K,premium,yes,Pune,gold\n',
  });
  assert.equal(second.status, 201, second.text);
  assert.equal(second.json.updated, 1);
  const updated = await api('GET', `/admin/businesses/${businessId}/contacts/919000000010`);
  assert.equal(updated.json.name, 'Asha K');
  assert.equal(updated.json.attributes.birthday, '1990-04-12');
  assert.equal(updated.json.attributes.plan, 'gold');
  assert.ok(updated.json.tags.includes('vip'));
  assert.ok(updated.json.tags.includes('premium'));

  const bad = await api('POST', `/admin/businesses/${businessId}/contacts/import`, { csv: 'name,city\nAsha,Pune\n' });
  assert.equal(bad.status, 400);
  const empty = await api('POST', `/admin/businesses/${businessId}/contacts/import`, { csv: '' });
  assert.equal(empty.status, 400);
});

test('broadcast resolves per-recipient variables into each outbox payload', async () => {
  // Both contacts must have messaged the business to be reachable.
  for (const phone of ['919000000010', '919000000011']) {
    const sim = await api('POST', '/simulate', { phone_number_id: phoneNumberId, from: phone, text: 'hello' });
    assert.equal(sim.status, 200, sim.text);
  }
  const created = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    name: 'Personalised offer',
    template: { name: 'offer', language: 'en_US', params: ['Hi {{name}}', '{{city}} exclusive'] },
    phones: ['919000000010', '919000000011'],
  });
  assert.equal(created.status, 201, created.text);
  const id = created.json.id;
  const recipients = await db.prepare('select * from broadcast_recipients where broadcast_id=? order by id').all(id);
  assert.equal(recipients.length, 2);
  const payloads = await Promise.all(recipients.map(async (row) => JSON.parse((await db.prepare('select payload from outbox where id=?').get(row.outbox_id)).payload)));
  const bodies = payloads.map((p) => p.template.components[0].parameters.map((x) => x.text));
  assert.deepEqual(bodies, [
    ['Hi Asha K', 'Pune exclusive'],
    ['Hi Ravi', 'Delhi exclusive'],
  ]);
  const vars = recipients.map((row) => JSON.parse(row.vars));
  assert.equal(vars[0].name, 'Asha K');
  assert.equal(vars[1].city, 'Delhi');
});

test('broadcast scheduling delays outbox rows and validates the time', async () => {
  const past = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template: { name: 'offer', language: 'en_US', params: ['static'] },
    phones: ['919000000010'],
    scheduled_at: Date.now() - 1000,
  });
  assert.equal(past.status, 400);
  const far = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template: { name: 'offer', language: 'en_US', params: ['static'] },
    phones: ['919000000010'],
    scheduled_at: Date.now() + 40 * 24 * 3600 * 1000,
  });
  assert.equal(far.status, 400);
  const bad = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template: { name: 'offer', language: 'en_US', params: ['static'] },
    phones: ['919000000010'],
    scheduled_at: 'not-a-date',
  });
  assert.equal(bad.status, 400);

  const when = Date.now() + 3600 * 1000;
  const created = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    name: 'Later',
    template: { name: 'offer', language: 'en_US', params: ['static'] },
    phones: ['919000000010'],
    scheduled_at: when,
  });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.scheduled_at, when);
  assert.equal(created.json.status, 'queued');
  const recipient = await db.prepare('select * from broadcast_recipients where broadcast_id=?').get(created.json.id);
  const job = await db.prepare('select * from outbox where id=?').get(recipient.outbox_id);
  assert.ok(job.next_attempt_at >= when, `expected >= ${when}, got ${job.next_attempt_at}`);
  assert.ok(job.next_attempt_at < when + 5000);
});
