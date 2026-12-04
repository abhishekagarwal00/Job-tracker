require('dotenv').config();
const { loadConfig } = require('../config/env');
const { connectDB, disconnectDB } = require('../config/db');
const { fetchAndStoreJobs } = require('../services/jobFetcher');

(async () => {
  const { config, errors } = loadConfig();
  if (errors.length) {
    errors.forEach((e) => console.error(`invalid configuration: ${e}`));
    process.exit(1);
  }
  if (!(await connectDB(config.mongoUri, { maxAttempts: 3 }))) process.exit(1);

  console.log('Fetching jobs...');
  try {
    const summary = await fetchAndStoreJobs({ trigger: 'cli' });
    console.log('Done:', summary);
    await disconnectDB();
    process.exit(summary.status === 'failed' ? 1 : 0);
  } catch (err) {
    console.error('Fetch failed:', err.message);
    await disconnectDB();
    process.exit(1);
  }
})();
