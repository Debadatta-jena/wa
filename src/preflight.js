// Go-live configuration checks beyond boot-time validation.
//
// `npm run preflight` reads the environment (and .env when present) and reports
// every problem that would make a production deployment start badly, half-work
// or silently disable a feature. Pure function so it is unit-testable.
import { checkEnv } from './config.js';
import { mailProvider } from './mail.js';

function present(env, name) {
  return Boolean(String(env[name] ?? '').trim());
}

/**
 * @returns {{ ok: boolean, isProd: boolean, errors: string[], warnings: string[], notes: string[] }}
 */
export function preflight(env = process.env) {
  const isProd = env.NODE_ENV === 'production';
  const { errors: configErrors, warnings: configWarnings } = checkEnv(env);
  const errors = [...configErrors];
  const warnings = [...configWarnings];
  const notes = [];

  if (!isProd) {
    warnings.unshift('NODE_ENV is not "production" - these checks are advisory only');
  }

  // Dashboard / operator console (same .env, different container).
  if (!present(env, 'DASHBOARD_SECRET') || String(env.DASHBOARD_SECRET).length < 16) {
    (isProd ? errors : warnings).push(
      'DASHBOARD_SECRET is required (16+ chars) in production - it signs the dashboard and /ops session cookies',
    );
  }
  if (present(env, 'DASHBOARD_KEY') && present(env, 'ADMIN_KEY') && env.DASHBOARD_KEY !== env.ADMIN_KEY) {
    errors.push('DASHBOARD_KEY must equal ADMIN_KEY - the /ops console uses it as the platform admin key');
  }
  if (!present(env, 'PLATFORM_ADMIN_EMAILS')) {
    warnings.push('PLATFORM_ADMIN_EMAILS is empty - nobody can sign in to the /ops operator console');
  }
  if (!present(env, 'PUBLIC_APP_URL')) {
    warnings.push('PUBLIC_APP_URL is empty - links in invitation, reset and trial emails will not be clickable');
  }
  if (!mailProvider(env)) {
    warnings.push(
      'no email provider (RESEND_API_KEY + MAIL_FROM, or MAIL_CMD) - password resets, invitations and trial reminders cannot be emailed',
    );
  }

  // Billing / sales.
  if (present(env, 'STRIPE_SECRET_KEY')) {
    if (!present(env, 'STRIPE_WEBHOOK_SECRET')) {
      warnings.push('STRIPE_SECRET_KEY is set but STRIPE_WEBHOOK_SECRET is not - Stripe plan updates will be rejected');
    }
    if (!present(env, 'STRIPE_PRICE_ID') && !present(env, 'STRIPE_PRICE_STARTER') && !present(env, 'STRIPE_PRICE_PRO')) {
      warnings.push('Stripe is configured without a price id - checkout stays disabled');
    } else {
      if (!present(env, 'STRIPE_PRICE_STARTER') || !present(env, 'STRIPE_PRICE_PRO')) {
        warnings.push('set STRIPE_PRICE_STARTER and STRIPE_PRICE_PRO so both plans can be bought');
      }
      if (!present(env, 'STRIPE_PRICE_LABEL_STARTER') || !present(env, 'STRIPE_PRICE_LABEL_PRO')) {
        notes.push('Stripe price labels are optional; without them /pricing shows "Contact us" for that plan');
      }
    }
  } else {
    warnings.push('STRIPE_SECRET_KEY is not set - checkout, the customer portal and plan upgrades are disabled');
  }

  // LLM shared by all tenants (owner-level).
  const llmProvider = String(env.LLM_PROVIDER ?? 'ollama').toLowerCase();
  if (llmProvider === 'openai') {
    if (!present(env, 'LLM_API_KEY') && !present(env, 'OPENAI_API_KEY')) {
      (isProd ? errors : warnings).push(
        'LLM_PROVIDER=openai requires LLM_API_KEY (or OPENAI_API_KEY) - without it the bot cannot answer with AI',
      );
    }
    if (!present(env, 'LLM_MODEL')) notes.push('LLM_MODEL is unset - the cloud provider defaults to gpt-4o-mini');
    if (!present(env, 'LLM_BASE_URL')) notes.push('LLM_BASE_URL is unset - defaults to https://api.openai.com/v1');
  } else {
    notes.push(`LLM provider: Ollama at ${env.OLLAMA_HOST || 'http://localhost:11434'} (local model, no cloud key needed)`);
  }

  // Informational.
  if (!present(env, 'SALES_EMAIL')) notes.push('SALES_EMAIL is optional; /pricing has no "Talk to us" link without it');
  if (!present(env, 'TZ')) notes.push('TZ is unset - the container will use UTC');
  if (present(env, 'WA_TOKEN')) {
    notes.push('WA_TOKEN is a platform fallback; each client should connect their own number in /channels');
  }
  notes.push('Retention: webhook 7d, outbox 30d, messages 365d, audit/notes 730d by default (RETENTION_*_DAYS, 0 = keep)');

  return { ok: errors.length === 0, isProd, errors, warnings, notes };
}
