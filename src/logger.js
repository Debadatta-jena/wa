// Minimal structured logger. JSON lines: friendly for Docker, systemd, Loki, CloudWatch.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };
const threshold = LEVELS[String(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;
const service = process.env.SERVICE_NAME || 'wa-bot';

function emit(level, msg, fields = {}) {
  if (LEVELS[level] < threshold) return;
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, service, ...fields });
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
