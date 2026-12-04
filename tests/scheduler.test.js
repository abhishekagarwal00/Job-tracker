const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { runScheduledFetch, startScheduler } = require('../services/scheduler');
require('./helpers'); // sets NODE_ENV=test (silent logs)

// This file never connects to MongoDB, so readyState is 0 here.

test('cron tick: skipped (not thrown) while the database is down', async () => {
  assert.notEqual(mongoose.connection.readyState, 1);
  let called = false;
  const r = await runScheduledFetch(async () => { called = true; });
  assert.equal(r.outcome, 'skipped-db');
  assert.equal(called, false);
});

test('startScheduler: invalid cron expression disables auto-fetch', () => {
  const lib = { validate: () => false, schedule: () => assert.fail('must not schedule') };
  assert.equal(startScheduler('nonsense', { cronLib: lib }), null);
});

test('startScheduler: valid expression is scheduled and the callback runs the tick', async () => {
  let scheduledExpr; let cb; let ticks = 0;
  const lib = { validate: () => true, schedule: (expr, fn) => { scheduledExpr = expr; cb = fn; return { stop() {} }; } };
  const task = startScheduler('0 */6 * * *', { cronLib: lib, tick: async () => { ticks += 1; } });
  assert.ok(task);
  assert.equal(scheduledExpr, '0 */6 * * *');
  cb();
  assert.equal(ticks, 1);
});

test('node-cron really validates expressions used by the app', () => {
  const cron = require('node-cron');
  assert.equal(cron.validate('0 */6 * * *'), true);
  assert.equal(cron.validate('not a cron'), false);
});
