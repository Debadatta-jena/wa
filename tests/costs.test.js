// Meta usage/cost tracking: successful real sends record one cost row with the
// configured category rate; demo sends and duplicate records do not.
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
const { configuredRates, recordMessageCost, usageSummary } = await import('../src/costs.js');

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
    name: 'Cost Salon',
    phone_number_id: 'cost_pn_1',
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
  await db.prepare('update businesses set wa_token=? where id=?').run('meta-token', businessId);
  await db.prepare(
    `insert into message_templates(business_id,name,language,category,body_text,param_count,status,created_at,updated_at)
     values(?,?,?,?,?,?,?,?,?)`,
  ).run(businessId, 'promo', 'en_US', 'MARKETING', 'Hello {{1}}', 1, 'approved', Date.now(), Date.now());
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise((resolve) => server.close(resolve));
});

test('configuredRates ignores missing or invalid values', async () => {
  const rates = configuredRates({ META_RATE_MARKETING_USD: '0.05', META_RATE_UTILITY_USD: '-1', META_RATE_SERVICE_USD: 'abc' });
  assert.equal(rates.marketing, 0.05);
  assert.equal(rates.utility, 0);
  assert.equal(rates.service, 0);
  assert.equal(rates.authentication, 0);
});

test('successful sends record usage by category; demo sends do not', async () => {
  process.env.META_RATE_MARKETING_USD = '0.05';
  process.env.META_RATE_UTILITY_USD = '0.02';
  process.env.META_RATE_SERVICE_USD = '0';

  const sim = await api('POST', '/simulate', { phone_number_id: 'cost_pn_1', from: '919000000020', text: 'hello' });
  assert.equal(sim.status, 200, sim.text);
  // Drain the bot's demo-mode reply: no Graph call, no cost row.
  await runOnce({ limit: 20 });
  await runOnce({ limit: 20 });
  let usage = await api('GET', `/admin/businesses/${businessId}/usage`);
  assert.equal(usage.status, 200, usage.text);
  assert.equal(usage.json.total_messages, 0);

  // Queue a marketing campaign; Graph accepts and returns a wamid.
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://graph.facebook.com') && init?.method === 'POST') {
      return new Response(JSON.stringify({ messages: [{ id: `wamid.cost.${Math.random()}` }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return realFetch(url, init);
  };
  const created = await api('POST', `/admin/businesses/${businessId}/broadcasts`, {
    name: 'Cost campaign',
    template: { name: 'promo', language: 'en_US', params: ['Hi {{name}}'] },
    phones: ['919000000020'],
  });
  assert.equal(created.status, 201, created.text);
  await runOnce({ limit: 20 });

  usage = await api('GET', `/admin/businesses/${businessId}/usage`);
  assert.equal(usage.json.total_messages, 1);
  const marketing = usage.json.categories.find((c) => c.category === 'marketing');
  assert.equal(marketing.messages, 1);
  assert.equal(marketing.cost_micros, 50_000);
  assert.equal(usage.json.total_cost_usd, 0.05);
  assert.equal(usage.json.rates_configured, true);

  // Window filters apply; a window in the past has no sends.
  const past = await api('GET', `/admin/businesses/${businessId}/usage?from=1&to=2`);
  assert.equal(past.json.total_messages, 0);
  const bad = await api('GET', `/admin/businesses/${businessId}/usage?from=nope`);
  assert.equal(bad.status, 400);
});

test('recordMessageCost is idempotent per outbox job and utility uses its own rate', async () => {
  const first = await recordMessageCost({
    businessId,
    outboxId: 999001,
    category: 'utility',
    phone: '919000000020',
    env: { META_RATE_UTILITY_USD: '0.02' },
  });
  assert.equal(first.recorded, true);
  assert.equal(first.rate_micros, 20_000);
  const again = await recordMessageCost({
    businessId,
    outboxId: 999001,
    category: 'utility',
    phone: '919000000020',
    env: { META_RATE_UTILITY_USD: '0.02' },
  });
  assert.equal(again.recorded, false);
  const summary = await usageSummary(businessId, { env: { META_RATE_UTILITY_USD: '0.02' } });
  const utility = summary.categories.find((c) => c.category === 'utility');
  assert.equal(utility.messages, 1);
  assert.equal(utility.cost_micros, 20_000);
});
