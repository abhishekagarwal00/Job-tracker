const express = require('express');
const router = express.Router();

const FetchRun = require('../models/FetchRun');
const { SOURCES, describeSources } = require('../services/jobSources');
const { isFetchRunning } = require('../services/jobFetcher');
const { isDbReady } = require('../config/db');
const requireDb = require('../middleware/requireDb');
const { asyncHandler } = require('../middleware/errorHandler');
const { parseNumberParam } = require('../utils/validate');
const { loadConfig } = require('../config/env');

// GET /api/health — liveness + DB state. Always answers (used by uptime checks / Docker healthcheck).
router.get('/health', (req, res) => {
  const db = isDbReady();
  res.status(db ? 200 : 503).json({ ok: db, db: db ? 'connected' : 'disconnected', uptimeSec: Math.round(process.uptime()) });
});

// GET /api/config — non-secret settings the dashboard needs (never includes API keys)
router.get('/config', (req, res) => {
  const { config } = loadConfig();
  res.json({
    defaultLocationFilter: config.defaultLocationFilter,
    indiaEntryFocus: config.indiaEntryFocus,
    adzunaEnabled: config.adzuna.enabled,
  });
});

/** Derives per-source health from recent runs: latest result and last success. Pure, exported for tests. */
function summarizeSources(runs, sources = SOURCES) {
  return sources.map((s) => {
    let last = null;
    let lastSuccess = null;
    for (const run of runs) {
      // runs are newest-first
      const r = run.sources?.find((x) => x.source === s.name);
      if (!r) continue;
      if (!last) last = { at: run.startedAt, ok: r.ok, error: r.error, fetched: r.fetched, durationMs: r.durationMs };
      if (r.ok && !lastSuccess) lastSuccess = run.startedAt;
      if (last && lastSuccess) break;
    }
    return {
      name: s.name,
      label: s.label,
      enabled: true,
      state: !last ? 'unknown' : last.ok ? 'ok' : 'error',
      lastAttemptAt: last?.at || null,
      lastSuccessAt: lastSuccess,
      lastError: last && !last.ok ? last.error : null,
      lastFetched: last?.fetched ?? null,
      lastDurationMs: last?.durationMs ?? null,
    };
  });
}

// GET /api/sources — job-source status, last successful fetch, whether a run is in progress
router.get(
  '/sources',
  requireDb,
  asyncHandler(async (req, res) => {
    const runs = await FetchRun.find({ status: { $ne: 'running' } }).sort({ startedAt: -1 }).limit(30).lean();
    const lastSuccess = runs.find((r) => r.status === 'success' || r.status === 'partial');
    res.json({
      running: isFetchRunning(),
      schedule: loadConfig().config.fetchCron,
      lastSuccessfulFetchAt: lastSuccess?.finishedAt || null,
      sources: summarizeSources(runs, SOURCES).map((s) => {
        const d = describeSources(loadConfig().config).find((x) => x.name === s.name);
        return d && !d.enabled ? { ...s, enabled: false, state: 'disabled', lastError: null, disabledReason: d.disabledReason } : s;
      }),
    });
  })
);

// GET /api/fetch-runs?limit=20 — execution log of cron + manual runs
router.get(
  '/fetch-runs',
  requireDb,
  asyncHandler(async (req, res) => {
    const limit = parseNumberParam(req.query.limit, 'limit', { min: 1, max: 100, integer: true }) ?? 20;
    res.json(await FetchRun.find().sort({ startedAt: -1 }).limit(limit).lean());
  })
);

module.exports = router;
module.exports.summarizeSources = summarizeSources;
