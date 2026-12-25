// Central config + fail-fast secret checks.
// Nothing here should contain side effects at import time (tests import this file).
import { isValidEncryptionKey } from './secrets.js';

const PLACEHOLDER = /^(change-me|change-me-too|changeme|changethis|test|password|secret|todo)$/i;

const isPlaceholder = (v) => !v || PLACEHOLDER.test(v) || v.length < 16;

/**
 * Pure validator so it can be unit-tested without touching process.env.
 * Returns { errors, warnings } - errors block startup in production.
 */
export function checkEnv(env = {}) {
  const isProd = env.NODE_ENV === 'production';
  const errors = [];
  const warnings = [];

  const secret = (name) => {
    const value = env[name];
    if (!value) (isProd ? errors : warnings).push(`${name} is not set`);
    else if (isPlaceholder(value)) (isProd ? errors : warnings).push(`${name} is a placeholder or shorter than 16 chars`);
  };

  secret('ADMIN_KEY');
  secret('VERIFY_TOKEN');

  if (isProd) {
    if (!env.APP_SECRET) errors.push('APP_SECRET is required in production, otherwise webhook signatures cannot be verified');
    else if (isPlaceholder(env.APP_SECRET)) errors.push('APP_SECRET looks like a placeholder');
  } else if (!env.APP_SECRET) {
    warnings.push('APP_SECRET is not set - webhook signatures are NOT verified (local/testing only)');
  }

  if (!env.WA_TOKEN) warnings.push('WA_TOKEN is not set - the bot will run in demo mode (replies are only logged)');

  // Tenant WhatsApp tokens / app secrets are encrypted at rest with this key.
  if (isProd) {
    if (!env.DATA_ENCRYPTION_KEY) {
      errors.push('DATA_ENCRYPTION_KEY is required in production to encrypt tenant WhatsApp secrets');
    } else if (!isValidEncryptionKey(env.DATA_ENCRYPTION_KEY)) {
      errors.push('DATA_ENCRYPTION_KEY must be 32 bytes (64 hex characters or base64)');
    }
  } else if (!env.DATA_ENCRYPTION_KEY) {
    warnings.push('DATA_ENCRYPTION_KEY is not set - using the development fallback key (do not use in production)');
  }

  // Production storage is PostgreSQL. SQLite stays the zero-config backend for
  // local development and the default test run, but must not carry production
  // data. db-async.js selects PostgreSQL whenever DATABASE_URL is set.
  if (isProd) {
    const url = String(env.DATABASE_URL ?? '').trim();
    if (!url) {
      errors.push(
        'DATABASE_URL is required in production - set it to the PostgreSQL connection string (SQLite is for local development and tests only)',
      );
    } else if (!/^postgres(?:ql)?:\/\//i.test(url)) {
      errors.push('DATABASE_URL must be a postgres:// or postgresql:// connection string');
    }
  }

  return { errors, warnings };
}

export const config = Object.freeze({
  isProd: process.env.NODE_ENV === 'production',
  port: process.env.PORT !== undefined && process.env.PORT !== '' ? Number(process.env.PORT) : 3000,
  adminKey: process.env.ADMIN_KEY || '',
  verifyToken: process.env.VERIFY_TOKEN || '',
  appSecret: process.env.APP_SECRET || '',
  waToken: process.env.WA_TOKEN || '',
  waBaseUrl: process.env.WA_BASE_URL || 'https://graph.facebook.com/v21.0',
  ollamaHost: process.env.OLLAMA_HOST || 'http://localhost:11434',
  ollamaModel: process.env.OLLAMA_MODEL || 'llama3.2:3b',
  // One LLM shared by every tenant, configured by the SaaS owner. 'openai'
  // means any OpenAI-compatible cloud API (OpenAI, Groq, Together, Azure...).
  llmProvider: (process.env.LLM_PROVIDER || 'ollama').toLowerCase() === 'openai' ? 'openai' : 'ollama',
  llmApiKey: process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || '',
  llmBaseUrl: (process.env.LLM_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
  llmModel: process.env.LLM_MODEL || 'gpt-4o-mini',
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  stripePriceId: process.env.STRIPE_PRICE_ID || '',
  stripePriceStarter: process.env.STRIPE_PRICE_STARTER || '',
  stripePricePro: process.env.STRIPE_PRICE_PRO || '',
  stripePriceLabelStarter: process.env.STRIPE_PRICE_LABEL_STARTER || '',
  stripePriceLabelPro: process.env.STRIPE_PRICE_LABEL_PRO || '',
  stripeApiBase: (process.env.STRIPE_API_BASE || 'https://api.stripe.com').replace(/\/+$/, ''),
  mfaIssuer: process.env.MFA_ISSUER || 'WhatsApp Booking Bot',
});

/** Call once from the server entrypoint. Throws in production on bad config. */
export function assertConfig({ exit = true } = {}) {
  const { errors, warnings } = checkEnv(process.env);
  for (const w of warnings) console.warn(`[config] warning: ${w}`);
  if (!errors.length) return;

  for (const e of errors) console.error(`[config] error: ${e}`);
  if (exit) process.exit(1);
  throw new Error(`Invalid configuration:\n- ${errors.join('\n- ')}`);
}
