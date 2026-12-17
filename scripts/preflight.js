// Production go-live check:  npm run preflight
// Exits non-zero when the environment cannot run in production.
import fs from 'node:fs';

import { preflight } from '../src/preflight.js';

// Load .env when present (Docker injects the variables directly).
if (fs.existsSync('.env') && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile('.env');
  } catch {
    // A malformed .env is reported by the checks below via missing variables.
  }
}

const result = preflight(process.env);
console.log(`preflight: ${result.isProd ? 'production' : 'development'} mode`);
for (const error of result.errors) console.log(`  ERROR   ${error}`);
for (const warning of result.warnings) console.log(`  warning ${warning}`);
for (const note of result.notes) console.log(`  note    ${note}`);

if (result.ok) {
  console.log(
    result.isProd
      ? 'preflight passed: this configuration can boot in production.'
      : 'preflight passed in development mode: no blocking errors, but do not deploy with this environment.',
  );
} else {
  console.log(`preflight failed: ${result.errors.length} error(s) to fix above.`);
  process.exit(1);
}
