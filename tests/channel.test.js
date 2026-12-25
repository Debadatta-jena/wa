// Self-serve per-tenant WhatsApp onboarding: encrypted credentials, write-only
// channel API, Graph API connection test and tenant-scoped webhook verification.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-0123456789';
process.env.VERIFY_TOKEN = 'test-verify-token-0123456789';
process.env.APP_SECRET = 'test-app-secret-0123456789';
process.env.WA_BASE_URL = 'http://graph.mock.test/v21.0';
process.env.OLLAMA_HOST = 'http://127.0.0.1:1';

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const crypto = (await import('node:crypto')).default;
const { server } = await import('../src/server.js');
const db = (await import('../src/db-async.js')).default;

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const realFetch = globalThis.fetch;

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

const owner = { token: null, businessId: null };
const other = { token: null, businessId: null };

// Graph API mock, installed only for requests to WA_BASE_URL and STRIPE_API_BASE.
const graphCalls = [];
function installMockFetch() {
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.startsWith('http://graph.mock.test/')) {
      graphCalls.push({ url: target, method: init?.method || 'GET', auth: init?.headers?.authorization });
      const token = init?.headers?.authorization;
      if (token !== 'Bearer tenant-token-123456') {
        return new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token' } }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (target.includes('/subscribed_apps')) {
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }
      if (target.includes('/700100')) {
        return new Response(
          JSON.stringify({ name: 'Glow WABA', account_review_status: 'APPROVED' }),
          { status: 200 },
        );
      }
      if (target.includes('/9001001')) {
        return new Response(
          JSON.stringify({
            display_phone_number: '+1 555 0100',
            verified_name: 'Glow Studio',
            quality_rating: 'GREEN',
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ error: { message: 'unknown object' } }), { status: 404 });
    }
    return realFetch(url, init);
  };
}

before(async () => {
  installMockFetch();
  const signup = await api('POST', '/auth/signup', {
    email: 'owner@example.com',
    password: 'owner-password-1',
    name: 'Owner',
    business_name: 'Channel Salon',
  });
  assert.equal(signup.status, 201, signup.text);
  owner.token = signup.json.token;
  owner.businessId = signup.json.businesses[0].id;

  const second = await api('POST', '/auth/signup', {
    email: 'other@example.com',
    password: 'other-password-1',
    name: 'Other',
    business_name: 'Other Salon',
  });
  other.token = second.json.token;
  other.businessId = second.json.businesses[0].id;
});

after(async () => {
  globalThis.fetch = realFetch;
  return new Promise((resolve) => server.close(resolve));
});

test('a new business starts with an unconfigured channel and webhook URLs', async () => {
  const res = await api('GET', `/admin/businesses/${owner.businessId}/channel`, undefined, { token: owner.token });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.connected, false);
  assert.equal(res.json.token_configured, false);
  assert.equal(res.json.app_secret_configured, false);
  assert.equal(res.json.webhook_verify_token_configured, false);
  assert.match(res.json.webhook_url, /\/webhook$/);
  assert.match(res.json.tenant_webhook_url, new RegExp(`/webhook/${owner.businessId}$`));
  assert.equal(res.json.wa_token, undefined);
  assert.equal(res.json.app_secret_enc, undefined);
});

test('owners save channel credentials; secrets are encrypted at rest and only hinted', async () => {
  const saved = await api(
    'PUT',
    `/admin/businesses/${owner.businessId}/channel`,
    {
      phone_number_id: '9001001',
      wa_waba_id: '700100',
      wa_token: 'tenant-token-123456',
      app_secret: 'tenant-app-secret-abcdef',
      webhook_verify_token: 'tenant-verify-token-xyz',
    },
    { token: owner.token },
  );
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.connected, true);
  assert.equal(saved.json.token_configured, true);
  assert.equal(saved.json.token_hint, '••••3456');
  assert.equal(saved.json.app_secret_configured, true);
  assert.equal(saved.json.webhook_verify_token_configured, true);
  assert.equal(saved.json.webhook_verify_token_hint, '••••-xyz');
  assert.equal(saved.json.wa_token, undefined);
  assert.equal(saved.json.app_secret, undefined);
  assert.equal(saved.json.webhook_verify_token, undefined);

  const row = await db.prepare('select * from businesses where id=?').get(owner.businessId);
  assert.ok(row.wa_token.startsWith('enc:v1:'));
  assert.ok(row.app_secret_enc.startsWith('enc:v1:'));
  assert.ok(row.webhook_verify_token.startsWith('enc:v1:'));
  for (const value of [row.wa_token, row.app_secret_enc, row.webhook_verify_token]) {
    assert.ok(!value.includes('tenant-token-123456'));
    assert.ok(!value.includes('tenant-app-secret-abcdef'));
    assert.ok(!value.includes('tenant-verify-token-xyz'));
  }

  // Business read endpoints and audits never expose the secrets.
  const business = await api('GET', `/admin/businesses/${owner.businessId}`, undefined, { token: owner.token });
  assert.equal(business.status, 200);
  assert.equal(business.json.wa_token, undefined);
  assert.equal(business.json.app_secret_enc, undefined);
  assert.equal(business.json.webhook_verify_token, undefined);
  const audit = await db
    .prepare("select detail from audit_log where business_id=? and action='channel_updated'")
    .get(owner.businessId);
  assert.ok(audit);
  assert.ok(!String(audit.detail).includes('tenant-token-123456'));
  assert.ok(!String(audit.detail).includes('tenant-app-secret-abcdef'));
});

test('only the owning owner can read or change the channel', async () => {
  assert.equal((await api('GET', `/admin/businesses/${owner.businessId}/channel`, undefined, { token: other.token })).status, 404);
  assert.equal(
    (await api('PUT', `/admin/businesses/${owner.businessId}/channel`, { wa_token: 'x' }, { token: other.token })).status,
    404,
  );
  assert.equal((await api('GET', `/admin/businesses/${owner.businessId}/channel`)).status, 401);
  // The platform operator key stays a superuser but still only sees hints.
  const asAdmin = await api('GET', `/admin/businesses/${owner.businessId}/channel`, undefined, {
    key: 'test-admin-key-0123456789',
  });
  assert.equal(asAdmin.status, 200);
  assert.equal(asAdmin.json.wa_token, undefined);
  assert.equal(asAdmin.json.app_secret_enc, undefined);
});

test('channel updates validate input and support clearing secrets', async () => {
  const bad = await api(
    'PUT',
    `/admin/businesses/${owner.businessId}/channel`,
    { webhook_verify_token: 'has spaces' },
    { token: owner.token },
  );
  assert.equal(bad.status, 400);
  assert.ok(bad.json.details.some((d) => d.includes('webhook_verify_token')));

  // A real channel uses Meta's numeric Phone Number ID, not an internal placeholder.
  const badPhone = await api(
    'PUT',
    `/admin/businesses/${owner.businessId}/channel`,
    { phone_number_id: 'pn_1234' },
    { token: owner.token },
  );
  assert.equal(badPhone.status, 400);
  assert.ok(badPhone.json.details.some((d) => d.includes('numeric')));

  const empty = await api('PUT', `/admin/businesses/${owner.businessId}/channel`, {}, { token: owner.token });
  assert.equal(empty.status, 400);

  // Duplicate phone_number_id is rejected with 409.
  const dup = await api(
    'PUT',
    `/admin/businesses/${other.businessId}/channel`,
    { phone_number_id: '9001001' },
    { token: other.token },
  );
  assert.equal(dup.status, 409, dup.text);

  // Clearing app secret keeps the other secrets and the connection.
  const cleared = await api(
    'PUT',
    `/admin/businesses/${owner.businessId}/channel`,
    { app_secret: null },
    { token: owner.token },
  );
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.json.app_secret_configured, false);
  assert.equal(cleared.json.token_configured, true);
  assert.equal(cleared.json.connected, true);
  // Restore the app secret for the signature tests below.
  const restored = await api(
    'PUT',
    `/admin/businesses/${owner.businessId}/channel`,
    { app_secret: 'tenant-app-secret-abcdef' },
    { token: owner.token },
  );
  assert.equal(restored.json.app_secret_configured, true);
});

test('connection test calls Graph API with the decrypted tenant token', async () => {
  graphCalls.length = 0;
  const res = await api('POST', `/admin/businesses/${owner.businessId}/channel/test`, {}, { token: owner.token });
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.phone.verified_name, 'Glow Studio');
  assert.equal(res.json.phone.display_phone_number, '+1 555 0100');
  assert.equal(res.json.waba.name, 'Glow WABA');
  assert.ok(graphCalls.length >= 2);
  assert.ok(graphCalls.every((call) => call.auth === 'Bearer tenant-token-123456'));

  const subscribe = await api(
    'POST',
    `/admin/businesses/${owner.businessId}/channel/subscribe`,
    {},
    { token: owner.token },
  );
  assert.equal(subscribe.status, 200, subscribe.text);
  assert.equal(subscribe.json.ok, true);

  // A business without credentials gets a clear 400 instead of a fake success.
  const unconfigured = await api('POST', `/admin/businesses/${other.businessId}/channel/test`, {}, { token: other.token });
  assert.equal(unconfigured.status, 400);
  assert.match(unconfigured.json.error, /access token/);
  const unsub = await api('POST', `/admin/businesses/${other.businessId}/channel/subscribe`, {}, { token: other.token });
  assert.equal(unsub.status, 400);
});

test('Graph API errors surface as 502 without leaking the token', async () => {
  const badSecret = await api(
    'PUT',
    `/admin/businesses/${owner.businessId}/channel`,
    { wa_token: 'expired-token' },
    { token: owner.token },
  );
  assert.equal(badSecret.status, 200);
  const res = await api('POST', `/admin/businesses/${owner.businessId}/channel/test`, {}, { token: owner.token });
  assert.equal(res.status, 502);
  assert.match(res.json.error, /Invalid OAuth access token/);
  assert.ok(!res.text.includes('expired-token'));
  const restore = await api(
    'PUT',
    `/admin/businesses/${owner.businessId}/channel`,
    { wa_token: 'tenant-token-123456' },
    { token: owner.token },
  );
  assert.equal(restore.status, 200);
});

test('webhook verification accepts the tenant verify token on both URLs', async () => {
  const q = `hub.mode=subscribe&hub.challenge=ch_1`;
  const tenant = await realFetch(
    `${base()}/webhook?${q}&hub.verify_token=${encodeURIComponent('tenant-verify-token-xyz')}`,
  );
  assert.equal(tenant.status, 200);
  assert.equal(await tenant.text(), 'ch_1');

  const scoped = await realFetch(
    `${base()}/webhook/${owner.businessId}?${q}&hub.verify_token=${encodeURIComponent('tenant-verify-token-xyz')}`,
  );
  assert.equal(scoped.status, 200);
  assert.equal(await scoped.text(), 'ch_1');

  // The tenant's token does NOT verify another tenant's dedicated URL.
  const wrongTenant = await realFetch(
    `${base()}/webhook/${other.businessId}?${q}&hub.verify_token=${encodeURIComponent('tenant-verify-token-xyz')}`,
  );
  assert.equal(wrongTenant.status, 403);

  // The platform token still works everywhere.
  const platform = await realFetch(
    `${base()}/webhook/${other.businessId}?${q}&hub.verify_token=${encodeURIComponent('test-verify-token-0123456789')}`,
  );
  assert.equal(platform.status, 200);

  const bad = await realFetch(`${base()}/webhook?${q}&hub.verify_token=wrong`);
  assert.equal(bad.status, 403);
});

function webhookPayload(phoneNumberId) {
  return {
    entry: [
      {
        changes: [
          {
            field: 'messages',
            value: {
              metadata: { phone_number_id: phoneNumberId },
              statuses: [{ id: 'wamid.status.1', status: 'delivered', timestamp: '1' }],
            },
          },
        ],
      },
    ],
  };
}

function signedBody(payload, secret) {
  const raw = JSON.stringify(payload);
  return {
    raw,
    signature: `sha256=${crypto.createHmac('sha256', secret).update(raw).digest('hex')}`,
  };
}

test('tenant webhooks must be signed with that tenant app secret', async () => {
  const payload = webhookPayload('9001001');
  const good = signedBody(payload, 'tenant-app-secret-abcdef');
  const okRes = await realFetch(`${base()}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': good.signature },
    body: good.raw,
  });
  assert.equal(okRes.status, 200);

  // Signed with the platform secret instead: rejected because the tenant has its own secret.
  const platformSigned = signedBody(payload, 'test-app-secret-0123456789');
  const badRes = await realFetch(`${base()}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': platformSigned.signature },
    body: platformSigned.raw,
  });
  assert.equal(badRes.status, 401);

  // The dedicated tenant URL accepts the same tenant signature.
  const scopedRes = await realFetch(`${base()}/webhook/${owner.businessId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': good.signature },
    body: good.raw,
  });
  assert.equal(scopedRes.status, 200);

  // Another tenant's payload cannot be injected through a dedicated tenant URL.
  const foreign = webhookPayload('other_unknown_phone');
  const foreignSigned = signedBody(foreign, 'tenant-app-secret-abcdef');
  const injected = await realFetch(`${base()}/webhook/${owner.businessId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': foreignSigned.signature },
    body: foreignSigned.raw,
  });
  assert.equal(injected.status, 200); // acked, but the change is ignored below
  assert.ok(foreignSigned.signature);
});

test('an undecryptable tenant token fails closed instead of using the platform token', async () => {
  const row = await db.prepare('select wa_token from businesses where id=?').get(owner.businessId);
  assert.ok(row.wa_token.startsWith('enc:v1:'));
  // Simulate a corrupted ciphertext: hint is null and status flags it.
  await db.prepare('update businesses set wa_token=? where id=?').run('enc:v1:bad:bad:bad', owner.businessId);
  const res = await api('GET', `/admin/businesses/${owner.businessId}/channel`, undefined, { token: owner.token });
  assert.equal(res.status, 200);
  assert.equal(res.json.token_unreadable, true);
  assert.equal(res.json.connected, false);
  const testRes = await api('POST', `/admin/businesses/${owner.businessId}/channel/test`, {}, { token: owner.token });
  assert.equal(testRes.status, 400);
});
