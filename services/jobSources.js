// External job-board adapters. Each adapter returns normalized job objects
// and throws on failure — the fetcher isolates failures per source so one
// unavailable API never blocks the others.
const axios = require('axios');
const { stripHtml, safeHttpUrl } = require('../utils/text');

const MAX_DESCRIPTION_CHARS = 20000;

function normalize(job) {
  const url = safeHttpUrl(job.url);
  const title = String(job.title || '').trim();
  if (!url || !title || !job.sourceId) return null; // drop unusable/unsafe records
  return {
    ...job,
    title: title.slice(0, 300),
    url,
    company: String(job.company || 'Unknown').trim().slice(0, 200) || 'Unknown',
    location: String(job.location || 'Not specified').trim().slice(0, 200),
    description: stripHtml(job.description).slice(0, MAX_DESCRIPTION_CHARS),
    tags: (Array.isArray(job.tags) ? job.tags : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 30),
    postedAt: job.postedAt && !Number.isNaN(job.postedAt.getTime()) ? job.postedAt : null,
    jobTypes: (Array.isArray(job.jobTypes) ? job.jobTypes : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 10),
    areaHint: (Array.isArray(job.areaHint) ? job.areaHint : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 8),
    countryHint: job.countryHint || null,
  };
}

/** Arbeitnow — free, no API key. */
async function fetchFromArbeitnow({ http = axios, timeout }) {
  const res = await http.get('https://www.arbeitnow.com/api/job-board-api', { timeout });
  if (!Array.isArray(res.data?.data)) throw new Error('Unexpected response shape from Arbeitnow');

  return res.data.data
    .map((j) =>
      normalize({
        sourceId: `arbeitnow-${j.slug}`,
        source: 'arbeitnow',
        title: j.title,
        company: j.company_name,
        location: j.location || (j.remote ? 'Remote' : 'Not specified'),
        remote: !!j.remote,
        url: j.url,
        description: j.description,
        tags: j.tags,
        jobTypes: j.job_types,
        postedAt: j.created_at ? new Date(j.created_at * 1000) : null,
      })
    )
    .filter(Boolean);
}

/** RemoteOK — free, no API key. First array element is a metadata/legal notice, skip it. */
async function fetchFromRemoteOK({ http = axios, timeout }) {
  const res = await http.get('https://remoteok.com/api', {
    timeout,
    headers: { 'User-Agent': 'job-tracker-app (personal project)' },
  });
  if (!Array.isArray(res.data)) throw new Error('Unexpected response shape from RemoteOK');

  return res.data
    .slice(1)
    .filter((j) => j && j.id && j.position)
    .map((j) =>
      normalize({
        sourceId: `remoteok-${j.id}`,
        source: 'remoteok',
        title: j.position,
        company: j.company,
        location: j.location || 'Remote',
        remote: true,
        url: j.url || `https://remoteok.com/remote-jobs/${j.id}`,
        description: j.description,
        tags: j.tags,
        postedAt: j.date ? new Date(j.date) : null,
      })
    )
    .filter(Boolean);
}

// Entry-level search phrases sent to Adzuna when INDIA_ENTRY_FOCUS is on.
const ADZUNA_ENTRY_QUERIES = [
  'fresher software developer',
  'graduate engineer trainee',
  'software developer intern',
  'junior software developer',
  'associate software engineer',
  'entry level software engineer',
];
const ADZUNA_MAX_QUERIES = 10;
const ADZUNA_PAGE_SIZE = 50;

/**
 * Adzuna India (official API, free key from developer.adzuna.com).
 * One request per search phrase against the India market ("in"). Per-phrase
 * failures are tolerated; the source only fails if EVERY phrase fails.
 * The API key is sent as a query parameter and is never logged or returned in errors.
 */
async function fetchFromAdzuna({ http = axios, timeout, appId, appKey, queries = [], maxDaysOld = 30 }) {
  if (!appId || !appKey) throw new Error('Adzuna is not configured (ADZUNA_APP_ID / ADZUNA_APP_KEY)');
  const phrases = [...new Set(queries.map((q) => String(q).trim()).filter(Boolean))].slice(0, ADZUNA_MAX_QUERIES);
  if (!phrases.length) return [];

  const byId = new Map();
  let firstError = null;
  let succeeded = 0;
  for (const what of phrases) {
    try {
      const res = await http.get('https://api.adzuna.com/v1/api/jobs/in/search/1', {
        timeout,
        params: { app_id: appId, app_key: appKey, what, results_per_page: ADZUNA_PAGE_SIZE, max_days_old: maxDaysOld, sort_by: 'date', 'content-type': 'application/json' },
      });
      if (!Array.isArray(res.data?.results)) throw new Error('Unexpected response shape from Adzuna');
      succeeded += 1;
      for (const j of res.data.results) {
        if (!j?.id) continue;
        const job = normalize({
          sourceId: `adzuna-${j.id}`,
          source: 'adzuna',
          title: j.title,
          company: j.company?.display_name,
          location: j.location?.display_name,
          areaHint: j.location?.area,
          countryHint: 'IN', // the query itself is India-scoped
          remote: false, // Adzuna has no remote flag; remote wording in the location text is still detected
          url: j.redirect_url,
          description: j.description,
          tags: j.category?.label ? [j.category.label] : [],
          jobTypes: [j.contract_time, j.contract_type].filter(Boolean),
          postedAt: j.created ? new Date(j.created) : null,
        });
        if (job) byId.set(job.sourceId, job);
      }
    } catch (err) {
      firstError = firstError || err;
    }
  }
  if (succeeded === 0 && firstError) throw firstError;
  return [...byId.values()];
}

const SOURCES = [
  { name: 'arbeitnow', label: 'Arbeitnow', fetch: fetchFromArbeitnow },
  { name: 'remoteok', label: 'RemoteOK', fetch: fetchFromRemoteOK },
  {
    name: 'adzuna',
    label: 'Adzuna India',
    fetch: fetchFromAdzuna,
    // Optional: needs a free API key. Returns the extra options passed to fetch().
    configure: (config) => ({
      enabled: config.adzuna.enabled,
      disabledReason: 'Set ADZUNA_APP_ID and ADZUNA_APP_KEY (free key from developer.adzuna.com) to add Indian job postings.',
      options: {
        appId: config.adzuna.appId,
        appKey: config.adzuna.appKey,
        maxDaysOld: config.adzuna.maxDaysOld,
        queries: [...config.keywords, ...(config.indiaEntryFocus ? ADZUNA_ENTRY_QUERIES : [])],
      },
    }),
  },
];

/** Sources that are enabled for this config, each with its extra fetch options bound. */
function getActiveSources(config, all = SOURCES) {
  return all
    .map((s) => {
      const c = s.configure ? s.configure(config) : { enabled: true, options: {} };
      return c.enabled ? { ...s, fetch: (args) => s.fetch({ ...args, ...c.options }) } : null;
    })
    .filter(Boolean);
}

/** Per-source enabled flag + reason, for the status API. */
function describeSources(config, all = SOURCES) {
  return all.map((s) => {
    const c = s.configure ? s.configure(config) : { enabled: true };
    return { name: s.name, label: s.label, enabled: c.enabled, disabledReason: c.enabled ? null : c.disabledReason };
  });
}

/** Removes credentials from an error message before it is stored or shown (API keys can appear in request URLs). */
function redactSecrets(message) {
  return String(message).replace(/([?&;\s](?:app_key|app_id|api_key|apikey|key|token|secret)=)[^&\s"']+/gi, '$1***');
}

/** Runs one source with a retry on transient failure (timeouts, 5xx, network). Reports timing. */
async function runSource(source, { http, timeout, retries = 1, retryDelayMs = 750 }) {
  const started = Date.now();
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const jobs = await source.fetch({ http, timeout });
      return { source: source.name, ok: true, jobs, fetched: jobs.length, error: null, durationMs: Date.now() - started };
    } catch (err) {
      lastErr = err;
      const status = err.response?.status;
      const transient = !status || status >= 500 || status === 429;
      if (!transient || attempt === retries) break;
      await new Promise((r) => setTimeout(r, retryDelayMs));
    }
  }
  const status = lastErr?.response?.status;
  const message = status ? `HTTP ${status}: ${lastErr.message}` : lastErr?.message || 'Unknown error';
  return { source: source.name, ok: false, jobs: [], fetched: 0, error: redactSecrets(message).slice(0, 300), durationMs: Date.now() - started };
}

module.exports = { redactSecrets, SOURCES, getActiveSources, describeSources, runSource, fetchFromArbeitnow, fetchFromRemoteOK, fetchFromAdzuna, normalize, ADZUNA_ENTRY_QUERIES };
