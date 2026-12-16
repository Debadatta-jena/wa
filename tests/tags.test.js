// Contact tags: validation, per-contact replacement, tag listing and
// tag-targeted broadcast campaigns (consent still wins over segmentation).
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
const { normalizeTag, parseTagList } = await import('../src/tags.js');

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const KEY = 'test-admin-key-0123456789';

async function api(method, path, body) {
  const headers = { 'x-api-key': KEY };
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

const template = { name: 'vip_offer', language: 'en_US', params: ['Glow Studio'] };

let businessId = null;

const setTags = (phone, tags) =>
  api('PUT', `/admin/businesses/${businessId}/contacts/${phone}/tags`, { tags });

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Tags Salon',
    phone_number_id: 'tags_pn_1',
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

  for (const phone of ['919100000001', '919100000002', '919100000003', '919100000004']) {
    const sim = await api('POST', '/simulate', {
      phone_number_id: 'tags_pn_1',
      from: phone,
      text: 'hello',
    });
    assert.equal(sim.status, 200, sim.text);
  }

  assert.equal((await setTags('919100000001', ['VIP'])).status, 200);
  assert.equal((await setTags('919100000002', ['VIP', 'repeat customer'])).status, 200);
  assert.equal((await setTags('919100000003', ['vip'])).status, 200);

  const optOut = await api(
    'POST',
    `/admin/businesses/${businessId}/contacts/919100000003/opt-out`,
    { opted_out: true },
  );
  assert.equal(optOut.status, 200, optOut.text);
});

after(() => new Promise((resolve) => server.close(resolve)));

test('tags are normalised, deduped and validated', async () => {
  assert.equal(normalizeTag('  Repeat   Customer '), 'repeat customer');

  const replaced = await setTags('919100000004', ['  New  Lead ', 'new lead', '']);
  assert.equal(replaced.status, 200, replaced.text);
  assert.deepEqual(replaced.json.tags, ['new lead']);

  assert.equal((await setTags('919100000004', ['ok', 'bad!tag'])).status, 400);
  assert.equal((await setTags('919100000004', 'vip')).status, 400);
  assert.equal((await setTags('919100000004', [42])).status, 400);
  assert.equal(
    (await setTags('919100000004', Array.from({ length: 21 }, (_, i) => `tag${i}`))).status,
    400,
  );

  // Replacing with an empty list clears every tag.
  const cleared = await setTags('919100000004', []);
  assert.equal(cleared.status, 200, cleared.text);
  assert.deepEqual(cleared.json.tags, []);
});

test('the contacts API returns tags and filters by one', async () => {
  const all = await api('GET', `/admin/businesses/${businessId}/contacts?limit=50`);
  assert.equal(all.status, 200, all.text);
  const byPhone = Object.fromEntries(all.json.map((contact) => [contact.phone, contact]));
  assert.deepEqual(byPhone['919100000001'].tags, ['vip']);
  assert.deepEqual(byPhone['919100000002'].tags, ['repeat customer', 'vip']);
  assert.deepEqual(byPhone['919100000004'].tags, []);

  const vip = await api('GET', `/admin/businesses/${businessId}/contacts?tag=vip`);
  assert.equal(vip.status, 200, vip.text);
  assert.deepEqual(
    vip.json.map((contact) => contact.phone).sort(),
    ['919100000001', '919100000002', '919100000003'],
  );

  const one = await api('GET', `/admin/businesses/${businessId}/contacts/919100000002`);
  assert.deepEqual(one.json.tags, ['repeat customer', 'vip']);
});

test('the tag list reports total and reachable audiences', async () => {
  const res = await api('GET', `/admin/businesses/${businessId}/tags`);
  assert.equal(res.status, 200, res.text);
  const byTag = Object.fromEntries(res.json.map((row) => [row.tag, row]));
  assert.equal(byTag.vip.contacts, 3);
  assert.equal(byTag.vip.reachable, 2, 'the opted-out tagged contact is not reachable');
  assert.equal(byTag['repeat customer'].contacts, 1);
});

test('a tag-targeted campaign reaches only opted-in tagged contacts', async () => {
  const res = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    name: 'VIP only',
    template,
    tags: ['vip'],
  });
  assert.equal(res.status, 201, res.text);
  assert.equal(res.json.total, 2);
  assert.deepEqual(JSON.parse(res.json.audience), { type: 'tags', tags: ['vip'] });

  const recipients = await api(
    'GET',
    `/admin/businesses/${businessId}/broadcasts/${res.json.id}/recipients`,
  );
  assert.deepEqual(
    recipients.json.map((row) => row.phone).sort(),
    ['919100000001', '919100000002'],
  );

  // Several tags use OR semantics.
  const multi = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    tags: ['repeat customer'],
  });
  assert.equal(multi.status, 201, multi.text);
  assert.equal(multi.json.total, 1);

  // Clean up so dead-job/outbox state does not leak between files.
  for (const id of [res.json.id, multi.json.id]) {
    const stopped = await api(
      'POST',
      `/admin/businesses/${businessId}/broadcasts/${id}/cancel`,
    );
    assert.equal(stopped.status, 200, stopped.text);
  }
});

test('invalid or empty tag audiences are rejected', async () => {
  const both = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    tags: ['vip'],
    phones: ['919100000001'],
  });
  assert.equal(both.status, 400);

  const empty = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    tags: [],
  });
  assert.equal(empty.status, 400);

  const badTag = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    tags: ['bad!tag'],
  });
  assert.equal(badTag.status, 400);

  const nobody = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    template,
    tags: ['unused'],
  });
  assert.equal(nobody.status, 409);
});

test('parseTagList reports a friendly error for non-arrays', () => {
  assert.deepEqual(parseTagList([' A ', 'a']), { tags: ['a'] });
  assert.ok(parseTagList('vip').error);
  assert.ok(parseTagList(['x'.repeat(41)]).error);
  assert.deepEqual(parseTagList(undefined), { tags: [] });
});
