// Retention pruning and outbound email providers (Resend HTTP API + MAIL_CMD).
process.env.DB_PATH = ':memory:';

const { test, after } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const http = (await import('node:http')).default;
const db = (await import('../src/db-async.js')).default;
const { runMaintenance, retentionPolicy } = await import('../src/maintenance.js');
const { mailConfigured, mailProvider, sendMail, splitArgv } = await import('../src/mail.js');

const DAY = 24 * 3600 * 1000;
const NOW = 1_800_000_000_000;

async function seedBusiness() {
  return Number(
    (await db
      .prepare("insert into businesses(name, phone_number_id, slug, created_at) values(?,?,?,?) returning id")
      .run(`Maint ${Math.random()}`, `maint_${Math.random()}`, `maint-${Math.random()}`, NOW)).lastInsertRowid,
  );
}

test('maintenance prunes expired auth rows and old operational data by window', async () => {
  const businessId = await seedBusiness();
  const old = NOW - 400 * DAY;
  const recent = NOW - 2 * DAY;

  await db.prepare('insert into user_sessions(token_hash,user_id,created_at,expires_at) values(?,?,?,?)').run('sess_old', 1, old, NOW - 1000);
  await db.prepare('insert into user_sessions(token_hash,user_id,created_at,expires_at) values(?,?,?,?)').run('sess_live', 1, old, NOW + DAY);
  await db.prepare('insert into password_resets(token_hash,user_id,created_at,expires_at) values(?,?,?,?)').run('reset_old', 1, old, NOW - 1000);
  await db.prepare('insert into invitations(business_id,email,role,token_hash,created_at,expires_at) values(?,?,?,?,?,?)').run(businessId, 'inv@example.com', 'staff', 'inv_old', old, NOW - 1000);
  await db.prepare('insert into webhook_events(id,ts) values(?,?)').run('wh_old', NOW - 10 * DAY);
  await db.prepare('insert into webhook_events(id,ts) values(?,?)').run('wh_recent', recent);
  const outbox = db.prepare('insert into outbox(business_id,to_phone,kind,payload,status,next_attempt_at,created_at,sent_at) values(?,?,?,?,?,?,?,?)');
  await outbox.run(businessId, '919000000001', 'text', '{}', 'sent', old, old, old);
  await outbox.run(businessId, '919000000001', 'text', '{}', 'sent', recent, recent, recent);
  await outbox.run(businessId, '919000000001', 'text', '{}', 'pending', old, old, null);
  await db.prepare('insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?)').run(businessId, '919000000001', 'user', 'old', old);
  await db.prepare('insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?)').run(businessId, '919000000001', 'user', 'recent', recent);
  const veryOld = NOW - 1000 * DAY;
  await db.prepare("insert into audit_log(business_id,actor_type,action,ts) values(?,?,?,?)").run(businessId, 'user', 'old_action', veryOld);
  await db.prepare("insert into audit_log(business_id,actor_type,action,ts) values(?,?,?,?)").run(businessId, 'user', 'recent_action', recent);
  await db.prepare('insert into conversation_notes(business_id,customer,body,created_at) values(?,?,?,?)').run(businessId, '919000000001', 'note', veryOld);
  await db.prepare('insert into contacts(business_id,phone,created_at) values(?,?,?)').run(businessId, '919000000099', old);

  const removed = await runMaintenance({ now: NOW, env: {} });
  assert.equal(removed.expired_sessions, 1);
  assert.equal(removed.expired_password_resets, 1);
  assert.equal(removed.expired_invitations, 1);
  assert.equal(removed.webhook_events, 1);
  assert.equal(removed.outbox, 1);
  assert.equal(removed.messages, 1);
  assert.equal(removed.audit_log, 1);
  assert.equal(removed.conversation_notes, 1);

  assert.ok(await db.prepare("select 1 from user_sessions where token_hash='sess_live'").get());
  assert.ok(await db.prepare("select 1 from webhook_events where id='wh_recent'").get());
  assert.ok(await db.prepare("select 1 from messages where body='recent'").get());
  assert.ok(await db.prepare("select 1 from audit_log where action='recent_action'").get());
  // Pending outbox jobs are never pruned, and contacts are never auto-deleted.
  assert.equal((await db.prepare("select count(*) as c from outbox where status='pending'").get()).c, 1);
  assert.ok(await db.prepare('select 1 from contacts where phone=?').get('919000000099'));
});

test('retention windows are configurable and 0 disables a prune', async () => {
  const businessId = await seedBusiness();
  const old = NOW - 5000 * DAY;
  await db.prepare('insert into webhook_events(id,ts) values(?,?)').run('wh_keep', old);
  await db.prepare('insert into audit_log(business_id,actor_type,action,ts) values(?,?,?,?)').run(businessId, 'user', 'kept_action', old);
  const removed = await runMaintenance({
    now: NOW,
    env: { RETENTION_WEBHOOK_EVENTS_DAYS: '0', RETENTION_AUDIT_DAYS: '0', RETENTION_MESSAGES_DAYS: '0' },
  });
  assert.equal(removed.webhook_events, 0);
  assert.equal(removed.audit_log, 0);
  assert.ok(await db.prepare("select 1 from webhook_events where id='wh_keep'").get());
  assert.ok(await db.prepare("select 1 from audit_log where action='kept_action'").get());

  const policy = retentionPolicy({ RETENTION_WEBHOOK_EVENTS_DAYS: '3' });
  assert.equal(policy.webhook_events_days, 3);
  assert.equal(policy.audit_log_days, 730);
});

test('mail provider detection prefers Resend, then MAIL_CMD', async () => {
  assert.equal(mailProvider({}), null);
  assert.equal(mailConfigured({}), false);
  assert.equal(mailProvider({ MAIL_CMD: 'sendmail' }), 'cmd');
  assert.equal(mailProvider({ MAIL_CMD: 'sendmail', RESEND_API_KEY: 're_1' }), 'resend');
  assert.equal(mailConfigured({ RESEND_API_KEY: 're_1' }), true);
  assert.deepEqual(splitArgv('node "scripts/mail.js" --to {to}'), ['node', 'scripts/mail.js', '--to', '{to}']);
});

test('Resend provider posts to the HTTP API with the right payload and headers', async () => {
  const requests = [];
  let reply = { status: 200, body: { id: 'email_123' } };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body: JSON.parse(body) });
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/emails`;
  const env = { RESEND_API_KEY: 're_test_key', MAIL_FROM: 'Bot <bot@example.com>', RESEND_API_URL: url };
  try {
    const ok = await sendMail({ to: 'customer@example.com', subject: 'Reset your password', text: 'Use this link', env });
    assert.equal(ok.ok, true);
    assert.equal(ok.provider, 'resend');
    assert.equal(ok.id, 'email_123');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, 'POST');
    assert.equal(requests[0].url, '/emails');
    assert.equal(requests[0].headers.authorization, 'Bearer re_test_key');
    assert.equal(requests[0].body.from, 'Bot <bot@example.com>');
    assert.deepEqual(requests[0].body.to, ['customer@example.com']);
    assert.equal(requests[0].body.subject, 'Reset your password');
    assert.equal(requests[0].body.text, 'Use this link');

    reply = { status: 422, body: { message: 'Invalid `from` field' } };
    const failed = await sendMail({ to: 'customer@example.com', subject: 'Hi', text: 'Body', env });
    assert.equal(failed.ok, false);
    assert.match(failed.reason, /Invalid `from` field/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('MAIL_CMD provider executes an argv template without a shell', async () => {
  const script = "process.stdout.write(process.argv[1] + '|' + process.argv[2])";
  const env = { MAIL_CMD: `"${process.execPath}" -e "${script}" {to} "{subject}"` };
  const result = await sendMail({ to: 'a@example.com', subject: 'hello world', text: 'body', env });
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.provider, 'cmd');

  const failing = await sendMail({
    to: 'a@example.com',
    subject: 'x',
    text: 'y',
    env: { MAIL_CMD: `"${process.execPath}" -e "process.exit(3)"` },
  });
  assert.equal(failing.ok, false);
});

test('unconfigured mail returns a clear failure instead of throwing', async () => {
  const result = await sendMail({ to: 'a@example.com', subject: 'x', text: 'y', env: {} });
  assert.equal(result.ok, false);
  assert.match(result.reason, /no email provider configured/);
});

after(async () => {
  // Nothing global to tear down; the in-memory database closes with the process.
});
