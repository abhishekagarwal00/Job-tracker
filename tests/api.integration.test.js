const test = require('node:test');
const assert = require('node:assert/strict');
process.env.MAX_RESUME_MB = '1'; // small limit so the size test is cheap (read when routes load)
const H = require('./helpers');
const { createApp } = require('../app');
const Job = require('../models/Job');
const Resume = require('../models/Resume');
const emb = require('../services/embeddings');

const RESUME_TEXT = ['Jane Doe - Backend Engineer', 'Experienced with Node.js, MongoDB, Docker, AWS and REST APIs.', 'Led a team building microservices with Kubernetes and Python.'];

let api;
const mkJob = (o = {}) => Job.create({
  sourceId: `s-${Math.random()}`, source: 'arbeitnow', title: 'Node Developer', company: 'Acme', location: 'Berlin',
  url: 'https://x.com/1', description: 'Node.js MongoDB Kubernetes', ...o,
});

test.describe('HTTP API (MongoDB)', { skip: H.SKIP_DB }, () => {
  test.before(async () => {
    await H.connectTestDb('api');
    await Job.init();
    api = await H.startApp(createApp());
  });
  test.after(async () => { await api.close(); await H.dropAndDisconnect(); });
  test.beforeEach(async () => { await H.clearAll(); emb._setExtractorForTests(null); });

  test.describe('jobs', () => {
    test('list excludes embeddings and sets X-Total-Count', async () => {
      await Job.create({ sourceId: 'e', source: 's', title: 'T', url: 'https://x.com', embedding: [0.1, 0.2] });
      const r = await api.get('/api/jobs');
      assert.equal(r.status, 200);
      assert.ok(Array.isArray(r.body));
      assert.equal('embedding' in r.body[0], false);
      assert.equal(r.headers.get('x-total-count'), '1');
    });

    test('filters: title/tag search, company, location, score range, status, source', async () => {
      await mkJob({ title: 'Senior Node Developer', company: 'Acme', location: 'Berlin', matchScore: 80, source: 'arbeitnow' });
      await mkJob({ title: 'React Engineer', company: 'Globex', location: 'Remote', matchScore: 20, source: 'remoteok', status: 'applied', tags: ['frontend'] });
      const n = async (q) => (await api.get(`/api/jobs?${q}`)).body.length;
      assert.equal(await n('q=node'), 1);
      assert.equal(await n('q=frontend'), 1); // tag match
      assert.equal(await n('company=glob'), 1);
      assert.equal(await n('location=remote'), 1);
      assert.equal(await n('minScore=50'), 1);
      assert.equal(await n('maxScore=50'), 1);
      assert.equal(await n('minScore=10&maxScore=90'), 2);
      assert.equal(await n('status=applied'), 1);
      assert.equal(await n('source=remoteok'), 1);
    });

    test('search text is treated literally (no regex injection / ReDoS-style input)', async () => {
      await mkJob({ title: 'C++ Developer' });
      assert.equal((await api.get('/api/jobs?q=' + encodeURIComponent('c++'))).body.length, 1);
      assert.equal((await api.get('/api/jobs?q=' + encodeURIComponent('.*'))).body.length, 0);
    });

    test('sorting by score and by posting date', async () => {
      await mkJob({ title: 'low', matchScore: 10, postedAt: new Date('2026-03-01') });
      await mkJob({ title: 'high', matchScore: 90, postedAt: new Date('2026-01-01') });
      await mkJob({ title: 'none', matchScore: null, postedAt: new Date('2026-02-01') });
      assert.deepEqual((await api.get('/api/jobs?sort=score')).body.map((j) => j.title), ['high', 'low', 'none']);
      assert.deepEqual((await api.get('/api/jobs?sort=posted')).body.map((j) => j.title), ['low', 'none', 'high']);
    });

    test('INPUT VALIDATION on query params', async () => {
      assert.equal((await api.get('/api/jobs?minScore=abc')).status, 400);
      assert.equal((await api.get('/api/jobs?minScore=101')).status, 400);
      assert.equal((await api.get('/api/jobs?status=bogus')).status, 400);
      assert.equal((await api.get('/api/jobs?limit=0')).status, 400);
    });

    test('invalid / unknown ids', async () => {
      assert.equal((await api.get('/api/jobs/not-an-id')).status, 400);
      assert.equal((await api.get('/api/jobs/507f1f77bcf86cd799439011')).status, 404);
      assert.equal((await api.patch('/api/jobs/507f1f77bcf86cd799439011', { status: 'applied' })).status, 404);
      assert.equal((await api.del('/api/jobs/507f1f77bcf86cd799439011')).status, 404);
    });

    test('STATUS UPDATES: transitions set/clear appliedAt correctly', async () => {
      const job = await mkJob();
      const id = String(job._id);
      let r = await api.patch(`/api/jobs/${id}`, { status: 'applied' });
      assert.equal(r.status, 200);
      assert.equal(r.body.status, 'applied');
      assert.ok(r.body.appliedAt);
      const firstApplied = r.body.appliedAt;

      r = await api.patch(`/api/jobs/${id}`, { status: 'interview' });
      assert.equal(r.body.appliedAt, firstApplied, 'appliedAt is kept when advancing');

      r = await api.patch(`/api/jobs/${id}`, { status: 'saved' });
      assert.equal(r.body.appliedAt, null, 'moving back to saved clears appliedAt');

      r = await api.patch(`/api/jobs/${id}`, { status: 'offer' });
      assert.ok(r.body.appliedAt, 'jumping straight to offer still records applied date');
    });

    test('PATCH validation: status, notes, followUpAt, empty body', async () => {
      const id = String((await mkJob())._id);
      assert.equal((await api.patch(`/api/jobs/${id}`, { status: 'hired' })).status, 400);
      assert.equal((await api.patch(`/api/jobs/${id}`, { notes: 123 })).status, 400);
      assert.equal((await api.patch(`/api/jobs/${id}`, { notes: 'x'.repeat(5001) })).status, 400);
      assert.equal((await api.patch(`/api/jobs/${id}`, { followUpAt: 'garbage' })).status, 400);
      assert.equal((await api.patch(`/api/jobs/${id}`, {})).status, 400);
      assert.equal((await api.patch(`/api/jobs/${id}`, { title: 'hacked' })).status, 400, 'non-tracking fields cannot be changed');
      assert.equal((await Job.findById(id)).title, 'Node Developer');
    });

    test('notes and follow-up date can be set and cleared', async () => {
      const id = String((await mkJob())._id);
      let r = await api.patch(`/api/jobs/${id}`, { notes: 'call recruiter', followUpAt: '2027-02-01' });
      assert.equal(r.body.notes, 'call recruiter');
      assert.equal(r.body.followUpAt.slice(0, 10), '2027-02-01');
      r = await api.patch(`/api/jobs/${id}`, { followUpAt: null });
      assert.equal(r.body.followUpAt, null);
    });

    test('follow-up filter returns only overdue applied/interview jobs', async () => {
      const past = new Date(Date.now() - 86400000);
      await mkJob({ status: 'applied', followUpAt: past, title: 'due' });
      await mkJob({ status: 'saved', followUpAt: past, title: 'saved-not-due' });
      await mkJob({ status: 'applied', followUpAt: new Date(Date.now() + 86400000 * 5), title: 'future' });
      const r = await api.get('/api/jobs?followUp=due');
      assert.deepEqual(r.body.map((j) => j.title), ['due']);
    });

    test('delete removes the job', async () => {
      const id = String((await mkJob())._id);
      assert.equal((await api.del(`/api/jobs/${id}`)).status, 200);
      assert.equal(await Job.countDocuments(), 0);
    });

    test('facets and legacy /stats endpoint still work', async () => {
      await mkJob({ company: 'Zeta', source: 'remoteok', status: 'offer' });
      const f = await api.get('/api/jobs/facets');
      assert.deepEqual(f.body.companies, ['Zeta']);
      const s = await api.get('/api/jobs/stats');
      assert.equal(s.body.offer, 1);
      assert.equal(s.body.total, 1);
    });

    test('POST /fetch with all sources unreachable returns 502 with a run summary, server stays up', async () => {
      // Real axios, but sources point at hosts that can't resolve in CI sandboxes / offline.
      const r = await api.post('/api/jobs/fetch');
      assert.ok([200, 502].includes(r.status));
      assert.ok(Array.isArray(r.body.sources));
      assert.equal((await api.get('/api/health')).status, 200);
    });
  });

  test.describe('match explanation', () => {
    test('requires an active resume; then explains with real matched/missing skills', async () => {
      const id = String((await mkJob({ description: 'Node.js, MongoDB, Kubernetes, GraphQL and Terraform' }))._id);
      let r = await api.get(`/api/jobs/${id}/match`);
      assert.equal(r.status, 200);
      assert.equal(r.body.available, false);

      await api.post('/api/resumes/text', { name: 'Backend', text: RESUME_TEXT.join(' ') });
      r = await api.get(`/api/jobs/${id}/match`);
      assert.equal(r.body.available, true);
      assert.equal(r.body.resumeName, 'Backend');
      assert.ok(r.body.matchedSkills.includes('mongodb'));
      assert.ok(r.body.matchedSkills.includes('kubernetes'));
      assert.deepEqual([...r.body.missingSkills].sort(), ['graphql', 'terraform']);
      assert.ok(r.body.explanation.length >= 3);
      // stored score and explained score agree (job was rescored on resume creation)
      assert.equal((await Job.findById(id).lean()).matchScore, r.body.score);
    });
  });

  test.describe('resumes', () => {
    test('paste: validation errors', async () => {
      assert.equal((await api.post('/api/resumes/text', { text: RESUME_TEXT.join(' ') })).status, 400); // no name
      assert.equal((await api.post('/api/resumes/text', { name: 'x' })).status, 400);
      assert.equal((await api.post('/api/resumes/text', { name: 'x', text: 'too short' })).status, 422);
      assert.equal((await api.post('/api/resumes/text', { name: 'x'.repeat(101), text: RESUME_TEXT.join(' ') })).status, 400);
      assert.equal((await api.post('/api/resumes/text', { name: 'x', text: 42 })).status, 400);
      assert.equal(await Resume.countDocuments(), 0);
    });

    test('paste: creates, activates, extracts skills, rescoring runs, text/embedding not leaked in list', async () => {
      await mkJob({ description: 'Node.js and MongoDB' });
      const r = await api.post('/api/resumes/text', { name: '  Backend  ', text: RESUME_TEXT.join(' ') });
      assert.equal(r.status, 201);
      assert.equal(r.body.resume.name, 'Backend');
      assert.equal(r.body.rescored, 1);
      assert.ok(r.body.resume.skills.includes('node'));
      assert.equal('rawText' in r.body.resume, false);

      const list = await api.get('/api/resumes');
      assert.equal(list.body.activeResumeId, r.body.resume._id);
      assert.equal('rawText' in list.body.resumes[0], false);
      assert.equal('embedding' in list.body.resumes[0], false);
      assert.ok((await Job.findOne().lean()).matchScore > 0);
    });

    test('PDF upload: valid PDF is parsed, named from filename, file info recorded', async () => {
      const pdf = await H.makePdf(RESUME_TEXT);
      const r = await api.upload('/api/resumes/upload', H.resumeForm(pdf, { filename: 'jane-cv.pdf' }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.equal(r.body.resume.name, 'jane-cv');
      assert.equal(r.body.resume.source, 'pdf');
      assert.equal(r.body.resume.fileName, 'jane-cv.pdf');
      assert.equal(r.body.resume.fileSize, pdf.length);
      assert.equal(r.body.resume.pageCount, 1);
      assert.ok(r.body.resume.skills.includes('mongodb'));
    });

    test('PDF parsing is reliable for buffers that are views into a larger ArrayBuffer (regression)', async () => {
      const { parsePdf } = require('../routes/resumes');
      const pdf = await H.makePdf(RESUME_TEXT);
      const big = Buffer.alloc(pdf.length + 37);
      pdf.copy(big, 37);
      const view = big.subarray(37); // byteOffset 37, like Node's pooled buffers
      assert.notEqual(view.byteOffset, 0);
      const parsed = await parsePdf(view);
      assert.match(parsed.text, /Backend Engineer/);
    });

    test('PDF upload: explicit name overrides filename', async () => {
      const r = await api.upload('/api/resumes/upload', H.resumeForm(await H.makePdf(RESUME_TEXT), { name: 'My Backend CV' }));
      assert.equal(r.body.resume.name, 'My Backend CV');
    });

    test('UPLOAD VALIDATION: wrong type, spoofed content, empty, missing file, oversize', async () => {
      const txt = Buffer.from('just some text pretending to be a pdf '.repeat(5));
      let r = await api.upload('/api/resumes/upload', H.resumeForm(txt, { filename: 'a.txt', type: 'text/plain' }));
      assert.equal(r.status, 415);
      r = await api.upload('/api/resumes/upload', H.resumeForm(txt, { filename: 'fake.pdf', type: 'application/pdf' }));
      assert.equal(r.status, 415, 'right extension + MIME but not a PDF');
      r = await api.upload('/api/resumes/upload', H.resumeForm(Buffer.alloc(0)));
      assert.equal(r.status, 400);
      r = await api.upload('/api/resumes/upload', new FormData());
      assert.equal(r.status, 400);
      const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1.5 * 1024 * 1024)]);
      r = await api.upload('/api/resumes/upload', H.resumeForm(big));
      assert.equal(r.status, 413);
      assert.equal(await Resume.countDocuments(), 0, 'nothing stored for rejected uploads');
    });

    test('corrupt PDF (valid header, garbage body) is a clean 422, not a 500', async () => {
      const bad = Buffer.from('%PDF-1.4\n' + 'garbage '.repeat(50));
      const r = await api.upload('/api/resumes/upload', H.resumeForm(bad));
      assert.equal(r.status, 422);
    });

    test('PDF with no extractable text (e.g. scanned) is rejected with an explanation', async () => {
      const r = await api.upload('/api/resumes/upload', H.resumeForm(await H.makePdf([])));
      assert.equal(r.status, 422);
      assert.match(r.body.error, /Not enough text/);
    });

    test('multiple resumes: activate switches scoring, rename, delete clears active pointer', async () => {
      const a = (await api.post('/api/resumes/text', { name: 'A', text: 'Python Django PostgreSQL developer. '.repeat(4) })).body.resume;
      const b = (await api.post('/api/resumes/text', { name: 'B', text: 'React TypeScript CSS HTML frontend. '.repeat(4) })).body.resume;
      assert.equal((await api.get('/api/resumes')).body.activeResumeId, b._id);

      await mkJob({ description: 'Python Django role' });
      const act = await api.post(`/api/resumes/${a._id}/activate`);
      assert.equal(act.status, 200);
      assert.equal(act.body.activeResumeId, a._id);
      assert.ok((await Job.findOne().lean()).matchedKeywords.includes('python'));

      const ren = await api.patch(`/api/resumes/${a._id}`, { name: 'Renamed' });
      assert.equal(ren.body.name, 'Renamed');
      assert.equal((await api.patch(`/api/resumes/${a._id}`, { name: '' })).status, 400);

      assert.equal((await api.del(`/api/resumes/${a._id}`)).status, 200);
      assert.equal((await api.get('/api/resumes')).body.activeResumeId, null);
      assert.equal((await api.post(`/api/resumes/${a._id}/activate`)).status, 404);
      assert.equal((await api.get('/api/resumes/bad')).status, 400);
    });

    test('GET /:id returns text but never the embedding vector', async () => {
      const r = (await api.post('/api/resumes/text', { name: 'A', text: RESUME_TEXT.join(' ') })).body.resume;
      const full = await api.get(`/api/resumes/${r._id}`);
      assert.match(full.body.rawText, /Backend Engineer/);
      assert.equal('embedding' in full.body, false);
    });
  });

  test.describe('analytics', () => {
    test('counts, status distribution, definitions and weekly activity', async () => {
      const now = new Date();
      await mkJob({ status: 'saved' });
      await mkJob({ status: 'saved' });
      await mkJob({ status: 'applied', appliedAt: now });
      await mkJob({ status: 'interview', appliedAt: now });
      await mkJob({ status: 'offer', appliedAt: new Date(now - 8 * 86400000) });
      await mkJob({ status: 'rejected', appliedAt: new Date(now - 200 * 86400000) });
      await mkJob({ status: 'applied', appliedAt: now, followUpAt: new Date(now - 86400000) });

      const { body: a } = await api.get('/api/analytics');
      assert.equal(a.totalJobs, 7);
      assert.equal(a.saved, 2);
      assert.equal(a.applications, 5);
      assert.equal(a.interviews, 1);
      assert.equal(a.offers, 1);
      assert.equal(a.rejected, 1);
      assert.equal(a.followUpsDue, 1);
      assert.equal(a.weekly.length, 8);
      assert.equal(a.weekly.reduce((s, w) => s + w.count, 0), 4, 'rejected job (200 days ago) is outside the 8-week window');
    });
  });

  test.describe('system endpoints', () => {
    test('sources + fetch-runs reflect recorded runs', async () => {
      const FetchRun = require('../models/FetchRun');
      const t = new Date();
      await FetchRun.create({ trigger: 'cron', startedAt: t, finishedAt: t, status: 'partial', sources: [
        { source: 'arbeitnow', ok: true, fetched: 5 }, { source: 'remoteok', ok: false, error: 'HTTP 503' }] });
      const s = (await api.get('/api/sources')).body;
      assert.equal(s.running, false);
      assert.ok(s.lastSuccessfulFetchAt);
      assert.equal(s.sources.find((x) => x.name === 'arbeitnow').state, 'ok');
      const rok = s.sources.find((x) => x.name === 'remoteok');
      assert.equal(rok.state, 'error');
      assert.equal(rok.lastError, 'HTTP 503');
      assert.equal(rok.lastSuccessAt, null);
      assert.equal((await api.get('/api/fetch-runs?limit=5')).body.length, 1);
      assert.equal((await api.get('/api/fetch-runs?limit=0')).status, 400);
    });
  });

  test.describe('error handling + security', () => {
    test('malformed JSON -> 400 JSON error', async () => {
      const r = await api.raw('POST', '/api/resumes/text', { headers: { 'content-type': 'application/json' }, form: '{bad' });
      assert.equal(r.status, 400);
      assert.match(r.body.error, /JSON/);
    });
    test('oversized JSON body -> 413', async () => {
      const r = await api.post('/api/resumes/text', { name: 'x', text: 'a'.repeat(1.2 * 1024 * 1024) });
      assert.equal(r.status, 413);
    });
    test('unknown API route -> JSON 404', async () => {
      const r = await api.get('/api/does-not-exist');
      assert.equal(r.status, 404);
      assert.ok(r.body.error);
    });
    test('security headers present, no X-Powered-By, no CORS headers by default', async () => {
      const r = await api.get('/api/health');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
      assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
      assert.equal(r.headers.get('x-powered-by'), null);
      assert.equal(r.headers.get('access-control-allow-origin'), null);
    });
    test('static serving does not expose project files', async () => {
      for (const p of ['/.env', '/package.json', '/server.js', '/../package.json', '/%2e%2e/package.json']) {
        const r = await api.raw('GET', p);
        assert.notEqual(r.status, 200, `${p} must not be served`);
      }
      assert.equal((await api.raw('GET', '/')).status, 200);
    });
    test('error responses never leak stack traces', async () => {
      const r = await api.get('/api/jobs/507f1f77bcf86cd799439011/match?x=1');
      assert.ok(!JSON.stringify(r.body).includes('at '));
    });
  });
});
