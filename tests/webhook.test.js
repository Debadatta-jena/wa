// The WhatsApp inbound path with real signature verification.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-0123456789';
process.env.VERIFY_TOKEN = 'test-verify-token-0123456789';
process.env.APP_SECRET = 'test-app-secret-0123456789';
process.env.OLLAMA_HOST = 'http://127.0.0.1:1';

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const crypto = (await import('node:crypto')).default;
const { server } = await import('../src/server.js');

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const KEY = 'test-admin-key-0123456789';
const SECRET = 'test-app-secret-0123456789';

async function api(method, path, body) {
  const res = await fetch(base() + path, {
    method,
    headers: { 'x-api-key': KEY, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

function signed(payload) {
  const raw = JSON.stringify(payload);
  return {
    raw,
    signature: `sha256=${crypto.createHmac('sha256', SECRET).update(raw).digest('hex')}`,
  };
}

async function postWebhook(payload, signature) {
  return fetch(`${base()}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
    body: JSON.stringify(payload),
  });
}

async function waitFor(fn, { timeout = 3000, step = 50 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, step));
  }
  return null;
}

let businessId = null;

before(async () => {
  const created = await api('POST', '/admin/businesses', {
    name: 'Webhook Salon',
    phone_number_id: 'wh_pn_1',
    services: [{ name: 'Haircut', minutes: 30 }],
    open_hour: 9,
    close_hour: 18,
    days: '0,1,2,3,4,5,6',
  });
  assert.equal(created.status, 201);
  businessId = created.json.id;
});

after(() => new Promise((resolve) => server.close(resolve)));

test('the Meta verification handshake echoes the challenge only with the right token', async () => {
  const ok = await fetch(
    `${base()}/webhook?hub.mode=subscribe&hub.verify_token=${encodeURIComponent('test-verify-token-0123456789')}&hub.challenge=abc123`,
  );
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), 'abc123');

  const bad = await fetch(`${base()}/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123`);
  assert.equal(bad.status, 403);
});

test('a webhook with a bad signature is rejected and changes nothing', async () => {
  const payload = {
    entry: [{ changes: [{ value: { metadata: { phone_number_id: 'wh_pn_1' }, messages: [] } }] }],
  };
  const res = await postWebhook(payload, 'sha256=deadbeef');
  assert.equal(res.status, 401);
});

test('a signed text message is answered by the bot and stored', async () => {
  const payload = {
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: 'wh_pn_1' },
              contacts: [{ wa_id: '919000000111', profile: { name: 'Asha' } }],
              messages: [
                {
                  id: 'wamid.test.text.1',
                  from: '919000000111',
                  type: 'text',
                  text: { body: 'What are your prices?' },
                },
              ],
            },
          },
        ],
      },
    ],
  };
  const { signature } = signed(payload);
  const res = await postWebhook(payload, signature);
  assert.equal(res.status, 200);

  const messages = await waitFor(async () => {
    const list = await api('GET', `/admin/businesses/${businessId}/messages?customer=919000000111`);
    return list.json.length >= 2 ? list.json : null;
  });
  assert.ok(messages, 'inbound and reply rows appear');
  assert.ok(messages.some((m) => m.role === 'user' && m.body === 'What are your prices?'));
  assert.ok(messages.some((m) => m.role === 'assistant' && m.body.length > 0));
});

test('a duplicate wamid is processed once', async () => {
  const payload = {
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: 'wh_pn_1' },
              messages: [
                { id: 'wamid.test.text.1', from: '919000000111', type: 'text', text: { body: 'What are your prices?' } },
              ],
            },
          },
        ],
      },
    ],
  };
  const { signature } = signed(payload);
  assert.equal((await postWebhook(payload, signature)).status, 200);

  // Give the async processing a moment, then confirm no new rows were added.
  await new Promise((resolve) => setTimeout(resolve, 300));
  const list = await api('GET', `/admin/businesses/${businessId}/messages?customer=919000000111`);
  assert.equal(list.json.length, 2);
});
