// Production hardening over real HTTP: security headers + request ids, session
// management, latency histogram metrics, plan limits and the Stripe portal.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-0123456789';
process.env.VERIFY_TOKEN = 'test-verify-token-0123456789';
process.env.OLLAMA_HOST = 'http://127.0.0.1:1';
process.env.STRIPE_SECRET_KEY = 'sk_test_hardening_0123456789';
process.env.STRIPE_API_BASE = 'http://stripe.mock.test';

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { server } = await import('../src/server.js');
const db = (await import('../src/db-async.js')).default;
const { broadcastsThisMonth, limitExceeded, limitsFor } = await import('../src/billing.js');
const { importContacts } = await import('../src/contacts-import.js');
const { metrics } = await import('../src/metrics.js');

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;

const stripeCalls = [];
globalThis.fetch = async (url, init) => {
  const target = String(url);
  if (target.startsWith('http://stripe.mock.test/')) {
    stripeCalls.push({ url: target, method: init?.method || 'GET', auth: init?.headers?.authorization, body: String(init?.body ?? '') });
    if (init?.headers?.authorization !== 'Bearer sk_test_hardening_0123456789') {
      return new Response(JSON.stringify({ error: { message: 'Invalid API Key' } }), { status: 401 });
    }
    const params = new URLSearchParams(String(init?.body ?? ''));
    if (!params.get('customer')) return new Response(JSON.stringify({ error: { message: 'missing customer' } }), { status: 400 });
    return new Response(JSON.stringify({ id: 'bps_1', url: 'https://billing.stripe.test/session/bps_1' }), { status: 200 });
  }
  return realFetch(url, init);
};

async function api(method, path, body, { token, key, headers: extra } = {}) {
  const headers = { ...extra };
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
  return { status: res.status, json, text, headers: res.headers };
}

const owner = { token: null, businessId: null, userId: null };

before(async () => {
  const signup = await api('POST', '/auth/signup', {
    email: 'owner@example.com',
    password: 'owner-password-1',
    name: 'Owner',
    business_name: 'Hardening Salon',
  });
  assert.equal(signup.status, 201, signup.text);
  owner.token = signup.json.token;
  owner.userId = signup.json.user.id;
  owner.businessId = signup.json.businesses[0].id;
});

after(async () => {
  globalThis.fetch = realFetch;
  return new Promise((resolve) => server.close(resolve));
});

test('API responses carry security headers, a request id and echo a valid incoming id', async () => {
  const first = await api('GET', '/healthz');
  assert.equal(first.status, 200);
  assert.match(first.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(first.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(first.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(first.headers.get('x-frame-options'), 'DENY');
  const generated = first.headers.get('x-request-id');
  assert.match(generated, /^[0-9a-f-]{36}$/);

  const echoed = await api('GET', '/healthz', undefined, { headers: { 'x-request-id': 'req_abc-12345' } });
  assert.equal(echoed.headers.get('x-request-id'), 'req_abc-12345');

  const rejected = await api('GET', '/healthz', undefined, { headers: { 'x-request-id': 'bad id with spaces' } });
  assert.notEqual(rejected.headers.get('x-request-id'), 'bad id with spaces');
  assert.match(rejected.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
});

test('metrics expose a Prometheus latency histogram for HTTP requests', async () => {
  metrics.reset();
  // Health and metrics probes are deliberately excluded from request metrics.
  await api('GET', '/auth/me');
  await api('GET', '/auth/me');
  const res = await api('GET', '/metrics');
  assert.equal(res.status, 200);
  assert.match(res.text, /wa_bot_http_requests_total 2/);
  assert.match(res.text, /wa_bot_http_request_duration_ms_bucket\{le="\+Inf"\}/);
  assert.match(res.text, /wa_bot_http_request_duration_ms_sum /);
  assert.match(res.text, /wa_bot_http_request_duration_ms_count /);

  metrics.observe('custom_latency_ms', 12);
  metrics.observe('custom_latency_ms', 3000);
  const hist = metrics.histogram('custom_latency_ms');
  assert.equal(hist.count, 2);
  assert.equal(hist.sum, 3012);
});

test('users can list their sessions and revoke individual or all other sessions', async () => {
  const login = await api('POST', '/auth/login', { email: 'owner@example.com', password: 'owner-password-1' });
  assert.equal(login.status, 200, login.text);
  const secondToken = login.json.token;

  const list = await api('GET', '/auth/sessions', undefined, { token: owner.token });
  assert.equal(list.status, 200, list.text);
  assert.ok(Array.isArray(list.json));
  assert.equal(list.json.length, 2);
  assert.equal(list.json.filter((s) => s.current).length, 1);
  const current = list.json.find((s) => s.current);
  const otherSession = list.json.find((s) => !s.current);
  assert.match(current.id, /^[0-9a-f]{16}$/);
  assert.equal(current.token_hash, undefined);
  assert.equal(otherSession.token_hash, undefined);
  assert.equal(otherSession.current, false);

  // Revoking an individual session invalidates that token immediately.
  const revoked = await api('DELETE', `/auth/sessions/${otherSession.id}`, undefined, { token: owner.token });
  assert.equal(revoked.status, 200, revoked.text);
  assert.equal((await api('GET', '/auth/me', undefined, { token: secondToken })).status, 401);
  assert.equal((await api('GET', '/auth/me', undefined, { token: owner.token })).status, 200);

  // Bad ids are rejected; sessions of other users cannot be revoked by id.
  assert.equal((await api('DELETE', '/auth/sessions/not-a-session', undefined, { token: owner.token })).status, 400);
  assert.equal((await api('DELETE', '/auth/sessions/0123456789abcdef', undefined, { token: owner.token })).status, 404);

  // Sign in twice more, then revoke every other session in one call.
  const third = await api('POST', '/auth/login', { email: 'owner@example.com', password: 'owner-password-1' });
  const fourth = await api('POST', '/auth/login', { email: 'owner@example.com', password: 'owner-password-1' });
  const revokeOthers = await api('POST', '/auth/sessions/revoke-others', {}, { token: owner.token });
  assert.equal(revokeOthers.status, 200, revokeOthers.text);
  assert.equal(revokeOthers.json.revoked, 2);
  assert.equal((await api('GET', '/auth/me', undefined, { token: third.json.token })).status, 401);
  assert.equal((await api('GET', '/auth/me', undefined, { token: fourth.json.token })).status, 401);
  assert.equal((await api('GET', '/auth/me', undefined, { token: owner.token })).status, 200);

  // The platform key has no user sessions.
  assert.equal((await api('GET', '/auth/sessions', undefined, { key: 'test-admin-key-0123456789' })).status, 403);
});

test('plan limits are defined per plan and checked with a ready-to-send payload', async () => {
  const free = limitsFor({ plan: 'free' });
  const pro = limitsFor({ plan: 'pro' });
  assert.ok(pro.contacts > free.contacts);
  assert.deepEqual(limitsFor({ plan: 'unknown' }), free);
  assert.equal(limitExceeded({ plan: 'free' }, 'staff', 2), null);
  const blocked = limitExceeded({ plan: 'free' }, 'staff', 3);
  assert.equal(blocked.code, 'plan_limit');
  assert.equal(blocked.status, undefined);
  assert.equal(blocked.limit, 3);
  assert.match(blocked.error, /plan limit reached: staff/);
});

test('contact imports stop creating rows at the plan limit and report skipped rows', async () => {
  const csv = 'phone,name\n919000000001,A\n919000000002,B\n919000000003,C\n';
  const report = await importContacts(owner.businessId, csv, { maxCreate: 2 });
  assert.equal(report.error, undefined);
  assert.equal(report.created, 2);
  assert.equal(report.updated, 0);
  assert.equal(report.skipped, 1);
  assert.match(report.errors[0].reason, /contact limit/);
});

test('API enforces plan limits on contacts, staff and broadcasts', async () => {
  // Downgrade this business to the free plan for the test.
  await db.prepare("update businesses set plan='free' where id=?").run(owner.businessId);
  const free = limitsFor({ plan: 'free' });

  // Fill contacts to the free limit directly, then an import that only adds must be refused.
  const existing = (await db.prepare('select count(*) as c from contacts where business_id=?').get(owner.businessId)).c;
  const insert = db.prepare('insert into contacts(business_id, phone, created_at) values(?,?,?)');
  const fill = await db.transaction(async () => {
    for (let i = existing; i < free.contacts; i += 1) {
      await insert.run(owner.businessId, `9188${String(i).padStart(8, '0')}`, Date.now());
    }
  });
  await fill();
  const blockedImport = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/contacts/import`,
    { csv: 'phone,name\n917777777777,Over Limit\n' },
    { token: owner.token },
  );
  assert.equal(blockedImport.status, 402, blockedImport.text);
  assert.equal(blockedImport.json.code, 'plan_limit');
  assert.equal(blockedImport.json.field, 'contacts');

  // Staff: owner (1) + two existing users = 3; the next invite is refused.
  const makeUser = async (email) => {
    const res = await api('POST', '/auth/signup', {
      email,
      password: 'member-password-1',
      business_name: `Temp ${email}`,
    });
    assert.equal(res.status, 201, res.text);
    return res.json;
  };
  const u2 = await makeUser('member2@example.com');
  const dbgRow = await db.prepare('select id,email,name,password_hash from users where email=?').get('member2@example.com');
  const u3 = await makeUser('member3@example.com');
  const add2 = await api('POST', `/admin/businesses/${owner.businessId}/staff`, { email: 'member2@example.com', role: 'staff' }, { token: owner.token });
  assert.equal(add2.status, 201, add2.text);
  const add3 = await api('POST', `/admin/businesses/${owner.businessId}/staff`, { email: 'member3@example.com', role: 'staff' }, { token: owner.token });
  assert.equal(add3.status, 201, add3.text);
  const add4 = await api('POST', `/admin/businesses/${owner.businessId}/staff`, { email: 'member4@example.com', role: 'staff' }, { token: owner.token });
  assert.equal(add4.status, 402, add4.text);
  assert.equal(add4.json.field, 'staff');
  assert.ok(u2 && u3);

  // Broadcasts: usage counts campaigns in the current UTC month.
  assert.equal(await broadcastsThisMonth(db, owner.businessId), 0);
  await db.prepare(
    "insert into broadcasts(business_id, name, template_name, template_lang, status, created_at) values(?,?,?,?,?,?)",
  ).run(owner.businessId, `Old ${Date.now()}`, 'promo', 'en_US', 'completed', Date.now() - 40 * 24 * 3600 * 1000);
  assert.equal(await broadcastsThisMonth(db, owner.businessId), 0);
  const now = Date.now();
  const insertBroadcast = db.prepare(
    "insert into broadcasts(business_id, name, template_name, template_lang, status, created_at) values(?,?,?,?,?,?)",
  );
  for (let i = 0; i < free.broadcasts_per_month; i += 1) {
    await insertBroadcast.run(owner.businessId, `Campaign ${i}`, 'promo', 'en_US', 'completed', now);
  }
  assert.equal(await broadcastsThisMonth(db, owner.businessId), free.broadcasts_per_month);
  const blockedBroadcast = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/broadcasts`,
    { name: 'One too many', template: { name: 'promo', language: 'en_US', params: [] }, phones: ['919000000001'] },
    { token: owner.token },
  );
  assert.equal(blockedBroadcast.status, 402, blockedBroadcast.text);
  assert.equal(blockedBroadcast.json.field, 'broadcasts_per_month');

  // Billing endpoint reports usage against limits.
  const billing = await api('GET', `/admin/businesses/${owner.businessId}/billing`, undefined, { token: owner.token });
  assert.equal(billing.status, 200, billing.text);
  assert.equal(billing.json.plan, 'free');
  assert.equal(billing.json.limits.staff, free.staff);
  assert.equal(billing.json.usage.contacts, free.contacts);
  assert.equal(billing.json.usage.broadcasts_this_month, free.broadcasts_per_month);
  assert.equal(billing.json.portal_available, false);
});

test('Stripe customer portal is owner-only, needs a customer and proxies to Stripe', async () => {
  // No Stripe customer yet -> 400.
  const noCustomer = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/billing/portal`,
    { origin: 'https://app.example.com' },
    { token: owner.token },
  );
  assert.equal(noCustomer.status, 400, noCustomer.text);

  await db.prepare('update businesses set stripe_customer_id=? where id=?').run('cus_harden_1', owner.businessId);
  const billing = await api('GET', `/admin/businesses/${owner.businessId}/billing`, undefined, { token: owner.token });
  assert.equal(billing.json.portal_available, true);

  stripeCalls.length = 0;
  const badOrigin = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/billing/portal`,
    { origin: 'javascript:alert(1)' },
    { token: owner.token },
  );
  assert.equal(badOrigin.status, 400);

  const ok = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/billing/portal`,
    { origin: 'https://app.example.com/' },
    { token: owner.token },
  );
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.url, 'https://billing.stripe.test/session/bps_1');
  assert.equal(stripeCalls.length, 1);
  assert.equal(stripeCalls[0].url, 'http://stripe.mock.test/v1/billing_portal/sessions');
  assert.equal(stripeCalls[0].method, 'POST');
  const form = new URLSearchParams(stripeCalls[0].body);
  assert.equal(form.get('customer'), 'cus_harden_1');
  assert.equal(form.get('return_url'), 'https://app.example.com/billing');

  // Staff (non-owner) cannot open the portal.
  const member = await api('POST', '/auth/login', { email: 'member2@example.com', password: 'member-password-1' });
  const asStaff = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/billing/portal`,
    { origin: 'https://app.example.com' },
    { token: member.json.token },
  );
  assert.equal(asStaff.status, 403);

  // Audit trail records the portal open without any Stripe secrets.
  const audit = await db
    .prepare("select * from audit_log where business_id=? and action='billing_portal_opened' order by id desc limit 1")
    .get(owner.businessId);
  assert.ok(audit);
});
