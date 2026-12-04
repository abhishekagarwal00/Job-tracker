const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const Job = require('../models/Job');
const FetchRun = require('../models/FetchRun');
const emb = require('../services/embeddings');
const { createApp } = require('../app');
const { fetchAndStoreJobs } = require('../services/jobFetcher');
const { fetchFromAdzuna } = require('../services/jobSources');
const { backfillClassification } = require('../services/backfill');
const { classifyJob, CLASSIFIER_VERSION } = require('../services/classify');

const ADZ_URL = 'https://api.adzuna.com/v1/api/jobs/in/search/1';
const arb = (slug, title, location, extra = {}) => ({
  slug, title, company_name: 'Acme', location, remote: false, url: `https://arbeitnow.com/jobs/${slug}`,
  description: '<p>Build things</p>', tags: ['developer'], job_types: ['Full Time'], created_at: 1700000000, ...extra,
});
const rok = (id, position, location) => ({ id, position, company: 'Co', location, url: `https://remoteok.com/${id}`, tags: ['developer'], description: 'Remote developer role' });
const adz = (id, title, display, area, description = 'Software role') => ({
  id, title, company: { display_name: 'Indi Co' }, location: { display_name: display, area }, description, redirect_url: `https://www.adzuna.in/land/ad/${id}`, created: '2026-12-01T00:00:00Z',
});
const adzSource = { name: 'adzuna', fetch: (a) => fetchFromAdzuna({ ...a, appId: 'id', appKey: 'KEY-SECRET', queries: ['software developer'] }) };
const SOURCES = [
  { name: 'arbeitnow', fetch: require('../services/jobSources').fetchFromArbeitnow },
  { name: 'remoteok', fetch: require('../services/jobSources').fetchFromRemoteOK },
  adzSource,
];
const feeds = ({ a = [], r = [], z = [] } = {}) => H.fakeHttp({
  [H.ARBEITNOW_URL]: a instanceof Error ? a : { data: a },
  [H.REMOTEOK_URL]: r instanceof Error ? r : [{ legal: 'x' }, ...r],
  [ADZ_URL]: z instanceof Error ? z : { results: z },
});
const run = (http, extra = {}) => fetchAndStoreJobs({ http, sources: SOURCES, keywords: ['developer', 'engineer'], retries: 0, ...extra });

test.describe('India-first ingestion (MongoDB)', { skip: H.SKIP_DB }, () => {
  test.before(() => H.connectTestDb('india-fetch'));
  test.after(H.dropAndDisconnect);
  test.beforeEach(async () => { await H.clearAll(); await Job.init(); emb._setExtractorForTests(null); });

  test('jobs from all three sources are classified at ingest', async () => {
    const http = feeds({
      a: [arb('a1', 'Python Developer', 'Berlin')],
      r: [rok(1, 'Backend Developer', 'Worldwide'), rok(2, 'Node Developer', 'Remote - India'), rok(3, 'Go Developer', ''), rok(4, 'Java Developer', 'USA')],
      z: [adz(10, 'Software Developer', 'Bengaluru, Karnataka', ['India', 'Karnataka', 'Bengaluru'])],
    });
    const r = await run(http);
    assert.equal(r.status, 'success');
    const by = Object.fromEntries((await Job.find().lean()).map((j) => [j.sourceId, j]));
    assert.equal(by['arbeitnow-a1'].locationScope, 'other-location');
    assert.equal(by['remoteok-1'].locationScope, 'worldwide-remote');
    assert.equal(by['remoteok-1'].indiaRemoteEligible, false);
    assert.equal(by['remoteok-2'].locationScope, 'india-remote');
    assert.equal(by['remoteok-2'].indiaRemoteEligible, true);
    assert.equal(by['remoteok-3'].locationScope, 'remote-unspecified'); // RemoteOK is all-remote; no region stated
    assert.equal(by['remoteok-4'].locationScope, 'remote-restricted');
    assert.equal(by['adzuna-10'].locationScope, 'india');
    assert.equal(by['adzuna-10'].locationCity, 'Bengaluru');
    assert.ok(by['adzuna-10'].locationEvidence.length > 5);
    assert.equal(by['adzuna-10'].classifierVersion, CLASSIFIER_VERSION);
  });

  test('DUPLICATE PREVENTION: repeated runs (all three sources) add nothing new', async () => {
    const http = feeds({ a: [arb('a1', 'Python Developer', 'Berlin')], r: [rok(1, 'Backend Developer', 'India')], z: [adz(10, 'Software Developer', 'Pune', ['India', 'Pune'])] });
    const first = await run(http);
    const second = await run(http);
    const third = await run(http);
    assert.equal(first.inserted, 3);
    assert.equal(second.inserted + third.inserted, 0);
    assert.equal(await Job.countDocuments(), 3);
  });

  test('STATUS PRESERVATION: re-fetch re-classifies but keeps status, notes, dates and the unique job', async () => {
    const z = [adz(10, 'Software Developer', 'Pune', ['India', 'Pune'])];
    await run(feeds({ z }));
    const due = new Date('2027-02-01');
    await Job.updateOne({ sourceId: 'adzuna-10' }, { status: 'interview', notes: 'keep me', appliedAt: new Date('2026-11-20'), followUpAt: due });
    // same job, location now corrected by the source
    await run(feeds({ z: [adz(10, 'Software Developer', 'Remote, India', ['India'])] }));
    const j = await Job.findOne({ sourceId: 'adzuna-10' }).lean();
    assert.equal(j.status, 'interview');
    assert.equal(j.notes, 'keep me');
    assert.equal(j.followUpAt.getTime(), due.getTime());
    assert.ok(j.appliedAt);
    assert.equal(j.locationScope, 'india-remote', 'classification follows the fresh feed data');
    assert.equal(await Job.countDocuments(), 1);
  });

  test('SOURCE FAILURE: Adzuna down (401) -> partial run, other sources stored, key not leaked', async () => {
    const e = H.httpError(401, `Request failed with status code 401 (${ADZ_URL}?app_key=KEY-SECRET)`);
    const r = await run(feeds({ a: [arb('a1', 'Python Developer', 'Berlin')], r: [rok(1, 'Backend Developer', 'India')], z: e }));
    assert.equal(r.status, 'partial');
    assert.equal(r.inserted, 2);
    const bad = r.sources.find((s) => s.source === 'adzuna');
    assert.equal(bad.ok, false);
    assert.ok(!JSON.stringify(r).includes('KEY-SECRET'));
    const run0 = await FetchRun.findById(r.runId).lean();
    assert.ok(!JSON.stringify(run0).includes('KEY-SECRET'));
  });

  test('SOURCE FAILURE: every source down -> failed, existing India jobs untouched', async () => {
    await run(feeds({ z: [adz(10, 'Software Developer', 'Pune', ['India'])] }));
    const r = await run(feeds({ a: new Error('x'), r: new Error('y'), z: H.httpError(500) }));
    assert.equal(r.status, 'failed');
    assert.equal(await Job.countDocuments({ inIndia: true }), 1);
  });

  test('ENTRY-LEVEL FOCUS: keeps software trainee/intern roles that miss JOB_KEYWORDS, drops non-software ones', async () => {
    const z = [
      adz(1, 'Graduate Engineer Trainee - Software', 'Pune', ['India'], 'Software development trainee programme'),
      adz(2, 'Graduate Engineer Trainee - Mechanical', 'Pune', ['India'], 'Plant operations'),
      adz(3, 'SDE Intern', 'Bengaluru', ['India']),
      adz(4, 'Marketing Intern', 'Mumbai', ['India']),
    ];
    // JOB_KEYWORDS here is just "backend": none of these titles contain it
    await run(feeds({ z }), { keywords: ['backend'], entryFocus: true });
    const ids = (await Job.find().lean()).map((j) => j.sourceId).sort();
    assert.deepEqual(ids, ['adzuna-1', 'adzuna-3']);
    const get = await Job.findOne({ sourceId: 'adzuna-1' }).lean();
    assert.ok(get.levels.includes('graduate-trainee'));
    assert.ok(get.levelEvidence.length > 0);

    await H.clearAll();
    await run(feeds({ z }), { keywords: ['backend'], entryFocus: false });
    assert.equal(await Job.countDocuments(), 0, 'with entry focus off, only JOB_KEYWORDS matches are kept (original behaviour)');
  });

  test('BACKFILL: classifies pre-upgrade jobs without touching tracking data, deleting anything, or re-running needlessly', async () => {
    const legacy = [
      { sourceId: 'old-1', source: 'arbeitnow', title: 'Junior Software Developer', company: 'A', location: 'Hyderabad', remote: false, url: 'https://x.com/1', description: 'Freshers welcome', tags: [], status: 'applied', notes: 'sent CV', followUpAt: new Date('2027-01-05'), appliedAt: new Date('2026-11-10'), matchScore: 61 },
      { sourceId: 'old-2', source: 'remoteok', title: 'Backend Developer', company: 'B', location: '', remote: true, url: 'https://x.com/2', description: '', tags: [], status: 'saved', notes: '' },
      { sourceId: 'old-3', source: 'arbeitnow', title: 'Engineer', company: 'C', location: 'Zurich', remote: false, url: 'https://x.com/3', description: '', tags: [], status: 'offer', notes: 'great' },
    ];
    await Job.collection.insertMany(legacy.map((j) => ({ ...j, createdAt: new Date(), updatedAt: new Date() }))); // raw insert: no classification fields
    assert.equal(await Job.countDocuments({ classifierVersion: { $exists: false } }), 3);

    const { updated } = await backfillClassification();
    assert.equal(updated, 3);
    assert.equal(await Job.countDocuments(), 3, 'nothing deleted');

    const by = Object.fromEntries((await Job.find().lean()).map((j) => [j.sourceId, j]));
    assert.equal(by['old-1'].inIndia, true);
    assert.ok(by['old-1'].levels.includes('junior-developer'));
    assert.ok(by['old-1'].levels.includes('fresher'));
    assert.equal(by['old-1'].status, 'applied');
    assert.equal(by['old-1'].notes, 'sent CV');
    assert.equal(by['old-1'].followUpAt.toISOString().slice(0, 10), '2027-01-05');
    assert.equal(by['old-1'].matchScore, 61, 'scores untouched');
    assert.equal(by['old-2'].locationScope, 'remote-unspecified');
    assert.equal(by['old-3'].locationScope, 'other-location');
    assert.equal(by['old-3'].status, 'offer');

    assert.equal((await backfillClassification()).updated, 0, 'idempotent');
  });
});

// ---------------------------------------------------------------- API filters
let api;
const seed = (o) => Job.create({ source: 'arbeitnow', company: 'Acme', url: 'https://x.com/1', description: '', tags: [], remote: false, location: '', ...o, sourceId: `s-${Math.random()}`, ...classifyJob({ description: '', tags: [], jobTypes: [], ...o }) });

test.describe('India filters via the HTTP API (MongoDB)', { skip: H.SKIP_DB }, () => {
  test.before(async () => { await H.connectTestDb('india-api'); await Job.init(); api = await H.startApp(createApp()); });
  test.after(async () => { await api.close(); await H.dropAndDisconnect(); });
  test.beforeEach(async () => {
    await H.clearAll();
    await seed({ title: 'Python Developer', company: 'Indi Soft', location: 'Bengaluru, Karnataka', matchScore: 80 });
    await seed({ title: 'Software Developer Intern', company: 'Indi Soft', location: 'Pune, Maharashtra', matchScore: 40 });
    await seed({ title: 'Graduate Engineer Trainee', company: 'Tata Co', location: 'Chennai', matchScore: 55 });
    await seed({ title: 'Node Developer', company: 'Remote Co', location: 'Remote - India', remote: true, matchScore: 70 });
    await seed({ title: 'React Developer', company: 'Global Co', location: 'Worldwide', remote: true, matchScore: 65 });
    await seed({ title: 'Go Developer', company: 'Nowhere', location: '', remote: false, matchScore: 20 });
    await seed({ title: 'Java Developer', company: 'Euro GmbH', location: 'Berlin, Germany', matchScore: 50 });
    await seed({ title: 'Junior Software Developer', company: 'Euro GmbH', location: 'Zurich', matchScore: 45 });
  });
  const titles = async (qs) => (await api.get(`/api/jobs?${qs}&sort=score`)).body.map((j) => j.title);

  test('locationScope=india -> only jobs located in India (incl. Remote - India)', async () => {
    assert.deepEqual(await titles('locationScope=india'), ['Python Developer', 'Node Developer', 'Graduate Engineer Trainee', 'Software Developer Intern']);
  });

  test('locationScope=remote-india -> only remote jobs that name India; Worldwide and unknown are NOT included', async () => {
    assert.deepEqual(await titles('locationScope=remote-india'), ['Node Developer']);
  });

  test('locationScope=worldwide -> everything, including missing-location and non-India jobs', async () => {
    const all = await titles('locationScope=worldwide');
    assert.equal(all.length, 8);
    assert.ok(all.includes('Go Developer'));
    assert.ok(all.includes('React Developer'));
    assert.equal((await api.get('/api/jobs?sort=score')).body.length, 8, 'no param behaves like worldwide (backward compatible)');
  });

  test('MISSING LOCATION appears only under Worldwide, never under India filters', async () => {
    assert.ok(!(await titles('locationScope=india')).includes('Go Developer'));
    assert.ok(!(await titles('locationScope=remote-india')).includes('Go Developer'));
    assert.ok((await titles('locationScope=worldwide')).includes('Go Developer'));
  });

  test('experience level filters use real classification', async () => {
    assert.deepEqual(await titles('level=software-developer-intern'), ['Software Developer Intern']);
    assert.deepEqual(await titles('level=graduate-trainee'), ['Graduate Engineer Trainee']);
    assert.deepEqual(await titles('level=junior-developer'), ['Junior Software Developer']);
    assert.deepEqual(await titles('level=fresher'), []);
    assert.equal((await titles('level=any')).length, 3);
  });

  test('FILTER COMBINATIONS: location + level + title + company + score + sort', async () => {
    assert.deepEqual(await titles('locationScope=india&level=any'), ['Graduate Engineer Trainee', 'Software Developer Intern']);
    assert.deepEqual(await titles('locationScope=india&level=any&minScore=50'), ['Graduate Engineer Trainee']);
    assert.deepEqual(await titles('locationScope=india&q=developer&company=indi'), ['Python Developer', 'Software Developer Intern']);
    assert.deepEqual(await titles('locationScope=worldwide&level=junior-developer&company=euro'), ['Junior Software Developer']);
    assert.deepEqual(await titles('locationScope=india&level=junior-developer'), [], 'Zurich junior role is correctly excluded from India');
    assert.deepEqual(await titles('locationScope=india&q=python&minScore=90'), []);
    const sorted = (await api.get('/api/jobs?locationScope=india&sort=score')).body.map((j) => j.matchScore);
    assert.deepEqual(sorted, [...sorted].sort((a, b) => b - a));
  });

  test('INPUT VALIDATION for the new filters', async () => {
    assert.equal((await api.get('/api/jobs?locationScope=mars')).status, 400);
    assert.equal((await api.get('/api/jobs?level=wizard')).status, 400);
    assert.equal((await api.get('/api/jobs?locationScope=india&level=any')).status, 200);
  });

  test('TRACKED JOBS ARE NEVER HIDDEN on the board (includeTracked), but saved non-India jobs are', async () => {
    const berlin = await Job.findOne({ title: 'Java Developer' });
    await Job.updateOne({ _id: berlin._id }, { status: 'applied' });
    const board = (await api.get('/api/jobs?locationScope=india&includeTracked=1&sort=score')).body.map((j) => j.title);
    assert.ok(board.includes('Java Developer'), 'applied job in Germany stays visible');
    assert.ok(!board.includes('React Developer'), 'untouched worldwide job is filtered');
    assert.ok(board.includes('Python Developer'));
    const search = (await api.get('/api/jobs?locationScope=india&sort=score')).body.map((j) => j.title);
    assert.ok(!search.includes('Java Developer'), 'plain search applies the filter strictly');
    const withLevel = (await api.get('/api/jobs?level=fresher&includeTracked=1')).body.map((j) => j.title);
    assert.deepEqual(withLevel, ['Java Developer']);
  });

  test('FILTERING NEVER DELETES: counts are unchanged after any filter query', async () => {
    for (const qs of ['locationScope=india', 'locationScope=remote-india&level=any', 'level=fresher']) await api.get(`/api/jobs?${qs}`);
    assert.equal(await Job.countDocuments(), 8);
  });

  test('ANALYTICS stay accurate and independent of the location filter', async () => {
    await Job.updateOne({ title: 'Java Developer' }, { status: 'applied', appliedAt: new Date() });
    await Job.updateOne({ title: 'Python Developer' }, { status: 'interview', appliedAt: new Date() });
    const a = (await api.get('/api/analytics')).body;
    assert.equal(a.totalJobs, 8);
    assert.equal(a.applications, 2);
    assert.equal(a.interviews, 1);
    assert.equal(a.saved, 6);
  });

  test('location-summary counts every class and reports what a filter hides', async () => {
    const s = (await api.get('/api/jobs/location-summary')).body;
    assert.equal(s.total, 8);
    assert.equal(s.india, 4);
    assert.equal(s.remoteIndia, 1);
    assert.equal(s.byScope['worldwide-remote'], 1);
    assert.equal(s.byScope.unknown, 1);
    assert.equal(s.byScope['other-location'], 2);
    assert.equal(s.withExperienceLabel, 3);
  });

  test('job responses include classification + evidence, and never the embedding', async () => {
    const j = (await api.get('/api/jobs?q=Node')).body[0];
    assert.equal(j.locationScope, 'india-remote');
    assert.ok(j.locationEvidence);
    assert.ok(Array.isArray(j.levels));
    assert.equal('embedding' in j, false);
  });

  test('config + source status: India default, Adzuna disabled without a key, secrets never exposed', async () => {
    const saved = { ...process.env };
    process.env.ADZUNA_APP_ID = 'visible-id';
    delete process.env.ADZUNA_APP_KEY;
    try {
      let c = (await api.get('/api/config')).body;
      assert.equal(c.defaultLocationFilter, 'india');
      assert.equal(c.adzunaEnabled, false);
      const src = (await api.get('/api/sources')).body.sources.find((s) => s.name === 'adzuna');
      assert.equal(src.enabled, false);
      assert.equal(src.state, 'disabled');
      assert.match(src.disabledReason, /ADZUNA_APP_KEY/);

      process.env.ADZUNA_APP_KEY = 'TOP-SECRET-KEY';
      c = (await api.get('/api/config')).body;
      assert.equal(c.adzunaEnabled, true);
      const raw = JSON.stringify([c, (await api.get('/api/sources')).body]);
      assert.ok(!raw.includes('TOP-SECRET-KEY') && !raw.includes('visible-id'));
    } finally {
      process.env = saved;
    }
  });
});
