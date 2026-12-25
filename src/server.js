import express from 'express';
import crypto from 'node:crypto';
import db from './db-async.js';
const adb = db;
import { answer, handle, svcs } from './bot.js';
import { serial } from './queue.js';
import { config, assertConfig } from './config.js';
import { validateBusinessInput } from './validate.js';
import { createAnalyticsCache, normalizeDays } from './analytics.js';
import { logger } from './logger.js';
import { metrics, renderMetrics } from './metrics.js';
import { enqueue } from './outbox.js';
import {
  MEDIA_TYPES,
  chunkText,
  interactivePayload,
  mediaPayload,
  normalizePhone,
  textPayload,
  templatePayload,
} from './whatsapp.js';
import { extractInboundText, statusUpdate, describeUnsupported } from './inbound.js';
import {
  WINDOW_MS,
  automationPaused,
  classifyOptOut,
  getContact,
  pauseAutomation,
  resumeAutomation,
  setOptOut,
  touchContact,
  windowOpen,
} from './contacts.js';
import {
  MAX_BROADCAST_TAG_FILTERS,
  getContactTags,
  listTags,
  normalizeTag,
  parseTagList,
  phonesWithTags,
  setContactTags,
  tagsByPhone,
} from './tags.js';
import { startWorker } from './worker.js';
import { createBooking } from './bookings.js';
import { CALENDAR_LOOKAHEAD_MS, buildCalendar, calendarToken, verifyCalendarToken } from './ics.js';
import { isoOrEmpty, toCsv } from './csv.js';
import { createLoadShed } from './limits.js';
import {
  MAX_PASSWORD_LENGTH,
  createAuthSession,
  createSession,
  dummyPasswordHash,
  getSession,
  hashPassword,
  hashToken,
  isValidEmail,
  listUserSessions,
  newSessionToken,
  normalizeEmail,
  parseBearer,
  passwordProblem,
  pruneSessions,
  publicUser,
  revokeSession,
  revokeUserSessionById,
  revokeUserSessions,
  rotateRefreshToken,
  SESSION_TTL_MS,
  userBusinesses,
  verifyPassword,
} from './auth.js';
import { clientIp, logAudit } from './audit.js';
import { uniqueSlug } from './slug.js';
import {
  applyStripeEvent,
  broadcastsThisMonth,
  entitlement,
  limitExceeded,
  limitsFor,
  PLAN_LIMITS,
  planName,
  PLANS,
  SUBSCRIPTION_STATUSES,
  verifyStripeSignature,
} from './billing.js';
import { platformAccounts, platformBilling, platformOverview, tenantDetail } from './platform.js';
import { resetTrialEmails } from './lifecycle.js';
import { sendMail } from './mail.js';
import { decryptSecret, encryptSecret, secretHint } from './secrets.js';
import {
  createMfaChallenge,
  disableWithSecondFactor,
  enableTotp,
  mfaEnabled,
  regenerateWithSecondFactor,
  setupTotp,
  verifyMfaChallenge,
} from './mfa.js';
import { isSegment, segmentCounts, segmentPhones } from './segments.js';
import { notifyWaitlist } from './waitlist.js';
import {
  contactVars,
  hasTemplateVariables,
  importContacts,
  parseAttributes,
  resolveTemplateParams,
} from './contacts-import.js';
import { usageSummary } from './costs.js';
import {
  createKnowledge,
  deleteKnowledge,
  getKnowledge,
  listKnowledge,
  updateKnowledge,
  validateKnowledge,
} from './knowledge.js';
import {
  createFlow,
  deleteFlow,
  getFlow,
  listFlows,
  updateFlow,
  validateFlow,
} from './flows.js';
import {
  applyTemplateStatusEvent,
  deleteTemplate,
  getTemplate,
  insertTemplate,
  listTemplates,
  submitTemplate,
  syncTemplates,
  updateTemplate,
  validateTemplate,
} from './templates.js';

assertConfig();

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb', verify: (req, _res, buf) => { req.raw = buf; } }));

// Conservative headers for an API that is normally fronted by Caddy. Safe for
// JSON and for the public .ics feed (no inline HTML is ever served).
const REQUEST_IDS = /^[A-Za-z0-9_.:-]{8,64}$/;

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  if (config.isProd) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  const incoming = req.get('x-request-id');
  req.requestId = incoming && REQUEST_IDS.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.requestId);
  return next();
});

// Shed load before it queues behind a synchronous SQLite writer. Health and
// metrics must stay reachable while busy or an orchestrator may kill a healthy
// instance; everything else gets a fast 503 with Retry-After.
const shed = createLoadShed({
  limit: Number(process.env.MAX_INFLIGHT) || 400,
  skip: (req) => req.path === '/healthz' || req.path === '/metrics',
});
app.use(shed);

app.use((req, res, next) => {
  if (req.path === '/healthz' || req.path === '/metrics') return next();
  const started = process.hrtime.bigint();
  res.on('finish', () => {
    const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;
    metrics.inc('http_requests_total');
    metrics.observe('http_request_duration_ms', elapsedMs);
    if (res.statusCode >= 500) metrics.inc('http_5xx_total');
    if (res.statusCode === 503) metrics.inc('http_shed_total');
    logger.info('http', {
      requestId: req.requestId,
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: Math.round(elapsedMs),
    });
  });
  return next();
});

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Constant-time string compare that is also safe for empty/undefined values. */
const safeEqual = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.length || !b.length) return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
};

const bizByPhone = (id) => db.prepare('select * from businesses where phone_number_id=?').get(id);

/** Platform operator key only (metrics, /simulate in production). */
const admin = (req, res, next) => {
  if (!config.adminKey) return res.status(503).json({ error: 'admin api disabled: ADMIN_KEY is not configured' });
  if (!safeEqual(req.get('x-api-key'), config.adminKey)) return res.status(401).json({ error: 'unauthorized' });
  return next();
};

/**
 * Signed-in user (opaque bearer session) OR platform admin key. User auth works
 * even if ADMIN_KEY is unset, so a self-hosted SaaS does not depend on one
 * shared master key.
 */
const authenticate = wrap(async (req, res, next) => {
  const key = req.get('x-api-key');
  if (key) {
    if (config.adminKey && safeEqual(key, config.adminKey)) {
      req.auth = { kind: 'admin' };
      return next();
    }
    return res.status(401).json({ error: 'unauthorized' });
  }
  const token = parseBearer(req);
  if (token) {
    const session = await getSession(adb, token);
    if (session) {
      req.auth = { kind: 'user', user: session.user, tokenHash: session.tokenHash };
      return next();
    }
  }
  return res.status(401).json({ error: 'unauthorized' });
});

const membershipFor = (userId, businessId) =>
  db.prepare('select role from memberships where user_id=? and business_id=?').get(userId, businessId);

/**
 * WhatsApp credentials (encrypted token, app secret, verify token) are never
 * returned by business read APIs. Owners read configuration through the
 * dedicated `/channel` endpoint, which only exposes booleans and last-4 hints.
 */
const redactBusiness = (row) => {
  if (!row) return row;
  const { wa_token, app_secret_enc, webhook_verify_token, ...safe } = row;
  return safe;
};

/** Decrypted tenant token, falling back to the platform WA_TOKEN. */
const businessToken = (business) => {
  if (business?.wa_token) return decryptSecret(business.wa_token);
  return config.waToken || null;
};
const businessAppSecret = (business) => (business?.app_secret_enc ? decryptSecret(business.app_secret_enc) : null);
const businessVerifyToken = (business) => (business?.webhook_verify_token ? decryptSecret(business.webhook_verify_token) : null);
const encryptOrNull = (value) => (value === null || value === undefined || value === '' ? null : encryptSecret(String(value)));

/** Resolve membership for `/admin/businesses/:id/...` routes. Non-members get 404. */
const businessAccess = wrap(async (req, res, next) => {
  if (req.auth?.kind === 'admin') {
    req.businessRole = 'admin';
    return next();
  }
  if (req.auth?.kind !== 'user') return res.status(401).json({ error: 'unauthorized' });
  const id = parseId(req.params.id);
  if (!id) return next(); // routes answer 400 for malformed ids
  const membership = await membershipFor(req.auth.user.id, id);
  if (!membership) return res.status(404).json({ error: 'not found' });
  req.businessRole = membership.role;
  return next();
});

/** Owner-only operations (settings, staff, broadcasts, audit, billing). */
const requireOwner = (req, res, next) => {
  if (req.auth?.kind === 'admin' || req.businessRole === 'owner') return next();
  return res.status(403).json({ error: 'owner role required' });
};

/** Any signed-in user or admin may continue; handlers scope by membership. */
const anyAuth = authenticate;

async function canAccessBusiness(req, businessId) {
  if (req.auth?.kind === 'admin') return true;
  if (req.auth?.kind !== 'user') return false;
  return Boolean(await membershipFor(req.auth.user.id, businessId));
}

// Small in-memory sliding-window limiters for unauthenticated auth endpoints.
// Caddy adds an edge limit on top; this stops password guessing inside the app.
function createLimiter({ windowMs, max, maxKeys = 5000 }) {
  const hits = new Map();
  return function allow(key) {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((ts) => now - ts < windowMs);
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > maxKeys) {
      for (const [k, timestamps] of hits.entries()) {
        if (!timestamps.length || now - timestamps[timestamps.length - 1] > windowMs) hits.delete(k);
      }
    }
    return recent.length <= max;
  };
}

const loginLimiter = createLimiter({ windowMs: 10 * 60 * 1000, max: 40 });
const signupLimiter = createLimiter({ windowMs: 60 * 60 * 1000, max: 20 });
// Stricter per-user cap on authenticated 2FA management (disable / regenerate).
const mfaLimiter = createLimiter({ windowMs: 10 * 60 * 1000, max: 10 });
const authIp = (req) => clientIp(req) || 'local';

const parseId = (raw) => {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
};

/** True only for a real YYYY-MM-DD date (rejects 2026-02-30). */
const isRealDate = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value ?? ''));
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day
  );
};

const page = (query) => ({
  limit: Math.min(Math.max(Number(query?.limit) || 200, 1), 500),
  offset: Math.max(Number(query?.offset) || 0, 0),
});

// Legacy repairs that SQLite performs in src/db.js on boot (plaintext tenant
// secret encryption, slug/timestamp backfill, old reminder flag) also apply to
// a copied PostgreSQL database. Run them before the worker can claim any job.
if (process.env.DATABASE_URL) {
  const { normalizeLegacyData } = await import('./legacy-migrations.js');
  await normalizeLegacyData(db.pool, { warn: (message) => logger.warn(message) });
}

// ---------------------------------------------------------------------------
// Outbound: every reply goes through the durable outbox so a Graph outage or a
// restart cannot lose it. The worker sends it and records the wamid.
// ---------------------------------------------------------------------------
const worker = String(process.env.ROLE || 'all').toLowerCase() === 'api' ? null : startWorker();

async function queueReply(business, to, reply, ctx = {}) {
  const quick = Array.isArray(ctx.quickReplies) ? ctx.quickReplies.filter((r) => r?.title) : [];
  if (!quick.length) {
    // WhatsApp rejects text over 4096 characters; split instead of losing the reply.
    const parts = chunkText(reply);
    let jobId = null;
    for (const part of parts) {
      jobId = await enqueue({
        businessId: business.id,
        to,
        kind: 'reply',
        payload: textPayload(to, part),
        meta: { messageId: ctx.replyMessageId ?? null },
      });
    }
    metrics.inc('replies_queued', parts.length);
    worker?.kick();
    return jobId;
  }
  const payload = interactivePayload(to, { body: reply, quickReplies: quick });
  const jobId = await enqueue({
    businessId: business.id,
    to,
    kind: 'reply',
    payload,
    meta: { messageId: ctx.replyMessageId ?? null },
  });
  metrics.inc('replies_queued');
  worker?.kick();
  return jobId;
}

// ---------------------------------------------------------------------------
// WhatsApp webhook
// ---------------------------------------------------------------------------
async function verifyTokenMatches(incoming, scopedBusiness = null) {
  if (config.verifyToken && safeEqual(String(incoming ?? ''), config.verifyToken)) return true;
  if (scopedBusiness) {
    const tenantToken = businessVerifyToken(scopedBusiness);
    return Boolean(tenantToken && safeEqual(String(incoming ?? ''), tenantToken));
  }
  const rows = await db
    .prepare("select webhook_verify_token from businesses where webhook_verify_token is not null and webhook_verify_token <> ''")
    .all();
  for (const row of rows) {
    const token = decryptSecret(row.webhook_verify_token);
    if (token && safeEqual(String(incoming ?? ''), token)) return true;
  }
  return false;
}

async function handleChallenge(req, res, scopedBusiness = null) {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];
  if (mode === 'subscribe' && (await verifyTokenMatches(token, scopedBusiness))) {
    return res.status(200).type('text/plain').send(String(challenge ?? ''));
  }
  return res.sendStatus(403);
}

/** Phone number ids referenced by a webhook body (used to pick tenant secrets). */
function webhookPhoneIds(body) {
  const ids = new Set();
  for (const entry of body?.entry || []) {
    for (const change of entry.changes || []) {
      const id = change.value?.metadata?.phone_number_id;
      if (id) ids.add(String(id));
    }
  }
  return ids;
}

function signatureMatches(raw, header, secret) {
  if (!secret) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual(header || '', expected);
}

/**
 * Verify Meta's X-Hub-Signature-256. Tenant-specific app secrets take priority
 * for the business the payload belongs to; the platform APP_SECRET is the
 * fallback when a business has not configured its own. Development tolerates a
 * completely unconfigured secret (warned at boot); production fails closed.
 */
async function verifySignature(req, scopedBusiness = null) {
  const raw = req.raw ?? Buffer.alloc(0);
  const header = req.get('x-hub-signature-256') || '';

  if (scopedBusiness) {
    const secret = businessAppSecret(scopedBusiness) || config.appSecret;
    if (!secret) return !config.isProd;
    return signatureMatches(raw, header, secret);
  }

  const targeted = (await Promise.all([...webhookPhoneIds(req.body)].map((id) => bizByPhone(id)))).filter(Boolean);
  if (targeted.length) {
    let unconfigured = false;
    for (const business of targeted) {
      const secret = businessAppSecret(business) || config.appSecret;
      if (!secret) {
        unconfigured = true;
        continue;
      }
      if (signatureMatches(raw, header, secret)) return true;
    }
    return !config.isProd && unconfigured;
  }

  // Template status events are WABA-level and carry no phone_number_id: accept
  // a signature made with the platform secret or any tenant's app secret.
  const secrets = [];
  if (config.appSecret) secrets.push(config.appSecret);
  const rows = await db
    .prepare("select app_secret_enc from businesses where app_secret_enc is not null and app_secret_enc <> ''")
    .all();
  for (const row of rows) {
    const secret = decryptSecret(row.app_secret_enc);
    if (secret) secrets.push(secret);
  }
  if (!secrets.length) return !config.isProd;
  return secrets.some((secret) => signatureMatches(raw, header, secret));
}

const claimEvent = db.prepare('insert into webhook_events(id, ts) values(?, ?) on conflict(id) do nothing');
const updateMessageStatus = db.prepare('update messages set status=?, error_code=? where wamid=?');

async function processMessage(business, message, profileName) {
  // WhatsApp sends digits, but normalise anyway so contacts, messages and the
  // outbox always agree on one phone format (no "+", spaces or dashes).
  const from = normalizePhone(message.from) || String(message.from);
  const contact = await touchContact(business.id, from, profileName);
  await markInboundConversation(business.id, from);
  const text = extractInboundText(message, business.timezone);

  // opt-out / opt-in keywords are handled before the bot ever sees the message
  const opt = classifyOptOut(text);
  if (opt === 'out') {
    await setOptOut(business.id, from, true);
    metrics.inc('opt_outs');
    await queueReply(
      business,
      from,
      'You have been unsubscribed and will not receive further messages. Reply START to opt back in.',
    );
    return;
  }
  if (opt === 'in') {
    await setOptOut(business.id, from, false);
    metrics.inc('opt_ins');
    await queueReply(business, from, "You're subscribed again. How can I help?");
    return;
  }

  if (contact?.opted_out) {
    metrics.inc('messages_ignored_optout');
    logger.info('ignoring message from opted-out contact', { businessId: business.id });
    return;
  }

  // A human took over: record the message for the dashboard but do not auto-reply.
  if (automationPaused(contact)) {
    await db.prepare('insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?)').run(
      business.id,
      from,
      'user',
      text || '[unsupported message]',
      Date.now(),
    );
    metrics.inc('messages_while_paused');
    logger.info('bot paused for contact, message stored only', { businessId: business.id });
    return;
  }

  if (!text) {
    // Keep the inbound media visible to staff even though the bot cannot read it.
    await db.prepare('insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?)').run(
      business.id,
      from,
      'user',
      describeUnsupported(message),
      Date.now(),
    );
    const notice = 'Sorry, I can only read text messages for now. Please type your message.';
    const stored = await db
      .prepare('insert into messages(business_id,customer,role,body,ts,author) values(?,?,?,?,?,?)')
      .run(business.id, from, 'assistant', notice, Date.now(), 'bot');
    await queueReply(business, from, notice, { replyMessageId: Number(stored.lastInsertRowid) });
    return;
  }

  metrics.inc('messages_in');
  const ctx = {};
  const reply = await handle(business, from, text, ctx);
  await queueReply(business, from, reply, ctx);
}

app.get('/webhook', wrap(async (req, res) => handleChallenge(req, res)));
app.get('/webhook/:businessId', wrap(async (req, res) => {
  const id = Number(req.params.businessId);
  if (!Number.isInteger(id) || id <= 0) return res.sendStatus(404);
  const business = await db.prepare('select * from businesses where id=?').get(id);
  if (!business) return res.sendStatus(404);
  return handleChallenge(req, res, business);
}));

function webhookHandler(scopedBusiness = null) {
  return async (req, res) => {
    if (!(await verifySignature(req, scopedBusiness))) {
      metrics.inc('webhook_bad_signature');
      return res.sendStatus(401);
    }
    res.sendStatus(200); // ack immediately, process after

    try {
      metrics.inc('webhook_events');
      for (const entry of req.body?.entry || []) {
        for (const change of entry.changes || []) {
          const value = change.value;
          // Template approval events are WABA-level and carry no phone_number_id.
          if (change.field === 'message_template_status_update' || (value?.message_template_id && value?.event)) {
            try {
              if (await applyTemplateStatusEvent(value)) metrics.inc('template_status_events');
            } catch (err) {
              logger.error('template status webhook failed', err);
            }
            continue;
          }
          const business = await bizByPhone(value?.metadata?.phone_number_id);
          if (!business) continue;
          if (scopedBusiness && business.id !== scopedBusiness.id) continue;

        // delivery receipts: sent -> delivered -> read, or failed with an error code
        for (const raw of value.statuses || []) {
          const update = statusUpdate(raw);
          if (!update) continue;
          await updateMessageStatus.run(update.status, update.errorCode, update.wamid);
          metrics.inc(`status_${update.status}`);
        }

        const names = new Map((value.contacts || []).map((c) => [c.wa_id, c.profile?.name ?? null]));

        for (const message of value.messages || []) {
          if (!message?.id) continue;
          // durable dedupe: survives restarts, unlike the old in-memory Set
          if ((await claimEvent.run(message.id, Date.now())).changes === 0) {
            metrics.inc('webhook_duplicates');
            continue;
          }
          // serialise per customer so two quick messages cannot race the session row
          serial(`${business.id}:${normalizePhone(message.from)}`, () =>
            processMessage(business, message, names.get(message.from) ?? null),
          ).catch((err) => logger.error('message processing failed', err));
        }
      }
    }
    } catch (err) {
      // A malformed entry must never take down the webhook (Meta retries on 5xx).
      logger.error('webhook payload processing failed', err);
    }
  };
}

app.post('/webhook', webhookHandler());
app.post('/webhook/:businessId', wrap(async (req, res, next) => {
  const id = Number(req.params.businessId);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'not found' });
  const business = await db.prepare('select * from businesses where id=?').get(id);
  if (!business) return res.status(404).json({ error: 'not found' });
  return webhookHandler(business)(req, res, next);
}));

// ---------------------------------------------------------------------------
// Local testing without WhatsApp. Disabled in production (even for admins):
// production traffic must come through a verified Meta webhook.
// ---------------------------------------------------------------------------
app.post(
  '/simulate',
  (req, res, next) => (config.isProd ? res.status(404).json({ error: 'not found' }) : next()),
  wrap(async (req, res) => {
    const { phone_number_id = 'demo', text } = req.body ?? {};
    if (typeof text !== 'string' || !text.trim()) return res.status(400).json({ error: 'text is required' });
    const from = normalizePhone(req.body?.from) || '910000000000';
    const business = await bizByPhone(phone_number_id);
    if (!business) return res.status(404).json({ error: 'unknown business' });

    await touchContact(business.id, from);
    await markInboundConversation(business.id, from);
    const opt = classifyOptOut(text);
    if (opt === 'out') {
      await setOptOut(business.id, from, true);
      return res.json({ reply: 'You have been unsubscribed and will not receive further messages. Reply START to opt back in.', optedOut: true });
    }
    if (opt === 'in') {
      await setOptOut(business.id, from, false);
      return res.json({ reply: "You're subscribed again. How can I help?", optedOut: false });
    }
    if ((await getContact(business.id, from))?.opted_out) {
      return res.json({ reply: null, ignored: 'opted_out' });
    }
    if (automationPaused(await getContact(business.id, from))) {
      await db.prepare('insert into messages(business_id,customer,role,body,ts) values(?,?,?,?,?)').run(
        business.id,
        from,
        'user',
        text.trim(),
        Date.now(),
      );
      return res.json({ reply: null, paused: true });
    }

    const ctx = {};
    const reply = await handle(business, from, text, ctx);
    return res.json({ reply, quickReplies: ctx.quickReplies || [] });
  }),
);

// ---------------------------------------------------------------------------
// SaaS accounts: signup, login, sessions, staff management.
// Business data uses opaque bearer sessions (or the platform admin key); the
// public booking-chat proxy keeps using the ADMIN_KEY through the dashboard.
// ---------------------------------------------------------------------------
function businessSummary(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    phone_number_id: row.phone_number_id,
    currency: row.currency || 'USD',
    timezone: row.timezone ?? null,
    plan: row.plan || 'free',
    subscription_status: row.subscription_status ?? null,
    trial_ends_at: row.trial_ends_at ?? null,
    created_at: row.created_at ?? null,
    role: row.role ?? (row.membership_role || null),
  };
}

function sessionPayload(token, expiresAt, user, businesses, refresh = null) {
  const payload = {
    token,
    expires_at: expiresAt,
    user: publicUser(user),
    businesses: businesses.map(businessSummary),
  };
  if (refresh?.refreshToken) {
    payload.refresh_token = refresh.refreshToken;
    payload.refresh_expires_at = refresh.refreshExpiresAt;
  }
  return payload;
}

/** Start a login session and return the standard payload (with refresh token). */
async function startSession(db, req, userId, user) {
  const created = await createAuthSession(db, userId, {
    ip: authIp(req),
    userAgent: req.get('user-agent'),
  });
  return sessionPayload(created.token, created.expiresAt, user, await userBusinesses(db, userId), created);
}

app.post('/auth/signup', wrap(async (req, res) => {
  if (!loginLimiter(`signup:${authIp(req)}`) || !signupLimiter(authIp(req))) {
    return res.status(429).json({ error: 'too many signup attempts, try again later' });
  }
  const email = normalizeEmail(req.body?.email);
  if (!isValidEmail(email)) return res.status(400).json({ error: 'a valid email is required' });
  const problem = passwordProblem(req.body?.password);
  if (problem) return res.status(400).json({ error: problem });
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
  if (await db.prepare('select 1 from users where email=?').get(email)) {
    return res.status(409).json({ error: 'an account with this email already exists' });
  }

  const passwordHash = await hashPassword(req.body.password);
  const now = Date.now();
  // The slug lookup reads through the async data layer, so it happens before
  // the synchronous insert transaction.
  const businessName = (typeof req.body?.business_name === 'string' && req.body.business_name.trim()) || `${name || email.split('@')[0]}'s business`;
  const slug = await uniqueSlug(adb, businessName);
  let businessId;
  try {
    const tx = db.transaction(async () => {
      const user = await db
        .prepare('insert into users(email, password_hash, name, created_at) values(?,?,?,?) returning id')
        .run(email, passwordHash, name || null, now);
      const userId = Number(user.lastInsertRowid);
      const biz = await db
        .prepare(
          "insert into businesses(name, phone_number_id, info, services, open_hour, close_hour, slot_minutes, days, currency, slug, created_at, plan, trial_ends_at) values(?,?,?,?,?,?,?,?,?,?,?,'trial',?) returning id",
        )
        .run(
          businessName.slice(0, 120),
          `b_${crypto.randomBytes(6).toString('hex')}`,
          '',
          '[]',
          9,
          18,
          30,
          '1,2,3,4,5,6',
          'USD',
          slug,
          now,
          now + 14 * 24 * 3600 * 1000,
        );
      businessId = Number(biz.lastInsertRowid);
      await db.prepare('insert into memberships(user_id, business_id, role, created_at) values(?,?,?,?)').run(userId, businessId, 'owner', now);
      return userId;
    });
    const userId = await tx();
    const user = await db.prepare('select * from users where id=?').get(userId);
    await logAudit(db, req, { businessId, action: 'signup', entity: 'user', entityId: userId, actor: { actorType: 'user', actorId: userId } });
    return res.status(201).json(await startSession(adb, req, userId, user));
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === '23505') return res.status(409).json({ error: 'an account with this email already exists' });
    throw err;
  }
}));

app.post('/auth/login', wrap(async (req, res) => {
  const ip = authIp(req);
  const email = normalizeEmail(req.body?.email);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!email || !password || password.length > MAX_PASSWORD_LENGTH) {
    return res.status(400).json({ error: 'email and password are required' });
  }
  const perEmailKey = `login:email:${email}`;
  if (!loginLimiter(perEmailKey) || !loginLimiter(`login:ip:${ip}`)) {
    return res.status(429).json({ error: 'too many login attempts, try again in a few minutes' });
  }

  const user = await db.prepare('select * from users where email=?').get(email);
  const ok = user && !user.disabled_at
    ? await verifyPassword(password, user.password_hash)
    : await verifyPassword(password, await dummyPasswordHash());
  if (!user || user.disabled_at || !ok) {
    return res.status(401).json({ error: 'invalid email or password' });
  }

  // Accounts with TOTP enabled get a short-lived challenge instead of a session.
  if (mfaEnabled(user)) {
    const challenge = await createMfaChallenge(adb, user.id);
    metrics.inc('mfa_challenges');
    await logAudit(db, req, {
      action: 'login_2fa_challenge',
      entity: 'user',
      entityId: user.id,
      actor: { actorType: 'user', actorId: user.id },
    });
    return res.json({ two_factor_required: true, ...challenge });
  }

  return res.json(await startSession(adb, req, user.id, user));
}));

// Second step of login for accounts with 2FA: exchange a challenge + TOTP or
// recovery code for the normal session payload.
app.post('/auth/2fa/verify', wrap(async (req, res) => {
  const ip = authIp(req);
  const challengeRaw = String(req.body?.challenge ?? '').slice(0, 256);
  if (!loginLimiter(`2fa:ip:${ip}`) || !loginLimiter(`2fa:challenge:${challengeRaw}`)) {
    return res.status(429).json({ error: 'too many login attempts, try again in a few minutes' });
  }
  const result = await verifyMfaChallenge(adb, challengeRaw, req.body?.code);
  if (!result.ok) {
    metrics.inc('mfa_failed');
    return res.status(result.status).json({ error: result.error });
  }
  metrics.inc('mfa_verified');
  const user = await db.prepare('select * from users where id=?').get(result.user.id);
  await logAudit(db, req, {
    action: 'login',
    entity: 'user',
    entityId: user.id,
    detail: { two_factor: result.method },
    actor: { actorType: 'user', actorId: user.id },
  });
  return res.json(await startSession(adb, req, user.id, user));
}));

// Rotating refresh tokens: single-use, 30-day TTL. A replayed token revokes the
// whole login family; the old bearer token stops working on each rotation.
app.post('/auth/refresh', wrap(async (req, res) => {
  const ip = authIp(req);
  if (!loginLimiter(`refresh:ip:${ip}`)) {
    return res.status(429).json({ error: 'too many refresh attempts, try again in a few minutes' });
  }
  const rotated = await rotateRefreshToken(adb, req.body?.refresh_token, {
    ip,
    userAgent: req.get('user-agent'),
  });
  if (!rotated.ok) {
    metrics.inc('refresh_token_rejected');
    if (rotated.reused) {
      metrics.inc('refresh_token_reuse_detected');
      await logAudit(db, req, { action: 'refresh_token_reuse', entity: 'user', detail: { family: 'revoked' } });
    }
    return res.status(rotated.status).json({ error: rotated.error });
  }
  metrics.inc('refresh_token_rotated');
  return res.json(
    sessionPayload(rotated.token, rotated.expiresAt, rotated.user, await userBusinesses(adb, rotated.user.id), rotated),
  );
}));

app.post('/auth/logout', wrap(async (req, res) => {
  if (!loginLimiter(`logout:ip:${authIp(req)}`)) {
    return res.status(429).json({ error: 'too many requests, try again later' });
  }
  const token = parseBearer(req);
  if (token) await revokeSession(adb, token);
  return res.json({ ok: true });
}));

app.get('/auth/me', authenticate, wrap(async (req, res) => {
  if (req.auth.kind === 'admin') return res.json({ user: { role: 'admin' }, businesses: [] });
  const businesses = await userBusinesses(adb, req.auth.user.id);
  return res.json({ user: publicUser(req.auth.user), businesses: businesses.map(businessSummary) });
}));

app.post('/auth/password', authenticate, wrap(async (req, res) => {
  if (req.auth.kind !== 'user') return res.status(403).json({ error: 'not available for the platform key' });
  const problem = passwordProblem(req.body?.new_password);
  if (problem) return res.status(400).json({ error: problem });
  const user = await db.prepare('select * from users where id=?').get(req.auth.user.id);
  if (!(await verifyPassword(String(req.body?.current_password ?? ''), user.password_hash))) {
    return res.status(401).json({ error: 'current password is incorrect' });
  }
  await db.prepare('update users set password_hash=? where id=?').run(await hashPassword(req.body.new_password), user.id);
  await revokeUserSessions(adb, user.id, req.auth.tokenHash);
  await logAudit(db, req, { action: 'password_changed', entity: 'user', entityId: user.id });
  return res.json({ ok: true });
}));

// Session/device management: signed-in users can see where they are signed in
// and revoke individual sessions (lost phone, shared laptop, etc.).
app.get('/auth/sessions', authenticate, wrap(async (req, res) => {
  if (req.auth.kind !== 'user') return res.status(403).json({ error: 'not available for the platform key' });
  return res.json(await listUserSessions(adb, req.auth.user.id, req.auth.tokenHash));
}));

app.delete('/auth/sessions/:sessionId', authenticate, wrap(async (req, res) => {
  if (req.auth.kind !== 'user') return res.status(403).json({ error: 'not available for the platform key' });
  const id = String(req.params.sessionId ?? '').trim();
  if (!/^[0-9a-f]{16}$/.test(id)) return res.status(400).json({ error: 'invalid session id' });
  const removed = await revokeUserSessionById(adb, req.auth.user.id, id);
  if (!removed) return res.status(404).json({ error: 'session not found' });
  await logAudit(db, req, { action: 'session_revoked', entity: 'user_session', entityId: id });
  return res.json({ ok: true });
}));

app.post('/auth/sessions/revoke-others', authenticate, wrap(async (req, res) => {
  if (req.auth.kind !== 'user') return res.status(403).json({ error: 'not available for the platform key' });
  const removed = await revokeUserSessions(adb, req.auth.user.id, req.auth.tokenHash);
  await logAudit(db, req, { action: 'sessions_revoked_others', entity: 'user', entityId: req.auth.user.id, detail: { count: removed } });
  return res.json({ ok: true, revoked: removed });
}));

// ---------------------------------------------------------------------------
// Two-factor authentication (TOTP + single-use recovery codes).
// ---------------------------------------------------------------------------
async function mfaUser(req, res) {
  if (req.auth.kind !== 'user') {
    res.status(403).json({ error: 'not available for the platform key' });
    return null;
  }
  return adb.prepare('select * from users where id=?').get(req.auth.user.id);
}

app.get('/auth/2fa/status', authenticate, wrap(async (req, res) => {
  const user = await mfaUser(req, res);
  if (!user) return;
  const remaining = (
    await adb
      .prepare('select count(*) as n from user_recovery_codes where user_id=? and used_at is null')
      .get(user.id)
  ).n;
  return res.json({ enabled: mfaEnabled(user), recovery_codes_remaining: remaining });
}));

app.post('/auth/2fa/setup', authenticate, wrap(async (req, res) => {
  const user = await mfaUser(req, res);
  if (!user) return;
  const result = await setupTotp(adb, user);
  if (result.error) return res.status(result.status).json({ error: result.error });
  await logAudit(db, req, { action: '2fa_setup_started', entity: 'user', entityId: user.id });
  return res.json({ secret: result.secret, otpauth_url: result.otpauth_url, issuer: result.issuer });
}));

app.post('/auth/2fa/enable', authenticate, wrap(async (req, res) => {
  const user = await mfaUser(req, res);
  if (!user) return;
  if (!mfaLimiter(`2fa:${user.id}`)) return res.status(429).json({ error: 'too many attempts, try again later' });
  const result = await enableTotp(adb, user, req.body?.code);
  if (result.error) return res.status(result.status).json({ error: result.error });
  await revokeUserSessions(adb, user.id, req.auth.tokenHash);
  await logAudit(db, req, { action: '2fa_enabled', entity: 'user', entityId: user.id });
  return res.json({ ok: true, recovery_codes: result.recovery_codes });
}));

app.post('/auth/2fa/disable', authenticate, wrap(async (req, res) => {
  const user = await mfaUser(req, res);
  if (!user) return;
  if (!mfaLimiter(`2fa:${user.id}`)) return res.status(429).json({ error: 'too many attempts, try again later' });
  if (!mfaEnabled(user)) return res.status(409).json({ error: 'two-factor authentication is not enabled' });
  const result = await disableWithSecondFactor(adb, user, req.body?.code);
  if (result.error) return res.status(result.status).json({ error: result.error });
  await revokeUserSessions(adb, user.id, req.auth.tokenHash);
  await logAudit(db, req, { action: '2fa_disabled', entity: 'user', entityId: user.id, detail: { method: result.method } });
  return res.json({ ok: true });
}));

app.post('/auth/2fa/recovery-codes', authenticate, wrap(async (req, res) => {
  const user = await mfaUser(req, res);
  if (!user) return;
  if (!mfaLimiter(`2fa:${user.id}`)) return res.status(429).json({ error: 'too many attempts, try again later' });
  if (!mfaEnabled(user)) return res.status(409).json({ error: 'two-factor authentication is not enabled' });
  const result = await regenerateWithSecondFactor(adb, user, req.body?.code);
  if (result.error) return res.status(result.status).json({ error: result.error });
  await logAudit(db, req, { action: '2fa_recovery_codes_regenerated', entity: 'user', entityId: user.id, detail: { method: result.method } });
  return res.json({ ok: true, recovery_codes: result.recovery_codes });
}));

/** Staff for one business (owner only). Emails are hashed until a user exists. */
app.get('/admin/businesses/:id/staff', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const rows = await db
    .prepare(
      `select u.id, u.email, u.name, m.role, m.created_at
       from memberships m join users u on u.id = m.user_id
       where m.business_id=? order by m.created_at, u.id`,
    )
    .all(business.id);
  const invitations = await db
    .prepare('select id, email, role, created_at from invitations where business_id=? order by id desc limit 100')
    .all(business.id);
  return res.json({ members: rows, invitations });
}));

app.post('/admin/businesses/:id/staff', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const email = normalizeEmail(req.body?.email);
  const role = req.body?.role === 'owner' ? 'owner' : 'staff';
  if (!isValidEmail(email)) return res.status(400).json({ error: 'a valid email is required' });

  const memberCount = (await db.prepare('select count(*) as c from memberships where business_id=?').get(business.id)).c;
  const staffLimit = limitExceeded(business, 'staff', memberCount);
  if (staffLimit) return res.status(402).json(staffLimit);

  const user = await db.prepare('select * from users where email=?').get(email);
  if (user) {
    const existing = await membershipFor(user.id, business.id);
    if (existing) return res.status(409).json({ error: 'this person is already a member' });
    await db.prepare('insert into memberships(user_id, business_id, role, created_at) values(?,?,?,?)').run(user.id, business.id, role, Date.now());
    await logAudit(db, req, { businessId: business.id, action: 'staff_added', entity: 'user', entityId: user.id, detail: { role } });
    return res.status(201).json({ member: { id: user.id, email: user.email, name: user.name ?? null, role } });
  }

  const rawToken = newSessionToken();
  const expiresAt = Date.now() + 7 * 24 * 3600 * 1000;
  const inserted = await db
    .prepare('insert into invitations(business_id, email, role, token_hash, invited_by, created_at, expires_at) values(?,?,?,?,?,?,?) returning id')
    .run(business.id, email, role, hashToken(rawToken), req.auth.user?.id ?? null, Date.now(), expiresAt);
  await logAudit(db, req, { businessId: business.id, action: 'staff_invited', entity: 'invitation', entityId: inserted.lastInsertRowid, detail: { role } });
  // The raw token is returned once; it is stored only as a hash.
  return res.status(201).json({
    invitation: { id: Number(inserted.lastInsertRowid), email, role, expires_at: expiresAt },
    invite_token: rawToken,
    invite_path: `/signup?invite=${rawToken}`,
  });
}));

app.post('/admin/businesses/:id/staff/:userId/remove', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const userId = parseId(req.params.userId);
  if (!userId) return res.status(400).json({ error: 'invalid user id' });
  const membership = await membershipFor(userId, business.id);
  if (!membership) return res.status(404).json({ error: 'not found' });
  if (membership.role === 'owner') {
    const owners = (await db.prepare("select count(*) as c from memberships where business_id=? and role='owner'").get(business.id)).c;
    if (owners <= 1) return res.status(409).json({ error: 'a business must keep at least one owner' });
  }
  await db.prepare('delete from memberships where user_id=? and business_id=?').run(userId, business.id);
  await logAudit(db, req, { businessId: business.id, action: 'staff_removed', entity: 'user', entityId: userId });
  return res.json({ ok: true });
}));

app.get('/admin/businesses/:id/audit', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const { limit, offset } = page(req.query);
  return res.json(
    await db.prepare('select * from audit_log where business_id=? order by id desc limit ? offset ?').all(business.id, limit, offset),
  );
}));

// Data portability and account closure (GDPR/DPDP style): owners can export
// everything for one business and delete it after typing its name.
const BUSINESS_DATA_TABLES = [
  'bookings',
  'sessions',
  'messages',
  'outbox',
  'contacts',
  'resources',
  'hours',
  'holidays',
  'waitlist',
  'broadcasts',
  'broadcast_recipients',
  'contact_tags',
  'invitations',
  'memberships',
  'audit_log',
  'conversation_state',
  'conversation_notes',
  'canned_responses',
  'message_templates',
  'message_costs',
  'billing_events',
  'knowledge_entries',
  'bot_flows',
  'lifecycle_emails',
];

app.get('/admin/businesses/:id/export', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const data = {};
  for (const table of BUSINESS_DATA_TABLES) {
    data[table] = await db.prepare(`select * from ${table} where business_id=?`).all(business.id);
  }
  data.staff = await db
    .prepare('select u.email, u.name, m.role, m.created_at from memberships m join users u on u.id=m.user_id where m.business_id=?')
    .all(business.id);
  // Secrets (WhatsApp tokens, app secret) are excluded from exports: they stay
  // encrypted at rest and can be re-entered through the channel screen.
  const payload = {
    exported_at: new Date().toISOString(),
    format_version: 2,
    business: redactBusiness(business),
    ...data,
  };
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="business-${business.id}-export-${new Date().toISOString().slice(0, 10)}.json"`,
  );
  res.setHeader('Cache-Control', 'no-store');
  return res.send(JSON.stringify(payload, null, 2));
}));

app.delete('/admin/businesses/:id', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  if (String(req.body?.confirm ?? '').trim() !== business.name) {
    return res.status(400).json({ error: 'confirm must exactly match the business name' });
  }
  const tx = db.transaction(async () => {
    // Remember who could only reach this business before its memberships go.
    const members = await db
      .prepare('select user_id from memberships where business_id=?')
      .all(business.id);
    for (const table of BUSINESS_DATA_TABLES) {
      await db.prepare(`delete from ${table} where business_id=?`).run(business.id);
    }
    await db.prepare('delete from businesses where id=?').run(business.id);
    // Account closure must not leave orphaned logins behind: a user whose last
    // membership just went loses their account and all session/2FA/reset state.
    // Users who still belong to another business keep their account untouched.
    for (const { user_id: userId } of members) {
      const remaining = await db.prepare('select 1 from memberships where user_id=? limit 1').get(userId);
      if (remaining) continue;
      for (const table of [
        'user_sessions',
        'refresh_tokens',
        'user_recovery_codes',
        'mfa_challenges',
        'password_resets',
      ]) {
        await db.prepare(`delete from ${table} where user_id=?`).run(userId);
      }
      await db.prepare('delete from users where id=?').run(userId);
    }
  });
  await tx();
  await logAudit(db, req, {
    action: 'business_deleted',
    entity: 'business',
    entityId: business.id,
    detail: { name: business.name },
  });
  logger.warn('business deleted', { businessId: business.id, by: req.auth.user?.id ?? 'admin-key' });
  return res.status(204).end();
}));

// Billing: Stripe is optional. The webhook below is the only writer of plan and
// subscription status; the dashboard only displays the resulting entitlement.
app.get('/admin/businesses/:id/billing', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json({
    plan: business.plan || 'free',
    subscription_status: business.subscription_status ?? null,
    trial_ends_at: business.trial_ends_at ?? null,
    entitlement: entitlement(business),
    configured: Boolean(
      config.stripeSecretKey &&
        (config.stripePriceId || config.stripePriceStarter || config.stripePricePro),
    ),
    portal_available: Boolean(business.stripe_customer_id),
    limits: limitsFor(business),
    usage: {
      staff: (await db.prepare('select count(*) as c from memberships where business_id=?').get(business.id)).c,
      contacts: (await db.prepare('select count(*) as c from contacts where business_id=?').get(business.id)).c,
      broadcasts_this_month: await broadcastsThisMonth(db, business.id),
    },
  });
}));

app.post('/admin/businesses/:id/billing/checkout', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const requested = req.body?.plan === undefined || req.body?.plan === null ? null : String(req.body.plan);
  if (requested !== null && !['starter', 'pro'].includes(requested)) {
    return res.status(400).json({ error: 'plan must be starter or pro' });
  }
  const priceFor = {
    starter: config.stripePriceStarter,
    pro: config.stripePricePro,
  };
  const priceId = requested
    ? priceFor[requested]
    : config.stripePricePro || config.stripePriceStarter || config.stripePriceId;
  const plan = requested ?? (priceId === config.stripePricePro && config.stripePricePro
    ? 'pro'
    : priceId === config.stripePriceStarter && config.stripePriceStarter
      ? 'starter'
      : 'pro');
  if (!config.stripeSecretKey || !priceId) {
    return res.status(503).json({
      error: requested
        ? `billing is not configured for the ${requested} plan: set STRIPE_PRICE_${requested.toUpperCase()}`
        : 'billing is not configured: set STRIPE_SECRET_KEY and a Stripe price',
    });
  }
  const origin = String(req.body?.origin ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\/[a-z0-9.:-]+$/i.test(origin)) return res.status(400).json({ error: 'origin must be an absolute http(s) URL' });
  const form = new URLSearchParams({
    mode: 'subscription',
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1',
    customer_email: req.auth.user?.email ?? '',
    client_reference_id: String(business.id),
    'metadata[business_id]': String(business.id),
    'metadata[plan]': plan,
    // Copied onto the subscription so later subscription events keep the plan.
    'subscription_data[metadata][business_id]': String(business.id),
    'subscription_data[metadata][plan]': plan,
    success_url: `${origin}/billing?status=success`,
    cancel_url: `${origin}/billing?status=cancelled`,
  });
  const stripe = await fetch(`${config.stripeApiBase}/v1/checkout/sessions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.stripeSecretKey}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: form,
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  const data = stripe ? await stripe.json().catch(() => ({})) : {};
  if (!stripe || !stripe.ok) {
    logger.error('stripe checkout failed', data?.error?.message || 'network error');
    return res.status(502).json({ error: 'could not start checkout, try again later' });
  }
  await logAudit(db, req, { businessId: business.id, action: 'billing_checkout_started', entity: 'business', entityId: business.id });
  return res.json({ url: data.url });
}));

// Stripe Customer Portal: lets an owner update payment method, download
// invoices and cancel from Stripe's hosted page.
app.post('/admin/businesses/:id/billing/portal', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  if (!config.stripeSecretKey) {
    return res.status(503).json({ error: 'billing is not configured: set STRIPE_SECRET_KEY' });
  }
  if (!business.stripe_customer_id) {
    return res.status(400).json({ error: 'no Stripe customer yet: start a checkout first' });
  }
  const origin = String(req.body?.origin ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\/[a-z0-9.:-]+$/i.test(origin)) return res.status(400).json({ error: 'origin must be an absolute http(s) URL' });
  const form = new URLSearchParams({
    customer: business.stripe_customer_id,
    return_url: `${origin}/billing`,
  });
  const stripe = await fetch(`${config.stripeApiBase}/v1/billing_portal/sessions`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.stripeSecretKey}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: form,
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  const data = stripe ? await stripe.json().catch(() => ({})) : {};
  if (!stripe || !stripe.ok) {
    logger.error('stripe portal failed', data?.error?.message || 'network error');
    return res.status(502).json({ error: 'could not open the billing portal, try again later' });
  }
  await logAudit(db, req, { businessId: business.id, action: 'billing_portal_opened', entity: 'business', entityId: business.id });
  return res.json({ url: data.url });
}));

app.post('/webhooks/stripe', wrap(async (req, res) => {
  if (!config.stripeWebhookSecret) return res.status(503).json({ error: 'stripe webhook is not configured' });
  const check = verifyStripeSignature(req.raw ?? Buffer.alloc(0), req.get('stripe-signature'), config.stripeWebhookSecret);
  if (!check.ok) {
    metrics.inc('stripe_bad_signature');
    return res.status(401).json({ error: 'invalid signature' });
  }
  let event;
  try {
    event = JSON.parse(req.raw.toString('utf8'));
  } catch {
    return res.status(400).json({ error: 'invalid payload' });
  }
  // Stripe may deliver the same event more than once; every handler is idempotent.
  const claimed = await db
    .prepare('insert into webhook_events(id, ts) values(?, ?) on conflict(id) do nothing')
    .run(`stripe:${event.id}`, Date.now());
  if (claimed.changes === 0) return res.json({ received: true, duplicate: true });
  const changed = await applyStripeEvent(db, event);
  logger.info('stripe event', { type: event.type, changed });
  return res.json({ received: true });
}));

// Public invitation details for the signup page (no secrets beyond the token).
app.get('/auth/invitations', wrap(async (req, res) => {
  const token = String(req.query.token ?? '').trim();
  if (!token) return res.status(400).json({ error: 'token is required' });
  const invite = await db
    .prepare(
      `select i.id, i.email, i.role, i.expires_at, b.name as business_name
       from invitations i join businesses b on b.id = i.business_id
       where i.token_hash=?`,
    )
    .get(hashToken(token));
  if (!invite || invite.expires_at <= Date.now()) return res.status(404).json({ error: 'invitation not found or expired' });
  return res.json(invite);
}));

app.post('/auth/invitations/accept', wrap(async (req, res) => {
  const token = String(req.body?.token ?? '').trim();
  if (!token) return res.status(400).json({ error: 'token is required' });
  if (!signupLimiter(authIp(req))) return res.status(429).json({ error: 'too many attempts, try again later' });

  const invite = await db.prepare('select * from invitations where token_hash=?').get(hashToken(token));
  if (!invite || invite.expires_at <= Date.now()) return res.status(404).json({ error: 'invitation not found or expired' });

  const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  const problem = passwordProblem(password);
  if (problem) return res.status(400).json({ error: problem });

  let existing = await db.prepare('select * from users where email=?').get(invite.email);
  if (existing) {
    if (!(await verifyPassword(password, existing.password_hash))) {
      return res.status(401).json({ error: 'an account with this email exists; enter its password to join' });
    }
  } else {
    const created = await db
      .prepare('insert into users(email, password_hash, name, created_at) values(?,?,?,?) returning id')
      .run(invite.email, await hashPassword(password), name || null, Date.now());
    existing = await db.prepare('select * from users where id=?').get(Number(created.lastInsertRowid));
  }

  const tx = db.transaction(async () => {
    await db.prepare('insert into memberships(user_id, business_id, role, created_at) values(?,?,?,?) on conflict(user_id, business_id) do update set role=excluded.role').run(
      existing.id,
      invite.business_id,
      invite.role,
      Date.now(),
    );
    await db.prepare('delete from invitations where id=?').run(invite.id);
  });
  await tx();

  await logAudit(db, req, { businessId: invite.business_id, action: 'invitation_accepted', entity: 'user', entityId: existing.id, actor: { actorType: 'user', actorId: existing.id } });
  return res.json(await startSession(adb, req, existing.id, existing));
}));

// Password reset. The token is single-use, stored hashed and expires in 30
// minutes. Delivery needs MAIL_CMD; in development the link is returned instead
// so the flow can be tested end to end.
const RESET_TTL_MS = 30 * 60 * 1000;

function appBaseUrl(req) {
  const configured = process.env.PUBLIC_APP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return `${req.protocol}://${req.get('host')}`;
}

app.post('/auth/password/reset-request', wrap(async (req, res) => {
  if (!loginLimiter(`reset:${authIp(req)}`)) return res.status(429).json({ error: 'too many attempts, try again later' });
  const email = normalizeEmail(req.body?.email);
  if (!isValidEmail(email)) return res.status(400).json({ error: 'a valid email is required' });
  const generic = { ok: true, message: 'If that email has an account, a reset link has been sent.' };
  const user = await db.prepare('select * from users where email=? and disabled_at is null').get(email);
  if (!user) return res.json(generic);

  const raw = newSessionToken();
  await db.prepare('insert into password_resets(token_hash, user_id, created_at, expires_at) values(?,?,?,?)').run(
    hashToken(raw),
    user.id,
    Date.now(),
    Date.now() + RESET_TTL_MS,
  );
  const link = `${appBaseUrl(req)}/login/reset?token=${encodeURIComponent(raw)}`;
  const mail = await sendMail({
    to: user.email,
    subject: 'Reset your password',
    text: `Open this link within 30 minutes to choose a new password: ${link}`,
  });
  if (!mail.ok) {
    logger.warn('password reset link could not be emailed', { reason: mail.reason });
    if (process.env.NODE_ENV !== 'production') return res.json({ ...generic, dev_link: link });
    return res.status(503).json({ error: 'email delivery is not configured on this server' });
  }
  return res.json(generic);
}));

app.post('/auth/password/reset', wrap(async (req, res) => {
  if (!loginLimiter(`reset-confirm:${authIp(req)}`)) return res.status(429).json({ error: 'too many attempts, try again later' });
  const token = String(req.body?.token ?? '').trim();
  if (!token) return res.status(400).json({ error: 'token is required' });
  const problem = passwordProblem(req.body?.password);
  if (problem) return res.status(400).json({ error: problem });
  const row = await db.prepare('select * from password_resets where token_hash=?').get(hashToken(token));
  if (!row || row.expires_at <= Date.now()) return res.status(404).json({ error: 'this reset link is invalid or expired' });
  const user = await db.prepare('select * from users where id=? and disabled_at is null').get(row.user_id);
  if (!user) return res.status(404).json({ error: 'this reset link is invalid or expired' });

  const passwordHash = await hashPassword(req.body.password);
  const tx = adb.transaction(async () => {
    await adb.prepare('update users set password_hash=? where id=?').run(passwordHash, user.id);
    await adb.prepare('delete from password_resets where user_id=?').run(user.id);
    await revokeUserSessions(adb, user.id);
  });
  await tx();
  await logAudit(db, req, { action: 'password_reset', entity: 'user', entityId: user.id, actor: { actorType: 'user', actorId: user.id } });
  return res.json({ ok: true });
}));

// ---------------------------------------------------------------------------
// Public API used by the customer-facing chat page. No key required, but every
// write is throttled and validated exactly like the admin path.
// ---------------------------------------------------------------------------
const publicBookingIpLimiter = createLimiter({ windowMs: 10 * 60 * 1000, max: 20 });
const publicBookingBusinessLimiter = createLimiter({ windowMs: 60 * 60 * 1000, max: 300, maxKeys: 1000 });
// AI answers cost a model call, so the public chat preview is limited harder.
const publicChatIpLimiter = createLimiter({ windowMs: 10 * 60 * 1000, max: 30 });

// Public plan catalogue for the pricing page. Limits and checkout availability
// only - never secrets, Stripe price ids or account data.
app.get('/public/plans', (req, res) => {
  const checkout = {
    starter: Boolean(config.stripePriceStarter || config.stripePriceId),
    pro: Boolean(config.stripePricePro || config.stripePriceId),
  };
  return res.json({
    trial_days: 14,
    plans: [
      { id: 'free', name: 'Free', limits: PLAN_LIMITS.free, checkout: false, price_label: null },
      { id: 'trial', name: 'Trial', limits: PLAN_LIMITS.trial, checkout: false, price_label: null },
      {
        id: 'starter',
        name: 'Starter',
        limits: PLAN_LIMITS.starter,
        checkout: checkout.starter,
        price_label: config.stripePriceLabelStarter || null,
      },
      {
        id: 'pro',
        name: 'Pro',
        limits: PLAN_LIMITS.pro,
        checkout: checkout.pro,
        price_label: config.stripePriceLabelPro || null,
      },
    ],
  });
});

app.get('/public/businesses/:slug', wrap(async (req, res) => {
  const slug = String(req.params.slug ?? '').trim().slice(0, 80);
  const business = await db.prepare('select * from businesses where slug=?').get(slug);
  if (!business) return res.status(404).json({ error: 'not found' });
  // Only fields the customer chat needs; credentials never leave the server.
  const services = svcs(business).map((service) => ({
    name: service.name,
    minutes: service.minutes,
    ...(Number.isInteger(service.price_cents) ? { price_cents: service.price_cents } : {}),
    ...(Array.isArray(service.aliases) && service.aliases.length ? { aliases: service.aliases } : {}),
  }));
  res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
  return res.json({
    name: business.name,
    slug: business.slug,
    info: business.info ?? '',
    currency: (business.currency || 'USD').toUpperCase(),
    timezone: business.timezone ?? null,
    open_hour: business.open_hour,
    close_hour: business.close_hour,
    slot_minutes: business.slot_minutes,
    days: business.days,
    services,
  });
}));

app.post('/public/businesses/:slug/bookings', wrap(async (req, res) => {
  const slug = String(req.params.slug ?? '').trim().slice(0, 80);
  const business = await db.prepare('select * from businesses where slug=?').get(slug);
  if (!business) return res.status(404).json({ error: 'not found' });
  if (!publicBookingIpLimiter(`${authIp(req)}:${slug}`) || !publicBookingBusinessLimiter(slug)) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'too many booking attempts, please try again later' });
  }
  const result = await createBooking(business, { ...(req.body ?? {}), source: 'chat' });
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error, ...(result.slots ? { slots: result.slots } : {}) });
  }
  await logAudit(db, req, {
    businessId: business.id,
    action: 'booking_created',
    entity: 'booking',
    entityId: result.booking.id,
    detail: { source: 'chat', duplicate: !result.created },
    actor: { actorType: 'customer', actorId: null },
  });
  return res.status(result.created ? 201 : 200).json(result.booking);
}));

// Stateless assistant preview for the public web chat: the same keyword flows,
// knowledge base and LLM as WhatsApp, but a visitor can never write messages,
// notes or handoffs into the tenant's inbox (allowHandoff: false).
app.post('/public/businesses/:slug/chat', wrap(async (req, res) => {
  const slug = String(req.params.slug ?? '').trim().slice(0, 80);
  const business = await db.prepare('select * from businesses where slug=?').get(slug);
  if (!business) return res.status(404).json({ error: 'not found' });
  if (!publicChatIpLimiter(`${authIp(req)}:${slug}`)) {
    res.setHeader('Retry-After', '60');
    return res.status(429).json({ error: 'too many messages, please try again later' });
  }
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ error: 'text is required' });
  if (text.length > 1000) return res.status(400).json({ error: 'text must be 1000 characters or fewer' });

  const ctx = { allowHandoff: false };
  const reply = await answer(business, `web:${authIp(req)}`, text, ctx);
  return res.json({ reply, quick_replies: ctx.quickReplies ?? [] });
}));

// Housekeeping: expired sessions are deleted on every backup run too.
setInterval(async () => {
  try {
    await pruneSessions(adb);
  } catch (err) {
    logger.error('session prune failed', err);
  }
}, 60 * 60 * 1000).unref();

// ---------------------------------------------------------------------------
// Admin API (one customer business = one row)
// ---------------------------------------------------------------------------
app.get('/admin/businesses', authenticate, wrap(async (req, res) => {
  const { limit, offset } = page(req.query);
  const slug = typeof req.query.slug === 'string' ? req.query.slug.trim() : '';
  if (req.auth.kind === 'admin') {
    const rows = slug
      ? await db.prepare('select * from businesses where slug=? limit ? offset ?').all(slug, limit, offset)
      : await db.prepare('select * from businesses order by id limit ? offset ?').all(limit, offset);
    return res.json(rows.map((row) => redactBusiness(row)));
  }
  const rows = await db
    .prepare(
      `select b.*, m.role as membership_role
       from memberships m join businesses b on b.id = m.business_id
       where m.user_id=? ${slug ? 'and b.slug=?' : ''}
       order by b.id limit ? offset ?`,
    )
    .all(...(slug ? [req.auth.user.id, slug, limit, offset] : [req.auth.user.id, limit, offset]));
  return res.json(rows.map((row) => redactBusiness(row, row.membership_role)));
}));

// ---------------------------------------------------------------------------
// Platform operator API: the SaaS owner's console (admin key only). Every
// tenant and account with aggregates, never WhatsApp credentials.
// ---------------------------------------------------------------------------
const requirePlatformAdmin = (req, res) => {
  if (req.auth.kind !== 'admin') {
    res.status(403).json({ error: 'platform admin key required' });
    return false;
  }
  return true;
};

/** Optional ?from=&to= (epoch ms) or ?days= window, rejecting non-numeric input. */
function windowQuery(req, res) {
  const { from, to, days } = req.query;
  for (const value of [from, to]) {
    if (value !== undefined && value !== '' && !Number.isFinite(Number(value))) {
      res.status(400).json({ error: 'from and to must be epoch milliseconds' });
      return null;
    }
  }
  if (days !== undefined && days !== '' && (!Number.isFinite(Number(days)) || Number(days) < 1 || Number(days) > 365)) {
    res.status(400).json({ error: 'days must be a number between 1 and 365' });
    return null;
  }
  return { from, to, days };
}

app.get('/admin/platform/overview', authenticate, wrap(async (req, res) => {
  if (!requirePlatformAdmin(req, res)) return;
  return res.json(
    await platformOverview({
      whatsappConfigured: Boolean(config.waToken),
      webhookSignatureVerified: Boolean(config.appSecret),
    }),
  );
}));

app.get('/admin/platform/accounts', authenticate, wrap(async (req, res) => {
  if (!requirePlatformAdmin(req, res)) return;
  return res.json(await platformAccounts());
}));

app.get('/admin/platform/billing', authenticate, wrap(async (req, res) => {
  if (!requirePlatformAdmin(req, res)) return;
  const limit = Number(req.query.limit);
  return res.json(
    await platformBilling({
      limit: Number.isFinite(limit) ? limit : 100,
      stripeConfigured: Boolean(config.stripeSecretKey && config.stripePriceId),
    }),
  );
}));

app.get('/admin/platform/tenants/:id', authenticate, wrap(async (req, res) => {
  if (!requirePlatformAdmin(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  const window = windowQuery(req, res);
  if (!window) return;
  const detail = await tenantDetail(id, window);
  if (!detail) return res.status(404).json({ error: 'not found' });
  return res.json(detail);
}));

// Operator plan control for assisted sales: set a plan/status, comp an account
// or extend a trial. Audited with the previous values and an optional reason.
app.patch('/admin/platform/tenants/:id/subscription', authenticate, wrap(async (req, res) => {
  if (!requirePlatformAdmin(req, res)) return;
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  const business = await db
    .prepare('select id, plan, subscription_status, trial_ends_at from businesses where id=?')
    .get(id);
  if (!business) return res.status(404).json({ error: 'not found' });

  const body = req.body ?? {};
  const updates = {};

  if (body.plan !== undefined) {
    if (!PLANS.includes(body.plan)) {
      return res.status(400).json({ error: `plan must be one of ${PLANS.join(', ')}` });
    }
    updates.plan = body.plan;
  }

  if (body.subscription_status !== undefined) {
    if (body.subscription_status === null) updates.subscription_status = null;
    else if (!SUBSCRIPTION_STATUSES.includes(body.subscription_status)) {
      return res.status(400).json({ error: `subscription_status must be one of ${SUBSCRIPTION_STATUSES.join(', ')} or null` });
    } else updates.subscription_status = body.subscription_status;
  }

  let trialEndsAt;
  if (body.trial_ends_at !== undefined) {
    if (body.trial_ends_at === null) trialEndsAt = null;
    else if (!Number.isFinite(Number(body.trial_ends_at)) || Number(body.trial_ends_at) < 0) {
      return res.status(400).json({ error: 'trial_ends_at must be epoch milliseconds or null' });
    } else trialEndsAt = Math.round(Number(body.trial_ends_at));
  } else if (body.extend_trial_days !== undefined) {
    const days = Number(body.extend_trial_days);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      return res.status(400).json({ error: 'extend_trial_days must be an integer between 1 and 365' });
    }
    trialEndsAt = Math.max(Date.now(), Number(business.trial_ends_at) || 0) + days * 86400000;
  }
  if (trialEndsAt !== undefined) {
    updates.trial_ends_at = trialEndsAt;
    // Extending a trial on a non-paid account puts it back on the trial plan.
    if (trialEndsAt !== null && trialEndsAt > Date.now() && !updates.plan && !['starter', 'pro'].includes(business.plan)) {
      updates.plan = 'trial';
    }
  }

  const keys = Object.keys(updates);
  if (!keys.length) {
    return res.status(400).json({
      error: 'nothing to change: send plan, subscription_status, trial_ends_at or extend_trial_days',
    });
  }

  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : '';
  await db.prepare(`update businesses set ${keys.map((key) => `${key}=?`).join(', ')} where id=?`).run(
    ...keys.map((key) => updates[key]),
    id,
  );
  // A new trial window deserves its reminders again; so does a plan change.
  if (updates.plan !== undefined || (updates.trial_ends_at !== undefined && updates.trial_ends_at > Date.now())) {
    await resetTrialEmails(adb, id);
  }
  await logAudit(db, req, {
    businessId: id,
    action: 'tenant_subscription_updated',
    entity: 'business',
    entityId: id,
    detail: {
      before: {
        plan: business.plan,
        subscription_status: business.subscription_status,
        trial_ends_at: business.trial_ends_at,
      },
      after: updates,
      ...(reason ? { reason } : {}),
    },
  });
  return res.json(
    await db.prepare('select id, plan, subscription_status, trial_ends_at from businesses where id=?').get(id),
  );
}));

app.get('/admin/businesses/:id', authenticate, businessAccess, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  const business = await db.prepare('select * from businesses where id=?').get(id);
  if (!business) return res.status(404).json({ error: 'not found' });
  return res.json(redactBusiness(business, req.businessRole));
}));

/**
 * Signed, read-only calendar feed URL. The token is derived from the server
 * secret, so staff can subscribe without sharing the admin key.
 */
app.get('/admin/businesses/:id/calendar', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const secret = config.appSecret || config.adminKey;
  if (!secret) return res.status(503).json({ error: 'calendar feed needs APP_SECRET or ADMIN_KEY' });
  const token = calendarToken(secret, business.id);
  return res.json({
    business_id: business.id,
    token,
    path: `/calendar/${business.id}.ics?token=${token}`,
  });
}));

app.post('/admin/businesses', authenticate, wrap(async (req, res) => {
  const { errors, value } = validateBusinessInput(req.body ?? {});
  if (errors.length) return res.status(400).json({ error: 'validation failed', details: errors });

  try {
    const now = Date.now();
    const slug = await uniqueSlug(adb, value.name);
    const waTokenEnc = encryptOrNull(value.wa_token);
    const appSecretEnc = encryptOrNull(value.app_secret);
    const verifyTokenEnc = encryptOrNull(value.webhook_verify_token);
    const tx = db.transaction(async () => {
      const result = await db
        .prepare(
          'insert into businesses(name,phone_number_id,wa_token,info,services,open_hour,close_hour,slot_minutes,days,model,timezone,wa_waba_id,reminder_template_name,reminder_template_lang,currency,slug,created_at,plan,trial_ends_at,app_secret_enc,webhook_verify_token) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) returning id',
        )
        .run(
          value.name,
          value.phone_number_id,
          waTokenEnc,
          value.info ?? '',
          JSON.stringify(value.services),
          value.open_hour,
          value.close_hour,
          value.slot_minutes,
          value.days,
          value.model ?? null,
          value.timezone ?? null,
          value.wa_waba_id ?? null,
          value.reminder_template_name ?? null,
          value.reminder_template_lang ?? 'en_US',
          value.currency ?? 'USD',
          slug,
          now,
          'trial',
          now + 14 * 24 * 3600 * 1000,
          appSecretEnc,
          verifyTokenEnc,
        );
      const businessId = Number(result.lastInsertRowid);
      if (req.auth.kind === 'user') {
        await db.prepare('insert into memberships(user_id, business_id, role, created_at) values(?,?,?,?)').run(
          req.auth.user.id,
          businessId,
          'owner',
          now,
        );
      }
      return businessId;
    });
    const id = await tx();
    await logAudit(db, req, { businessId: id, action: 'business_created', entity: 'business', entityId: id });
    return res.status(201).json({ id });
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === '23505') return res.status(409).json({ error: 'phone_number_id already exists' });
    throw err;
  }
}));

app.patch('/admin/businesses/:id', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  if (!(await db.prepare('select 1 from businesses where id=?').get(id))) return res.status(404).json({ error: 'not found' });

  const { errors, value } = validateBusinessInput(req.body ?? {}, { partial: true, requireServices: false });
  if (errors.length) return res.status(400).json({ error: 'validation failed', details: errors });

  if (value.services) value.services = JSON.stringify(value.services);
  // Encrypt tenant secrets at rest; the encrypted app secret lives in its own column.
  if (value.wa_token !== undefined) value.wa_token = encryptOrNull(value.wa_token);
  if (value.app_secret !== undefined) {
    value.app_secret_enc = encryptOrNull(value.app_secret);
    delete value.app_secret;
  }
  if (value.webhook_verify_token !== undefined) value.webhook_verify_token = encryptOrNull(value.webhook_verify_token);
  const keys = Object.keys(value);
  if (!keys.length) return res.status(400).json({ error: 'nothing to update' });

  try {
    await db.prepare(`update businesses set ${keys.map((k) => `${k}=?`).join(', ')} where id=?`).run(...keys.map((k) => value[k]), id);
    return res.json(redactBusiness(await db.prepare('select * from businesses where id=?').get(id)));
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === '23505') return res.status(409).json({ error: 'phone_number_id already exists' });
    throw err;
  }
}));

// ---------------------------------------------------------------------------
// WhatsApp channel onboarding: per-tenant Meta credentials, connection test and
// app subscription. Secrets are write-only; responses only expose hints.
// ---------------------------------------------------------------------------
async function channelStatus(req, business) {
  const hasOwnToken = Boolean(business.wa_token);
  const placeholderPhone = String(business.phone_number_id || '').startsWith('b_');
  const decrypted = hasOwnToken ? decryptSecret(business.wa_token) : null;
  const lastInbound = await db
    .prepare("select max(ts) as ts from messages where business_id=? and role='user'")
    .get(business.id);
  const lastOutbound = await db
    .prepare("select max(sent_at) as ts from outbox where business_id=? and status='sent'")
    .get(business.id);
  const base = appBaseUrl(req);
  return {
    business_id: business.id,
    phone_number_id: business.phone_number_id,
    wa_waba_id: business.wa_waba_id ?? null,
    connected: Boolean(!placeholderPhone && (decrypted || (!hasOwnToken && config.waToken))),
    token_configured: hasOwnToken,
    token_hint: hasOwnToken ? secretHint(business.wa_token) : null,
    token_unreadable: Boolean(hasOwnToken && !decrypted),
    platform_token_fallback: Boolean(!hasOwnToken && config.waToken),
    app_secret_configured: Boolean(business.app_secret_enc),
    webhook_verify_token_configured: Boolean(business.webhook_verify_token),
    webhook_verify_token_hint: business.webhook_verify_token ? secretHint(business.webhook_verify_token) : null,
    platform_verify_token_configured: Boolean(config.verifyToken),
    webhook_url: `${base}/webhook`,
    tenant_webhook_url: `${base}/webhook/${business.id}`,
    last_inbound_at: lastInbound?.ts ?? null,
    last_outbound_at: lastOutbound?.ts ?? null,
  };
}

app.get('/admin/businesses/:id/channel', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await channelStatus(req, business));
}));

app.put('/admin/businesses/:id/channel', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const CHANNEL_FIELDS = ['phone_number_id', 'wa_waba_id', 'wa_token', 'app_secret', 'webhook_verify_token'];
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const provided = CHANNEL_FIELDS.filter((key) => Object.prototype.hasOwnProperty.call(body, key));
  if (!provided.length) {
    return res.status(400).json({ error: 'nothing to update', details: [`send at least one of: ${CHANNEL_FIELDS.join(', ')}`] });
  }
  const input = {};
  for (const key of provided) input[key] = body[key];
  // Explicit null or empty string clears a secret / WABA id.
  for (const key of ['wa_token', 'app_secret', 'webhook_verify_token']) {
    if (input[key] === null) input[key] = '';
  }
  const { errors, value } = validateBusinessInput(input, {
    partial: true,
    requireServices: false,
    strictPhoneNumberId: true,
  });
  if (errors.length) return res.status(400).json({ error: 'validation failed', details: errors });

  if (provided.includes('wa_waba_id') && (input.wa_waba_id === null || input.wa_waba_id === '')) {
    value.wa_waba_id = null;
  }
  if (value.wa_token !== undefined) value.wa_token = encryptOrNull(value.wa_token);
  if (value.app_secret !== undefined) {
    value.app_secret_enc = encryptOrNull(value.app_secret);
    delete value.app_secret;
  }
  if (value.webhook_verify_token !== undefined) value.webhook_verify_token = encryptOrNull(value.webhook_verify_token);

  const keys = Object.keys(value);
  if (!keys.length) return res.status(400).json({ error: 'nothing to update' });
  try {
    await db.prepare(`update businesses set ${keys.map((k) => `${k}=?`).join(', ')} where id=?`).run(...keys.map((k) => value[k]), business.id);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === '23505') return res.status(409).json({ error: 'phone_number_id already exists' });
    throw err;
  }
  await logAudit(db, req, {
    businessId: business.id,
    action: 'channel_updated',
    entity: 'business',
    entityId: business.id,
    detail: { fields: provided, cleared: provided.filter((k) => value[k] === null || value[`${k}_enc`] === null) },
  });
  return res.json(await channelStatus(req, await db.prepare('select * from businesses where id=?').get(business.id)));
}));

/** Small Graph API helper for onboarding checks (never throws). */
async function graphJson(url, { method = 'GET', token, timeoutMs = 10_000, body } = {}) {
  try {
    const res = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text().catch(() => '');
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const message = data?.error?.message || `Graph API returned ${res.status}`;
      return { ok: false, status: res.status, error: String(message).slice(0, 300) };
    }
    return { ok: true, data: data ?? {} };
  } catch (err) {
    return { ok: false, status: 0, error: err?.name === 'TimeoutError' ? 'Graph API timed out' : err?.message || 'could not reach Graph API' };
  }
}

app.post('/admin/businesses/:id/channel/test', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const token = businessToken(business);
  if (!token) return res.status(400).json({ error: 'configure a WhatsApp access token first' });
  if (!business.phone_number_id || String(business.phone_number_id).startsWith('b_')) {
    return res.status(400).json({ error: 'configure a Meta phone_number_id first' });
  }
  const phone = await graphJson(
    `${config.waBaseUrl}/${business.phone_number_id}?fields=display_phone_number,verified_name,quality_rating`,
    { token },
  );
  if (!phone.ok) return res.status(502).json({ error: `Phone number check failed: ${phone.error}` });
  let waba = null;
  if (business.wa_waba_id) {
    const wabaRes = await graphJson(`${config.waBaseUrl}/${business.wa_waba_id}?fields=name,account_review_status`, { token });
    waba = wabaRes.ok ? wabaRes.data : { error: wabaRes.error };
  }
  return res.json({
    ok: true,
    phone: {
      display_phone_number: phone.data?.display_phone_number ?? null,
      verified_name: phone.data?.verified_name ?? null,
      quality_rating: phone.data?.quality_rating ?? null,
    },
    waba: waba
      ? waba.error
        ? { error: waba.error }
        : { name: waba.name ?? null, account_review_status: waba.account_review_status ?? null }
      : null,
  });
}));

app.post('/admin/businesses/:id/channel/subscribe', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  if (!business.wa_waba_id) return res.status(400).json({ error: 'configure wa_waba_id first' });
  const token = businessToken(business);
  if (!token) return res.status(400).json({ error: 'configure a WhatsApp access token first' });
  const result = await graphJson(`${config.waBaseUrl}/${business.wa_waba_id}/subscribed_apps`, { method: 'POST', token });
  if (!result.ok) return res.status(502).json({ error: `Subscribing app to WABA failed: ${result.error}` });
  await logAudit(db, req, { businessId: business.id, action: 'channel_subscribed', entity: 'business', entityId: business.id });
  return res.json({ ok: true, success: result.data?.success !== false });
}));

app.get('/admin/businesses/:id/bookings', authenticate, businessAccess, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  const { limit, offset } = page(req.query);
  const status = req.query.status === 'confirmed' || req.query.status === 'cancelled' ? req.query.status : null;
  const upcoming = req.query.upcoming === '1' || req.query.upcoming === 'true';

  const where = ['business_id=?'];
  const args = [id];
  if (status) {
    where.push('status=?');
    args.push(status);
  }
  if (upcoming) {
    where.push("status='confirmed' and start_ts >= ?");
    args.push(Date.now());
  }
  const order = upcoming ? 'start_ts asc, id asc' : 'start_ts desc, id desc';
  return res.json(
    await db.prepare(`select * from bookings where ${where.join(' and ')} order by ${order} limit ? offset ?`).all(...args, limit, offset),
  );
}));

/** Create a confirmed booking. Used by the dashboard for public web-chat bookings. */
app.post(
  '/admin/businesses/:id/bookings',
  authenticate,
  businessAccess,
  wrap(async (req, res) => {
    const business = await businessOr404(req.params.id, res);
    if (!business) return;
    const result = await createBooking(business, req.body ?? {});
    if (!result.ok) {
      return res.status(result.status).json({
        error: result.error,
        ...(result.slots ? { slots: result.slots } : {}),
      });
    }
    await logAudit(db, req, {
      businessId: business.id,
      action: 'booking_created',
      entity: 'booking',
      entityId: result.booking.id,
      detail: { source: result.booking.source ?? null, duplicate: !result.created },
    });
    return res.status(result.created ? 201 : 200).json(result.booking);
  }),
);

/** CSV export of the same filtered bookings the dashboard shows (no paging). */
app.get('/admin/businesses/:id/bookings.csv', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const status = req.query.status === 'confirmed' || req.query.status === 'cancelled' ? req.query.status : null;
  const upcoming = req.query.upcoming === '1' || req.query.upcoming === 'true';

  const where = ['business_id=?'];
  const args = [business.id];
  if (status) {
    where.push('status=?');
    args.push(status);
  }
  if (upcoming) {
    where.push("status='confirmed' and start_ts >= ?");
    args.push(Date.now());
  }
  const order = upcoming ? 'start_ts asc, id asc' : 'start_ts desc, id desc';
  const rows = await db
    .prepare(`select * from bookings where ${where.join(' and ')} order by ${order} limit 10000`)
    .all(...args);

  let prices = new Map();
  try {
    const parsed = JSON.parse(business.services ?? '[]');
    if (Array.isArray(parsed)) {
      prices = new Map(
        parsed
          .filter((service) => service && typeof service.name === 'string')
          .map((service) => [service.name, Number(service.price_cents)])
          .filter(([, cents]) => Number.isInteger(cents) && cents >= 0),
      );
    }
  } catch {
    prices = new Map();
  }

  const csv = toCsv(
    [
      'id',
      'customer',
      'service',
      'status',
      'start_utc',
      'end_utc',
      'duration_minutes',
      'price',
      'currency',
      'reference',
      'source',
    ],
    rows.map((booking) => {
      const cents = Number.isInteger(booking.price_cents) ? booking.price_cents : prices.get(booking.service);
      return [
        booking.id,
        booking.customer,
        booking.service,
        booking.status,
        isoOrEmpty(booking.start_ts),
        isoOrEmpty(booking.end_ts),
        Math.max(0, Math.round((booking.end_ts - booking.start_ts) / 60000)),
        Number.isInteger(cents) ? (cents / 100).toFixed(2) : '',
        business.currency || 'USD',
        booking.reference ?? '',
        booking.source ?? 'whatsapp',
      ];
    }),
  );

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="bookings-${new Date().toISOString().slice(0, 10)}.csv"`);
  return res.send(csv);
}));

/** Counts for the dashboard tabs, so pagination never hides the totals. */
app.get('/admin/businesses/:id/bookings/counts', authenticate, businessAccess, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  const row = await db
    .prepare(
      `select count(*) as all_count,
              sum(case when status='confirmed' then 1 else 0 end) as confirmed_count,
              sum(case when status='cancelled' then 1 else 0 end) as cancelled_count,
              sum(case when status='confirmed' and start_ts >= ? then 1 else 0 end) as upcoming_count
       from bookings where business_id=?`,
    )
    .get(Date.now(), id);
  return res.json({
    all: Number(row?.all_count) || 0,
    confirmed: Number(row?.confirmed_count) || 0,
    cancelled: Number(row?.cancelled_count) || 0,
    upcoming: Number(row?.upcoming_count) || 0,
  });
}));

/** Dashboard KPI/overview: one call returns every number the owner needs. */
// Analytics is an expensive aggregate; a short cached window keeps a dashboard
// refresh cheap. Bookings lists are never cached.
const analyticsCache = createAnalyticsCache();

app.get('/admin/businesses/:id/analytics', authenticate, businessAccess, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  const business = await db.prepare('select * from businesses where id=?').get(id);
  if (!business) return res.status(404).json({ error: 'not found' });
  const days = req.query.days === undefined ? undefined : normalizeDays(req.query.days);
  return res.json(await analyticsCache.get(business, { days }));
}));

app.get('/admin/businesses/:id/messages', authenticate, businessAccess, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  const { limit, offset } = page(req.query);
  const customer = req.query.customer ? String(req.query.customer) : null;
  return customer
    ? res.json(
        await db
          .prepare('select * from messages where business_id=? and customer=? order by id desc limit ? offset ?')
          .all(id, customer, limit, offset),
      )
    : res.json(await db.prepare('select * from messages where business_id=? order by id desc limit ? offset ?').all(id, limit, offset));
}));

// ---------------------------------------------------------------------------
// Shared team inbox: conversation ownership, status, internal notes and canned
// replies. A conversation is identified by (business, customer phone); state
// rows are created lazily so existing message history needs no migration.
// ---------------------------------------------------------------------------
const CONVERSATION_STATUSES = ['open', 'pending', 'resolved'];
const MAX_NOTE_LENGTH = 4000;
const MAX_CANNED_TITLE = 80;
const MAX_CANNED_BODY = 4096;

async function conversationState(businessId, customer) {
  return (
    (await db
      .prepare('select * from conversation_state where business_id=? and customer=?')
      .get(businessId, String(customer))) || null
  );
}

async function ensureConversationState(businessId, customer) {
  const now = Date.now();
  await db.prepare(
    `insert into conversation_state(business_id,customer,status,created_at,updated_at) values(?,?,'open',?,?)
     on conflict(business_id, customer) do nothing`,
  ).run(businessId, String(customer), now, now);
  return conversationState(businessId, customer);
}

/** Inbound messages (re)open a conversation so it surfaces in the team queue. */
async function markInboundConversation(businessId, customer) {
  await ensureConversationState(businessId, customer);
  await db.prepare(
    "update conversation_state set status='open', updated_at=? where business_id=? and customer=?",
  ).run(Date.now(), businessId, String(customer));
}

/** A staff reply moves the thread to 'pending' and claims it when unassigned. */
async function markStaffReply(businessId, customer, userId) {
  await ensureConversationState(businessId, customer);
  await db.prepare(
    `update conversation_state set
       status='pending',
       assigned_user_id=coalesce(assigned_user_id, ?),
       updated_at=?
     where business_id=? and customer=?`,
  ).run(userId ?? null, Date.now(), businessId, String(customer));
}

/** Business members who can be assigned a conversation. Never includes secrets. */
function teamMembers(businessId) {
  return db
    .prepare(
      `select u.id, u.name, u.email, m.role
       from memberships m join users u on u.id = m.user_id
       where m.business_id=?
       order by case when m.role='owner' then 0 else 1 end,
                u.name is null, u.name, u.email`,
    )
    .all(businessId);
}

function assigneeFor(businessId, userId) {
  if (!userId) return Promise.resolve(null);
  return db
    .prepare(
      `select u.id, u.name, u.email, m.role
       from users u join memberships m on m.user_id = u.id
       where u.id=? and m.business_id=?`,
    )
    .get(userId, businessId)
    .then((row) => row || null);
}

/** Resolve a conversation URL param to a customer that actually has history. */
async function conversationOr404(req, res) {
  const business = await businessOr404(req.params.id, res);
  if (!business) return null;
  const customer = normalizePhone(req.params.customer);
  if (!/^\d{6,32}$/.test(customer)) {
    res.status(400).json({ error: 'invalid customer phone' });
    return null;
  }
  const exists = await db
    .prepare('select 1 from messages where business_id=? and customer=? limit 1')
    .get(business.id, customer);
  if (!exists) {
    res.status(404).json({ error: 'not found' });
    return null;
  }
  return { business, customer };
}

/**
 * Paginated inbox: one row per customer with their latest message, contact
 * flags, assignment and CSW expiry. Grouping on the server keeps pagination
 * correct no matter how many messages a customer has written.
 *
 * Filters: `status=open|pending|resolved`, `assigned=me|unassigned|<user id>`.
 */
app.get('/admin/businesses/:id/conversations', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const { limit, offset } = page(req.query);

  const status = req.query.status === undefined ? null : String(req.query.status);
  if (status !== null && !CONVERSATION_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of ${CONVERSATION_STATUSES.join(', ')}` });
  }

  const rawAssigned = req.query.assigned === undefined ? null : String(req.query.assigned);
  let assigned = null;
  if (rawAssigned !== null && rawAssigned !== '' && rawAssigned !== 'all') {
    if (rawAssigned === 'me') {
      if (req.auth?.kind !== 'user') {
        return res.status(400).json({ error: 'assigned=me needs a signed-in user' });
      }
      assigned = { kind: 'user', userId: req.auth.user.id };
    } else if (rawAssigned === 'unassigned') {
      assigned = { kind: 'unassigned' };
    } else {
      const userId = parseId(rawAssigned);
      if (!userId) {
        return res.status(400).json({ error: 'assigned must be me, unassigned or a member id' });
      }
      assigned = { kind: 'user', userId };
    }
  }

  const where = ['m.business_id = ?'];
  const args = [business.id];
  if (status) {
    where.push("coalesce(s.status, 'open') = ?");
    args.push(status);
  }
  if (assigned?.kind === 'user') {
    where.push('s.assigned_user_id = ?');
    args.push(assigned.userId);
  } else if (assigned?.kind === 'unassigned') {
    where.push('s.assigned_user_id is null');
  }
  const whereSql = where.join(' and ');

  const total =
    Number(
      (
        await db
          .prepare(
            `select count(distinct m.customer) as c
             from messages m
             left join conversation_state s
               on s.business_id = m.business_id and s.customer = m.customer
             where ${whereSql}`,
          )
          .get(...args)
      )?.c,
    ) || 0;

  const items = await db
    .prepare(
      `select m.customer,
              c.name,
              c.last_inbound_at,
              c.opted_out,
              c.automation_paused_until,
              m.id as last_message_id,
              m.role as last_role,
              m.author as last_author,
              m.body as last_body,
              m.ts as last_ts,
              m.status as last_status,
              m.error_code as last_error_code,
              (select count(*) from messages x where x.business_id=m.business_id and x.customer=m.customer) as message_count,
              coalesce(s.status, 'open') as status,
              s.assigned_user_id,
              u.name as assignee_name,
              u.email as assignee_email,
              (select count(*) from conversation_notes n
                where n.business_id=m.business_id and n.customer=m.customer) as notes_count,
              case when c.last_inbound_at is not null then c.last_inbound_at + ? else null end as csw_expires_at
       from messages m
       join (select customer, max(id) as id from messages where business_id=? group by customer) latest
         on latest.id = m.id
       left join contacts c on c.business_id = m.business_id and c.phone = m.customer
       left join conversation_state s
         on s.business_id = m.business_id and s.customer = m.customer
       left join users u on u.id = s.assigned_user_id
       where ${whereSql}
       order by m.ts desc, m.id desc
       limit ? offset ?`,
    )
    .all(WINDOW_MS, business.id, ...args, limit, offset);

  return res.json({ items, total, limit, offset });
}));

/** Members available in the assignment picker (no passwords, no WhatsApp tokens). */
app.get('/admin/businesses/:id/team', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const me = req.auth?.kind === 'user' ? req.auth.user.id : null;
  return res.json((await teamMembers(business.id)).map((member) => ({ ...member, is_me: member.id === me })));
}));

/** One conversation's inbox state plus its internal notes. */
app.get('/admin/businesses/:id/conversations/:customer', authenticate, businessAccess, wrap(async (req, res) => {
  const ctx = await conversationOr404(req, res);
  if (!ctx) return;
  const { business, customer } = ctx;
  const state = await ensureConversationState(business.id, customer);
  const contact = await getContact(business.id, customer);
  const assignee = await assigneeFor(business.id, state.assigned_user_id);
  const notes = await db
    .prepare(
      `select n.*, u.name as user_name, u.email as user_email
       from conversation_notes n left join users u on u.id = n.user_id
       where n.business_id=? and n.customer=?
       order by n.id desc limit 50`,
    )
    .all(business.id, customer);
  const messageCount =
    Number(
      (
        await db
          .prepare('select count(*) as c from messages where business_id=? and customer=?')
          .get(business.id, customer)
      )?.c,
    ) || 0;

  return res.json({
    customer,
    name: contact?.name ?? null,
    state: {
      ...state,
      assignee_name: assignee?.name || assignee?.email || null,
    },
    assignee,
    notes,
    message_count: messageCount,
    csw_expires_at: contact?.last_inbound_at ? Number(contact.last_inbound_at) + WINDOW_MS : null,
  });
}));

/** Assign a conversation and/or move it between open, pending and resolved. */
app.patch('/admin/businesses/:id/conversations/:customer', authenticate, businessAccess, wrap(async (req, res) => {
  const ctx = await conversationOr404(req, res);
  if (!ctx) return;
  const { business, customer } = ctx;
  await ensureConversationState(business.id, customer);

  const updates = {};
  if (req.body?.status !== undefined) {
    const status = String(req.body.status);
    if (!CONVERSATION_STATUSES.includes(status)) {
      return res.status(400).json({ error: `status must be one of ${CONVERSATION_STATUSES.join(', ')}` });
    }
    updates.status = status;
  }
  if (req.body?.assigned_user_id !== undefined) {
    const raw = req.body.assigned_user_id;
    if (raw === null || raw === '' || raw === 0) {
      updates.assigned_user_id = null;
    } else {
      const userId = parseId(raw);
      if (!userId) return res.status(400).json({ error: 'assigned_user_id must be a member id or null' });
      if (!(await assigneeFor(business.id, userId))) {
        return res.status(400).json({ error: 'assignee is not a member of this business' });
      }
      updates.assigned_user_id = userId;
    }
  }
  const keys = Object.keys(updates);
  if (!keys.length) return res.status(400).json({ error: 'nothing to update' });

  updates.updated_at = Date.now();
  const columns = Object.keys(updates);
  await db.prepare(
    `update conversation_state set ${columns.map((column) => `${column}=?`).join(', ')}
     where business_id=? and customer=?`,
  ).run(...columns.map((column) => updates[column]), business.id, customer);

  await logAudit(db, req, {
    businessId: business.id,
    action: 'conversation_updated',
    entity: 'conversation',
    entityId: customer,
    detail: updates,
  });

  const state = await conversationState(business.id, customer);
  const assignee = await assigneeFor(business.id, state.assigned_user_id);
  return res.json({ customer, state: { ...state, assignee_name: assignee?.name || assignee?.email || null }, assignee });
}));

/** Internal notes: visible to the team, never sent to the customer. */
app.get('/admin/businesses/:id/conversations/:customer/notes', authenticate, businessAccess, wrap(async (req, res) => {
  const ctx = await conversationOr404(req, res);
  if (!ctx) return;
  return res.json(
    await db
      .prepare(
        `select n.*, u.name as user_name, u.email as user_email
         from conversation_notes n left join users u on u.id = n.user_id
         where n.business_id=? and n.customer=? order by n.id desc limit 200`,
      )
      .all(ctx.business.id, ctx.customer),
  );
}));

app.post('/admin/businesses/:id/conversations/:customer/notes', authenticate, businessAccess, wrap(async (req, res) => {
  const ctx = await conversationOr404(req, res);
  if (!ctx) return;
  const body = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  if (!body) return res.status(400).json({ error: 'note body is required' });
  if (body.length > MAX_NOTE_LENGTH) {
    return res.status(400).json({ error: `note body must be ${MAX_NOTE_LENGTH} characters or fewer` });
  }

  const userId = req.auth?.kind === 'user' ? req.auth.user.id : null;
  const result = await db
    .prepare('insert into conversation_notes(business_id,customer,user_id,body,created_at) values(?,?,?,?,?) returning id')
    .run(ctx.business.id, ctx.customer, userId, body, Date.now());
  const note = await db
    .prepare(
      `select n.*, u.name as user_name, u.email as user_email
       from conversation_notes n left join users u on u.id = n.user_id
       where n.id=?`,
    )
    .get(result.lastInsertRowid);
  return res.status(201).json(note);
}));

// Reusable replies, managed by any team member and inserted into the composer.
const cannedSelect = `
  select id, business_id, title, body, created_at
  from canned_responses
`;

app.get('/admin/businesses/:id/canned-responses', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await db.prepare(`${cannedSelect} where business_id=? order by title`).all(business.id));
}));

function parseCannedInput(body, res, { partial = false } = {}) {
  const updates = {};
  if (body?.title !== undefined) {
    const title = String(body.title).trim();
    if (!title || title.length > MAX_CANNED_TITLE) {
      res.status(400).json({ error: `title must be 1-${MAX_CANNED_TITLE} characters` });
      return null;
    }
    updates.title = title;
  }
  if (body?.body !== undefined) {
    const text = String(body.body).trim();
    if (!text || text.length > MAX_CANNED_BODY) {
      res.status(400).json({ error: `body must be 1-${MAX_CANNED_BODY} characters` });
      return null;
    }
    updates.body = text;
  }
  if (!partial && (!updates.title || !updates.body)) {
    res.status(400).json({ error: 'title and body are required' });
    return null;
  }
  if (partial && !Object.keys(updates).length) {
    res.status(400).json({ error: 'nothing to update' });
    return null;
  }
  return updates;
}

app.post('/admin/businesses/:id/canned-responses', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const input = parseCannedInput(req.body, res);
  if (!input) return;
  const result = await db
    .prepare('insert into canned_responses(business_id,title,body,created_at) values(?,?,?,?) returning id')
    .run(business.id, input.title, input.body, Date.now());
  return res.status(201).json(await db.prepare('select * from canned_responses where id=?').get(result.lastInsertRowid));
}));

app.patch('/admin/businesses/:id/canned-responses/:cannedId', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const cannedId = parseId(req.params.cannedId);
  if (!cannedId) return res.status(400).json({ error: 'invalid canned response id' });
  const row = await db
    .prepare('select * from canned_responses where id=? and business_id=?')
    .get(cannedId, business.id);
  if (!row) return res.status(404).json({ error: 'not found' });
  const input = parseCannedInput(req.body, res, { partial: true });
  if (!input) return;
  const columns = Object.keys(input);
  await db.prepare(
    `update canned_responses set ${columns.map((column) => `${column}=?`).join(', ')} where id=?`,
  ).run(...columns.map((column) => input[column]), cannedId);
  return res.json(await db.prepare('select * from canned_responses where id=?').get(cannedId));
}));

app.delete('/admin/businesses/:id/canned-responses/:cannedId', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const cannedId = parseId(req.params.cannedId);
  if (!cannedId) return res.status(400).json({ error: 'invalid canned response id' });
  const result = await db
    .prepare('delete from canned_responses where id=? and business_id=?')
    .run(cannedId, business.id);
  if (result.changes === 0) return res.status(404).json({ error: 'not found' });
  return res.status(204).end();
}));

// ---------------------------------------------------------------------------
// Scheduling setup: resources, opening hours, holidays, waitlist.
// ---------------------------------------------------------------------------
async function businessOr404(raw, res) {
  const id = parseId(raw);
  if (!id) {
    res.status(400).json({ error: 'invalid business id' });
    return null;
  }
  const business = await db.prepare('select * from businesses where id=?').get(id);
  if (!business) {
    res.status(404).json({ error: 'not found' });
    return null;
  }
  return business;
}

/** Decorate a page of contact rows with their tags in one extra query. */
async function withTags(businessId, rows) {
  if (!rows.length) return rows;
  const byPhone = await tagsByPhone(businessId, rows.map((row) => row.phone));
  return rows.map((row) => ({
    ...row,
    attributes: parseAttributes(row.attributes),
    tags: byPhone.get(row.phone) ?? [],
  }));
}

/** CSV import: creates/updates contacts, tags and per-contact campaign attributes. */
app.post('/admin/businesses/:id/contacts/import', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const csv = typeof req.body?.csv === 'string' ? req.body.csv : '';
  if (!csv.trim()) return res.status(400).json({ error: 'csv is required' });
  if (csv.length > 2_000_000) return res.status(413).json({ error: 'CSV must be 2 MB or smaller' });

  const existingContacts = (await db.prepare('select count(*) as c from contacts where business_id=?').get(business.id)).c;
  const contactLimit = limitsFor(business).contacts;
  const remaining = Math.max(0, contactLimit - existingContacts);
  const report = await importContacts(business.id, csv, { maxCreate: remaining });
  if (report.error) return res.status(400).json({ error: report.error });
  if (report.created === 0 && existingContacts >= contactLimit && report.updated === 0) {
    return res.status(402).json({
      error: `plan limit reached: contacts (${contactLimit} on the ${planName(business)} plan)`,
      code: 'plan_limit',
      field: 'contacts',
      limit: contactLimit,
      plan: planName(business),
    });
  }
  await logAudit(db, req, {
    businessId: business.id,
    action: 'contacts_imported',
    entity: 'contact',
    detail: { created: report.created, updated: report.updated, skipped: report.skipped },
  });
  return res.status(201).json(report);
}));

app.get('/admin/businesses/:id/contacts', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const { limit, offset } = page(req.query);
  const tag = req.query.tag ? normalizeTag(req.query.tag) : '';

  const rows = tag
    ? await db
        .prepare(
          `select c.phone,c.name,c.opted_out,c.last_inbound_at,c.automation_paused_until,c.created_at
           from contacts c
           join contact_tags t on t.business_id=c.business_id and t.phone=c.phone
           where c.business_id=? and t.tag=?
           order by coalesce(c.last_inbound_at, c.created_at) desc limit ? offset ?`,
        )
        .all(business.id, tag, limit, offset)
    : await db
        .prepare(
          'select phone,name,opted_out,last_inbound_at,automation_paused_until,created_at from contacts where business_id=? order by coalesce(last_inbound_at, created_at) desc limit ? offset ?',
        )
        .all(business.id, limit, offset);

  return res.json(await withTags(business.id, rows));
}));

/** CSV export of contacts, honouring the same tag filter as the dashboard. */
app.get('/admin/businesses/:id/contacts.csv', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const tag = req.query.tag ? normalizeTag(req.query.tag) : '';

  const rows = tag
    ? await db
        .prepare(
          `select c.phone,c.name,c.opted_out,c.last_inbound_at,c.automation_paused_until,c.created_at
           from contacts c
           join contact_tags t on t.business_id=c.business_id and t.phone=c.phone
           where c.business_id=? and t.tag=?
           order by coalesce(c.last_inbound_at, c.created_at) desc limit 10000`,
        )
        .all(business.id, tag)
    : await db
        .prepare(
          'select phone,name,opted_out,last_inbound_at,automation_paused_until,created_at from contacts where business_id=? order by coalesce(last_inbound_at, created_at) desc limit 10000',
        )
        .all(business.id);

  const decorated = await withTags(business.id, rows);
  const csv = toCsv(
    ['phone', 'name', 'opted_out', 'tags', 'last_inbound_at', 'automation_paused_until', 'created_at'],
    decorated.map((contact) => [
      contact.phone,
      contact.name ?? '',
      contact.opted_out ? 'yes' : 'no',
      (contact.tags ?? []).join('; '),
      isoOrEmpty(contact.last_inbound_at),
      isoOrEmpty(contact.automation_paused_until),
      isoOrEmpty(contact.created_at),
    ]),
  );

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="contacts-${new Date().toISOString().slice(0, 10)}.csv"`);
  return res.send(csv);
}));

/** One contact, for the selected conversation header and composer. */
app.get('/admin/businesses/:id/contacts/:phone', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const contact = await getContact(business.id, normalizePhone(req.params.phone));
  if (!contact) return res.status(404).json({ error: 'not found' });
  return res.json({
    ...contact,
    attributes: parseAttributes(contact.attributes),
    tags: await getContactTags(business.id, contact.phone),
  });
}));

app.get('/admin/businesses/:id/tags', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await listTags(business.id));
}));

app.put('/admin/businesses/:id/contacts/:phone/tags', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const phone = normalizePhone(req.params.phone);
  const contact = await getContact(business.id, phone);
  if (!contact) return res.status(404).json({ error: 'not found' });

  const parsed = parseTagList(req.body?.tags);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const tags = await setContactTags(business.id, phone, parsed.tags);
  return res.json({ ...(await getContact(business.id, phone)), tags });
}));

app.post('/admin/businesses/:id/contacts/:phone/opt-out', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  if (typeof req.body?.opted_out !== 'boolean') return res.status(400).json({ error: 'opted_out must be a boolean' });
  const contact = await setOptOut(business.id, normalizePhone(req.params.phone), req.body.opted_out);
  return res.json(contact);
}));

app.post('/admin/businesses/:id/contacts/:phone/resume-bot', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const contact = await resumeAutomation(business.id, normalizePhone(req.params.phone));
  return res.json(contact);
}));

app.get('/admin/businesses/:id/resources', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await db.prepare('select * from resources where business_id=? order by id').all(business.id));
}));

app.post('/admin/businesses/:id/resources', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 80) return res.status(400).json({ error: 'name is required (max 80 chars)' });
  const active = req.body?.active === false ? 0 : 1;
  const result = await db
    .prepare('insert into resources(business_id,name,active,created_at) values(?,?,?,?) returning id')
    .run(business.id, name, active, Date.now());
  return res.status(201).json(await db.prepare('select * from resources where id=?').get(result.lastInsertRowid));
}));

app.patch('/admin/businesses/:id/resources/:resourceId', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const resourceId = parseId(req.params.resourceId);
  if (!resourceId) return res.status(400).json({ error: 'invalid resource id' });
  const row = await db.prepare('select * from resources where id=? and business_id=?').get(resourceId, business.id);
  if (!row) return res.status(404).json({ error: 'not found' });

  const updates = {};
  if (req.body?.name !== undefined) {
    const name = String(req.body.name).trim();
    if (!name || name.length > 80) return res.status(400).json({ error: 'name must be 1-80 chars' });
    updates.name = name;
  }
  if (req.body?.active !== undefined) updates.active = req.body.active ? 1 : 0;
  const keys = Object.keys(updates);
  if (!keys.length) return res.status(400).json({ error: 'nothing to update' });
  await db.prepare(`update resources set ${keys.map((k) => `${k}=?`).join(', ')} where id=?`).run(
    ...keys.map((k) => updates[k]),
    resourceId,
  );
  return res.json(await db.prepare('select * from resources where id=?').get(resourceId));
}));

const validMinutes = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;

app.get('/admin/businesses/:id/hours', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(
    await db
      .prepare(
        'select * from hours where business_id=? order by weekday, resource_id is not null, resource_id, opens',
      )
      .all(business.id),
  );
}));

/** Replace the opening windows for one scope (business-wide or one resource). */
async function replaceHours(business, body, res) {
  const resourceId = body?.resource_id === undefined || body?.resource_id === null ? null : parseId(body.resource_id);
  if (body?.resource_id !== undefined && body?.resource_id !== null && !resourceId) {
    res.status(400).json({ error: 'invalid resource_id' });
    return;
  }
  if (resourceId != null && !(await db.prepare('select 1 from resources where id=? and business_id=?').get(resourceId, business.id))) {
    res.status(404).json({ error: 'resource not found' });
    return;
  }

  const rows = Array.isArray(body?.hours) ? body.hours : null;
  if (!rows) {
    res.status(400).json({ error: 'hours must be an array' });
    return;
  }

  const clean = [];
  for (const [i, row] of rows.entries()) {
    const weekday = Number(row?.weekday);
    const opens = Number(row?.opens);
    const closes = Number(row?.closes);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      res.status(400).json({ error: `hours[${i}].weekday must be 0-6` });
      return;
    }
    if (!validMinutes(opens, 1439) || !validMinutes(closes, 1440) || closes <= opens) {
      res.status(400).json({ error: `hours[${i}] window is invalid (0 <= opens < closes <= 1440)` });
      return;
    }
    clean.push({ weekday, opens, closes });
  }

  const tx = db.transaction(async () => {
    if (resourceId == null) {
      await db.prepare('delete from hours where business_id=? and resource_id is null').run(business.id);
    } else {
      await db.prepare('delete from hours where business_id=? and resource_id=?').run(business.id, resourceId);
    }
    const insert = db.prepare('insert into hours(business_id,resource_id,weekday,opens,closes) values(?,?,?,?,?)');
    for (const row of clean) await insert.run(business.id, resourceId, row.weekday, row.opens, row.closes);
  });
  await tx();

  res.json(
    await db
      .prepare('select * from hours where business_id=? and resource_id is not distinct from ? order by weekday,opens')
      .all(business.id, resourceId),
  );
}

/** Append one opening window, or replace a whole scope when `hours[]` is supplied. */
app.post('/admin/businesses/:id/hours', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  if (Array.isArray(req.body?.hours)) return replaceHours(business, req.body, res);
  const weekday = Number(req.body?.weekday);
  const opens = Number(req.body?.opens);
  const closes = Number(req.body?.closes);
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)
    return res.status(400).json({ error: 'weekday must be 0-6' });
  if (!validMinutes(opens, 1439) || !validMinutes(closes, 1440) || closes <= opens)
    return res.status(400).json({ error: 'window is invalid (0 <= opens < closes <= 1440)' });
  const resourceId =
    req.body?.resource_id === undefined || req.body?.resource_id === null ? null : parseId(req.body.resource_id);
  if (req.body?.resource_id != null && !resourceId) return res.status(400).json({ error: 'invalid resource_id' });
  if (resourceId != null && !(await db.prepare('select 1 from resources where id=? and business_id=?').get(resourceId, business.id)))
    return res.status(404).json({ error: 'resource not found' });
  const result = await db
    .prepare('insert into hours(business_id,resource_id,weekday,opens,closes) values(?,?,?,?,?) returning id')
    .run(business.id, resourceId, weekday, opens, closes);
  return res.status(201).json(await db.prepare('select * from hours where id=?').get(result.lastInsertRowid));
}));

/** Replace the opening windows for one scope (business-wide or one resource). */
app.put('/admin/businesses/:id/hours', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return replaceHours(business, req.body, res);
}));

app.get('/admin/businesses/:id/holidays', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await db.prepare('select * from holidays where business_id=? order by date').all(business.id));
}));

app.post('/admin/businesses/:id/holidays', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const date = typeof req.body?.date === 'string' ? req.body.date.trim() : '';
  if (!isRealDate(date)) return res.status(400).json({ error: 'date must be a real date in YYYY-MM-DD format' });
  const resourceId =
    req.body?.resource_id === undefined || req.body?.resource_id === null ? null : parseId(req.body.resource_id);
  if (req.body?.resource_id != null && !resourceId) return res.status(400).json({ error: 'invalid resource_id' });
  if (resourceId != null && !(await db.prepare('select 1 from resources where id=? and business_id=?').get(resourceId, business.id)))
    return res.status(404).json({ error: 'resource not found' });
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 120) : null;
  const result = await db
    .prepare('insert into holidays(business_id,resource_id,date,reason) values(?,?,?,?) returning id')
    .run(business.id, resourceId, date, reason);
  return res.status(201).json(await db.prepare('select * from holidays where id=?').get(result.lastInsertRowid));
}));

app.delete('/admin/businesses/:id/holidays/:holidayId', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const holidayId = parseId(req.params.holidayId);
  if (!holidayId) return res.status(400).json({ error: 'invalid holiday id' });
  const changed = (await db.prepare('delete from holidays where id=? and business_id=?').run(holidayId, business.id)).changes;
  if (!changed) return res.status(404).json({ error: 'not found' });
  return res.sendStatus(204);
}));

app.get('/admin/businesses/:id/waitlist', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const status = req.query.status ? String(req.query.status) : null;
  return status
    ? res.json(
        await db.prepare('select * from waitlist where business_id=? and status=? order by created_at').all(business.id, status),
      )
    : res.json(await db.prepare('select * from waitlist where business_id=? order by created_at').all(business.id));
}));

// Staff-initiated cancellation from the dashboard.
app.post('/admin/bookings/:id/cancel', authenticate, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid booking id' });
  const booking = await db.prepare('select * from bookings where id=?').get(id);
  if (!booking || !(await canAccessBusiness(req, booking.business_id))) return res.status(404).json({ error: 'not found' });
  if (booking.status === 'cancelled') return res.status(409).json({ error: 'booking is already cancelled' });
  await db.prepare("update bookings set status='cancelled', reminder_queued_at=null where id=?").run(id);
  const business = await db.prepare('select * from businesses where id=?').get(booking.business_id);
  const outreach = business
    ? await notifyWaitlist(business, {
        service: booking.service,
        freedTs: booking.start_ts,
        excludePhone: booking.customer,
      })
    : { notified: 0 };
  worker?.kick();
  await logAudit(db, req, { businessId: booking.business_id, action: 'booking_cancelled', entity: 'booking', entityId: id });
  return res.json({ ...(await db.prepare('select * from bookings where id=?').get(id)), waitlist_notified: outreach.notified });
}));

// Staff reply from the dashboard. Text and media obey Meta's 24-hour rule;
// approved templates may be sent at any time. Every send goes through the same
// durable outbox as bot replies, and pauses bot automation for that contact.
const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/i;
const TEMPLATE_LANG = /^[a-z]{2,3}(?:_[A-Za-z]{2,4})?$/;
const MEDIA_ID = /^[A-Za-z0-9._:-]{1,256}$/;

const isHttpUrl = (value) => {
  try {
    const url = new URL(String(value));
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
};

/** Validate a template object once, for both staff sends and broadcasts. */
function parseTemplateInput(template, res) {
  const name = String(template?.name ?? '').trim();
  const language = String(template?.language ?? 'en_US').trim() || 'en_US';
  if (!TEMPLATE_NAME.test(name)) {
    res.status(400).json({ error: 'template.name must contain only letters, digits and underscores (max 512)' });
    return null;
  }
  if (!TEMPLATE_LANG.test(language)) {
    res.status(400).json({ error: 'template.language must look like en_US' });
    return null;
  }
  const rawParams = template?.params === undefined || template?.params === null ? [] : template.params;
  if (!Array.isArray(rawParams) || rawParams.length > 10) {
    res.status(400).json({ error: 'template.params must be an array of at most 10 values' });
    return null;
  }
  const params = rawParams.map((value) =>
    typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '',
  );
  if (params.some((value) => !value || value.length > 1024)) {
    res.status(400).json({ error: 'each template param must be 1-1024 characters' });
    return null;
  }
  return { name, language, params };
}

app.post('/admin/businesses/:id/messages', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;

  const to = normalizePhone(req.body?.to ?? '');
  if (!/^\d{6,32}$/.test(to)) return res.status(400).json({ error: 'to must be a phone number with country code' });

  const hasTemplate = Boolean(req.body?.template) && typeof req.body.template === 'object';
  const hasMedia = Boolean(req.body?.media) && typeof req.body.media === 'object';
  const rawBody = typeof req.body?.body === 'string' ? req.body.body.trim() : '';
  const modes = [hasTemplate, hasMedia, Boolean(rawBody)].filter(Boolean).length;
  if (modes !== 1) {
    return res.status(400).json({ error: 'provide exactly one of body, template or media' });
  }

  // Opt-out applies to every message type, including approved templates.
  const contact = await getContact(business.id, to);
  if (contact?.opted_out) {
    return res.status(409).json({
      error: 'This contact opted out. They must send START before they can be messaged again.',
      code: 'opted_out',
    });
  }

  let kind = 'reply';
  let payload;
  let logBody;

  if (hasTemplate) {
    const parsed = parseTemplateInput(req.body.template, res);
    if (!parsed) return;

    kind = 'template';
    payload = templatePayload(to, parsed.name, parsed.language, parsed.params);
    logBody = parsed.params.length
      ? `[template] ${parsed.name} (${parsed.params.join(', ')})`
      : `[template] ${parsed.name}`;
  } else if (hasMedia) {
    const media = req.body.media;
    const type = String(media.type ?? '').toLowerCase();
    if (!MEDIA_TYPES.includes(type)) {
      return res.status(400).json({ error: `media.type must be one of ${MEDIA_TYPES.join(', ')}` });
    }
    const link = typeof media.link === 'string' ? media.link.trim() : '';
    const mediaId = typeof media.id === 'string' ? media.id.trim() : '';
    if (Boolean(link) === Boolean(mediaId)) {
      return res.status(400).json({ error: 'media needs exactly one of link or id' });
    }
    if (link && !isHttpUrl(link)) return res.status(400).json({ error: 'media.link must be an http(s) URL' });
    if (mediaId && !MEDIA_ID.test(mediaId)) return res.status(400).json({ error: 'media.id is invalid' });

    const caption = typeof media.caption === 'string' ? media.caption.trim() : '';
    if (caption.length > 1024) return res.status(400).json({ error: 'media.caption must be 1024 characters or fewer' });
    if (caption && type === 'audio') return res.status(400).json({ error: 'audio messages cannot have a caption' });

    const filename = typeof media.filename === 'string' ? media.filename.trim() : '';
    if (filename && type !== 'document') return res.status(400).json({ error: 'media.filename is only valid for documents' });
    if (filename.length > 240) return res.status(400).json({ error: 'media.filename must be 240 characters or fewer' });

    // Media is free-form, so it is only allowed inside the 24h window.
    if (!windowOpen(contact)) {
      return res.status(409).json({
        error: 'The 24-hour WhatsApp window is closed. Use an approved template instead of media.',
        code: 'window_closed',
      });
    }

    kind = 'media';
    payload = mediaPayload(to, { type, link, id: mediaId, caption, filename });
    logBody = `[${type}]${caption ? ` ${caption}` : ''}`;
  } else {
    if (rawBody.length > 4096) return res.status(400).json({ error: 'body must be 4096 characters or fewer' });

    if (!windowOpen(contact)) {
      return res.status(409).json({
        error:
          'The 24-hour WhatsApp window is closed. A customer must message first, or you must use an approved template.',
        code: 'window_closed',
      });
    }

    payload = textPayload(to, rawBody);
    logBody = rawBody;
  }

  const ts = Date.now();
  const inserted = await db
    .prepare("insert into messages(business_id,customer,role,body,ts,author) values(?,?,?,?,?,?) returning id")
    .run(business.id, to, 'assistant', logBody, ts, 'human');
  const messageId = Number(inserted.lastInsertRowid);
  // Inbox bookkeeping: replying claims the conversation if unowned and marks it
  // pending (waiting on the customer). Only a signed-in user can be assigned.
  const replyingUserId = req.auth?.kind === 'user' ? req.auth.user.id : null;
  await markStaffReply(business.id, to, replyingUserId);

  const jobId = await enqueue({
    businessId: business.id,
    to,
    kind,
    payload,
    meta: { messageId },
  });
  metrics.inc('human_replies_queued');
  metrics.inc(`human_${kind}_queued`);
  const pausedUntil = (await pauseAutomation(business.id, to))?.automation_paused_until ?? null;
  worker?.kick();
  await logAudit(db, req, {
    businessId: business.id,
    action: 'staff_reply',
    entity: 'conversation',
    entityId: to,
    detail: { kind, message_id: messageId },
  });

  return res.status(202).json({ id: messageId, jobId, status: 'queued', kind, ts, pausedUntil });
}));

// ---------------------------------------------------------------------------
// Broadcast campaigns: fan one approved template out to opted-in contacts.
// Each recipient gets its own durable outbox row, so a restart or a Graph
// outage can never double-send or silently lose part of a campaign.
// ---------------------------------------------------------------------------
const MAX_BROADCAST_RECIPIENTS = Math.max(1, Number(process.env.BROADCAST_MAX_RECIPIENTS) || 5000);
const BROADCAST_STAGGER_MS = Math.max(0, Number(process.env.BROADCAST_STAGGER_MS) || 250);

const broadcastSelect = `
  select b.*,
    (select count(*) from broadcast_recipients r where r.broadcast_id=b.id) as total,
    (select count(*) from broadcast_recipients r where r.broadcast_id=b.id and r.status='sent') as sent,
    (select count(*) from broadcast_recipients r where r.broadcast_id=b.id and r.status='failed') as failed,
    (select count(*) from broadcast_recipients r where r.broadcast_id=b.id and r.status='skipped') as skipped,
    (select count(*) from broadcast_recipients r where r.broadcast_id=b.id and r.status='queued') as queued
  from broadcasts b
`;

/** How many contacts could receive a campaign right now. */
app.get('/admin/businesses/:id/broadcasts/audience', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const row = await db
    .prepare(
      'select count(*) as total from contacts where business_id=? and opted_out=0 and last_inbound_at is not null',
    )
    .get(business.id);
  return res.json({ total: Number(row?.total) || 0 });
}));

/** Data-driven audiences for outreach (lapsed, new, top spenders, ...). */
app.get('/admin/businesses/:id/segments', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await segmentCounts(business.id));
}));

app.get('/admin/businesses/:id/broadcasts', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const { limit, offset } = page(req.query);
  return res.json(
    await db
      .prepare(`${broadcastSelect} where b.business_id=? order by b.id desc limit ? offset ?`)
      .all(business.id, limit, offset),
  );
}));

app.get('/admin/businesses/:id/broadcasts/:broadcastId', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.broadcastId);
  if (!id) return res.status(400).json({ error: 'invalid broadcast id' });
  const broadcast = await db
    .prepare(`${broadcastSelect} where b.id=? and b.business_id=?`)
    .get(id, business.id);
  if (!broadcast) return res.status(404).json({ error: 'not found' });
  return res.json(broadcast);
}));

app.get('/admin/businesses/:id/broadcasts/:broadcastId/recipients', authenticate, businessAccess, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.broadcastId);
  if (!id) return res.status(400).json({ error: 'invalid broadcast id' });
  const broadcast = await db.prepare('select id from broadcasts where id=? and business_id=?').get(id, business.id);
  if (!broadcast) return res.status(404).json({ error: 'not found' });
  const { limit, offset } = page(req.query);
  const status = req.query.status ? String(req.query.status) : null;
  return status
    ? res.json(
        await db
          .prepare(
            'select * from broadcast_recipients where broadcast_id=? and status=? order by id limit ? offset ?',
          )
          .all(id, status, limit, offset),
      )
    : res.json(
        await db
          .prepare('select * from broadcast_recipients where broadcast_id=? order by id limit ? offset ?')
          .all(id, limit, offset),
      );
}));

app.post('/admin/businesses/:id/broadcasts', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const broadcastLimit = limitExceeded(business, 'broadcasts_per_month', await broadcastsThisMonth(db, business.id));
  if (broadcastLimit) return res.status(402).json(broadcastLimit);

  const parsed = parseTemplateInput(req.body?.template, res);
  if (!parsed) return;
  const name =
    typeof req.body?.name === 'string' && req.body.name.trim()
      ? req.body.name.trim().slice(0, 120)
      : parsed.name;

  const hasPhones = req.body?.phones !== undefined;
  const hasTags = req.body?.tags !== undefined && req.body?.tags !== null;
  const hasSegment = req.body?.segment !== undefined && req.body?.segment !== null && req.body?.segment !== '';
  if ([hasPhones, hasTags, hasSegment].filter(Boolean).length > 1) {
    return res.status(400).json({ error: 'provide only one of phones, tags or segment' });
  }

  const seen = new Set();
  const recipients = [];
  let audience;
  if (hasPhones) {
    if (!Array.isArray(req.body.phones)) return res.status(400).json({ error: 'phones must be an array' });
    for (const raw of req.body.phones) {
      const phone = normalizePhone(raw);
      if (!/^\d{6,32}$/.test(phone) || seen.has(phone)) continue;
      const contact = await getContact(business.id, phone);
      if (!contact || contact.opted_out) continue;
      seen.add(phone);
      recipients.push(phone);
    }
    audience = { type: 'phones', count: recipients.length };
  } else if (hasTags) {
    const parsedTags = parseTagList(req.body.tags, { max: MAX_BROADCAST_TAG_FILTERS });
    if (parsedTags.error) return res.status(400).json({ error: parsedTags.error });
    if (!parsedTags.tags.length) return res.status(400).json({ error: 'tags must not be empty' });
    recipients.push(...(await phonesWithTags(business.id, parsedTags.tags)));
    audience = { type: 'tags', tags: parsedTags.tags };
  } else if (hasSegment) {
    const segment = String(req.body.segment).trim();
    if (!isSegment(segment)) return res.status(400).json({ error: 'unknown segment' });
    const phones = (await segmentPhones(business.id, segment, { limit: MAX_BROADCAST_RECIPIENTS })) ?? [];
    for (const phone of phones) {
      if (seen.has(phone)) continue;
      seen.add(phone);
      recipients.push(phone);
    }
    audience = { type: 'segment', segment, count: recipients.length };
  } else {
    const rows = await db
      .prepare(
        'select phone from contacts where business_id=? and opted_out=0 and last_inbound_at is not null order by id',
      )
      .all(business.id);
    for (const row of rows) {
      if (seen.has(row.phone)) continue;
      seen.add(row.phone);
      recipients.push(row.phone);
    }
    audience = { type: 'all' };
  }

  if (!recipients.length) {
    return res.status(409).json({
      error:
        'No reachable recipients. Contacts must be opted in and must have messaged the business at least once.',
    });
  }
  if (recipients.length > MAX_BROADCAST_RECIPIENTS) {
    return res
      .status(400)
      .json({ error: `Too many recipients (max ${MAX_BROADCAST_RECIPIENTS} per campaign).` });
  }

  // Optional scheduled send: a past or far-future time is rejected rather than
  // silently sent now or left queued forever.
  const now = Date.now();
  const rawSchedule = req.body?.scheduled_at ?? req.body?.scheduledAt ?? null;
  let scheduledAt = null;
  if (rawSchedule !== null && rawSchedule !== '' && rawSchedule !== undefined) {
    const parsedTime =
      typeof rawSchedule === 'number' ? rawSchedule : Date.parse(String(rawSchedule));
    if (!Number.isFinite(parsedTime)) return res.status(400).json({ error: 'scheduled_at must be a valid date' });
    if (parsedTime <= now) return res.status(400).json({ error: 'scheduled_at must be in the future' });
    if (parsedTime > now + 30 * 24 * 3600 * 1000) {
      return res.status(400).json({ error: 'scheduled_at must be within 30 days' });
    }
    scheduledAt = Math.round(parsedTime);
  }
  const personalized = hasTemplateVariables(parsed.params);
  // Resolve per-recipient variables before the synchronous fan-out
  // transaction: an await inside it would commit before the loop finishes.
  const varsByPhone = new Map();
  if (personalized) {
    for (const phone of recipients) {
      varsByPhone.set(phone, contactVars(await getContact(business.id, phone)));
    }
  }

  let broadcastId;
  // Fan-out writes and outbox rows must commit together, so this runs on the
  // async data layer (one PostgreSQL transaction / one SQLite transaction).
  const tx = adb.transaction(async () => {
    const inserted = await adb
      .prepare(
        'insert into broadcasts(business_id,name,template_name,template_lang,params,audience,status,total,created_at,started_at,scheduled_at) values(?,?,?,?,?,?,?,?,?,?,?) returning id',
      )
      .run(
        business.id,
        name,
        parsed.name,
        parsed.language,
        JSON.stringify(parsed.params),
        JSON.stringify(audience),
        'queued',
        recipients.length,
        now,
        now,
        scheduledAt,
      );
    broadcastId = Number(inserted.lastInsertRowid);

    const insertRecipient = adb.prepare(
      "insert into broadcast_recipients(broadcast_id,business_id,phone,status,created_at,vars) values(?,?,?,'queued',?,?) returning id",
    );
    const setOutbox = adb.prepare('update broadcast_recipients set outbox_id=? where id=?');

    const baseDelay = scheduledAt ? scheduledAt - now : 0;
    for (const [index, phone] of recipients.entries()) {
      // Per-recipient variables: {{name}}, {{phone}} and imported CSV columns.
      const vars = personalized ? varsByPhone.get(phone) : null;
      const params = personalized ? resolveTemplateParams(parsed.params, vars) : parsed.params;
      const recipient = await insertRecipient.run(
        broadcastId,
        business.id,
        phone,
        now,
        vars ? JSON.stringify(vars) : null,
      );
      const recipientId = Number(recipient.lastInsertRowid);
      const jobId = await enqueue({
        businessId: business.id,
        to: phone,
        kind: 'template',
        payload: templatePayload(phone, parsed.name, parsed.language, params),
        meta: { broadcastId, recipientId },
        // Stagger sends so a large list does not burst the Graph API.
        delayMs: baseDelay + index * BROADCAST_STAGGER_MS,
      });
      await setOutbox.run(jobId, recipientId);
    }
  });
  await tx();

  metrics.inc('broadcasts_created');
  metrics.inc('broadcast_recipients_queued', recipients.length);
  worker?.kick();

  return res
    .status(201)
    .json(await adb.prepare(`${broadcastSelect} where b.id=? and b.business_id=?`).get(broadcastId, business.id));
}));

app.post('/admin/businesses/:id/broadcasts/:broadcastId/cancel', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.broadcastId);
  if (!id) return res.status(400).json({ error: 'invalid broadcast id' });
  const broadcast = await db.prepare('select * from broadcasts where id=? and business_id=?').get(id, business.id);
  if (!broadcast) return res.status(404).json({ error: 'not found' });
  if (broadcast.status === 'cancelled') {
    return res.status(409).json({ error: 'broadcast is already cancelled' });
  }

  const now = Date.now();
  const tx = db.transaction(async () => {
    // Only jobs still waiting can be stopped; a message already handed to the
    // Graph API cannot be unsent.
    await db.prepare(
      "update outbox set status='dead', last_error='broadcast cancelled' where id in (select outbox_id from broadcast_recipients where broadcast_id=? and status='queued' and outbox_id is not null) and status='pending'",
    ).run(id);
    await db.prepare(
      "update broadcast_recipients set status='skipped', error='broadcast cancelled' where broadcast_id=? and status='queued' and outbox_id in (select id from outbox where status='dead')",
    ).run(id);
    await db.prepare("update broadcasts set status='cancelled', finished_at=? where id=?").run(now, id);
  });
  await tx();

  metrics.inc('broadcasts_cancelled');
  return res.json(await db.prepare(`${broadcastSelect} where b.id=?`).get(id));
}));

// ---------------------------------------------------------------------------
// Template studio: local drafts, Meta submission and approval-status sync.
// ---------------------------------------------------------------------------
app.get('/admin/businesses/:id/templates', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await listTemplates(business.id));
}));

app.post('/admin/businesses/:id/templates', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const parsed = validateTemplate(req.body ?? {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const created = await insertTemplate(business.id, parsed.value, req.auth?.user?.id ?? null);
  if (created.error) return res.status(409).json({ error: created.error });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'template_created',
    entity: 'template',
    entityId: created.id,
    detail: { name: parsed.value.name, language: parsed.value.language },
  });
  return res.status(201).json(await getTemplate(business.id, created.id));
}));

app.patch('/admin/businesses/:id/templates/:templateId', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.templateId);
  if (!id) return res.status(400).json({ error: 'invalid template id' });
  const parsed = validateTemplate(req.body ?? {}, { partial: true });
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const result = await updateTemplate(business.id, id, parsed.value);
  if (result.notFound) return res.status(404).json({ error: 'not found' });
  if (result.error) return res.status(409).json({ error: result.error });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'template_updated',
    entity: 'template',
    entityId: id,
  });
  return res.json(await getTemplate(business.id, id));
}));

app.delete('/admin/businesses/:id/templates/:templateId', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.templateId);
  if (!id) return res.status(400).json({ error: 'invalid template id' });
  const result = await deleteTemplate(business.id, id);
  if (result.notFound) return res.status(404).json({ error: 'not found' });
  if (result.error) return res.status(409).json({ error: result.error });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'template_deleted',
    entity: 'template',
    entityId: id,
  });
  return res.json({ deleted: id });
}));

app.post('/admin/businesses/:id/templates/:templateId/submit', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.templateId);
  if (!id) return res.status(400).json({ error: 'invalid template id' });
  const result = await submitTemplate(business, id);
  if (result.error) return res.status(result.status || 502).json({ error: result.error });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'template_submitted',
    entity: 'template',
    entityId: id,
    detail: { simulated: Boolean(result.simulated) },
  });
  return res.status(200).json({ ...result.template, simulated: Boolean(result.simulated) });
}));

app.post('/admin/businesses/:id/templates/sync', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const result = await syncTemplates(business);
  if (result.error) return res.status(result.status || 502).json({ error: result.error });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'templates_synced',
    entity: 'template',
    detail: { updated: result.updated, simulated: Boolean(result.simulated) },
  });
  return res.json(result);
}));

// ---------------------------------------------------------------------------
// RAG knowledge base: curated Q&A answered by the bot without an LLM.
// ---------------------------------------------------------------------------
app.get('/admin/businesses/:id/knowledge', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await listKnowledge(business.id));
}));

app.post('/admin/businesses/:id/knowledge', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const parsed = validateKnowledge(req.body ?? {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const id = await createKnowledge(business.id, parsed.value);
  await logAudit(db, req, {
    businessId: business.id,
    action: 'knowledge_created',
    entity: 'knowledge',
    entityId: id,
    detail: { question: parsed.value.question },
  });
  return res.status(201).json(await getKnowledge(business.id, id));
}));

app.patch('/admin/businesses/:id/knowledge/:entryId', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.entryId);
  if (!id) return res.status(400).json({ error: 'invalid entry id' });
  const parsed = validateKnowledge(req.body ?? {}, { partial: true });
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const result = await updateKnowledge(business.id, id, parsed.value);
  if (result.notFound) return res.status(404).json({ error: 'not found' });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'knowledge_updated',
    entity: 'knowledge',
    entityId: id,
  });
  return res.json(await getKnowledge(business.id, id));
}));

app.delete('/admin/businesses/:id/knowledge/:entryId', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.entryId);
  if (!id) return res.status(400).json({ error: 'invalid entry id' });
  if (!(await deleteKnowledge(business.id, id))) return res.status(404).json({ error: 'not found' });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'knowledge_deleted',
    entity: 'knowledge',
    entityId: id,
  });
  return res.json({ deleted: id });
}));

// ---------------------------------------------------------------------------
// Keyword flows: deterministic auto-replies with optional quick-reply buttons.
// ---------------------------------------------------------------------------
app.get('/admin/businesses/:id/flows', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  return res.json(await listFlows(business.id));
}));

app.post('/admin/businesses/:id/flows', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const parsed = validateFlow(req.body ?? {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const id = await createFlow(business.id, parsed.value);
  await logAudit(db, req, {
    businessId: business.id,
    action: 'flow_created',
    entity: 'flow',
    entityId: id,
    detail: { name: parsed.value.name },
  });
  return res.status(201).json(await getFlow(business.id, id));
}));

app.patch('/admin/businesses/:id/flows/:flowId', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.flowId);
  if (!id) return res.status(400).json({ error: 'invalid flow id' });
  const parsed = validateFlow(req.body ?? {}, { partial: true });
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const result = await updateFlow(business.id, id, parsed.value);
  if (result.notFound) return res.status(404).json({ error: 'not found' });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'flow_updated',
    entity: 'flow',
    entityId: id,
  });
  return res.json(await getFlow(business.id, id));
}));

app.delete('/admin/businesses/:id/flows/:flowId', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const id = parseId(req.params.flowId);
  if (!id) return res.status(400).json({ error: 'invalid flow id' });
  if (!(await deleteFlow(business.id, id))) return res.status(404).json({ error: 'not found' });
  await logAudit(db, req, {
    businessId: business.id,
    action: 'flow_deleted',
    entity: 'flow',
    entityId: id,
  });
  return res.json({ deleted: id });
}));

// Meta usage and estimated cost report (rates configured via META_RATE_* env).
app.get('/admin/businesses/:id/usage', authenticate, businessAccess, requireOwner, wrap(async (req, res) => {
  const business = await businessOr404(req.params.id, res);
  if (!business) return;
  const from = req.query.from !== undefined ? Number(req.query.from) : undefined;
  const to = req.query.to !== undefined ? Number(req.query.to) : undefined;
  if ((from !== undefined && !Number.isFinite(from)) || (to !== undefined && !Number.isFinite(to))) {
    return res.status(400).json({ error: 'from and to must be epoch milliseconds' });
  }
  return res.json(await usageSummary(business.id, { from, to }));
}));

// outbox observability + manual retry for dead jobs (scoped to the caller's businesses)
app.get('/admin/outbox', authenticate, wrap(async (req, res) => {
  const { limit, offset } = page(req.query);
  const status = req.query.status ? String(req.query.status) : null;
  if (req.auth.kind === 'admin') {
    return status
      ? res.json(await db.prepare('select * from outbox where status=? order by id desc limit ? offset ?').all(status, limit, offset))
      : res.json(await db.prepare('select * from outbox order by id desc limit ? offset ?').all(limit, offset));
  }
  const scope = 'business_id in (select business_id from memberships where user_id=?)';
  return status
    ? res.json(
        await db
          .prepare(`select * from outbox where ${scope} and status=? order by id desc limit ? offset ?`)
          .all(req.auth.user.id, status, limit, offset),
      )
    : res.json(
        await db
          .prepare(`select * from outbox where ${scope} order by id desc limit ? offset ?`)
          .all(req.auth.user.id, limit, offset),
      );
}));

app.post('/admin/outbox/:id/retry', authenticate, wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid job id' });
  const job = await db.prepare('select id, business_id from outbox where id=?').get(id);
  if (!job || !(await canAccessBusiness(req, job.business_id))) return res.status(404).json({ error: 'not found' });
  const changed = (
    await db
      .prepare("update outbox set status='pending', attempts=0, next_attempt_at=? where id=? and status='dead'")
      .run(Date.now(), id)
  ).changes;
  if (!changed) return res.status(404).json({ error: 'no dead job with that id' });
  worker?.kick();
  return res.json({ retried: id });
}));

app.get('/healthz', async (req, res) => {
  try {
    await db.prepare('select 1').get();
    res.json({ ok: true, uptime: Math.round(process.uptime()) });
  } catch {
    res.status(503).json({ ok: false });
  }
});

/**
 * Public, read-only iCalendar feed. Staff paste this URL into Google Calendar,
 * Outlook or Apple Calendar; the signed token scopes it to one business.
 */
app.get('/calendar/:id.ics', wrap(async (req, res) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'invalid business id' });
  const secret = config.appSecret || config.adminKey;
  if (!secret || !verifyCalendarToken(secret, id, req.query.token)) {
    return res.status(401).json({ error: 'invalid calendar token' });
  }
  const business = await db.prepare('select * from businesses where id=?').get(id);
  if (!business) return res.status(404).json({ error: 'not found' });

  const now = Date.now();
  const bookings = await db
    .prepare(
      `select id, customer, service, start_ts, end_ts, status
       from bookings
       where business_id=? and status='confirmed' and start_ts>=? and start_ts<=?
       order by start_ts asc`,
    )
    .all(id, now - 3600_000, now + CALENDAR_LOOKAHEAD_MS);

  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `inline; filename="bookings-${id}.ics"`);
  res.setHeader('Cache-Control', 'private, max-age=60');
  return res.send(buildCalendar({ business, bookings, now }));
}));

app.get('/metrics', ...(config.isProd ? [admin] : []), wrap(async (req, res) => {
  res.type('text/plain').send(await renderMetrics());
}));

// ---------------------------------------------------------------------------
// Fallbacks
// ---------------------------------------------------------------------------
app.use((req, res) => res.status(404).json({ error: 'not found' }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'invalid JSON body' });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'request body too large' });
  }
  logger.error('request failed', err, { method: req.method, path: req.path });
  if (res.headersSent) return res.end();
  return res.status(500).json({ error: 'internal server error' });
});

process.on('unhandledRejection', (reason) => logger.error('unhandledRejection', reason));
process.on('uncaughtException', (err) => {
  logger.error('uncaughtException', err);
  process.exit(1);
});

// ---------------------------------------------------------------------------
// Start / stop
// ---------------------------------------------------------------------------
const server = app.listen(config.port, () =>
  logger.info(`listening on :${config.port}`, {
    role: process.env.ROLE || 'all',
    storage: process.env.DATABASE_URL ? 'postgres' : 'sqlite',
  }),
);

// Slow clients and half-open sockets must not pin memory. keepAliveTimeout is
// deliberately longer than Caddy's so the proxy, not the origin, closes idle
// connections (avoids 502s from a race).
server.headersTimeout = 15_000;
server.requestTimeout = 20_000;
server.keepAliveTimeout = 65_000;
server.timeout = 0; // requestTimeout governs; 0 disables the legacy socket timeout

export { app, server };

function shutdown(signal) {
  logger.info('shutting down', { signal });
  worker?.stop();
  server.close(() => {
    Promise.resolve()
      .then(() => db.close?.())
      .catch(() => {
        /* already closed */
      })
      .finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
