const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchFromArbeitnow, fetchFromRemoteOK, runSource, SOURCES } = require('../services/jobSources');
const { fakeHttp, httpError, ARBEITNOW_URL, REMOTEOK_URL } = require('./helpers');

const arbeitnowPayload = {
  data: [
    { slug: 'dev-1', title: 'Node Developer', company_name: 'Acme', location: 'Berlin', remote: false, url: 'https://arbeitnow.com/jobs/dev-1', description: '<p>Build <b>APIs</b> &amp; services</p>', tags: ['node'], created_at: 1700000000 },
    { slug: 'evil', title: 'Evil', url: 'javascript:alert(1)', description: '' },
    { slug: 'notitle', title: '', url: 'https://x.com' },
  ],
};

test('arbeitnow: normalizes, strips HTML, drops unsafe/invalid records', async () => {
  const jobs = await fetchFromArbeitnow({ http: fakeHttp({ [ARBEITNOW_URL]: arbeitnowPayload }), timeout: 1000 });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].sourceId, 'arbeitnow-dev-1');
  assert.equal(jobs[0].description, 'Build APIs & services');
  assert.equal(jobs[0].postedAt.getTime(), 1700000000 * 1000);
  assert.equal(jobs[0].company, 'Acme');
});

test('arbeitnow: passes the configured timeout to the HTTP client', async () => {
  const http = fakeHttp({ [ARBEITNOW_URL]: arbeitnowPayload });
  await fetchFromArbeitnow({ http, timeout: 4321 });
  assert.equal(http.calls[0].cfg.timeout, 4321);
});

test('arbeitnow: unexpected response shape is an error, not an empty success', async () => {
  await assert.rejects(fetchFromArbeitnow({ http: fakeHttp({ [ARBEITNOW_URL]: { oops: true } }), timeout: 1000 }), /Unexpected response shape/);
});

test('remoteok: skips the legal-notice first element and entries without id/position', async () => {
  const payload = [{ legal: 'notice' }, { id: 1, position: 'Backend Eng', company: 'Co', url: 'https://remoteok.com/1', tags: ['node'], date: '2026-01-01T00:00:00Z' }, { id: 2 }, null];
  const jobs = await fetchFromRemoteOK({ http: fakeHttp({ [REMOTEOK_URL]: payload }), timeout: 1000 });
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].sourceId, 'remoteok-1');
  assert.equal(jobs[0].remote, true);
});

test('remoteok: sends a User-Agent header', async () => {
  const http = fakeHttp({ [REMOTEOK_URL]: [{}] });
  await fetchFromRemoteOK({ http, timeout: 1000 });
  assert.match(http.calls[0].cfg.headers['User-Agent'], /job-tracker/);
});

test('runSource: success reports counts and timing', async () => {
  const src = { name: 's', fetch: async () => [{ a: 1 }, { a: 2 }] };
  const r = await runSource(src, { timeout: 1000 });
  assert.equal(r.ok, true);
  assert.equal(r.fetched, 2);
  assert.equal(r.error, null);
});

test('runSource: retries once on a transient 503 then succeeds', async () => {
  let n = 0;
  const src = { name: 's', fetch: async () => { n += 1; if (n === 1) throw httpError(503); return [{}]; } };
  const r = await runSource(src, { timeout: 1000, retries: 1, retryDelayMs: 1 });
  assert.equal(n, 2);
  assert.equal(r.ok, true);
});

test('runSource: does NOT retry a 404 and reports the HTTP status', async () => {
  let n = 0;
  const src = { name: 's', fetch: async () => { n += 1; throw httpError(404); } };
  const r = await runSource(src, { timeout: 1000, retries: 1, retryDelayMs: 1 });
  assert.equal(n, 1);
  assert.equal(r.ok, false);
  assert.match(r.error, /HTTP 404/);
});

test('runSource: network error / timeout is captured, never thrown', async () => {
  const src = { name: 's', fetch: async () => { throw new Error('timeout of 10000ms exceeded'); } };
  const r = await runSource(src, { timeout: 1000, retries: 0 });
  assert.equal(r.ok, false);
  assert.match(r.error, /timeout/);
});

test('registered sources: arbeitnow, remoteok and the optional adzuna', () => {
  assert.deepEqual(SOURCES.map((s) => s.name), ['arbeitnow', 'remoteok', 'adzuna']);
});
