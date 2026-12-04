require('dotenv').config();
const mongoose = require('mongoose');

const { loadConfig, redactMongoUri } = require('./config/env');
const { connectDB } = require('./config/db');
const { createApp } = require('./app');
const { startScheduler } = require('./services/scheduler');
const { markStaleRuns } = require('./services/jobFetcher');
const { backfillClassification } = require('./services/backfill');
const { createLogger } = require('./utils/logger');

const log = createLogger('server');

const { config, errors, warnings } = loadConfig();
warnings.forEach((w) => log.warn(w));
if (errors.length) {
  errors.forEach((e) => log.error(`invalid configuration: ${e}`));
  process.exit(1);
}

const app = createApp({ corsOrigins: config.corsOrigins });
const server = app.listen(config.port, () => {
  log.info(`listening on http://localhost:${config.port} (db: ${redactMongoUri(config.mongoUri)})`);
});

// Bring the API up immediately; keep retrying Mongo in the background. Data
// routes answer 503 until it connects, so a DB outage never crashes the process.
connectDB(config.mongoUri, { maxAttempts: Infinity }).then(async (connected) => {
  if (!connected) return;
  try {
    const stale = await markStaleRuns();
    if (stale) log.warn(`marked ${stale} interrupted fetch run(s) as failed`);
  } catch (err) {
    log.warn(`could not clean up stale runs: ${err.message}`);
  }
  try {
    const { updated } = await backfillClassification();
    if (updated) log.info(`classified location/experience level for ${updated} existing job(s)`);
  } catch (err) {
    log.warn(`classification backfill failed (will retry next start): ${err.message}`);
  }
  startScheduler(config.fetchCron);
});

async function shutdown(signal) {
  log.info(`${signal} received, shutting down...`);
  server.close(async () => {
    await mongoose.disconnect().catch(() => {});
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref(); // hard stop if connections linger
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (reason) => log.error(`unhandled rejection: ${reason?.stack || reason}`));
