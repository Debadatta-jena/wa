// Standalone worker entrypoint: ROLE=api on the web instance, this process drains
// the same database. Default single-VPS deployment does not need it (ROLE=all).
import { assertConfig } from './config.js';
import db from './db-async.js';
import { normalizeLegacyData } from './legacy-migrations.js';
import { startWorker } from './worker.js';
import { logger } from './logger.js';

assertConfig();
if (process.env.DATABASE_URL) {
  await normalizeLegacyData(db.pool, { warn: (message) => logger.warn(message) });
}
const worker = startWorker();
logger.info('worker started');

const stop = (signal) => {
  logger.info('worker stopping', { signal });
  worker.stop();
  process.exit(0);
};

process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
process.on('unhandledRejection', (reason) => logger.error('unhandledRejection', reason));
process.on('uncaughtException', (err) => {
  logger.error('uncaughtException', err);
  process.exit(1);
});
