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

/**
 * Plan limits enforced server-side on growth resources. These are product
 * guardrails, not a block on exporting or reading data: an expired trial or a
 * downgraded plan still lets owners access everything they already created.
 */
export const PLAN_LIMITS = Object.freeze({
  free: { staff: 3, contacts: 1000, broadcasts_per_month: 5 },
  trial: { staff: 5, contacts: 2000, broadcasts_per_month: 10 },
  starter: { staff: 10, contacts: 10000, broadcasts_per_month: 100 },
  pro: { staff: 50, contacts: 100000, broadcasts_per_month: 1000 },
});

export function planName(business) {
  const plan = String(business?.plan || 'free');
  return Object.prototype.hasOwnProperty.call(PLAN_LIMITS, plan) ? plan : 'free';
}

export function limitsFor(business) {
  return { ...PLAN_LIMITS[planName(business)] };
}

/** Number of campaigns created in the current UTC calendar month. */
export async function broadcastsThisMonth(db, businessId, now = Date.now()) {
  const date = new Date(now);
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  return (
    await db
      .prepare('select count(*) as c from broadcasts where business_id=? and created_at>=?')
      .get(businessId, monthStart)
  ).c;
}

/**
 * Check a growth-resource limit. `field` is one of staff/contacts/broadcasts_per_month.
 * Returns null when within limit, or a ready-to-send error payload.
 */
export function limitExceeded(business, field, currentCount) {
  const limits = limitsFor(business);
  const max = limits[field];
  if (!Number.isFinite(max) || currentCount < max) return null;
  return {
    error: `plan limit reached: ${field.replaceAll('_', ' ')} (${max} on the ${planName(business)} plan)`,
    code: 'plan_limit',
    field,
    limit: max,
    plan: planName(business),
  };
}

/**
 * How long a `past_due` subscription keeps access while Stripe retries the
 * payment. After this the account is no longer entitled (data stays readable).
 */
export const PAST_DUE_GRACE_MS = 7 * 24 * 3600 * 1000;

/** True while the business may use paid features. */
export function entitlement(business, now = Date.now()) {
  const status = business?.subscription_status;
  if (status === 'active' || status === 'trialing') return { active: true, reason: status };
  const trialEnds = Number(business?.trial_ends_at) || 0;
  if (!status && trialEnds > now) return { active: true, reason: 'trial', trial_days_left: Math.ceil((trialEnds - now) / 86400000) };
  if (status === 'past_due') {
    const since = Number(business?.past_due_since) || 0;
    if (since && now - since > PAST_DUE_GRACE_MS) {
      return { active: false, reason: 'past_due_expired', grace_ended_at: since + PAST_DUE_GRACE_MS };
    }
    return {
      active: true,
      reason: 'past_due',
      grace_days_left: since ? Math.max(0, Math.ceil((since + PAST_DUE_GRACE_MS - now) / 86400000)) : null,
    };
  }
  return { active: false, reason: status || 'trial_expired' };
}

/** Stripe events we persist for the platform console's billing history. */
const BILLING_EVENT_TYPES = new Set([
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
]);

/**
 * Persist one handled Stripe event. Idempotent by Stripe event id, so a retried
 * webhook cannot double count an invoice. Amounts come from Stripe itself; we
 * never invent prices.
 */
async function recordBillingEvent(db, event, businessId) {
  const type = String(event?.type ?? '');
  if (!BILLING_EVENT_TYPES.has(type)) return;
  const object = event?.data?.object ?? {};
  const amount = Number(object.amount_paid ?? object.amount_due ?? object.amount_total);
  await db.prepare(
    `insert into billing_events(business_id,stripe_event_id,type,object_id,amount_cents,currency,status,created_at)
     values(?,?,?,?,?,?,?,?) on conflict do nothing`,
  ).run(
    businessId ?? null,
    event.id ? String(event.id) : null,
    type,
    object.id ? String(object.id) : object.subscription ? String(object.subscription) : null,
    Number.isFinite(amount) ? Math.round(amount) : null,
    typeof object.currency === 'string' ? object.currency.toUpperCase() : null,
    typeof object.status === 'string' ? object.status : null,
    Date.now(),
  );
}

/**
 * Apply a Stripe event to the database. Unknown events are ignored (Stripe
 * retries on non-2xx, so only signature failures should ever 4xx).
 */
export async function applyStripeEvent(db, event) {
  const type = String(event?.type ?? '');
  const object = event?.data?.object ?? {};

  const byBusiness = (id) => (id ? db.prepare('select id from businesses where id=?').get(Number(id)) : null);
  const bySubscription = (sub) =>
    sub ? db.prepare('select id from businesses where stripe_subscription_id=?').get(String(sub)) : null;
  const byCustomer = (customer) =>
    customer ? db.prepare('select id from businesses where stripe_customer_id=?').get(String(customer)) : null;

  const update = async (id, fields) => {
    const keys = Object.keys(fields).filter((key) => fields[key] !== undefined);
    if (!id || !keys.length) return 0;
    return (
      await db
        .prepare(`update businesses set ${keys.map((k) => `${k}=?`).join(', ')} where id=?`)
        .run(...keys.map((k) => fields[k]), id)
    ).changes;
  };

  let id = null;
  let fields = {};

  switch (type) {
    case 'checkout.session.completed': {
      id =
        (await byBusiness(object.metadata?.business_id))?.id ??
        (await byCustomer(object.customer))?.id ??
        null;
      // Never grant a plan we cannot prove was purchased: without metadata the
      // existing plan is kept (the subscription events carry the real state).
      const purchased = PLANS.includes(object.metadata?.plan) ? object.metadata.plan : null;
      fields = {
        ...(purchased ? { plan: purchased } : {}),
        subscription_status: 'active',
        stripe_customer_id: object.customer ?? undefined,
        stripe_subscription_id: object.subscription ?? undefined,
      };
      break;
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      id =
        (await bySubscription(object.id))?.id ??
        (await byCustomer(object.customer))?.id ??
        (await byBusiness(object.metadata?.business_id))?.id ??
        null;
      const status = SUBSCRIPTION_STATUSES.includes(object.status) ? object.status : 'active';
      // Never force a plan here: a Starter customer would silently become Pro.
      // Prefer the plan chosen at checkout (subscription metadata); when it is
      // missing, keep whatever plan the business already has.
      const metaPlan = PLANS.includes(object.metadata?.plan) ? object.metadata.plan : null;
      const plan = metaPlan ?? (status === 'trialing' ? 'trial' : null);
      fields = {
        ...(plan ? { plan } : {}),
        subscription_status: status,
        stripe_customer_id: object.customer ?? undefined,
        stripe_subscription_id: object.id ?? undefined,
      };
      break;
    }
    case 'customer.subscription.deleted': {
      id = (await bySubscription(object.id))?.id ?? (await byCustomer(object.customer))?.id ?? null;
      fields = { subscription_status: 'canceled', plan: 'free' };
      break;
    }
    case 'invoice.payment_failed': {
      id = (await bySubscription(object.subscription))?.id ?? (await byCustomer(object.customer))?.id ?? null;
      fields = { subscription_status: 'past_due' };
      break;
    }
    case 'invoice.paid': {
      id = (await bySubscription(object.subscription))?.id ?? (await byCustomer(object.customer))?.id ?? null;
      fields = { subscription_status: 'active' };
      break;
    }
    default:
      return 0;
  }

  const changes = await update(id, fields);
  // Track when the account first became past due: the grace window must not be
  // extended by every retried Stripe webhook, and it clears on recovery.
  if (id && fields.subscription_status === 'past_due') {
    await db
      .prepare(
        "update businesses set past_due_since=? where id=? and subscription_status='past_due' and past_due_since is null",
      )
      .run(Date.now(), id);
  } else if (id && fields.subscription_status) {
    await db.prepare('update businesses set past_due_since=null where id=?').run(id);
  }
  await recordBillingEvent(db, event, id);
  return changes;
}
