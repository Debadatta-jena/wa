// Template studio: draft validation, editing rules, Meta submission with a
// mocked Graph response, status sync and the status-update webhook.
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
const { config } = await import('../src/config.js');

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
    name: 'Template Salon',
    phone_number_id: 'tpl_pn_1',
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
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise((resolve) => server.close(resolve));
});

const draft = {
  name: 'winter_offer',
  language: 'en_US',
  category: 'MARKETING',
  header: 'Glow Studio',
  body: 'Hi {{1}}, get {{2}} off this week. Reply BOOK to reserve.',
  footer: 'Reply STOP to opt out',
  buttons: [{ type: 'QUICK_REPLY', text: 'Book now' }],
  examples: ['Asha', '20%'],
};

test('template draft validation rejects malformed input', async () => {
  const cases = [
    [{ ...draft, name: 'Bad Name' }, /name/],
    [{ ...draft, category: 'SPAM' }, /category/],
    [{ ...draft, body: 'Hello {{name}}' }, /numbered/],
    [{ ...draft, body: 'Hello {{2}} world' }, /sequential/],
    [{ ...draft, body: 'Hello {{1}} and {{1}} but {{3}}' }, /sequential/],
    [{ ...draft, body: 'x'.repeat(1025) }, /body/],
    [{ ...draft, header: 'x'.repeat(61) }, /header/],
    [{ ...draft, buttons: [{ type: 'URL', text: 'Open', url: 'http://insecure.example' }] }, /https/],
    [{ ...draft, buttons: [{ type: 'QUICK_REPLY', text: 'A' }, { type: 'URL', text: 'B', url: 'https://x.test' }] }, /mixing|mixed|cannot be mixed/],
  ];
  for (const [input, pattern] of cases) {
    const result = validateTemplateForTest(input);
    assert.ok(result.error && pattern.test(result.error), `expected ${pattern}, got ${JSON.stringify(result)}`);
  }
});

// Helper imported lazily so the pure validator is exercised without HTTP.
const { validateTemplate } = await import('../src/templates.js');
function validateTemplateForTest(input) {
  return validateTemplate(input);
}

test('draft create, duplicate, list, edit and delete rules', async () => {
  const created = await api('POST', `/admin/businesses/${businessId}/templates`, draft);
  assert.equal(created.status, 201, created.text);
  assert.equal(created.json.status, 'draft');
  assert.equal(created.json.param_count, 2);
  assert.equal(created.json.buttons[0].type, 'QUICK_REPLY');

  const duplicate = await api('POST', `/admin/businesses/${businessId}/templates`, draft);
  assert.equal(duplicate.status, 409);

  const list = await api('GET', `/admin/businesses/${businessId}/templates`);
  assert.equal(list.status, 200);
  assert.equal(list.json.length, 1);

  const patched = await api('PATCH', `/admin/businesses/${businessId}/templates/${created.json.id}`, {
    body: 'Updated hello {{1}}',
    examples: ['Ravi'],
  });
  assert.equal(patched.status, 200, patched.text);
  assert.equal(patched.json.body_text, 'Updated hello {{1}}');
  assert.deepEqual(patched.json.examples, ['Ravi']);
  assert.equal(patched.json.param_count, 1);

  // Submitting moves it out of draft; it can no longer be edited or deleted.
  const submitted = await api('POST', `/admin/businesses/${businessId}/templates/${created.json.id}/submit`);
  assert.equal(submitted.status, 200, submitted.text);
  assert.equal(submitted.json.status, 'pending');
  assert.equal(submitted.json.simulated, true);

  const editAfter = await api('PATCH', `/admin/businesses/${businessId}/templates/${created.json.id}`, { body: 'nope' });
  assert.equal(editAfter.status, 409);
  const deleteAfter = await api('DELETE', `/admin/businesses/${businessId}/templates/${created.json.id}`);
  assert.equal(deleteAfter.status, 409);

  const second = await api('POST', `/admin/businesses/${businessId}/templates`, { ...draft, name: 'draft_two' });
  assert.equal(second.status, 201);
  const removed = await api('DELETE', `/admin/businesses/${businessId}/templates/${second.json.id}`);
  assert.equal(removed.status, 200);
  const missing = await api('DELETE', `/admin/businesses/${businessId}/templates/${second.json.id}`);
  assert.equal(missing.status, 404);
});

test('production without Meta credentials fails loudly instead of simulating', async () => {
  const { submitTemplate, syncTemplates } = await import('../src/templates.js');
  const created = await api('POST', `/admin/businesses/${businessId}/templates`, { ...draft, name: 'prod_check' });
  assert.equal(created.status, 201);
  const business = await db.prepare('select * from businesses where id=?').get(businessId);
  const submitted = await submitTemplate(business, created.json.id, { isProd: true });
  assert.equal(submitted.status, 503);
  assert.match(submitted.error, /required/);
  const sync = await syncTemplates(business, { isProd: true });
  assert.equal(sync.status, 503);
  // Still a draft: nothing was simulated.
  const list = await api('GET', `/admin/businesses/${businessId}/templates`);
  assert.equal(list.json.find((t) => t.id === created.json.id).status, 'draft');
});

test('submission, sync and webhook update status from Meta', async () => {
  await db.prepare('update businesses set wa_waba_id=?, wa_token=? where id=?').run('waba_123', 'meta-token', businessId);
  const created = await api('POST', `/admin/businesses/${businessId}/templates`, { ...draft, name: 'meta_flow' });
  assert.equal(created.status, 201);

  let submittedBody = null;
  let syncStatus = 'APPROVED';
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://graph.facebook.com')) return realFetch(url, init);
    if (String(url).includes('/message_templates') && init?.method === 'POST') {
      submittedBody = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: 'meta_9001', status: 'PENDING', category: 'MARKETING' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (String(url).includes('/message_templates') && !init?.method) {
      return new Response(
        JSON.stringify({
          data: [
            {
              id: 'meta_9001',
              name: 'meta_flow',
              language: 'en_US',
              status: syncStatus,
              category: 'MARKETING',
              rejected_reason: null,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return new Response('unexpected', { status: 500 });
  };

  const submitted = await api('POST', `/admin/businesses/${businessId}/templates/${created.json.id}/submit`);
  assert.equal(submitted.status, 200, submitted.text);
  assert.equal(submitted.json.status, 'pending');
  assert.equal(submitted.json.meta_template_id, 'meta_9001');
  assert.equal(submittedBody.name, 'meta_flow');
  assert.equal(submittedBody.components[0].type, 'HEADER');
  const bodyComponent = submittedBody.components.find((c) => c.type === 'BODY');
  assert.deepEqual(bodyComponent.example.body_text, [['Asha', '20%']]);
  assert.equal(submittedBody.components.find((c) => c.type === 'BUTTONS').buttons[0].type, 'QUICK_REPLY');

  const synced = await api('POST', `/admin/businesses/${businessId}/templates/sync`);
  assert.equal(synced.status, 200, synced.text);
  assert.equal(synced.json.updated, 1);
  assert.equal(synced.json.templates.find((t) => t.id === created.json.id).status, 'approved');

  // Webhook status update without phone_number_id (WABA-level event).
  globalThis.fetch = realFetch;
  const hook = await realFetch(base() + '/webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      entry: [
        {
          changes: [
            {
              field: 'message_template_status_update',
              value: {
                event: 'REJECTED',
                message_template_id: 'meta_9001',
                message_template_name: 'meta_flow',
                message_template_language: 'en_US',
                reason: 'INVALID_FORMAT',
              },
            },
          ],
        },
      ],
    }),
  });
  assert.equal(hook.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const after = await api('GET', `/admin/businesses/${businessId}/templates`);
  const row = after.json.find((t) => t.id === created.json.id);
  assert.equal(row.status, 'rejected');
  assert.equal(row.rejected_reason, 'INVALID_FORMAT');
});
