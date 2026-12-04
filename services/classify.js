const { classifyLocation } = require('./location');
const { classifyLevels } = require('./experienceLevel');

// Bump when the rules change; the startup backfill re-classifies stored jobs whose version is lower.
const CLASSIFIER_VERSION = 1;

/**
 * Derived, non-tracking fields for a job. Safe to $set on every fetch/backfill:
 * it never touches status, notes, dates or scores.
 */
function classifyJob(job) {
  const loc = classifyLocation({ location: job.location, areaHint: job.areaHint, remote: job.remote, countryHint: job.countryHint });
  const lvl = classifyLevels({ title: job.title, description: job.description, tags: job.tags, jobTypes: job.jobTypes });
  return {
    locationScope: loc.scope,
    inIndia: loc.inIndia,
    indiaRemoteEligible: loc.indiaRemoteEligible,
    locationCity: loc.city,
    locationRegion: loc.region,
    locationEvidence: loc.evidence,
    levels: lvl.levels,
    levelEvidence: lvl.evidence,
    experienceMinYears: lvl.minYears,
    classifierVersion: CLASSIFIER_VERSION,
  };
}

module.exports = { classifyJob, CLASSIFIER_VERSION };
