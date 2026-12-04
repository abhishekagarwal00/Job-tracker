const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchFromAdzuna, getActiveSources, describeSources, runSource, ADZUNA_ENTRY_QUERIES } = require('../services/jobSources');
const { loadConfig } = require('../config/env');
const { fakeHttp, httpError } = require('./helpers');

const URL = 'https://api.adzuna.com/v1/api/jobs/in/search/1';
const KEY = 'SECRET-KEY-123';
const opts = (http, extra = {}) => ({ http, timeout: 1000, appId: 'id1', appKey: KEY, queries: ['software engineer'], ...extra });

const result = (id, over = {}) => ({
  id, title: 'Software Engineer', company: { display_name: 'TechCo' },
  location: { display_name: 'Bengaluru, Karnataka', area: ['India', 'Karnataka', 'Bengaluru'] },
  description: 'Build <strong>APIs</strong>. Freshers welcome.', redirect_url: `https://www.adzuna.in/land/ad/${id}`,
  created: '2026-12-01T10:00:00Z', category: { label: 'IT Jobs' }, contract_time: 'full_time', ...over,
});

test('adzuna: uses the India market endpoint, sends credentials as params, normalises results', async () => {
  const http = fakeHttp({ [URL]: { results: [result(1)] } });
  const jobs = await fetchFromAdzuna(opts(http));
  assert.equal(http.calls[0].url, URL);
  assert.equal(http.calls[0].cfg.params.app_id, 'id1');
  assert.equal(http.calls[0].cfg.params.what, 'software engineer');
  assert.equal(http.calls[0].cfg.timeout, 1000);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].sourceId, 'adzuna-1');
  assert.equal(jobs[0].source, 'adzuna');
  assert.equal(jobs[0].company, 'TechCo');
  assert.equal(jobs[0].description, 'Build APIs. Freshers welcome.');
  assert.deepEqual(jobs[0].areaHint, ['India', 'Karnataka', 'Bengaluru']);
  assert.equal(jobs[0].countryHint, 'IN');
  assert.deepEqual(jobs[0].tags, ['IT Jobs']);
});

test('adzuna: duplicate postings returned by several search phrases are collapsed', async () => {
  const http = fakeHttp({ [URL]: { results: [result(1), result(2)] } });
  const jobs = await fetchFromAdzuna(opts(http, { queries: ['a', 'b', 'c'] }));
  assert.equal(http.calls.length, 3);
  assert.equal(jobs.length, 2);
});

test('adzuna: unsafe/invalid records are dropped', async () => {
  const http = fakeHttp({ [URL]: { results: [result(1, { redirect_url: 'javascript:alert(1)' }), result(2, { title: '' }), { title: 'no id' }, result(3)] } });
  assert.deepEqual((await fetchFromAdzuna(opts(http))).map((j) => j.sourceId), ['adzuna-3']);
});

test('adzuna: one failing search phrase is tolerated if another succeeds', async () => {
  let n = 0;
  const http = fakeHttp({ [URL]: () => { n += 1; if (n === 1) throw httpError(500); return { results: [result(9)] }; } });
  const jobs = await fetchFromAdzuna(opts(http, { queries: ['a', 'b'] }));
  assert.equal(jobs.length, 1);
});

test('adzuna: fails (so the source reports an error) only when EVERY phrase fails', async () => {
  const http = fakeHttp({ [URL]: httpError(401) });
  await assert.rejects(fetchFromAdzuna(opts(http, { queries: ['a', 'b'] })), /401/);
});

test('adzuna: malformed payload is an error, not an empty success', async () => {
  await assert.rejects(fetchFromAdzuna(opts(fakeHttp({ [URL]: { nope: 1 } }))), /Unexpected response shape/);
});

test('adzuna: refuses to run without credentials', async () => {
  await assert.rejects(fetchFromAdzuna({ http: fakeHttp({}), timeout: 1, queries: ['x'] }), /not configured/);
});

test('adzuna: SECURITY - the API key never appears in the reported source error', async () => {
  const leaky = httpError(401, `Request failed with status code 401 for ${URL}?app_key=${KEY}`);
  leaky.response = { status: 401 };
  const src = { name: 'adzuna', fetch: (args) => fetchFromAdzuna({ ...opts(fakeHttp({ [URL]: leaky })), ...args }) };
  const r = await runSource(src, { http: fakeHttp({ [URL]: leaky }), timeout: 1000, retries: 0 });
  assert.equal(r.ok, false);
  assert.match(r.error, /401/);
  assert.ok(!r.error.includes(KEY), `key leaked: ${r.error}`);
  assert.match(r.error, /app_key=\*\*\*/);
});

test('adzuna: search phrases are capped and de-duplicated', async () => {
  const http = fakeHttp({ [URL]: { results: [] } });
  await fetchFromAdzuna(opts(http, { queries: Array.from({ length: 30 }, (_, i) => `q${i % 20}`) }));
  assert.equal(http.calls.length, 10);
});

test('enabling: adzuna is off without a key, on with both ids; entry-level phrases only when entry focus is on', () => {
  const base = { MONGO_URI: 'mongodb://x/y' };
  const off = loadConfig(base).config;
  assert.deepEqual(getActiveSources(off).map((s) => s.name), ['arbeitnow', 'remoteok']);
  assert.equal(describeSources(off).find((s) => s.name === 'adzuna').enabled, false);
  assert.match(describeSources(off).find((s) => s.name === 'adzuna').disabledReason, /ADZUNA_APP_ID/);

  const half = loadConfig({ ...base, ADZUNA_APP_ID: 'x' });
  assert.equal(half.config.adzuna.enabled, false);
  assert.ok(half.warnings.some((w) => /Adzuna/.test(w)));

  const on = loadConfig({ ...base, ADZUNA_APP_ID: 'a', ADZUNA_APP_KEY: 'b', JOB_KEYWORDS: 'software engineer' }).config;
  assert.deepEqual(getActiveSources(on).map((s) => s.name), ['arbeitnow', 'remoteok', 'adzuna']);
  const http = fakeHttp({ [URL]: { results: [] } });
  const adz = getActiveSources(on).find((s) => s.name === 'adzuna');
  return adz.fetch({ http, timeout: 1 }).then(() => {
    const phrases = http.calls.map((c) => c.cfg.params.what);
    ADZUNA_ENTRY_QUERIES.forEach((q) => assert.ok(phrases.includes(q), q));
    assert.ok(phrases.includes('software engineer'));
  });
});

test('config validation for the new settings', () => {
  assert.ok(loadConfig({ MONGO_URI: 'mongodb://x/y', DEFAULT_LOCATION_FILTER: 'mars' }).errors.length === 1);
  assert.ok(loadConfig({ MONGO_URI: 'mongodb://x/y', ADZUNA_MAX_DAYS_OLD: '500' }).errors.length === 1);
  assert.equal(loadConfig({ MONGO_URI: 'mongodb://x/y' }).config.defaultLocationFilter, 'india');
  assert.equal(loadConfig({ MONGO_URI: 'mongodb://x/y', INDIA_ENTRY_FOCUS: 'false' }).config.indiaEntryFocus, false);
});
