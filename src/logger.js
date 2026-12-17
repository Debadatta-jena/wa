// Minimal structured logger. JSON lines: friendly for Docker, systemd, Loki, CloudWatch.
// Secrets and bearer-style query parameters are redacted before a line is written.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const threshold = LEVELS[String(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;
const service = process.env.SERVICE_NAME || 'wa-bot';

const SENSITIVE_KEY = /token|secret|password|authorization|cookie|api[-_]?key|credential/i;
const QUERY_SECRET = /([?&](?:token|verify_token|access_token|hub\.verify_token|api_key)=)[^&\s]+/gi;

export function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return value.replace(QUERY_SECRET, '$1[redacted]');
  if (typeof value !== 'object') return value;
  if (depth > 4) return '[truncated]';
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? '[redacted]' : redact(val, depth + 1);
  }
  return out;
}

function emit(level, msg, fields = {}) {
  if (LEVELS[level] < threshold) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, service, ...redact(fields) });
  (level === 'error' || level === 'warn' ? process.stderr : process.stdout).write(line + '\n');
}

const serializeError = (err) =>
  err instanceof Error ? { error: err.message, stack: err.stack } : err ? { error: String(err) } : {};

export const logger = {
  debug: (msg, fields) => emit('debug', msg, fields),
  info: (msg, fields) => emit('info', msg, fields),
  warn: (msg, fields) => emit('warn', msg, fields),
  error: (msg, err, fields) => emit('error', msg, { ...serializeError(err), ...fields }),
};
