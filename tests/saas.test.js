// Multi-tenant SaaS flows over real HTTP: accounts, sessions, tenant isolation,
// roles, invitations, public chat bookings and password reset.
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

const owner = { token: null, businessId: null, slug: null };
const second = { token: null, businessId: null };

before(async () => {
  const signup = await api('POST', '/auth/signup', {
    email: 'Owner@Example.com',
    password: 'owner-password-1',
    name: 'Owner',
    business_name: 'Tenant One Salon',
  });
  assert.equal(signup.status, 201, signup.text);
  owner.token = signup.json.token;
  owner.businessId = signup.json.businesses[0].id;
  owner.slug = signup.json.businesses[0].slug;
  assert.ok(owner.token && owner.slug);

  const other = await api('POST', '/auth/signup', {
    email: 'other@example.com',
    password: 'other-password-1',
    business_name: 'Tenant Two Salon',
  });
  assert.equal(other.status, 201, other.text);
  second.token = other.json.token;
  second.businessId = other.json.businesses[0].id;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('signup normalises the email, hashes the password and never returns it', async () => {
  const me = await api('GET', '/auth/me', undefined, { token: owner.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.user.email, 'owner@example.com');
  assert.equal(me.json.user.password_hash, undefined);
  assert.equal(me.json.user.password, undefined);

  const duplicate = await api('POST', '/auth/signup', {
    email: 'OWNER@example.com',
    password: 'another-password',
    business_name: 'Dup',
  });
  assert.equal(duplicate.status, 409);
});

test('signup rejects weak passwords and bad emails', async () => {
  assert.equal((await api('POST', '/auth/signup', { email: 'x@y.z', password: 'short', business_name: 'B' })).status, 400);
  assert.equal((await api('POST', '/auth/signup', { email: 'not-an-email', password: 'long-enough-1', business_name: 'B' })).status, 400);
});

test('login succeeds with the right password and fails otherwise', async () => {
  const ok = await api('POST', '/auth/login', { email: 'owner@example.com', password: 'owner-password-1' });
  assert.equal(ok.status, 200);
  assert.ok(ok.json.token);
  assert.equal((await api('POST', '/auth/login', { email: 'owner@example.com', password: 'wrong-password' })).status, 401);
  assert.equal((await api('POST', '/auth/login', { email: 'nobody@example.com', password: 'whatever-1' })).status, 401);
});

test('tenants cannot read each other through the admin API', async () => {
  assert.equal((await api('GET', `/admin/businesses/${owner.businessId}/bookings`, undefined, { token: second.token })).status, 404);
  assert.equal((await api('GET', `/admin/businesses/${second.businessId}/bookings`, undefined, { token: second.token })).status, 200);
  assert.equal((await api('GET', `/admin/businesses/${owner.businessId}/bookings`)).status, 401);
  const list = await api('GET', '/admin/businesses', undefined, { token: second.token });
  assert.equal(list.json.length, 1);
  assert.equal(list.json[0].id, second.businessId);
});

test('the platform admin key still sees every business', async () => {
  const list = await api('GET', '/admin/businesses', undefined, { key: KEY });
  assert.equal(list.status, 200);
  assert.ok(list.json.length >= 2);
});

test('the platform overview is admin-key only and aggregates every tenant', async () => {
  assert.equal((await api('GET', '/admin/platform/overview')).status, 401);
  const denied = await api('GET', '/admin/platform/overview', undefined, { token: owner.token });
  assert.equal(denied.status, 403);

  const overview = await api('GET', '/admin/platform/overview', undefined, { key: KEY });
  assert.equal(overview.status, 200, overview.text);
  assert.ok(overview.json.totals.businesses >= 2);
  assert.ok(overview.json.totals.users >= 2);
  assert.equal(
    overview.json.totals.businesses,
    overview.json.businesses.length,
  );
  const tenant = overview.json.businesses.find((row) => row.id === owner.businessId);
  assert.ok(tenant, 'the signed-up tenant is listed');
  assert.ok(tenant.members >= 1);
  assert.match(String(tenant.phone_number_id), /^b_[0-9a-f]{12}$/);
  // Credentials never cross the platform boundary.
  assert.equal(tenant.wa_token, undefined);
  assert.equal(tenant.reminder_template_name, undefined);
  const user = overview.json.users.find((row) => row.email === 'owner@example.com');
  assert.ok(user.memberships.some((member) => member.business_id === owner.businessId && member.role === 'owner'));
  assert.deepEqual(
    overview.json.plan_counts.reduce((total, row) => total + row.count, 0),
    overview.json.totals.businesses,
  );
});

test('staff can operate bookings but not settings, staff or billing', async () => {
  const add = await api('POST', `/admin/businesses/${owner.businessId}/staff`, { email: 'other@example.com', role: 'staff' }, { token: owner.token });
  assert.equal(add.status, 201, add.text);

  assert.equal((await api('GET', `/admin/businesses/${owner.businessId}/bookings`, undefined, { token: second.token })).status, 200);
  assert.equal((await api('PATCH', `/admin/businesses/${owner.businessId}`, { name: 'Hacked' }, { token: second.token })).status, 403);
  assert.equal((await api('GET', `/admin/businesses/${owner.businessId}/staff`, undefined, { token: second.token })).status, 403);
  assert.equal((await api('GET', `/admin/businesses/${owner.businessId}/billing`, undefined, { token: second.token })).status, 403);
  assert.equal((await api('PATCH', `/admin/businesses/${owner.businessId}`, { info: 'new info' }, { token: owner.token })).status, 200);
});

test('WhatsApp credentials are never returned in business APIs (owners use /channel hints)', async () => {
  const asStaff = await api('GET', `/admin/businesses/${owner.businessId}`, undefined, { token: second.token });
  assert.equal(asStaff.json.wa_token, undefined);
  assert.equal(asStaff.json.app_secret_enc, undefined);
  assert.equal(asStaff.json.webhook_verify_token, undefined);
  const asOwner = await api('GET', `/admin/businesses/${owner.businessId}`, undefined, { token: owner.token });
  assert.equal(asOwner.json.wa_token, undefined);
  assert.equal(asOwner.json.app_secret_enc, undefined);
  assert.equal(asOwner.json.webhook_verify_token, undefined);
  // Owners manage credentials through the write-only channel endpoint.
  const channel = await api('GET', `/admin/businesses/${owner.businessId}/channel`, undefined, { token: owner.token });
  assert.equal(channel.status, 200, channel.text);
  assert.equal(channel.json.token_configured, false);
});

test('an invitation creates an account once and then expires', async () => {
  const invite = await api('POST', `/admin/businesses/${owner.businessId}/staff`, { email: 'invitee@example.com', role: 'staff' }, { token: owner.token });
  assert.equal(invite.status, 201, invite.text);
  const path = invite.json.invite_path;
  const token = path.split('invite=')[1];

  const lookup = await api('GET', `/auth/invitations?token=${encodeURIComponent(token)}`);
  assert.equal(lookup.status, 200);
  assert.equal(lookup.json.business_name, 'Tenant One Salon');

  const accepted = await api('POST', '/auth/invitations/accept', { token, password: 'invitee-password-1', name: 'Invitee' });
  assert.equal(accepted.status, 200, accepted.text);
  assert.equal(accepted.json.businesses[0].id, owner.businessId);

  assert.equal((await api('POST', '/auth/invitations/accept', { token, password: 'invitee-password-1' })).status, 404);
});

test('public chat profile and booking work without a key and stay scoped', async () => {
  await api('PATCH', `/admin/businesses/${owner.businessId}`, {
    services: [{ name: 'Haircut', minutes: 30, price_cents: 2500 }],
    days: '0,1,2,3,4,5,6',
    open_hour: 0,
    close_hour: 24,
    slot_minutes: 30,
  }, { token: owner.token });

  const profile = await api('GET', `/public/businesses/${owner.slug}`);
  assert.equal(profile.status, 200);
  assert.equal(profile.json.name, 'Tenant One Salon');
  assert.equal(profile.json.phone_number_id, undefined);
  assert.equal(profile.json.wa_token, undefined);
  assert.equal((await api('GET', '/public/businesses/does-not-exist')).status, 404);

  const date = new Date(Date.now() + 3 * 86400000);
  const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const booking = await api('POST', `/public/businesses/${owner.slug}/bookings`, {
    service: 'Haircut',
    date: iso,
    minutes: 600,
    name: 'Walk In',
    phone: '919876500011',
  });
  assert.equal(booking.status, 201, booking.text);
  assert.equal(booking.json.source, 'chat');
  assert.ok(booking.json.reference);

  const list = await api('GET', `/admin/businesses/${owner.businessId}/bookings`, undefined, { token: owner.token });
  assert.ok(list.json.some((row) => row.reference === booking.json.reference));
});

test('the public chat assistant answers without writing to the tenant inbox', async () => {
  const before = await api('GET', `/admin/businesses/${owner.businessId}/conversations`, undefined, { token: owner.token });
  assert.equal(before.status, 200, before.text);

  const kb = await api('POST', `/admin/businesses/${owner.businessId}/knowledge`, {
    question: 'Do you have parking?',
    answer: 'Yes, free parking behind the building.',
    keywords: ['parking'],
  }, { token: owner.token });
  assert.equal(kb.status, 201, kb.text);

  const known = await api('POST', `/public/businesses/${owner.slug}/chat`, { text: 'is there parking?' });
  assert.equal(known.status, 200, known.text);
  assert.match(known.json.reply, /free parking/i);

  // No LLM is reachable in tests: the answer degrades politely, and because
  // this is an anonymous visitor no handoff lands in the tenant inbox.
  const unknown = await api('POST', `/public/businesses/${owner.slug}/chat`, { text: 'do you groom alpacas?' });
  assert.equal(unknown.status, 200, unknown.text);
  assert.ok(unknown.json.reply.length > 0);

  const after = await api('GET', `/admin/businesses/${owner.businessId}/conversations`, undefined, { token: owner.token });
  assert.equal(after.json.total, before.json.total);

  assert.equal((await api('POST', `/public/businesses/${owner.slug}/chat`, { text: '' })).status, 400);
  assert.equal((await api('POST', '/public/businesses/does-not-exist/chat', { text: 'hi' })).status, 404);
});

test('password reset is single use and revokes old sessions', async () => {
  const request = await api('POST', '/auth/password/reset-request', { email: 'owner@example.com' });
  assert.equal(request.status, 200);
  const link = request.json.dev_link;
  assert.ok(link, 'development mode returns the link so the flow is testable');
  const token = link.split('token=')[1];

  assert.equal((await api('POST', '/auth/password/reset', { token, password: 'short' })).status, 400);
  assert.equal((await api('POST', '/auth/password/reset', { token, password: 'brand-new-password-1' })).status, 200);
  assert.equal((await api('POST', '/auth/password/reset', { token, password: 'another-password-1' })).status, 404);

  assert.equal((await api('POST', '/auth/login', { email: 'owner@example.com', password: 'owner-password-1' })).status, 401);
  const relogin = await api('POST', '/auth/login', { email: 'owner@example.com', password: 'brand-new-password-1' });
  assert.equal(relogin.status, 200);
  // The old session token was revoked.
  assert.equal((await api('GET', '/auth/me', undefined, { token: owner.token })).status, 401);
  owner.token = relogin.json.token;
});

test('sign-out revokes the session token', async () => {
  const login = await api('POST', '/auth/login', { email: 'owner@example.com', password: 'brand-new-password-1' });
  const token = login.json.token;
  assert.equal((await api('GET', '/auth/me', undefined, { token })).status, 200);
  assert.equal((await api('POST', '/auth/logout', undefined, { token })).status, 200);
  assert.equal((await api('GET', '/auth/me', undefined, { token })).status, 401);
});

test('owners can export their data and close the business', async () => {
  const exported = await api('GET', `/admin/businesses/${second.businessId}/export`, undefined, { token: second.token });
  assert.equal(exported.status, 200);
  assert.equal(exported.json.format_version, 2);
  assert.equal(exported.json.business.id, second.businessId);
  assert.equal(exported.json.business.wa_token, undefined);
  assert.equal(exported.json.business.app_secret_enc, undefined);
  assert.equal(exported.json.business.webhook_verify_token, undefined);
  assert.ok(Array.isArray(exported.json.staff));

  // Staff (even of another business) cannot export or delete.
  assert.equal((await api('GET', `/admin/businesses/${owner.businessId}/export`, undefined, { token: second.token })).status, 403);
  assert.equal((await api('DELETE', `/admin/businesses/${second.businessId}`, { confirm: 'wrong name' }, { token: second.token })).status, 400);

  const deleted = await api('DELETE', `/admin/businesses/${second.businessId}`, { confirm: 'Tenant Two Salon' }, { token: second.token });
  assert.equal(deleted.status, 204);
  assert.equal((await api('GET', `/admin/businesses/${second.businessId}`, undefined, { token: second.token })).status, 404);
});

test('closing a business removes orphaned logins and their data, keeps users with other businesses', async () => {
  // Give the Tenant One owner a second business so they keep an account.
  const extra = await api(
    'POST',
    '/admin/businesses',
    { name: 'Owner Second Salon', phone_number_id: 'owner-second-salon', services: [{ name: 'Haircut', minutes: 30 }] },
    { token: owner.token },
  );
  assert.equal(extra.status, 201, extra.text);
  const extraBusinessId = extra.json.id;

  // A solo owner loses the login, session and user row with their only business.
  const solo = await api('POST', '/auth/signup', { email: 'solo@example.com', password: 'solo-password-1', business_name: 'Solo Salon' });
  assert.equal(solo.status, 201, solo.text);
  const soloToken = solo.json.token;
  const soloBusinessId = solo.json.businesses[0].id;
  const closed = await api('DELETE', `/admin/businesses/${soloBusinessId}`, { confirm: 'Solo Salon' }, { token: soloToken });
  assert.equal(closed.status, 204, closed.text);
  assert.equal((await api('GET', '/auth/me', undefined, { token: soloToken })).status, 401);
  assert.equal((await api('POST', '/auth/login', { email: 'solo@example.com', password: 'solo-password-1' })).status, 401);

  // Deleting one of two businesses leaves the owner signed in to the other.
  const removed = await api('DELETE', `/admin/businesses/${extraBusinessId}`, { confirm: 'Owner Second Salon' }, { token: owner.token });
  assert.equal(removed.status, 204, removed.text);
  const me = await api('GET', '/auth/me', undefined, { token: owner.token });
  assert.equal(me.status, 200);
  assert.deepEqual(me.json.businesses.map((b) => b.id), [owner.businessId]);

  // Closing the last business also ends that account.
  const last = await api('DELETE', `/admin/businesses/${owner.businessId}`, { confirm: 'Tenant One Salon' }, { token: owner.token });
  assert.equal(last.status, 204, last.text);
  assert.equal((await api('GET', '/auth/me', undefined, { token: owner.token })).status, 401);
});
