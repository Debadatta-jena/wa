// Platform operator API: admin-key-only access, cross-tenant aggregates,
// per-tenant activity/usage/billing detail and Stripe billing history.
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
const { applyStripeEvent } = await import('../src/billing.js');

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const KEY = 'test-admin-key-0123456789';

async function api(method, path, body, { token, key } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (key) headers['x-api-key'] = key;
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
let userToken = null;
let userId = null;
const now = Date.now();

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Platform Salon',
    phone_number_id: 'platform_pn_1',
    info: 'Operator test tenant',
    services: [{ name: 'Haircut', minutes: 30, price_cents: 2000 }],
    open_hour: 9,
    close_hour: 18,
    slot_minutes: 30,
    days: '1,2,3,4,5,6',
    timezone: 'Asia/Kolkata',
  }, { key: KEY });
  assert.equal(created.status, 201, created.text);
  businessId = created.json.id;

  const signup = await api('POST', '/auth/signup', {
    email: 'operator-viewer@example.com',
    password: 'operator-viewer-1',
    name: 'Operator Viewer',
    business_name: 'Viewer Tenant',
  });
  assert.equal(signup.status, 201, signup.text);
  userToken = signup.json.token;
  userId = signup.json.user.id;
  await db.prepare('insert into memberships(user_id,business_id,role,created_at) values(?,?,?,?)').run(
    userId, businessId, 'owner', now,
  );

  // Activity for the operator tenant: 2 inbound, 3 outbound (1 human reply).
  const message = db.prepare(
    'insert into messages(business_id,customer,role,body,ts,author) values(?,?,?,?,?,?)',
  );
  await message.run(businessId, '919000000101', 'user', 'hi', now - 2000, null);
  await message.run(businessId, '919000000101', 'assistant', 'hello', now - 1500, 'bot');
  await message.run(businessId, '919000000101', 'user', 'book please', now - 1000, null);
  await message.run(businessId, '919000000101', 'assistant', 'sure', now - 500, 'human');
  await message.run(businessId, '919000000102', 'assistant', '[template] promo', now - 400, null);

  const outbox = db.prepare(
    `insert into outbox(business_id,to_phone,kind,payload,status,attempts,next_attempt_at,created_at)
     values(?,?,?,?,?,0,?,?)`,
  );
  await outbox.run(businessId, '919000000101', 'reply', '{}', 'sent', now, now - 1500);
  await outbox.run(businessId, '919000000102', 'template', '{}', 'pending', now, now - 400);
  await outbox.run(businessId, '919000000102', 'template', '{}', 'dead', now, now - 300);

  await db.prepare('insert into contacts(business_id,phone,name,opted_out,created_at) values(?,?,?,?,?)').run(
    businessId, '919000000101', 'One', 0, now,
  );
  await db.prepare('insert into contacts(business_id,phone,name,opted_out,created_at) values(?,?,?,?,?)').run(
    businessId, '919000000102', 'Two', 1, now,
  );
  await db.prepare(
    'insert into bookings(business_id,customer,service,start_ts,end_ts,status,price_cents) values(?,?,?,?,?,?,?)',
  ).run(businessId, '919000000101', 'Haircut', now + 3600_000, now + 5400_000, 'confirmed', 2000);
  await db.prepare(
    'insert into bookings(business_id,customer,service,start_ts,end_ts,status,price_cents) values(?,?,?,?,?,?,?)',
  ).run(businessId, '919000000102', 'Haircut', now - 3600_000, now - 1800_000, 'cancelled', 2000);
  await db.prepare(
    `insert into message_costs(business_id,outbox_id,category,phone,rate_micros,cost_micros,created_at)
     values(?,?,?,?,?,?,?)`,
  ).run(businessId, 900001, 'service', '919000000101', 10_000, 10_000, now);

  // Stripe: checkout links the tenant, then a paid invoice is stored once.
  await applyStripeEvent(db, {
    id: 'evt_platform_checkout_1',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_1',
        customer: 'cus_platform_1',
        subscription: 'sub_platform_1',
        metadata: { business_id: String(businessId), plan: 'pro' },
      },
    },
  });
  const invoice = {
    id: 'evt_platform_invoice_1',
    type: 'invoice.paid',
    data: {
      object: {
        id: 'in_platform_1',
        subscription: 'sub_platform_1',
        customer: 'cus_platform_1',
        amount_paid: 4900,
        currency: 'usd',
        status: 'paid',
      },
    },
  };
  await applyStripeEvent(db, invoice);
  await applyStripeEvent(db, invoice); // a Stripe retry must not double count
});

after(async () => new Promise((resolve) => server.close(resolve)));

test('platform endpoints require the admin key, not a tenant session', async () => {
  for (const path of ['/admin/platform/overview', '/admin/platform/accounts', '/admin/platform/billing', `/admin/platform/tenants/${businessId}`]) {
    assert.equal((await api('GET', path)).status, 401, path);
    assert.equal((await api('GET', path, undefined, { token: userToken })).status, 403, path);
    assert.equal((await api('GET', path, undefined, { key: KEY })).status, 200, path);
  }
});

test('overview aggregates messages, bookings, contacts and costs across tenants', async () => {
  const overview = await api('GET', '/admin/platform/overview', undefined, { key: KEY });
  assert.equal(overview.status, 200, overview.text);
  const { totals, businesses } = overview.json;

  assert.ok(totals.businesses >= 2);
  assert.ok(totals.users >= 1);
  assert.equal(totals.bookings, 2);
  assert.equal(totals.revenue_cents, 2000);
  assert.equal(totals.contacts, 2);
  assert.equal(totals.messages, 5);
  assert.equal(totals.messages_in, 2);
  assert.equal(totals.messages_out, 3);
  assert.equal(totals.cost_micros, 10_000);

  const tenant = businesses.find((row) => row.id === businessId);
  assert.ok(tenant, 'the operator tenant is listed');
  assert.equal(tenant.messages_in, 2);
  assert.equal(tenant.messages_out, 3);
  assert.equal(tenant.messages_out_human, 1);
  assert.equal(tenant.messages_out_bot, 1);
  assert.equal(tenant.contacts_opted_out, 1);
  assert.equal(tenant.bookings_confirmed, 1);
  assert.equal(tenant.bookings_upcoming, 1);
  assert.equal(tenant.outbox_pending, 1);
  assert.equal(tenant.outbox_dead, 1);
  assert.equal(tenant.plan, 'pro');
  assert.equal(tenant.subscription_status, 'active');
  assert.match(String(tenant.phone_number_id), /^platform_pn_1$/);
  // Credentials never cross the platform boundary.
  for (const key of ['wa_token', 'wa_waba_id', 'reminder_template_name', 'stripe_customer_id']) {
    assert.equal(tenant[key], undefined, key);
  }
});

test('tenant detail exposes activity, usage, team and billing history', async () => {
  const detail = await api('GET', `/admin/platform/tenants/${businessId}`, undefined, { key: KEY });
  assert.equal(detail.status, 200, detail.text);
  const { business, activity, usage, billing, team, assets } = detail.json;

  assert.equal(business.id, businessId);
  assert.equal(business.wa_token, undefined);
  assert.equal(business.wa_waba_id, undefined);

  assert.equal(activity.messages_in, 2);
  assert.equal(activity.messages_out, 3);
  assert.equal(activity.messages_out_human, 1);
  assert.equal(activity.outbox_backlog.pending, 1);
  assert.equal(activity.outbox_backlog.dead, 1);
  assert.equal(activity.bookings_all_time.total, 2);
  assert.equal(activity.bookings_all_time.revenue_cents, 2000);
  assert.equal(activity.contacts.total, 2);
  assert.equal(activity.contacts.opted_out, 1);
  assert.ok(activity.daily.length >= 1);
  assert.equal(activity.daily.reduce((sum, day) => sum + day.inbound, 0), 2);
  assert.equal(activity.daily.reduce((sum, day) => sum + day.outbound, 0), 3);

  assert.equal(usage.total_messages, 1);
  assert.equal(usage.total_cost_usd, 0.01);
  assert.equal(assets.templates, 0);

  assert.equal(team.length, 1);
  assert.equal(team[0].role, 'owner');

  assert.equal(billing.plan, 'pro');
  assert.equal(billing.entitlement.active, true);
  assert.equal(billing.stripe_customer_linked, true);
  assert.equal(billing.stripe_subscription_linked, true);
  const invoice = billing.events.find((event) => event.type === 'invoice.paid');
  assert.equal(invoice.amount_cents, 4900);
  assert.equal(invoice.currency, 'USD');

  // Windows filter the activity; bad input is rejected, unknown ids are 404.
  const past = await api('GET', `/admin/platform/tenants/${businessId}?from=1&to=2`, undefined, { key: KEY });
  assert.equal(past.json.activity.messages_in, 0);
  assert.equal((await api('GET', `/admin/platform/tenants/${businessId}?from=nope`, undefined, { key: KEY })).status, 400);
  assert.equal((await api('GET', '/admin/platform/tenants/999999', undefined, { key: KEY })).status, 404);
});

test('accounts lists logins, memberships and active sessions', async () => {
  const accounts = await api('GET', '/admin/platform/accounts', undefined, { key: KEY });
  assert.equal(accounts.status, 200, accounts.text);
  const account = accounts.json.accounts.find((row) => row.id === userId);
  assert.ok(account);
  assert.equal(account.email, 'operator-viewer@example.com');
  assert.equal(account.active_sessions, 1);
  assert.ok(account.memberships.some((member) => member.role === 'owner'));
});

test('billing overview reports plans, statuses and Stripe invoice totals', async () => {
  const billing = await api('GET', '/admin/platform/billing', undefined, { key: KEY });
  assert.equal(billing.status, 200, billing.text);
  const { tenants, invoice_totals: invoiceTotals, status_counts: statusCounts, plan_counts: planCounts } = billing.json;

  const tenant = tenants.find((row) => row.id === businessId);
  assert.equal(tenant.plan, 'pro');
  assert.equal(tenant.subscription_status, 'active');
  assert.equal(tenant.stripe_customer_linked, true);
  assert.equal(tenant.entitlement.active, true);

  const usd = invoiceTotals.find((row) => row.currency === 'USD');
  assert.ok(usd, 'invoice totals grouped by currency');
  assert.equal(usd.paid_cents, 4900);
  assert.equal(usd.events, 2); // checkout + one deduplicated invoice

  assert.ok(statusCounts.some((row) => row.status === 'active'));
  assert.equal(
    planCounts.reduce((total, row) => total + row.count, 0),
    tenants.length,
  );
  assert.equal(billing.json.stripe_configured, false);
});
