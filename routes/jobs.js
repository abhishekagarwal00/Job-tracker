const express = require('express');
const router = express.Router();

const Job = require('../models/Job');
const { fetchAndStoreJobs } = require('../services/jobFetcher');
const { getActiveResume } = require('../services/activeResume');
const { explainMatch } = require('../services/matcher');
const { HttpError, asyncHandler } = require('../middleware/errorHandler');
const { validateObjectIdParam, parseNumberParam, requireString } = require('../utils/validate');
const { escapeRegex } = require('../utils/text');
const { LEVEL_KEYS } = require('../services/experienceLevel');

router.param('id', validateObjectIdParam);

const SORTS = {
  score: { matchScore: -1, _id: 1 },
  posted: { postedAt: -1, _id: 1 },
  created: { createdAt: -1, _id: 1 },
  company: { company: 1, _id: 1 },
};
const MAX_LIMIT = 500;
const CLOSED_FROM_SAVED = ['applied', 'interview', 'offer'];

const LOCATION_SCOPES = {
  india: { inIndia: true }, // located in India (incl. "Remote - India")
  'remote-india': { indiaRemoteEligible: true }, // remote AND India explicitly named
  worldwide: null, // no location restriction
};
const LOCATION_SCOPE_KEYS = Object.keys(LOCATION_SCOPES);

/**
 * Builds the Mongo filter from query params. Throws HttpError(400) on bad input.
 *
 * locationScope / level narrow DISCOVERY. With includeTracked=1 (the board) any
 * job you've acted on (status other than "saved") is always kept, so a location
 * or experience filter can never hide a job you are tracking.
 */
function buildFilter(query) {
  const { status, q, company, location, source, followUp, locationScope, level } = query;
  const filter = {};
  const and = [];
  const includeTracked = query.includeTracked === '1' || query.includeTracked === 'true';
  const discovery = (clause) => and.push(includeTracked ? { $or: [clause, { status: { $ne: 'saved' } }] } : clause);

  if (status) {
    if (!Job.STATUSES.includes(status)) throw new HttpError(400, `status must be one of: ${Job.STATUSES.join(', ')}`);
    filter.status = status;
  }
  if (source) filter.source = String(source);
  if (company) filter.company = new RegExp(escapeRegex(String(company).slice(0, 100)), 'i');
  if (location) filter.location = new RegExp(escapeRegex(String(location).slice(0, 100)), 'i');
  if (q) {
    const rx = new RegExp(escapeRegex(String(q).slice(0, 100)), 'i');
    and.push({ $or: [{ title: rx }, { tags: rx }] });
  }

  if (locationScope) {
    if (!LOCATION_SCOPE_KEYS.includes(locationScope)) throw new HttpError(400, `locationScope must be one of: ${LOCATION_SCOPE_KEYS.join(', ')}`);
    if (LOCATION_SCOPES[locationScope]) discovery(LOCATION_SCOPES[locationScope]);
  }
  if (level) {
    if (level !== 'any' && !LEVEL_KEYS.includes(level)) throw new HttpError(400, `level must be "any" or one of: ${LEVEL_KEYS.join(', ')}`);
    discovery(level === 'any' ? { 'levels.0': { $exists: true } } : { levels: level });
  }

  const minScore = parseNumberParam(query.minScore, 'minScore', { min: 0, max: 100 });
  const maxScore = parseNumberParam(query.maxScore, 'maxScore', { min: 0, max: 100 });
  if (minScore !== undefined || maxScore !== undefined) {
    filter.matchScore = {};
    if (minScore !== undefined) filter.matchScore.$gte = minScore;
    if (maxScore !== undefined) filter.matchScore.$lte = maxScore;
  }
  if (followUp === 'due') {
    filter.followUpAt = { $lte: new Date() };
    filter.status = { $in: ['applied', 'interview'] };
  }
  if (and.length) filter.$and = and;
  return filter;
}

// GET /api/jobs?locationScope=india|remote-india|worldwide&level=any|fresher|entry-level|...&includeTracked=1&status=&q=&company=&location=&source=&minScore=&maxScore=&followUp=due&sort=score|posted|created|company&limit=
// Returns an array (unchanged shape); total matches are in the X-Total-Count header.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const filter = buildFilter(req.query);
    const sort = SORTS[req.query.sort] || SORTS.created;
    const limit = parseNumberParam(req.query.limit, 'limit', { min: 1, max: MAX_LIMIT, integer: true }) ?? MAX_LIMIT;

    const [jobs, total] = await Promise.all([
      Job.find(filter).sort(sort).limit(limit).lean(), // embedding is select:false, so never sent
      Job.countDocuments(filter),
    ]);
    res.set('X-Total-Count', String(total));
    res.json(jobs);
  })
);

// GET /api/jobs/stats — counts per status (kept for backward compatibility; see /api/analytics for more)
router.get(
  '/stats',
  asyncHandler(async (req, res) => {
    const counts = await Job.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]);
    const stats = Object.fromEntries(Job.STATUSES.map((s) => [s, 0]));
    counts.forEach((c) => {
      if (c._id in stats) stats[c._id] = c.count;
    });
    stats.total = Object.values(stats).reduce((a, b) => a + b, 0);
    res.json(stats);
  })
);

// GET /api/jobs/location-summary — how many jobs fall in each location class (powers the "hidden by filter" hint)
router.get(
  '/location-summary',
  asyncHandler(async (req, res) => {
    const grouped = await Job.aggregate([{ $group: { _id: '$locationScope', count: { $sum: 1 } } }]);
    const byScope = {};
    grouped.forEach((g) => { byScope[g._id || 'unknown'] = g.count; });
    const total = Object.values(byScope).reduce((a, b) => a + b, 0);
    const [india, remoteIndia, withLevel] = await Promise.all([
      Job.countDocuments({ inIndia: true }),
      Job.countDocuments({ indiaRemoteEligible: true }),
      Job.countDocuments({ 'levels.0': { $exists: true } }),
    ]);
    res.json({ total, byScope, india, remoteIndia, worldwide: total, withExperienceLabel: withLevel });
  })
);

// GET /api/jobs/facets — distinct companies/locations/sources to populate filter dropdowns
router.get(
  '/facets',
  asyncHandler(async (req, res) => {
    const [sources, companies, locations] = await Promise.all([
      Job.distinct('source'),
      Job.distinct('company'),
      Job.distinct('location'),
    ]);
    const clean = (a) => a.filter(Boolean).sort((x, y) => x.localeCompare(y));
    res.json({ sources: clean(sources), companies: clean(companies).slice(0, 500), locations: clean(locations).slice(0, 500) });
  })
);

// POST /api/jobs/fetch — manually trigger an ingestion run (also runs on a schedule)
router.post(
  '/fetch',
  asyncHandler(async (req, res) => {
    const summary = await fetchAndStoreJobs({ trigger: 'manual' });
    if (summary.status === 'failed') {
      return res.status(502).json({ error: 'All job sources failed', ...summary });
    }
    res.json({ message: summary.status === 'partial' ? 'Fetch completed with source errors' : 'Fetch complete', ...summary });
  })
);

// GET /api/jobs/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const job = await Job.findById(req.params.id).lean();
    if (!job) throw new HttpError(404, 'Job not found');
    res.json(job);
  })
);

// GET /api/jobs/:id/match — explainable breakdown of this job's score against the ACTIVE resume
router.get(
  '/:id/match',
  asyncHandler(async (req, res) => {
    const job = await Job.findById(req.params.id).select('+embedding').lean();
    if (!job) throw new HttpError(404, 'Job not found');

    const resume = await getActiveResume();
    const result = explainMatch({
      resumeText: resume?.rawText || '',
      resumeEmbedding: resume?.embedding || [],
      jobText: `${job.title} ${job.description} ${(job.tags || []).join(' ')}`,
      jobEmbedding: job.embedding || [],
    });
    res.json({ ...result, resumeName: resume?.name || null });
  })
);

// PATCH /api/jobs/:id — update tracking fields (status, notes, follow-up date)
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const updates = {};

    if ('status' in body) {
      if (!Job.STATUSES.includes(body.status)) throw new HttpError(400, `status must be one of: ${Job.STATUSES.join(', ')}`);
      updates.status = body.status;
    }
    if ('notes' in body) updates.notes = requireString(body.notes, 'notes', { max: 5000, allowEmpty: true });
    if ('followUpAt' in body) {
      if (body.followUpAt === null || body.followUpAt === '') {
        updates.followUpAt = null;
      } else {
        const d = new Date(body.followUpAt);
        if (Number.isNaN(d.getTime())) throw new HttpError(400, 'followUpAt must be a valid date or null');
        updates.followUpAt = d;
      }
    }
    if (Object.keys(updates).length === 0) throw new HttpError(400, 'Provide at least one of: status, notes, followUpAt');

    const job = await Job.findById(req.params.id);
    if (!job) throw new HttpError(404, 'Job not found');

    // appliedAt is set the first time a job moves past "saved" and cleared if it goes back.
    if (updates.status && updates.status !== job.status) {
      if (CLOSED_FROM_SAVED.includes(updates.status) && !job.appliedAt) updates.appliedAt = new Date();
      if (updates.status === 'saved') updates.appliedAt = null;
    }

    job.set(updates);
    await job.save();
    res.json(job.toObject());
  })
);

// DELETE /api/jobs/:id
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const job = await Job.findByIdAndDelete(req.params.id);
    if (!job) throw new HttpError(404, 'Job not found');
    res.json({ message: 'Deleted' });
  })
);

module.exports = router;
module.exports.buildFilter = buildFilter;
