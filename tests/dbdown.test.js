const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { createApp } = require('../app');

// This file never connects to MongoDB: simulates the database being down.
test('DB DOWN: data routes answer 503 quickly (no hang), health reports it, static UI still served', async () => {
  const api = await H.startApp(createApp());
  try {
    const t0 = Date.now();
    for (const p of ['/api/jobs', '/api/jobs/stats', '/api/resumes', '/api/analytics', '/api/sources', '/api/fetch-runs']) {
      const r = await api.get(p);
      assert.equal(r.status, 503, p);
      assert.match(r.body.error, /Database unavailable/);
    }
    assert.ok(Date.now() - t0 < 2000, 'must fail fast instead of buffering queries');

    const h = await api.get('/api/health');
    assert.equal(h.status, 503);
    assert.equal(h.body.db, 'disconnected');

    assert.equal((await api.raw('GET', '/')).status, 200);
  } finally {
    await api.close();
  }
});

test('connectDB gives up gracefully (returns false, no process.exit) when Mongo is unreachable', async () => {
  const { connectDB } = require('../config/db');
  const ok = await connectDB('mongodb://127.0.0.1:1/none', { maxAttempts: 1 });
  assert.equal(ok, false);
});
