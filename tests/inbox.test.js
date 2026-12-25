// Shared team inbox: assignment, status, internal notes and canned replies.
process.env.DB_PATH = ':memory:';
process.env.ROLE = 'api';
process.env.PORT = '0';
process.env.LOG_LEVEL = 'silent';
process.env.ADMIN_KEY = 'test-admin-key-0123456789';
process.env.OLLAMA_HOST = 'http://127.0.0.1:1';

const { test, before, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { server } = await import('../src/server.js');
const { default: db } = await import('../src/db-async.js');
const { createSession } = await import('../src/auth.js');
const { WINDOW_MS } = await import('../src/contacts.js');

if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

const base = () => `http://127.0.0.1:${server.address().port}`;
const KEY = 'test-admin-key-0123456789';

async function call(method, path, { body, token, key } = {}) {
  const headers = {};
  if (key) headers['x-api-key'] = key;
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(base() + path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

const admin = (method, path, body) => call(method, path, { body, key: KEY });

let businessId = null;
let staffId = null;
let staffToken = null;
let outsiderToken = null;
const PHONE_ONE = '919000000222';
const PHONE_TWO = '919000000333';
const now = Date.now();

async function seedConversation(phone, name, text) {
  await db.prepare(
    'insert into contacts(business_id,phone,name,opted_out,last_inbound_at,created_at) values(?,?,?,0,?,?)',
  ).run(businessId, phone, name, now, now);
  await db.prepare("insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?)").run(
    businessId,
    phone,
    'user',
    text,
    now - 1000,
  );
}

before(async () => {
  const created = await admin('POST', '/admin/businesses', {
    name: 'Inbox Salon',
    phone_number_id: 'inbox_pn_1',
    services: [{ name: 'Haircut', minutes: 30 }],
    open_hour: 9,
    close_hour: 18,
    days: '0,1,2,3,4,5,6',
  });
  assert.equal(created.status, 201);
  businessId = created.json.id;

  staffId = Number(
    (await db
      .prepare('insert into users(email,password_hash,name,created_at) values(?,?,?,?) returning id')
      .run('sam@inbox.test', 'not-a-real-hash', 'Sam', now)).lastInsertRowid,
  );
  await db.prepare("insert into memberships(user_id,business_id,role,created_at) values(?,?,'staff',?)").run(
    staffId,
    businessId,
    now,
  );
  staffToken = (await createSession(db, staffId, {})).token;

  const outsiderId = Number(
    (await db
      .prepare('insert into users(email,password_hash,name,created_at) values(?,?,?,?) returning id')
      .run('outsider@inbox.test', 'not-a-real-hash', 'Outsider', now)).lastInsertRowid,
  );
  outsiderToken = (await createSession(db, outsiderId, {})).token;

  await seedConversation(PHONE_ONE, 'Asha', 'hi');
  await seedConversation(PHONE_TWO, 'Ben', 'hello');
});

after(async () => new Promise((resolve) => server.close(resolve)));

test('the inbox lists conversations with default state and CSW expiry', async () => {
  const res = await admin('GET', `/admin/businesses/${businessId}/conversations`);
  assert.equal(res.status, 200);
  assert.equal(res.json.total, 2);
  const row = res.json.items.find((item) => item.customer === PHONE_ONE);
  assert.ok(row);
  assert.equal(row.status, 'open');
  assert.equal(row.assigned_user_id, null);
  assert.equal(row.csw_expires_at, row.last_inbound_at + WINDOW_MS);
  assert.equal(row.notes_count, 0);
});

test('a staff reply claims an unassigned conversation and marks it pending', async () => {
  const reply = await call('POST', `/admin/businesses/${businessId}/messages`, {
    token: staffToken,
    body: { to: PHONE_ONE, body: 'Hi Asha, Sam here.' },
  });
  assert.equal(reply.status, 202);

  const list = await admin('GET', `/admin/businesses/${businessId}/conversations`);
  const row = list.json.items.find((item) => item.customer === PHONE_ONE);
  assert.equal(row.status, 'pending');
  assert.equal(row.assigned_user_id, staffId);
  assert.equal(row.assignee_name, 'Sam');

  const detail = await call('GET', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}`, {
    token: staffToken,
  });
  assert.equal(detail.status, 200);
  assert.equal(detail.json.state.status, 'pending');
  assert.equal(detail.json.assignee.id, staffId);
  assert.ok(detail.json.message_count >= 2);
});

test('assignment and status can be changed and filtered', async () => {
  const badStatus = await call('PATCH', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}`, {
    token: staffToken,
    body: { status: 'archived' },
  });
  assert.equal(badStatus.status, 400);

  const badAssignee = await call('PATCH', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}`, {
    token: staffToken,
    body: { assigned_user_id: 999999 },
  });
  assert.equal(badAssignee.status, 400);

  const updated = await call('PATCH', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}`, {
    token: staffToken,
    body: { status: 'resolved', assigned_user_id: staffId },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.json.state.status, 'resolved');
  assert.equal(updated.json.assignee.email, 'sam@inbox.test');

  // Unassign works with null.
  const unassigned = await call('PATCH', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}`, {
    token: staffToken,
    body: { assigned_user_id: null },
  });
  assert.equal(unassigned.status, 200);
  assert.equal(unassigned.json.state.assigned_user_id, null);

  const resolved = await call('GET', `/admin/businesses/${businessId}/conversations?status=resolved`, {
    token: staffToken,
  });
  assert.deepEqual(resolved.json.items.map((item) => item.customer), [PHONE_ONE]);

  const open = await call('GET', `/admin/businesses/${businessId}/conversations?status=open`, {
    token: staffToken,
  });
  assert.deepEqual(open.json.items.map((item) => item.customer), [PHONE_TWO]);

  const nobody = await call('GET', `/admin/businesses/${businessId}/conversations?assigned=unassigned`, {
    token: staffToken,
  });
  assert.equal(nobody.json.total, 2);

  await call('PATCH', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}`, {
    token: staffToken,
    body: { assigned_user_id: staffId },
  });
  const mine = await call('GET', `/admin/businesses/${businessId}/conversations?assigned=me`, {
    token: staffToken,
  });
  assert.deepEqual(mine.json.items.map((item) => item.customer), [PHONE_ONE]);

  const adminMe = await admin('GET', `/admin/businesses/${businessId}/conversations?assigned=me`);
  assert.equal(adminMe.status, 400);

  const badFilter = await call('GET', `/admin/businesses/${businessId}/conversations?status=bogus`, {
    token: staffToken,
  });
  assert.equal(badFilter.status, 400);
});

test('non-members cannot see or change another business inbox', async () => {
  assert.equal(
    (await call('GET', `/admin/businesses/${businessId}/conversations`, { token: outsiderToken })).status,
    404,
  );
  assert.equal(
    (
      await call('PATCH', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}`, {
        token: outsiderToken,
        body: { status: 'resolved' },
      })
    ).status,
    404,
  );
  assert.equal(
    (
      await call('POST', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}/notes`, {
        token: outsiderToken,
        body: { body: 'sneaky' },
      })
    ).status,
    404,
  );
});

test('internal notes are stored for the team and never sent to the customer', async () => {
  const empty = await call('POST', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}/notes`, {
    token: staffToken,
    body: { body: '   ' },
  });
  assert.equal(empty.status, 400);

  const huge = await call('POST', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}/notes`, {
    token: staffToken,
    body: { body: 'x'.repeat(4001) },
  });
  assert.equal(huge.status, 400);

  const created = await call('POST', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}/notes`, {
    token: staffToken,
    body: { body: 'Prefers afternoon slots; allergic to a specific product.' },
  });
  assert.equal(created.status, 201);
  assert.equal(created.json.user_id, staffId);
  assert.equal(created.json.user_name, 'Sam');

  const notes = await call('GET', `/admin/businesses/${businessId}/conversations/${PHONE_ONE}/notes`, {
    token: staffToken,
  });
  assert.equal(notes.json.length, 1);
  assert.match(notes.json[0].body, /afternoon slots/);

  const list = await admin('GET', `/admin/businesses/${businessId}/conversations`);
  assert.equal(list.json.items.find((item) => item.customer === PHONE_ONE).notes_count, 1);

  const thread = await admin('GET', `/admin/businesses/${businessId}/messages?customer=${PHONE_ONE}`);
  assert.ok(
    thread.json.every((message) => !message.body.includes('afternoon slots')),
    'a note must never be queued or stored as a customer message',
  );
});

test('a new inbound message reopens a resolved conversation', async () => {
  await call('PATCH', `/admin/businesses/${businessId}/conversations/${PHONE_TWO}`, {
    token: staffToken,
    body: { status: 'resolved' },
  });

  const simulated = await fetch(`${base()}/simulate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    // A message the deterministic booking bot answers itself (an unmatched
    // "hello again" would be handed off to a human, setting status pending).
    body: JSON.stringify({ phone_number_id: 'inbox_pn_1', from: PHONE_TWO, text: 'book a haircut' }),
  });
  assert.equal(simulated.status, 200);

  const detail = await call('GET', `/admin/businesses/${businessId}/conversations/${PHONE_TWO}`, {
    token: staffToken,
  });
  assert.equal(detail.json.state.status, 'open');
});

test('team endpoint lists members without secrets', async () => {
  const team = await call('GET', `/admin/businesses/${businessId}/team`, { token: staffToken });
  assert.equal(team.status, 200);
  const sam = team.json.find((member) => member.id === staffId);
  assert.ok(sam);
  assert.equal(sam.is_me, true);
  assert.equal(sam.role, 'staff');
  for (const member of team.json) {
    assert.deepEqual(Object.keys(member).sort(), ['email', 'id', 'is_me', 'name', 'role']);
  }
});

test('canned responses can be managed by any member and are business-scoped', async () => {
  const missing = await call('POST', `/admin/businesses/${businessId}/canned-responses`, {
    token: staffToken,
    body: { title: 'No body' },
  });
  assert.equal(missing.status, 400);

  const longTitle = await call('POST', `/admin/businesses/${businessId}/canned-responses`, {
    token: staffToken,
    body: { title: 'x'.repeat(81), body: 'hello' },
  });
  assert.equal(longTitle.status, 400);

  const created = await call('POST', `/admin/businesses/${businessId}/canned-responses`, {
    token: staffToken,
    body: { title: 'Directions', body: 'We are above the bakery on Main Street.' },
  });
  assert.equal(created.status, 201);
  const cannedId = created.json.id;

  const list = await call('GET', `/admin/businesses/${businessId}/canned-responses`, { token: staffToken });
  assert.equal(list.json.length, 1);
  assert.equal(list.json[0].title, 'Directions');

  const patched = await call('PATCH', `/admin/businesses/${businessId}/canned-responses/${cannedId}`, {
    token: staffToken,
    body: { body: 'We are next to the bakery on Main Street.' },
  });
  assert.equal(patched.status, 200);
  assert.equal(patched.json.title, 'Directions');

  assert.equal(
    (
      await call('PATCH', `/admin/businesses/${businessId}/canned-responses/999999`, {
        token: staffToken,
        body: { title: 'Nope' },
      })
    ).status,
    404,
  );
  assert.equal(
    (await call('GET', `/admin/businesses/${businessId}/canned-responses`, { token: outsiderToken })).status,
    404,
  );

  const removed = await call('DELETE', `/admin/businesses/${businessId}/canned-responses/${cannedId}`, {
    token: staffToken,
  });
  assert.equal(removed.status, 204);
  const empty = await call('GET', `/admin/businesses/${businessId}/canned-responses`, { token: staffToken });
  assert.equal(empty.json.length, 0);
});
