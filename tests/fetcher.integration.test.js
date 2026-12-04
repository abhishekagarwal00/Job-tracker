const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const Job = require('../models/Job');
const FetchRun = require('../models/FetchRun');
const Resume = require('../models/Resume');
const emb = require('../services/embeddings');
const { fetchAndStoreJobs, rescoreAllJobs, markStaleRuns, FetchInProgressError } = require('../services/jobFetcher');
const { runScheduledFetch } = require('../services/scheduler');
const { setActiveResume } = require('../services/activeResume');

const arb = (slug, title = 'Node Developer', extra = {}) => ({
  slug, title, company_name: 'Acme', location: 'Remote', remote: true, url: `https://arbeitnow.com/jobs/${slug}`,
  description: '<p>Node.js, MongoDB and Docker</p>', tags: ['node'], created_at: 1700000000, ...extra,
});
const rok = (id) => ({ id, position: 'Backend Engineer', company: 'Co', url: `https://remoteok.com/${id}`, tags: ['backend'], description: 'Python and Django' });

function http(arbData, rokData) {
  return H.fakeHttp({
    [H.ARBEITNOW_URL]: arbData instanceof Error ? arbData : { data: arbData },
    [H.REMOTEOK_URL]: rokData instanceof Error ? rokData : [{ legal: 'x' }, ...rokData],
  });
}
const opts = (client, extra = {}) => ({ http: client, keywords: ['developer', 'engineer'], retries: 0, ...extra });

// Counts model invocations so we can prove embeddings are cached.
let modelCalls = 0;
const countingExtractor = async () => { modelCalls += 1; return { data: Float32Array.from([0.6, 0.8, 0, 0]) }; };

test.describe('fetcher (MongoDB)', { skip: H.SKIP_DB }, () => {
  test.before(() => H.connectTestDb('fetcher'));
  test.after(H.dropAndDisconnect);
  test.beforeEach(async () => {
    await H.clearAll();
    await Job.init();
    modelCalls = 0;
    emb._setExtractorForTests(countingExtractor);
  });

  test('stores jobs from both sources with the sanitized fields', async () => {
    const r = await fetchAndStoreJobs(opts(http([arb('a')], [rok(1)])));
    assert.equal(r.status, 'success');
    assert.equal(r.inserted, 2);
    const jobs = await Job.find().lean();
    assert.equal(jobs.length, 2);
    const a = jobs.find((j) => j.sourceId === 'arbeitnow-a');
    assert.equal(a.description, 'Node.js, MongoDB and Docker'); // HTML stripped
    assert.equal(a.status, 'saved');
  });

  test('DUPLICATE PREVENTION: repeated runs never create duplicates', async () => {
    const client = http([arb('a'), arb('b')], [rok(1)]);
    const first = await fetchAndStoreJobs(opts(client));
    const second = await fetchAndStoreJobs(opts(client));
    const third = await fetchAndStoreJobs(opts(client));
    assert.equal(first.inserted, 3);
    assert.equal(second.inserted, 0);
    assert.equal(third.inserted, 0);
    assert.equal(second.updated, 3);
    assert.equal(await Job.countDocuments(), 3);
  });

  test('duplicates inside a single feed response are collapsed', async () => {
    const r = await fetchAndStoreJobs(opts(http([arb('a'), arb('a')], [])));
    assert.equal(await Job.countDocuments(), 1);
    assert.equal(r.fetched, 1);
  });

  test('UPSERT: re-fetch never overwrites tracking fields (status, notes, dates)', async () => {
    const client = http([arb('a')], []);
    await fetchAndStoreJobs(opts(client));
    const followUp = new Date('2027-01-01');
    await Job.updateOne({ sourceId: 'arbeitnow-a' }, { status: 'interview', notes: 'prep!', appliedAt: new Date('2026-11-01'), followUpAt: followUp });

    await fetchAndStoreJobs(opts(client));
    const j = await Job.findOne({ sourceId: 'arbeitnow-a' }).lean();
    assert.equal(j.status, 'interview');
    assert.equal(j.notes, 'prep!');
    assert.equal(j.followUpAt.getTime(), followUp.getTime());
    assert.ok(j.appliedAt);
  });

  test('UPSERT: concurrent-safe unique index exists on sourceId', async () => {
    const idx = await Job.collection.indexes();
    assert.ok(idx.some((i) => i.key.sourceId === 1 && i.unique));
  });

  test('keyword filter keeps only matching postings', async () => {
    const r = await fetchAndStoreJobs(opts(http([arb('a'), arb('b', 'Pastry Chef', { tags: ['food'] })], [])));
    assert.equal(r.fetched, 2);
    assert.equal(r.keptAfterFilter, 1);
    assert.equal(await Job.countDocuments(), 1);
  });

  test('API FAILURE: one source down -> partial success, other source still stored, error recorded', async () => {
    const r = await fetchAndStoreJobs(opts(http(H.httpError(500), [rok(7)])));
    assert.equal(r.status, 'partial');
    assert.equal(r.inserted, 1);
    const bad = r.sources.find((s) => s.source === 'arbeitnow');
    assert.equal(bad.ok, false);
    assert.match(bad.error, /500/);
    assert.equal(r.sources.find((s) => s.source === 'remoteok').ok, true);
  });

  test('API FAILURE: all sources down -> status failed, no throw, existing data untouched', async () => {
    await fetchAndStoreJobs(opts(http([arb('a')], [])));
    const r = await fetchAndStoreJobs(opts(http(new Error('ENOTFOUND'), new Error('timeout of 10000ms exceeded'))));
    assert.equal(r.status, 'failed');
    assert.equal(await Job.countDocuments(), 1);
    const run = await FetchRun.findById(r.runId).lean();
    assert.equal(run.status, 'failed');
    assert.ok(run.finishedAt);
  });

  test('API FAILURE: malformed payload from a source is treated as that source failing', async () => {
    const client = H.fakeHttp({ [H.ARBEITNOW_URL]: { nope: 1 }, [H.REMOTEOK_URL]: [{}, rok(2)] });
    const r = await fetchAndStoreJobs(opts(client));
    assert.equal(r.status, 'partial');
    assert.equal(await Job.countDocuments(), 1);
  });

  test('transient source error is retried once then succeeds', async () => {
    let n = 0;
    const client = H.fakeHttp({
      [H.ARBEITNOW_URL]: () => { n += 1; if (n === 1) throw H.httpError(503); return { data: [arb('a')] }; },
      [H.REMOTEOK_URL]: [{}],
    });
    const r = await fetchAndStoreJobs({ http: client, keywords: ['developer'], retries: 1, retryDelayMs: 1 });
    assert.equal(r.status, 'success');
    assert.equal(r.inserted, 1);
  });

  test('EXECUTION LOG: each run is recorded with trigger, per-source results and counts', async () => {
    await fetchAndStoreJobs(opts(http([arb('a')], []), { trigger: 'cron' }));
    const run = await FetchRun.findOne().lean();
    assert.equal(run.trigger, 'cron');
    assert.equal(run.status, 'success');
    assert.equal(run.inserted, 1);
    assert.equal(run.sources.length, 2);
  });

  test('EMBEDDING CACHE: a job is embedded once, never again on later fetches', async () => {
    const client = http([arb('a'), arb('b')], []);
    await fetchAndStoreJobs(opts(client));
    assert.equal(modelCalls, 2);
    await fetchAndStoreJobs(opts(client));
    await fetchAndStoreJobs(opts(client));
    assert.equal(modelCalls, 2, 'no re-embedding of already-cached jobs');
    const j = await Job.findOne({ sourceId: 'arbeitnow-a' }).select('+embedding').lean();
    assert.equal(j.embedding.length, 4);
  });

  test('EMBEDDING CACHE: a job stored while the model was down is embedded on a later run', async () => {
    emb._setExtractorForTests(null);
    const client = http([arb('a')], []);
    await fetchAndStoreJobs(opts(client));
    assert.equal((await Job.findOne().select('+embedding').lean()).embedding.length, 0);
    emb._setExtractorForTests(countingExtractor);
    await fetchAndStoreJobs(opts(client));
    assert.equal((await Job.findOne().select('+embedding').lean()).embedding.length, 4);
  });

  test('scoring: jobs are scored against the active resume; keyword fallback without embeddings', async () => {
    emb._setExtractorForTests(null);
    const resume = await Resume.create({ name: 'R', rawText: 'Node.js MongoDB Docker backend developer', skills: [] });
    await setActiveResume(resume._id);
    await fetchAndStoreJobs(opts(http([arb('a')], [])));
    const j = await Job.findOne().lean();
    assert.equal(j.matchMethod, 'keywords');
    assert.ok(j.matchScore > 0);
    assert.ok(j.matchedKeywords.includes('mongodb'));
  });

  test('scoring: no active resume -> null score', async () => {
    await fetchAndStoreJobs(opts(http([arb('a')], [])));
    assert.equal((await Job.findOne().lean()).matchScore, null);
  });

  test('rescoreAllJobs: uses cached job embeddings (no model calls) and updates every job', async () => {
    await fetchAndStoreJobs(opts(http([arb('a'), arb('b')], [rok(1)])));
    const before = modelCalls;
    const resume = await Resume.create({ name: 'R', rawText: 'Node.js developer MongoDB', embedding: [0.6, 0.8, 0, 0] });
    await setActiveResume(resume._id);
    const { updated } = await rescoreAllJobs();
    assert.equal(updated, 3);
    assert.equal(modelCalls, before, 'rescoring must be pure vector math');
    const jobs = await Job.find().lean();
    assert.ok(jobs.every((j) => j.matchScore !== null && j.matchMethod === 'embeddings'));
  });

  test('LOCK: a second concurrent run is rejected, and the lock is released afterwards', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const slow = H.fakeHttp({
      [H.ARBEITNOW_URL]: async () => { await gate; return { data: [] }; },
      [H.REMOTEOK_URL]: [{}],
    });
    // fakeHttp returns value synchronously; wrap to allow awaiting a promise
    slow.get = async (url) => { await gate; return { data: url === H.REMOTEOK_URL ? [{}] : { data: [] } }; };

    const p1 = fetchAndStoreJobs(opts(slow));
    await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(fetchAndStoreJobs(opts(slow)), FetchInProgressError);
    const cron = await runScheduledFetch();
    assert.equal(cron.outcome, 'skipped-running');
    release();
    await p1;
    const after = await fetchAndStoreJobs(opts(http([], [])));
    assert.equal(after.status, 'success');
  });

  test('CRON TICK: runs a fetch with trigger=cron, never throws on failure', async () => {
    const ok = await runScheduledFetch(async (o) => ({ status: 'success', inserted: 1, updated: 0, trigger: o.trigger }));
    assert.equal(ok.outcome, 'ran');
    assert.equal(ok.summary.trigger, 'cron');
    const bad = await runScheduledFetch(async () => { throw new Error('boom'); });
    assert.deepEqual(bad, { outcome: 'error', error: 'boom' });
  });

  test('markStaleRuns: a run left "running" by a crash is marked failed', async () => {
    await FetchRun.create({ trigger: 'cron', startedAt: new Date(), status: 'running' });
    assert.equal(await markStaleRuns(), 1);
    const r = await FetchRun.findOne().lean();
    assert.equal(r.status, 'failed');
    assert.match(r.error, /Interrupted/);
  });
});
