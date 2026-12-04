const test = require('node:test');
const assert = require('node:assert/strict');
const { stripHtml, safeHttpUrl, escapeRegex } = require('../utils/text');
const { loadConfig, redactMongoUri } = require('../config/env');
const { bucketWeekly, weekStart } = require('../services/analytics');
const { parseNumberParam, requireString, isObjectId } = require('../utils/validate');
const { HttpError } = require('../middleware/errorHandler');

test('stripHtml: removes tags/scripts, decodes entities, keeps paragraph breaks', () => {
  const out = stripHtml('<p>Hello &amp; welcome</p><script>alert(1)</script><ul><li>Node</li><li>Mongo&nbsp;DB</li></ul>');
  assert.ok(!/[<>]/.test(out));
  assert.ok(!out.includes('alert'));
  assert.match(out, /Hello & welcome/);
  assert.match(out, /Mongo DB/);
  assert.equal(stripHtml(null), '');
});

test('safeHttpUrl: only http(s) allowed', () => {
  assert.equal(safeHttpUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeHttpUrl('javascript:alert(1)'), null);
  assert.equal(safeHttpUrl('data:text/html,<b>x</b>'), null);
  assert.equal(safeHttpUrl('not a url'), null);
});

test('escapeRegex: user search text cannot inject regex syntax', () => {
  const rx = new RegExp(escapeRegex('c++ (dev)'), 'i');
  assert.ok(rx.test('Senior C++ (Dev)'));
  assert.ok(!new RegExp(escapeRegex('.*')).test('abc'));
});

test('loadConfig: defaults are valid, with a warning for missing MONGO_URI', () => {
  const { config, errors, warnings } = loadConfig({});
  assert.deepEqual(errors, []);
  assert.equal(config.port, 4000);
  assert.ok(warnings.length >= 1);
  assert.equal(config.maxResumeBytes, 5 * 1024 * 1024);
});

test('loadConfig: reports invalid values', () => {
  const { errors } = loadConfig({ MONGO_URI: 'http://nope', PORT: '99999', SOURCE_TIMEOUT_MS: '5', MAX_RESUME_MB: '-1' });
  assert.equal(errors.length, 4);
});

test('loadConfig: parses keyword/origin lists', () => {
  const { config } = loadConfig({ MONGO_URI: 'mongodb://x/y', JOB_KEYWORDS: ' Node , React ,', CORS_ORIGINS: 'https://a.com, https://b.com' });
  assert.deepEqual(config.keywords, ['node', 'react']);
  assert.deepEqual(config.corsOrigins, ['https://a.com', 'https://b.com']);
});

test('redactMongoUri: hides the password', () => {
  assert.equal(redactMongoUri('mongodb+srv://bob:s3cret@cluster0.mongodb.net/db'), 'mongodb+srv://bob:***@cluster0.mongodb.net/db');
  assert.equal(redactMongoUri('mongodb://127.0.0.1/db'), 'mongodb://127.0.0.1/db');
});

test('weekStart: Monday-based, UTC', () => {
  assert.equal(weekStart(new Date('2026-12-03T10:00:00Z')).toISOString().slice(0, 10), '2026-11-30'); // Thu -> Mon
  assert.equal(weekStart(new Date('2026-12-06T23:59:00Z')).toISOString().slice(0, 10), '2026-11-30'); // Sun -> Mon
  assert.equal(weekStart(new Date('2026-11-30T00:00:00Z')).toISOString().slice(0, 10), '2026-11-30');
});

test('bucketWeekly: zero-filled, ordered, ignores out-of-range and null dates', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  const b = bucketWeekly(
    [new Date('2026-12-01'), new Date('2026-12-02'), new Date('2026-11-24'), new Date('2025-01-01'), null],
    now,
    4
  );
  assert.deepEqual(b.map((x) => x.weekStart), ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']);
  assert.deepEqual(b.map((x) => x.count), [0, 0, 1, 2]);
});

test('validate helpers', () => {
  assert.equal(isObjectId('507f1f77bcf86cd799439011'), true);
  assert.equal(isObjectId('zzz'), false);
  assert.equal(parseNumberParam(undefined, 'x'), undefined);
  assert.equal(parseNumberParam('5', 'x', { min: 0, max: 10 }), 5);
  assert.throws(() => parseNumberParam('abc', 'x'), HttpError);
  assert.throws(() => parseNumberParam('11', 'x', { max: 10 }), HttpError);
  assert.throws(() => parseNumberParam('1.5', 'x', { integer: true }), HttpError);
  assert.equal(requireString('  hi ', 'n'), 'hi');
  assert.throws(() => requireString(5, 'n'), HttpError);
  assert.throws(() => requireString('  ', 'n'), HttpError);
  assert.throws(() => requireString('x'.repeat(11), 'n', { max: 10 }), HttpError);
});

test('stripHtml: inline tags leave no stray gap before punctuation', () => {
  assert.equal(stripHtml('Build <strong>APIs</strong>. Freshers <b>welcome</b>!'), 'Build APIs. Freshers welcome!');
  assert.equal(stripHtml('<p>One</p><p>Two</p>'), 'One\nTwo');
});
