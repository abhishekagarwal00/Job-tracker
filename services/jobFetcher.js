const Job = require('../models/Job');
const FetchRun = require('../models/FetchRun');
const { scoreJobAgainstResume } = require('./matcher');
const { embedText } = require('./embeddings');
const { getActiveResume } = require('./activeResume');
const { getActiveSources, runSource } = require('./jobSources');
const { classifyJob } = require('./classify');
const { classifyLevels, isSoftwareRelevant } = require('./experienceLevel');
const { loadConfig } = require('../config/env');
const { createLogger } = require('../utils/logger');

const log = createLogger('fetcher');
const BULK_BATCH = 500;

class FetchInProgressError extends Error {
  constructor() {
    super('A fetch is already running. Try again when it finishes.');
    this.status = 409;
    this.expose = true;
  }
}

// In-process lock: cron and the manual button can't overlap and double-process.
let running = false;
const isFetchRunning = () => running;

const jobText = (j) => `${j.title} ${j.description} ${(j.tags || []).join(' ')}`;

function matchesKeywords(job, keywords) {
  if (!keywords.length) return true;
  const haystack = `${job.title} ${job.tags.join(' ')}`.toLowerCase();
  return keywords.some((kw) => haystack.includes(kw));
}

/**
 * India entry-level focus: also keep software roles whose title/description
 * carry an explicit fresher / intern / trainee / junior / associate signal,
 * even when the title doesn't contain one of the JOB_KEYWORDS (e.g.
 * "Graduate Engineer Trainee"). Non-software roles are still dropped.
 */
function isEntryLevelTarget(job) {
  return isSoftwareRelevant(job) && classifyLevels(job).levels.length > 0;
}

function runStatus(results) {
  const okCount = results.filter((r) => r.ok).length;
  if (okCount === results.length) return 'success';
  return okCount === 0 ? 'failed' : 'partial';
}

/**
 * Fetches from all sources (each isolated: one failing source never blocks
 * the others), filters by configured keywords, upserts into MongoDB deduped
 * by sourceId, and scores each job against the active resume.
 *
 * Idempotent: running twice with the same data inserts nothing new. Tracking
 * fields (status/notes/dates) are only ever written on first insert.
 *
 * @param {object} [opts]
 * @param {'cron'|'manual'|'cli'} [opts.trigger]
 * @param {object[]} [opts.sources]  override source list (tests)
 * @param {object}   [opts.http]     override HTTP client (tests)
 * @param {string[]} [opts.keywords] override keyword filter (tests)
 * @param {number}   [opts.timeout]  per-source timeout ms
 */
async function fetchAndStoreJobs({ trigger = 'manual', sources, http, keywords, timeout, retries, retryDelayMs, entryFocus } = {}) {
  if (running) throw new FetchInProgressError();
  running = true;

  const { config } = loadConfig();
  const kw = keywords ?? config.keywords;
  const activeSources = sources ?? getActiveSources(config);
  const focus = entryFocus ?? config.indiaEntryFocus;
  const run = await FetchRun.create({ trigger, startedAt: new Date() }).catch((err) => {
    running = false;
    throw err;
  });

  try {
    const results = await Promise.all(
      activeSources.map((s) => runSource(s, { http, timeout: timeout ?? config.sourceTimeoutMs, retries, retryDelayMs }))
    );
    results.forEach((r) => {
      if (r.ok) log.info(`${r.source}: ${r.fetched} postings in ${r.durationMs}ms`);
      else log.warn(`${r.source} failed: ${r.error}`);
    });

    // De-duplicate within the batch (a feed can repeat an entry) then filter.
    const byId = new Map();
    results.flatMap((r) => r.jobs).forEach((j) => byId.set(j.sourceId, j));
    const allJobs = [...byId.values()];
    const filtered = allJobs.filter((j) => matchesKeywords(j, kw) || (focus && isEntryLevelTarget(j)));

    const resume = await getActiveResume();
    const resumeText = resume?.rawText || '';
    const resumeEmbedding = resume?.embedding || [];

    // One query for which jobs already have a cached embedding.
    const existing = await Job.find({ sourceId: { $in: filtered.map((j) => j.sourceId) } })
      .select('sourceId +embedding')
      .lean();
    const existingMap = new Map(existing.map((e) => [e.sourceId, e]));

    const ops = [];
    for (const job of filtered) {
      const prev = existingMap.get(job.sourceId);
      const hasCached = prev?.embedding?.length > 0;
      // Embed once per job, on first sight — reused on every future rescore.
      const embedding = hasCached ? prev.embedding : await embedText(jobText(job));

      const { score, matchedKeywords, method } = scoreJobAgainstResume({
        resumeText,
        resumeEmbedding,
        jobText: jobText(job),
        jobEmbedding: embedding,
      });

      // Location/experience classification is derived from the feed text only and
      // never touches tracking fields (status, notes, appliedAt, followUpAt).
      const $set = {
        matchScore: score, matchedKeywords, matchMethod: method, tags: job.tags,
        jobTypes: job.jobTypes || [], location: job.location, remote: job.remote,
        ...classifyJob(job),
      };
      if (job.description) $set.description = job.description;
      if (!hasCached && embedding.length) $set.embedding = embedding;

      ops.push({
        updateOne: {
          filter: { sourceId: job.sourceId },
          update: {
            $set,
            // Tracking fields and identity are written only when the job is first seen.
            $setOnInsert: {
              source: job.source,
              title: job.title,
              company: job.company,
              url: job.url,
              postedAt: job.postedAt,
              status: 'saved',
              notes: '',
              appliedAt: null,
              followUpAt: null,
            },
          },
          upsert: true,
        },
      });
    }

    let inserted = 0;
    let updated = 0;
    for (let i = 0; i < ops.length; i += BULK_BATCH) {
      try {
        const res = await Job.bulkWrite(ops.slice(i, i + BULK_BATCH), { ordered: false });
        inserted += res.upsertedCount;
        updated += res.matchedCount;
      } catch (err) {
        // A concurrent writer (e.g. a second server instance) can win an insert race;
        // the unique index rejects the duplicate. Keep the partial result and carry on.
        const dupOnly = err.writeErrors?.length && err.writeErrors.every((e) => e.code === 11000);
        if (!dupOnly) throw err;
        inserted += err.result?.upsertedCount ?? 0;
        updated += err.result?.matchedCount ?? 0;
        log.warn(`ignored ${err.writeErrors.length} duplicate-key races`);
      }
    }

    const summary = {
      status: runStatus(results),
      fetched: allJobs.length,
      keptAfterFilter: filtered.length,
      inserted,
      updated,
      sources: results.map(({ jobs: _jobs, ...rest }) => rest),
    };
    await FetchRun.findByIdAndUpdate(run._id, {
      ...summary,
      finishedAt: new Date(),
      error: summary.status === 'failed' ? 'All job sources failed' : null,
    });
    log.info(`run ${summary.status}: fetched=${summary.fetched} kept=${summary.keptAfterFilter} inserted=${inserted} updated=${updated}`);
    return { runId: String(run._id), ...summary };
  } catch (err) {
    await FetchRun.findByIdAndUpdate(run._id, { status: 'failed', finishedAt: new Date(), error: String(err.message).slice(0, 300) }).catch(() => {});
    throw err;
  } finally {
    running = false;
  }
}

/**
 * Re-scores every stored job against the current resume — call after resume
 * activation. Job embeddings are already cached on each document, so this is
 * pure vector math (no model inference), even for a large job history.
 */
async function rescoreAllJobs() {
  const resume = await getActiveResume();
  const resumeText = resume?.rawText || '';
  const resumeEmbedding = resume?.embedding || [];

  let updated = 0;
  let ops = [];
  const flush = async () => {
    if (!ops.length) return;
    await Job.bulkWrite(ops, { ordered: false });
    updated += ops.length;
    ops = [];
  };

  const cursor = Job.find({}).select('title description tags +embedding').lean().cursor();
  for await (const job of cursor) {
    const { score, matchedKeywords, method } = scoreJobAgainstResume({
      resumeText,
      resumeEmbedding,
      jobText: jobText(job),
      jobEmbedding: job.embedding || [],
    });
    ops.push({ updateOne: { filter: { _id: job._id }, update: { $set: { matchScore: score, matchedKeywords, matchMethod: method } } } });
    if (ops.length >= BULK_BATCH) await flush();
  }
  await flush();
  return { updated };
}

/** Marks runs left in 'running' by a crashed process as failed (call once at startup). */
async function markStaleRuns() {
  const res = await FetchRun.updateMany(
    { status: 'running' },
    { status: 'failed', finishedAt: new Date(), error: 'Interrupted (server restarted during run)' }
  );
  return res.modifiedCount;
}

module.exports = { fetchAndStoreJobs, rescoreAllJobs, markStaleRuns, isFetchRunning, FetchInProgressError };
