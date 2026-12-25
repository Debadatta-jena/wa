// Plan catalogue, per-plan Stripe checkout, webhook plan handling and the
// operator's assisted-sales plan controls.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-plans-0123456789';
process.env.VERIFY_TOKEN = 'test-verify-token-plans-0123456789';
process.env.DATA_ENCRYPTION_KEY = 'b'.repeat(64);
process.env.OLLAMA_HOST = 'http://127.0.0.1:1';
process.env.STRIPE_SECRET_KEY = 'sk_test_plans_0123456789';
process.env.STRIPE_API_BASE = 'http://stripe.mock.test';
process.env.STRIPE_PRICE_STARTER = 'price_starter_test';
process.env.STRIPE_PRICE_PRO = 'price_pro_test';
process.env.STRIPE_PRICE_LABEL_STARTER = '$29/mo';
process.env.STRIPE_PRICE_LABEL_PRO = '$79/mo';

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { server } = await import('../src/server.js');
const db = (await import('../src/db-async.js')).default;
const { applyStripeEvent } = await import('../src/billing.js');

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;
const stripeCalls = [];

globalThis.fetch = async (url, init) => {
  const target = String(url);
  if (target.startsWith('http://stripe.mock.test/')) {
    stripeCalls.push({ url: target, method: init?.method || 'GET', body: String(init?.body ?? '') });
    if (init?.headers?.authorization !== 'Bearer sk_test_plans_0123456789') {
      return new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 });
    }
    return new Response(JSON.stringify({ id: 'cs_test_1', url: 'https://checkout.stripe.test/cs_test_1' }), {
      status: 200,
    });
  }
  return realFetch(url, init);
};

async function api(method, path, body, { token, key } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['x-api-key'] = key;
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

const KEY = 'test-admin-key-plans-0123456789';
const owner = { token: null, businessId: null };

before(async () => {
  const signup = await api('POST', '/auth/signup', {
    email: 'plans-owner@example.com',
    password: 'owner-password-1',
    name: 'Plans Owner',
    business_name: 'Plans Salon',
  });
  assert.equal(signup.status, 201, signup.text);
  owner.token = signup.json.token;
  owner.businessId = signup.json.businesses[0].id;
});

after(async () => {
  globalThis.fetch = realFetch;
  return new Promise((resolve) => server.close(resolve));
});

test('the public plan catalogue exposes limits and labels but no secrets or price ids', async () => {
  const res = await api('GET', '/public/plans');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.trial_days, 14);
  const ids = res.json.plans.map((plan) => plan.id);
  assert.deepEqual(ids, ['free', 'trial', 'starter', 'pro']);
  const starter = res.json.plans.find((plan) => plan.id === 'starter');
  assert.deepEqual(starter.limits, { staff: 10, contacts: 10000, broadcasts_per_month: 100 });
  assert.equal(starter.checkout, true);
  assert.equal(starter.price_label, '$29/mo');
  const pro = res.json.plans.find((plan) => plan.id === 'pro');
  assert.deepEqual(pro.limits, { staff: 50, contacts: 100000, broadcasts_per_month: 1000 });
  assert.equal(pro.price_label, '$79/mo');
  assert.doesNotMatch(res.text, /price_starter_test|price_pro_test|sk_test|stripe/i);
});

test('checkout is owner-only and uses the Stripe price + metadata of the chosen plan', async () => {
  const anon = await api('POST', `/admin/businesses/${owner.businessId}/billing/checkout`, { origin: 'http://app.test' });
  assert.equal(anon.status, 401);

  const invalid = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/billing/checkout`,
    { origin: 'http://app.test', plan: 'enterprise' },
    { token: owner.token },
  );
  assert.equal(invalid.status, 400);

  const badOrigin = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/billing/checkout`,
    { origin: 'javascript:alert(1)', plan: 'starter' },
    { token: owner.token },
  );
  assert.equal(badOrigin.status, 400);

  stripeCalls.length = 0;
  const starter = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/billing/checkout`,
    { origin: 'http://app.test', plan: 'starter' },
    { token: owner.token },
  );
  assert.equal(starter.status, 200, starter.text);
  assert.equal(starter.json.url, 'https://checkout.stripe.test/cs_test_1');
  const params = new URLSearchParams(stripeCalls[0].body);
  assert.equal(params.get('line_items[0][price]'), 'price_starter_test');
  assert.equal(params.get('metadata[plan]'), 'starter');
  assert.equal(params.get('metadata[business_id]'), String(owner.businessId));
  assert.equal(params.get('subscription_data[metadata][plan]'), 'starter');

  const pro = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/billing/checkout`,
    { origin: 'http://app.test', plan: 'pro' },
    { token: owner.token },
  );
  assert.equal(pro.status, 200, pro.text);
  const proParams = new URLSearchParams(stripeCalls[1].body);
  assert.equal(proParams.get('line_items[0][price]'), 'price_pro_test');
  assert.equal(proParams.get('metadata[plan]'), 'pro');
});

test('a subscription update never silently upgrades a Starter customer to Pro', async () => {
  await db.prepare("update businesses set plan='starter', subscription_status='active', stripe_subscription_id='sub_keep' where id=?").run(owner.businessId);

  await applyStripeEvent(db, {
    id: 'evt_keep_1',
    type: 'customer.subscription.updated',
    data: { object: { id: 'sub_keep', customer: 'cus_keep', status: 'active' } },
  });
  assert.equal((await db.prepare('select plan from businesses where id=?').get(owner.businessId)).plan, 'starter');

  // Checkout metadata (copied to the subscription) wins when present.
  await applyStripeEvent(db, {
    id: 'evt_keep_2',
    type: 'customer.subscription.updated',
    data: { object: { id: 'sub_keep', customer: 'cus_keep', status: 'active', metadata: { plan: 'pro' } } },
  });
  assert.equal((await db.prepare('select plan from businesses where id=?').get(owner.businessId)).plan, 'pro');

  // Cancellation still drops back to free.
  await applyStripeEvent(db, {
    id: 'evt_keep_3',
    type: 'customer.subscription.deleted',
    data: { object: { id: 'sub_keep', customer: 'cus_keep', status: 'canceled' } },
  });
  const row = await db.prepare('select plan, subscription_status from businesses where id=?').get(owner.businessId);
  assert.equal(row.plan, 'free');
  assert.equal(row.subscription_status, 'canceled');
});

test('the operator can set a plan, comp access and extend a trial; tenants cannot', async () => {
  const forbidden = await api(
    'PATCH',
    `/admin/platform/tenants/${owner.businessId}/subscription`,
    { plan: 'pro' },
    { token: owner.token },
  );
  assert.equal(forbidden.status, 403);

  const invalidPlan = await api(
    'PATCH',
    `/admin/platform/tenants/${owner.businessId}/subscription`,
    { plan: 'enterprise' },
    { key: KEY },
  );
  assert.equal(invalidPlan.status, 400);

  const empty = await api('PATCH', `/admin/platform/tenants/${owner.businessId}/subscription`, {}, { key: KEY });
  assert.equal(empty.status, 400);

  const setPlan = await api(
    'PATCH',
    `/admin/platform/tenants/${owner.businessId}/subscription`,
    { plan: 'pro', subscription_status: 'active', reason: 'signed via sales' },
    { key: KEY },
  );
  assert.equal(setPlan.status, 200, setPlan.text);
  assert.equal(setPlan.json.plan, 'pro');
  assert.equal(setPlan.json.subscription_status, 'active');

  const audit = await db
    .prepare("select detail from audit_log where business_id=? and action='tenant_subscription_updated' order by id desc limit 1")
    .get(owner.businessId);
  assert.ok(audit);
  assert.match(audit.detail, /signed via sales/);

  // Extending a trial on a free account makes it a trial and clears the old
  // reminder log so the 3-day/1-day emails can go out again.
  const now = Date.now();
  await db.prepare("update businesses set plan='free', subscription_status=null, trial_ends_at=? where id=?").run(now - 1000, owner.businessId);
  await db.prepare("insert into lifecycle_emails(business_id, kind, sent_at) values(?, 'trial_ended', ?)").run(owner.businessId, now);
  const extended = await api(
    'PATCH',
    `/admin/platform/tenants/${owner.businessId}/subscription`,
    { extend_trial_days: 14 },
    { key: KEY },
  );
  assert.equal(extended.status, 200, extended.text);
  assert.equal(extended.json.plan, 'trial');
  assert.ok(extended.json.trial_ends_at > now + 13 * 86400000);
  assert.equal(
    (await db.prepare("select count(*) as n from lifecycle_emails where business_id=? and kind like 'trial_%'").get(owner.businessId)).n,
    0,
  );
});
