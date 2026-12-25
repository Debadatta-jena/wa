// RAG knowledge base, keyword flows and human handoff in the bot pipeline.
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
const bot = await import('../src/bot.js');
const { retrieveKnowledge, tokenize, confidenceThreshold } = await import('../src/knowledge.js');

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

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Assistant Salon',
    phone_number_id: 'asst_pn_1',
    info: 'Hair and skin studio',
    services: [{ name: 'Haircut', minutes: 30, price_cents: 2000 }],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    timezone: 'Asia/Kolkata',
  });
  assert.equal(created.status, 201, created.text);
  businessId = created.json.id;
  await db.prepare(
    'insert into hours(business_id,resource_id,weekday,opens,closes) values(?,null,1,540,1080)',
  ).run(businessId);
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise((resolve) => server.close(resolve));
});

test('tokenize and confidence scoring are deterministic', async () => {
  assert.deepEqual(tokenize('What are your opening hours?'), ['open', 'hour']);
  const threshold = confidenceThreshold({ RAG_CONFIDENCE_THRESHOLD: '0.7' });
  assert.equal(threshold, 0.7);
  assert.equal(confidenceThreshold({}), 0.45);
  assert.equal(confidenceThreshold({ RAG_CONFIDENCE_THRESHOLD: 'nope' }), 0.45);
});

test('knowledge CRUD validates input', async () => {
  const bad = await api('POST', `/admin/businesses/${businessId}/knowledge`, { question: '', answer: 'x' });
  assert.equal(bad.status, 400);
  const created = await api('POST', `/admin/businesses/${businessId}/knowledge`, {
    question: 'What are your opening hours?',
    answer: 'We are open Monday to Saturday, 9:00-18:00.',
    keywords: 'hours, open, timing',
  });
  assert.equal(created.status, 201, created.text);
  assert.deepEqual(created.json.keywords, ['hours', 'open', 'timing']);

  const list = await api('GET', `/admin/businesses/${businessId}/knowledge`);
  assert.equal(list.json.length, 1);

  const patched = await api('PATCH', `/admin/businesses/${businessId}/knowledge/${created.json.id}`, {
    answer: 'Open Mon-Sat, 9 to 6.',
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.json.answer, 'Open Mon-Sat, 9 to 6.');
  assert.deepEqual(patched.json.keywords, ['hours', 'open', 'timing']);

  const { best, confidence } = await retrieveKnowledge(businessId, 'what are your opening hours?');
  assert.equal(best.id, created.json.id);
  assert.equal(confidence, 1);
  const unrelated = await retrieveKnowledge(businessId, 'do you sell unicorns');
  assert.equal(unrelated.confidence, 0);
});

test('a confident knowledge answer is returned by the bot without an LLM', async () => {
  const business = await db.prepare('select * from businesses where id=?').get(businessId);
  await db.prepare(
    "insert into conversation_state(business_id,customer,assigned_user_id,status,created_at,updated_at) values(?,?,?, 'open', ?, ?)",
  ).run(businessId, '919000000030', 7, Date.now(), Date.now());

  const reply = await bot.handle(business, '919000000030', 'what are your opening hours?');
  assert.equal(reply, 'Open Mon-Sat, 9 to 6.');
  const state = await db
    .prepare('select * from conversation_state where business_id=? and customer=?')
    .get(businessId, '919000000030');
  assert.equal(state.status, 'open', 'confident answer must not hand off');
  assert.equal(state.assigned_user_id, 7);
  const notes = await db.prepare('select * from conversation_notes where business_id=? and customer=?').all(businessId, '919000000030');
  assert.equal(notes.length, 0);
});

test('a low-confidence question hands off to a human and keeps the assignee', async () => {
  const business = await db.prepare('select * from businesses where id=?').get(businessId);
  const reply = await bot.handle(business, '919000000030', 'do you sell unicorns?');
  assert.match(reply, /team member/i);
  const state = await db
    .prepare('select * from conversation_state where business_id=? and customer=?')
    .get(businessId, '919000000030');
  assert.equal(state.status, 'pending');
  assert.equal(state.assigned_user_id, 7, 'handoff must not drop the assignee');
  const notes = await db.prepare('select * from conversation_notes where business_id=? and customer=?').all(businessId, '919000000030');
  assert.equal(notes.length, 1);
  assert.match(notes[0].body, /^Bot handoff: No confident answer/);
  // The handoff is internal: no customer-facing outbox row was created by bot.handle.
  const outbox = await db.prepare('select count(*) as c from outbox where business_id=?').get(businessId);
  assert.equal(outbox.c, 0);
});

test('keyword flows reply deterministically with buttons and can be disabled', async () => {
  const bad = await api('POST', `/admin/businesses/${businessId}/flows`, {
    name: 'Bad',
    keywords: [],
    steps: [{ body: 'x' }],
  });
  assert.equal(bad.status, 400);
  const tooLong = await api('POST', `/admin/businesses/${businessId}/flows`, {
    name: 'Too long',
    keywords: ['hi'],
    steps: [{ body: 'x', buttons: ['This button title is far too long'] }],
  });
  assert.equal(tooLong.status, 400);

  const created = await api('POST', `/admin/businesses/${businessId}/flows`, {
    name: 'Menu',
    keywords: ['menu', 'price list'],
    steps: [
      { body: 'Here is our service menu.' },
      { body: 'Haircut - 20 USD', buttons: ['Book now', 'Talk to us'] },
    ],
  });
  assert.equal(created.status, 201, created.text);
  const flowId = created.json.id;
  assert.equal(created.json.active, true);

  const business = await db.prepare('select * from businesses where id=?').get(businessId);
  const ctx = {};
  const reply = await bot.handle(business, '919000000031', 'Can I see the menu please?', ctx);
  assert.match(reply, /Here is our service menu\./);
  assert.match(reply, /Haircut - 20 USD/);
  assert.deepEqual(ctx.quickReplies.map((r) => r.title), ['Book now', 'Talk to us']);

  // "price list" also triggers; booking intent still goes to the booking flow.
  const ctx2 = {};
  await bot.handle(business, '919000000031', 'price list', ctx2);
  assert.equal(ctx2.quickReplies.length, 2);

  const disabled = await api('PATCH', `/admin/businesses/${businessId}/flows/${flowId}`, { active: false });
  assert.equal(disabled.status, 200, disabled.text);
  assert.equal(disabled.json.active, false);
  const ctx3 = {};
  const afterDisable = await bot.handle(business, '919000000031', 'menu please', ctx3);
  assert.equal(ctx3.quickReplies, undefined);
  assert.doesNotMatch(afterDisable, /Here is our service menu/);

  const removed = await api('DELETE', `/admin/businesses/${businessId}/flows/${flowId}`);
  assert.equal(removed.status, 200);
  const missing = await api('DELETE', `/admin/businesses/${businessId}/flows/${flowId}`);
  assert.equal(missing.status, 404);
});
