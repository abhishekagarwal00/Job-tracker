const Job = require('../models/Job');
const { classifyJob, CLASSIFIER_VERSION } = require('./classify');

const BATCH = 500;

/**
 * Classifies jobs stored before the India-first upgrade (or by an older
 * classifier version) from their *stored* location/title/description.
 * Writes ONLY the derived classification fields: it never changes status,
 * notes, dates, scores or embeddings, and never deletes anything. Idempotent.
 */
async function backfillClassification() {
  const cursor = Job.find({ $or: [{ classifierVersion: { $exists: false } }, { classifierVersion: { $lt: CLASSIFIER_VERSION } }] })
    .select('title location remote description tags jobTypes')
    .lean()
    .cursor();

  let updated = 0;
  let ops = [];
  const flush = async () => {
    if (!ops.length) return;
    await Job.bulkWrite(ops, { ordered: false });
    updated += ops.length;
    ops = [];
  };
  for await (const job of cursor) {
    ops.push({ updateOne: { filter: { _id: job._id }, update: { $set: classifyJob(job) } } });
    if (ops.length >= BATCH) await flush();
  }
  await flush();
  return { updated };
}

module.exports = { backfillClassification };
