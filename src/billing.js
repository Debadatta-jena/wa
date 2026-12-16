// Billing entitlements. Stripe is optional: without keys the app still runs and
// every business simply stays on its trial/free plan. The webhook verifier is
// implemented here so it can be unit-tested without network access.
import crypto from 'node:crypto';

export const PLANS = ['free', 'trial', 'starter', 'pro'];
export const SUBSCRIPTION_STATUSES = ['trialing', 'active', 'past_due', 'canceled', 'unpaid'];

/** Parse `Stripe-Signature: t=...,v1=...` into its parts. */
export function parseStripeSignature(header) {
  const parts = String(header ?? '').split(',');
  const parsed = { timestamp: null, signatures: [] };
  for (const part of parts) {
    const [key, value] = part.split('=').map((s) => s?.trim());
    if (!key || !value) continue;
    if (key === 't') parsed.timestamp = Number(value);
    else if (key === 'v1') parsed.signatures.push(value);
  }
  return parsed;
}

/**
 * Verify a Stripe webhook signature (documented scheme: HMAC-SHA256 of
 * `${t}.${rawBody}` with the endpoint secret, 5-minute tolerance).
 * Returns { ok, reason }.
 */
export function verifyStripeSignature(rawBody, header, secret, { toleranceSeconds = 300, now = Date.now() } = {}) {
  if (!secret) return { ok: false, reason: 'webhook secret is not configured' };
  const { timestamp, signatures } = parseStripeSignature(header);
  if (!timestamp || !Number.isFinite(timestamp)) return { ok: false, reason: 'missing timestamp' };
  if (Math.abs(now / 1000 - timestamp) > toleranceSeconds) return { ok: false, reason: 'timestamp outside tolerance' };
  if (!signatures.length) return { ok: false, reason: 'missing signature' };

  const expected = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();
  for (const signature of signatures) {
    const received = Buffer.from(signature, 'hex');
    if (received.length === expected.length && crypto.timingSafeEqual(received, expected)) {
      return { ok: true };
    }
  }
  return { ok: false, reason: 'signature mismatch' };
}

export function signStripePayload(rawBody, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest('hex');
  return `t=${timestamp},v1=${signature}`;
}

/** True while the business may use paid features. */
export function entitlement(business, now = Date.now()) {
  const status = business?.subscription_status;
  if (status === 'active' || status === 'trialing') return { active: true, reason: status };
  const trialEnds = Number(business?.trial_ends_at) || 0;
  if (!status && trialEnds > now) return { active: true, reason: 'trial', trial_days_left: Math.ceil((trialEnds - now) / 86400000) };
  if (status === 'past_due') return { active: true, reason: 'past_due' };
  return { active: false, reason: status || 'trial_expired' };
}

/**
 * Apply a Stripe event to the database. Unknown events are ignored (Stripe
 * retries on non-2xx, so only signature failures should ever 4xx).
 */
export function applyStripeEvent(db, event) {
  const type = String(event?.type ?? '');
  const object = event?.data?.object ?? {};
  const now = Date.now();

  const byBusiness = (id) => (id ? db.prepare('select id from businesses where id=?').get(Number(id)) : null);
  const bySubscription = (sub) =>
    sub ? db.prepare('select id from businesses where stripe_subscription_id=?').get(String(sub)) : null;
  const byCustomer = (customer) =>
    customer ? db.prepare('select id from businesses where stripe_customer_id=?').get(String(customer)) : null;

  const update = (id, fields) => {
    const keys = Object.keys(fields).filter((key) => fields[key] !== undefined);
    if (!id || !keys.length) return 0;
    return db
      .prepare(`update businesses set ${keys.map((k) => `${k}=?`).join(', ')} where id=?`)
      .run(...keys.map((k) => fields[k]), id).changes;
  };

  switch (type) {
    case 'checkout.session.completed': {
      const id = byBusiness(object.metadata?.business_id)?.id ?? byCustomer(object.customer)?.id;
      const plan = PLANS.includes(object.metadata?.plan) ? object.metadata.plan : 'pro';
      return update(id, {
        plan,
        subscription_status: 'active',
        stripe_customer_id: object.customer ?? undefined,
        stripe_subscription_id: object.subscription ?? undefined,
      });
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const id = bySubscription(object.id)?.id ?? byCustomer(object.customer)?.id ?? byBusiness(object.metadata?.business_id)?.id;
      const status = SUBSCRIPTION_STATUSES.includes(object.status) ? object.status : 'active';
      return update(id, {
        plan: status === 'trialing' ? 'trial' : 'pro',
        subscription_status: status,
        stripe_customer_id: object.customer ?? undefined,
        stripe_subscription_id: object.id ?? undefined,
      });
    }
    case 'customer.subscription.deleted': {
      const id = bySubscription(object.id)?.id ?? byCustomer(object.customer)?.id;
      return update(id, { subscription_status: 'canceled', plan: 'free' });
    }
    case 'invoice.payment_failed': {
      const id = bySubscription(object.subscription)?.id ?? byCustomer(object.customer)?.id;
      return update(id, { subscription_status: 'past_due' });
    }
    case 'invoice.paid': {
      const id = bySubscription(object.subscription)?.id ?? byCustomer(object.customer)?.id;
      return update(id, { subscription_status: 'active' });
    }
    default:
      return 0;
  }
}
