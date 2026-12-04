const cron = require('node-cron');
const { fetchAndStoreJobs, isFetchRunning } = require('./jobFetcher');
const { isDbReady } = require('../config/db');
const { createLogger } = require('../utils/logger');

const log = createLogger('cron');

/**
 * The body of one scheduled tick. Never throws (a cron callback that throws
 * can destabilise the process) and reports what happened, so it is directly testable.
 * @returns {Promise<{outcome: 'ran'|'skipped-db'|'skipped-running'|'error', summary?: object, error?: string}>}
 */
async function runScheduledFetch(fetchFn = fetchAndStoreJobs) {
  if (!isDbReady()) {
    log.warn('skipping scheduled fetch: database not connected');
    return { outcome: 'skipped-db' };
  }
  if (isFetchRunning()) {
    log.warn('skipping scheduled fetch: previous run still in progress');
    return { outcome: 'skipped-running' };
  }
  log.info('running scheduled job fetch...');
  try {
    const summary = await fetchFn({ trigger: 'cron' });
    log.info(`scheduled fetch ${summary.status}: ${summary.inserted} new, ${summary.updated} updated`);
    return { outcome: 'ran', summary };
  } catch (err) {
    log.error(`scheduled fetch failed: ${err.message}`);
    return { outcome: 'error', error: err.message };
  }
}

/** Registers the cron schedule. Returns the task, or null if the expression is invalid. */
function startScheduler(cronExpr, { cronLib = cron, tick = runScheduledFetch } = {}) {
  if (!cronLib.validate(cronExpr)) {
    log.warn(`invalid FETCH_CRON expression "${cronExpr}", auto-fetch disabled`);
    return null;
  }
  const task = cronLib.schedule(cronExpr, () => tick());
  log.info(`scheduled auto-fetch: "${cronExpr}"`);
  return task;
}

module.exports = { runScheduledFetch, startScheduler };
