const Job = require('../models/Job');

const WEEKS = 8;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Start (UTC midnight Monday) of the week containing `date`. */
function weekStart(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0 ... Sun=6
  return new Date(d.getTime() - dow * DAY_MS);
}

/** Buckets application dates into the last `weeks` weeks (oldest first), zero-filled. Pure, for unit tests. */
function bucketWeekly(dates, now = new Date(), weeks = WEEKS) {
  const thisWeek = weekStart(now).getTime();
  const buckets = Array.from({ length: weeks }, (_, i) => ({
    weekStart: new Date(thisWeek - (weeks - 1 - i) * 7 * DAY_MS).toISOString().slice(0, 10),
    count: 0,
  }));
  const index = new Map(buckets.map((b, i) => [b.weekStart, i]));
  for (const d of dates) {
    if (!d) continue;
    const key = weekStart(new Date(d)).toISOString().slice(0, 10);
    if (index.has(key)) buckets[index.get(key)].count += 1;
  }
  return buckets;
}

/**
 * Definitions (also documented in the README):
 *  - totalJobs:    every job collected
 *  - saved:        jobs still in the "saved" column
 *  - applications: jobs moved past "saved" (applied + interview + offer + rejected)
 *  - weekly:       applications by the week they were first marked applied (appliedAt)
 */
async function getAnalytics(now = new Date()) {
  const since = new Date(weekStart(now).getTime() - (WEEKS - 1) * 7 * DAY_MS);
  const [grouped, appliedDates, followUpsDue] = await Promise.all([
    Job.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Job.find({ appliedAt: { $gte: since } }).select('appliedAt').lean(),
    Job.countDocuments({ followUpAt: { $lte: now }, status: { $in: ['applied', 'interview'] } }),
  ]);

  const byStatus = Object.fromEntries(Job.STATUSES.map((s) => [s, 0]));
  grouped.forEach((g) => {
    if (g._id in byStatus) byStatus[g._id] = g.count;
  });
  const totalJobs = Object.values(byStatus).reduce((a, b) => a + b, 0);
  const applications = totalJobs - byStatus.saved;

  return {
    totalJobs,
    saved: byStatus.saved,
    applications,
    interviews: byStatus.interview,
    offers: byStatus.offer,
    rejected: byStatus.rejected,
    byStatus,
    followUpsDue,
    weekly: bucketWeekly(appliedDates.map((j) => j.appliedAt), now),
  };
}

module.exports = { getAnalytics, bucketWeekly, weekStart };
