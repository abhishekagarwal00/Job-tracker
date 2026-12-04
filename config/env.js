// Central, validated configuration. Secrets are never logged; use describe()
// for a safe-to-print summary.
const MIN_PORT = 1;
const MAX_PORT = 65535;

function parseList(value, fallback) {
  return String(value ?? fallback)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Redacts credentials from a Mongo URI so it can be logged. */
function redactMongoUri(uri) {
  return String(uri).replace(/\/\/([^:@/]+):([^@/]+)@/, '//$1:***@');
}

/**
 * Reads and validates process.env. Returns { config, errors, warnings }.
 * Pure function of the env object so it is trivial to unit test.
 */
function loadConfig(env = process.env) {
  const errors = [];
  const warnings = [];

  const mongoUri = env.MONGO_URI || 'mongodb://127.0.0.1:27017/job-tracker';
  if (!/^mongodb(\+srv)?:\/\//.test(mongoUri)) {
    errors.push('MONGO_URI must start with mongodb:// or mongodb+srv://');
  }
  if (!env.MONGO_URI) warnings.push('MONGO_URI not set; using local default mongodb://127.0.0.1:27017/job-tracker');

  const port = env.PORT === undefined || env.PORT === '' ? 4000 : Number(env.PORT);
  if (!Number.isInteger(port) || port < MIN_PORT || port > MAX_PORT) {
    errors.push(`PORT must be an integer between ${MIN_PORT} and ${MAX_PORT}`);
  }

  const fetchCron = env.FETCH_CRON || '0 */6 * * *';
  const sourceTimeoutMs = Number(env.SOURCE_TIMEOUT_MS || 10000);
  if (!Number.isFinite(sourceTimeoutMs) || sourceTimeoutMs < 1000) {
    errors.push('SOURCE_TIMEOUT_MS must be a number >= 1000');
  }
  const maxResumeMb = Number(env.MAX_RESUME_MB || 5);
  if (!Number.isFinite(maxResumeMb) || maxResumeMb <= 0 || maxResumeMb > 25) {
    errors.push('MAX_RESUME_MB must be a number between 0 and 25');
  }

  const defaultLocationFilter = (env.DEFAULT_LOCATION_FILTER || 'india').toLowerCase();
  if (!['india', 'remote-india', 'worldwide'].includes(defaultLocationFilter)) {
    errors.push('DEFAULT_LOCATION_FILTER must be one of: india, remote-india, worldwide');
  }
  const adzunaMaxDaysOld = Number(env.ADZUNA_MAX_DAYS_OLD || 30);
  if (!Number.isInteger(adzunaMaxDaysOld) || adzunaMaxDaysOld < 1 || adzunaMaxDaysOld > 90) {
    errors.push('ADZUNA_MAX_DAYS_OLD must be an integer between 1 and 90');
  }
  if (Boolean(env.ADZUNA_APP_ID) !== Boolean(env.ADZUNA_APP_KEY)) {
    warnings.push('Only one of ADZUNA_APP_ID / ADZUNA_APP_KEY is set; the Adzuna (India) source stays disabled until both are set.');
  }

  const config = {
    nodeEnv: env.NODE_ENV || 'development',
    port,
    mongoUri,
    keywords: parseList(env.JOB_KEYWORDS, 'software engineer').map((s) => s.toLowerCase()),
    locations: parseList(env.JOB_LOCATIONS, 'remote,india'),
    fetchCron,
    sourceTimeoutMs,
    maxResumeBytes: Math.floor(maxResumeMb * 1024 * 1024),
    // Comma-separated allowed origins. Empty = same-origin only (no CORS headers).
    corsOrigins: parseList(env.CORS_ORIGINS, ''),
    // India-first behaviour
    defaultLocationFilter,
    indiaEntryFocus: String(env.INDIA_ENTRY_FOCUS ?? 'true').toLowerCase() !== 'false',
    adzuna: {
      appId: env.ADZUNA_APP_ID || '',
      appKey: env.ADZUNA_APP_KEY || '',
      maxDaysOld: adzunaMaxDaysOld,
      enabled: Boolean(env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY),
    },
  };
  return { config, errors, warnings };
}

module.exports = { loadConfig, redactMongoUri };
