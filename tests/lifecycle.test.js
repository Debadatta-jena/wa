// Trial lifecycle emails: sent once per stage, never for paying customers,
// skipped when mail is not configured, and reset when an operator extends.
process.env.DB_PATH = ':memory:';
process.env.LOG_LEVEL = 'silent';

const { test, before } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const db = (await import('../src/db-async.js')).default;
const { runTrialEmails, resetTrialEmails } = await import('../src/lifecycle.js');

const DAY = 24 * 3600 * 1000;
const NOW = 1_800_000_000_000;

async function addBusiness(name, { plan = 'trial', status = null, trialEndsAt, ownerEmail = 'owner@example.com' }) {
  const created = await db
    .prepare('insert into businesses(name, phone_number_id, created_at, plan, subscription_status, trial_ends_at) values(?,?,?,?,?,?) returning id')
    .run(name, `phone_${name}`, NOW - 10 * DAY, plan, status, trialEndsAt);
  const businessId = Number(created.lastInsertRowid);
  let user = await db.prepare('select id from users where email=?').get(ownerEmail);
  if (!user) {
    const inserted = await db
      .prepare('insert into users(email, password_hash, created_at) values(?,?,?) returning id')
      .run(ownerEmail, 'not-a-real-hash', NOW - 10 * DAY);
    user = { id: Number(inserted.lastInsertRowid) };
  }
  await db.prepare('insert into memberships(user_id, business_id, role, created_at) values(?,?,?,?)').run(
    user.id,
    businessId,
    'owner',
    NOW - 10 * DAY,
  );
  return businessId;
}

function collector() {
  const sent = [];
  const mailer = async (message) => {
    sent.push(message);
    return { ok: true };
  };
  return { sent, mailer };
}

before(async () => {
  // 2 days left -> 3-day reminder
  await addBusiness('ThreeDay', { trialEndsAt: NOW + 2 * DAY });
  // 12 hours left -> 1-day reminder
  await addBusiness('OneDay', { trialEndsAt: NOW + 12 * 3600 * 1000 });
  // already ended
  await addBusiness('Ended', { trialEndsAt: NOW - DAY });
  // paying customer - never gets trial mail
  await addBusiness('Paying', { plan: 'pro', status: 'active', trialEndsAt: NOW - 2 * DAY });
  // owner account without an email is impossible; a business with no members is skipped
  await db.prepare('insert into businesses(name, phone_number_id, created_at, plan, trial_ends_at) values(?,?,?,?,?)').run(
    'NoOwner',
    'phone_no_owner',
    NOW - 10 * DAY,
    'trial',
    NOW + DAY,
  );
});

test('sends one reminder per stage and records it so it is never repeated', async () => {
  const { sent, mailer } = collector();
  const first = await runTrialEmails({ now: NOW, mailer });
  assert.equal(first.sent, 3);
  assert.equal(first.failed, 0);

  const byName = (name) => sent.filter((message) => message.subject.includes(name));
  assert.equal(byName('ThreeDay').length, 1);
  assert.match(byName('ThreeDay')[0].subject, /3 days/);
  assert.equal(byName('OneDay').length, 1);
  assert.match(byName('OneDay')[0].subject, /tomorrow/);
  assert.equal(byName('Ended').length, 1);
  assert.match(byName('Ended')[0].subject, /ended/);
  assert.equal(byName('Paying').length, 0);
  assert.equal(byName('NoOwner').length, 0);
  assert.equal(sent[0].to, 'owner@example.com');

  // Second tick the same hour: nothing is sent again.
  const second = await runTrialEmails({ now: NOW, mailer });
  assert.equal(second.sent, 0);
});

test('skips silently when mail is not configured', async () => {
  const result = await runTrialEmails({ now: NOW, env: {} });
  assert.equal(result.sent, 0);
  assert.equal(result.skipped, 'mail_not_configured');
});

test('a provider failure is reported and retried on the next run', async () => {
  const businessId = await addBusiness('Retry', { trialEndsAt: NOW + 2 * DAY, ownerEmail: 'retry@example.com' });
  let attempts = 0;
  const flaky = async () => {
    attempts += 1;
    return attempts === 1 ? { ok: false, error: 'temporary' } : { ok: true };
  };
  const first = await runTrialEmails({ now: NOW, mailer: flaky });
  assert.equal(first.failed, 1);
  assert.equal(
    await db.prepare('select 1 from lifecycle_emails where business_id=?').get(businessId),
    undefined,
  );
  const second = await runTrialEmails({ now: NOW, mailer: flaky });
  assert.equal(second.sent, 1);
});

test('resetTrialEmails forgets the reminders so a new trial can send them again', async () => {
  const business = await db.prepare("select business_id from lifecycle_emails where kind='trial_3d' limit 1").get();
  assert.ok(business);
  assert.ok((await resetTrialEmails(db, business.business_id)) >= 1);
  assert.equal(
    (await db.prepare('select count(*) as n from lifecycle_emails where business_id=?').get(business.business_id)).n,
    0,
  );
});
