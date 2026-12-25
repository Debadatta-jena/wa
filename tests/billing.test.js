// Stripe webhook verification and entitlement transitions, without network.
process.env.DB_PATH = ':memory:';

const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const db = (await import('../src/db-async.js')).default;
const {
  applyStripeEvent,
  entitlement,
  parseStripeSignature,
  signStripePayload,
  verifyStripeSignature,
} = await import('../src/billing.js');

const SECRET = 'whsec_test_secret_0123456789';

test('stripe signature parses and verifies a signed payload', async () => {
  const body = Buffer.from(JSON.stringify({ id: 'evt_1', type: 'invoice.paid' }));
  const header = signStripePayload(body, SECRET);
  const parsed = parseStripeSignature(header);
  assert.ok(parsed.timestamp > 0);
  assert.equal(parsed.signatures.length, 1);
  assert.deepEqual(verifyStripeSignature(body, header, SECRET), { ok: true });
});

test('stripe signature rejects tampering, wrong secret and stale timestamps', async () => {
  const body = Buffer.from(JSON.stringify({ id: 'evt_2' }));
  const header = signStripePayload(body, SECRET);
  assert.equal(verifyStripeSignature(Buffer.from('{"id":"evt_3"}'), header, SECRET).ok, false);
  assert.equal(verifyStripeSignature(body, header, 'whsec_other_secret').ok, false);
  assert.equal(verifyStripeSignature(body, header, SECRET, { now: Date.now() + 10 * 60 * 1000 }).ok, false);
  assert.equal(verifyStripeSignature(body, '', SECRET).ok, false);
  assert.equal(verifyStripeSignature(body, header, '').ok, false);
});

test('entitlement allows trial, active and past_due, blocks expired', async () => {
  const now = Date.now();
  assert.equal(entitlement({ trial_ends_at: now + 86400000 }, now).active, true);
  assert.equal(entitlement({ subscription_status: 'active' }, now).active, true);
  assert.equal(entitlement({ subscription_status: 'trialing' }, now).active, true);
  assert.equal(entitlement({ subscription_status: 'past_due' }, now).active, true);
  assert.equal(entitlement({ subscription_status: 'canceled' }, now).active, false);
  assert.equal(entitlement({ trial_ends_at: now - 1000 }, now).active, false);
});

test('checkout completion activates the plan on the right business', async () => {
  const inserted = await db
    .prepare("insert into businesses(name, phone_number_id, slug, created_at) values('Billing Salon','bill_pn_1','billing-salon',?) returning id")
    .run(Date.now());
  const id = Number(inserted.lastInsertRowid);

  const changed = await applyStripeEvent(db, {
    type: 'checkout.session.completed',
    data: {
      object: {
        customer: 'cus_123',
        subscription: 'sub_123',
        metadata: { business_id: String(id), plan: 'pro' },
      },
    },
  });
  assert.equal(changed, 1);
  const row = await db.prepare('select * from businesses where id=?').get(id);
  assert.equal(row.plan, 'pro');
  assert.equal(row.subscription_status, 'active');
  assert.equal(row.stripe_customer_id, 'cus_123');
  assert.equal(row.stripe_subscription_id, 'sub_123');
});

test('subscription updates resolve by subscription id, then deletion cancels', async () => {
  const row = await db.prepare("select * from businesses where phone_number_id='bill_pn_1'").get();
  await applyStripeEvent(db, {
    type: 'customer.subscription.updated',
    data: { object: { id: 'sub_123', customer: 'cus_123', status: 'past_due' } },
  });
  assert.equal((await db.prepare('select subscription_status as s from businesses where id=?').get(row.id)).s, 'past_due');

  await applyStripeEvent(db, {
    type: 'customer.subscription.deleted',
    data: { object: { id: 'sub_123', customer: 'cus_123', status: 'canceled' } },
  });
  const after = await db.prepare('select * from businesses where id=?').get(row.id);
  assert.equal(after.subscription_status, 'canceled');
  assert.equal(after.plan, 'free');
});

test('past_due keeps access for a grace week, then stops', async () => {
  const now = Date.now();
  const fresh = entitlement({ subscription_status: 'past_due', past_due_since: now - 86400000 }, now);
  assert.equal(fresh.active, true);
  assert.equal(fresh.reason, 'past_due');
  assert.ok(fresh.grace_days_left <= 7 && fresh.grace_days_left >= 5);

  const expired = entitlement({ subscription_status: 'past_due', past_due_since: now - 8 * 86400000 }, now);
  assert.equal(expired.active, false);
  assert.equal(expired.reason, 'past_due_expired');
});

test('invoice failure starts the past_due clock once and payment clears it', async () => {
  const row = await db.prepare("select * from businesses where phone_number_id='bill_pn_1'").get();
  await applyStripeEvent(db, {
    type: 'invoice.payment_failed',
    data: { object: { id: 'in_1', subscription: 'sub_123', customer: 'cus_123', amount_due: 4900, currency: 'usd' } },
  });
  const due = await db
    .prepare('select subscription_status as s, past_due_since as since from businesses where id=?')
    .get(row.id);
  assert.equal(due.s, 'past_due');
  assert.ok(due.since > 0);

  // A repeated webhook must not extend the grace window.
  await applyStripeEvent(db, {
    type: 'customer.subscription.updated',
    data: { object: { id: 'sub_123', customer: 'cus_123', status: 'past_due' } },
  });
  assert.equal((await db.prepare('select past_due_since as since from businesses where id=?').get(row.id)).since, due.since);

  await applyStripeEvent(db, {
    type: 'invoice.paid',
    data: { object: { id: 'in_2', subscription: 'sub_123', customer: 'cus_123', amount_paid: 4900, currency: 'usd' } },
  });
  const paid = await db
    .prepare('select subscription_status as s, past_due_since as since from businesses where id=?')
    .get(row.id);
  assert.equal(paid.s, 'active');
  assert.equal(paid.since, null);
});

test('checkout without a plan in metadata keeps the existing plan', async () => {
  const inserted = await db
    .prepare(
      "insert into businesses(name, phone_number_id, slug, created_at, plan) values('Meta-less Salon','bill_pn_2','meta-less',?, 'starter') returning id",
    )
    .run(Date.now());
  const id = Number(inserted.lastInsertRowid);
  await applyStripeEvent(db, {
    type: 'checkout.session.completed',
    data: { object: { customer: 'cus_2', subscription: 'sub_2', metadata: { business_id: String(id) } } },
  });
  const row = await db.prepare('select plan, subscription_status from businesses where id=?').get(id);
  assert.equal(row.plan, 'starter');
  assert.equal(row.subscription_status, 'active');
});

test('unknown events are ignored and never throw', async () => {
  assert.equal(await applyStripeEvent(db, { type: 'customer.created', data: { object: {} } }), 0);
  assert.equal(await applyStripeEvent(db, {}), 0);
});
