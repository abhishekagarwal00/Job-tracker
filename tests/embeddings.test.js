const test = require('node:test');
const assert = require('node:assert/strict');
const emb = require('../services/embeddings');

// A fake extractor standing in for the ONNX pipeline (the real model needs a
// ~25MB download; see the RUN_MODEL_TESTS test below).
function fakeExtractor() {
  const calls = [];
  const fn = async (text, opts) => {
    calls.push({ text, opts });
    return { data: Float32Array.from([0.6, 0.8, 0]) };
  };
  fn.calls = calls;
  return fn;
}

test('embedText: returns the pooled vector as a plain array and requests mean pooling + normalization', async () => {
  const ex = fakeExtractor();
  emb._setExtractorForTests(ex);
  const v = await emb.embedText('hello world');
  assert.ok(Array.isArray(v));
  assert.equal(v.length, 3);
  assert.deepEqual(ex.calls[0].opts, { pooling: 'mean', normalize: true });
});

test('embedText: empty / whitespace input never reaches the model', async () => {
  const ex = fakeExtractor();
  emb._setExtractorForTests(ex);
  assert.deepEqual(await emb.embedText(''), []);
  assert.deepEqual(await emb.embedText('   '), []);
  assert.deepEqual(await emb.embedText(undefined), []);
  assert.equal(ex.calls.length, 0);
});

test('embedText: long input is truncated to 2000 chars', async () => {
  const ex = fakeExtractor();
  emb._setExtractorForTests(ex);
  await emb.embedText('a'.repeat(5000));
  assert.equal(ex.calls[0].text.length, 2000);
});

test('embedText: model load failure degrades to [] (caller falls back to keywords)', async () => {
  emb._setExtractorForTests(null);
  assert.deepEqual(await emb.embedText('anything'), []);
});

test('embedText: an inference error on one document returns [] instead of throwing', async () => {
  emb._setExtractorForTests(async () => { throw new Error('onnx exploded'); });
  assert.deepEqual(await emb.embedText('anything'), []);
});

// Opt-in: downloads/uses the real all-MiniLM-L6-v2 model.
test('REAL MODEL: 384-dim, normalized, semantically ordered', { skip: !process.env.RUN_MODEL_TESTS && 'set RUN_MODEL_TESTS=1 (needs network/model cache)', timeout: 180000 }, async () => {
  emb._setExtractorForTests(undefined);
  const a = await emb.embedText('Experienced backend engineer building REST APIs with Node.js');
  const b = await emb.embedText('We are hiring a Node.js server-side developer for API work');
  const c = await emb.embedText('Pastry chef needed for a busy bakery');
  assert.equal(a.length, 384);
  assert.ok(Math.abs(Math.hypot(...a) - 1) < 1e-3, 'unit length');
  assert.ok(emb.cosineSimilarity(a, b) > emb.cosineSimilarity(a, c));
});
