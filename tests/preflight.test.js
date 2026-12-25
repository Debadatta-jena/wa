// Production go-live checks: pure preflight() over an environment object.
const { test } = await import('node:test');
const assert = (await import('node:assert/strict')).default;
const { preflight } = await import('../src/preflight.js');

const HEX_KEY = 'c'.repeat(64);

const productionEnv = {
  NODE_ENV: 'production',
  ADMIN_KEY: 'admin-key-0123456789abcdef',
  VERIFY_TOKEN: 'verify-token-0123456789',
  APP_SECRET: 'app-secret-0123456789abcdef',
  DATA_ENCRYPTION_KEY: HEX_KEY,
  DATABASE_URL: 'postgres://wa_bot:ci-password@postgres:5432/wa_bot',
  DASHBOARD_SECRET: 'dashboard-secret-0123456789',
  DASHBOARD_KEY: 'admin-key-0123456789abcdef',
  PLATFORM_ADMIN_EMAILS: 'owner@example.com',
  PUBLIC_APP_URL: 'https://bot.example.com',
  RESEND_API_KEY: 're_test_0123456789',
  MAIL_FROM: 'Bot <bot@example.com>',
  STRIPE_SECRET_KEY: 'sk_test_0123456789',
  STRIPE_WEBHOOK_SECRET: 'whsec_0123456789',
  STRIPE_PRICE_STARTER: 'price_starter',
  STRIPE_PRICE_PRO: 'price_pro',
  STRIPE_PRICE_LABEL_STARTER: '$29/mo',
  STRIPE_PRICE_LABEL_PRO: '$79/mo',
  SALES_EMAIL: 'sales@example.com',
};

test('a fully configured production environment passes', () => {
  const result = preflight(productionEnv);
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.equal(result.isProd, true);
  assert.equal(result.errors.length, 0);
});

test('missing or weak production secrets are errors', () => {
  for (const name of ['ADMIN_KEY', 'VERIFY_TOKEN', 'APP_SECRET', 'DATA_ENCRYPTION_KEY', 'DASHBOARD_SECRET']) {
    const env = { ...productionEnv, [name]: '' };
    const result = preflight(env);
    assert.equal(result.ok, false, name);
  }
  const badKey = preflight({ ...productionEnv, DATA_ENCRYPTION_KEY: 'too-short' });
  assert.equal(badKey.ok, false);
  assert.ok(badKey.errors.some((error) => error.includes('DATA_ENCRYPTION_KEY')));
});

test('production storage must be PostgreSQL', () => {
  const missing = preflight({ ...productionEnv, DATABASE_URL: '' });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((error) => error.includes('DATABASE_URL')));
  const notPg = preflight({ ...productionEnv, DATABASE_URL: 'file:./data.db' });
  assert.equal(notPg.ok, false);
});

test('DASHBOARD_KEY must match ADMIN_KEY because /ops acts as the platform admin', () => {
  const result = preflight({ ...productionEnv, DASHBOARD_KEY: 'some-other-key-0123456789' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((error) => error.includes('DASHBOARD_KEY must equal ADMIN_KEY')));
});

test('soft misconfigurations are warnings, not errors', () => {
  const result = preflight({
    ...productionEnv,
    PLATFORM_ADMIN_EMAILS: '',
    PUBLIC_APP_URL: '',
    RESEND_API_KEY: '',
    MAIL_FROM: '',
    STRIPE_SECRET_KEY: '',
    STRIPE_PRICE_STARTER: '',
    STRIPE_PRICE_PRO: '',
    STRIPE_PRICE_LABEL_PRO: '',
  });
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.ok(result.warnings.some((warning) => warning.includes('PLATFORM_ADMIN_EMAILS')));
  assert.ok(result.warnings.some((warning) => warning.includes('PUBLIC_APP_URL')));
  assert.ok(result.warnings.some((warning) => warning.includes('email provider')));
  assert.ok(result.warnings.some((warning) => warning.includes('STRIPE_SECRET_KEY')));
});

test('the cloud LLM needs an API key in production', () => {
  const missing = preflight({ ...productionEnv, LLM_PROVIDER: 'openai' });
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((error) => error.includes('LLM_API_KEY')));

  const configured = preflight({ ...productionEnv, LLM_PROVIDER: 'openai', LLM_API_KEY: 'sk_test_0123456789' });
  assert.equal(configured.ok, true, configured.errors.join('\n'));
});

test('development mode reports the same gaps as warnings', () => {
  const result = preflight({ NODE_ENV: 'development' });
  assert.equal(result.ok, true);
  assert.equal(result.isProd, false);
  assert.ok(result.warnings.some((warning) => warning.includes('NODE_ENV is not "production"')));
  assert.ok(result.warnings.some((warning) => warning.includes('DASHBOARD_SECRET')));
});
