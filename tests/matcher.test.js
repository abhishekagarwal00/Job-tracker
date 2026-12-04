const test = require('node:test');
const assert = require('node:assert/strict');
const { cosineSimilarity } = require('../services/embeddings');
const m = require('../services/matcher');

const unit = (n, i) => Array.from({ length: n }, (_, k) => (k === i ? 1 : 0));

test('cosineSimilarity: identical vectors = 1, orthogonal = 0, opposite = -1', () => {
  assert.equal(cosineSimilarity([1, 2, 3], [1, 2, 3]).toFixed(6), '1.000000');
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 0], [-1, 0]), -1);
});

test('cosineSimilarity: is scale-invariant', () => {
  assert.equal(cosineSimilarity([1, 2, 3], [2, 4, 6]).toFixed(6), '1.000000');
});

test('cosineSimilarity: degenerate inputs return 0 instead of NaN', () => {
  assert.equal(cosineSimilarity([], [1]), 0);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
  assert.equal(cosineSimilarity(null, [1]), 0);
});

test('scoring: no resume text -> null score, method none', () => {
  assert.deepEqual(m.scoreJobAgainstResume({ resumeText: '  ', jobText: 'node developer' }), {
    score: null, matchedKeywords: [], method: 'none',
  });
});

test('scoring: empty job text -> 0', () => {
  assert.equal(m.scoreJobAgainstResume({ resumeText: 'node developer', jobText: '' }).score, 0);
});

test('scoring: keyword fallback used when embeddings are missing', () => {
  const r = m.scoreJobAgainstResume({
    resumeText: 'Backend engineer with Node.js, MongoDB, Docker and AWS. Built REST APIs.',
    jobText: 'Node.js developer with MongoDB, Kubernetes and AWS experience. REST APIs, Docker.',
  });
  assert.equal(r.method, 'keywords');
  assert.deepEqual(r.matchedKeywords, ['node', 'mongodb', 'docker', 'aws', 'rest']);
  assert.ok(r.score > 0 && r.score <= 100);
});

test('scoring: embedding path blends 70% similarity + 30% skill ratio (exact arithmetic)', () => {
  // identical embeddings -> similarity 1.0; 6 shared skills -> ratio 1.0 => 100
  const e = unit(8, 0);
  const skills = 'python django postgresql docker aws redis';
  const full = m.scoreJobAgainstResume({ resumeText: skills, resumeEmbedding: e, jobText: skills, jobEmbedding: e });
  assert.equal(full.method, 'embeddings');
  assert.equal(full.score, 100);

  // orthogonal embeddings, 6 shared skills -> 0.7*0 + 0.3*1 = 30
  const none = m.scoreJobAgainstResume({ resumeText: skills, resumeEmbedding: unit(8, 0), jobText: skills, jobEmbedding: unit(8, 1) });
  assert.equal(none.score, 30);

  // identical embeddings, zero shared skills -> 70
  const topical = m.scoreJobAgainstResume({ resumeText: 'poet and gardener', resumeEmbedding: e, jobText: 'baker of bread', jobEmbedding: e });
  assert.equal(topical.score, 70);
});

test('scoring: skill ratio saturates at 6 shared skills', () => {
  const e = unit(4, 0);
  const six = 'python django postgresql docker aws redis';
  const eight = `${six} kafka graphql`;
  const a = m.scoreJobAgainstResume({ resumeText: six, resumeEmbedding: e, jobText: six, jobEmbedding: e });
  const b = m.scoreJobAgainstResume({ resumeText: eight, resumeEmbedding: e, jobText: eight, jobEmbedding: e });
  assert.equal(a.score, b.score);
});

test('scoring: score is always an integer within 0-100', () => {
  const r = m.scoreJobAgainstResume({ resumeText: 'x y z', resumeEmbedding: [1, 1], jobText: 'a b c', jobEmbedding: [1, 1] });
  assert.ok(Number.isInteger(r.score) && r.score >= 0 && r.score <= 100);
});

test('skills: word-boundary matching avoids "go" inside "mongodb"', () => {
  assert.deepEqual(m.findSkillOverlap('I use MongoDB daily', 'mongodb required'), ['mongodb']);
  assert.ok(!m.findSkillOverlap('I use MongoDB daily', 'mongodb required').includes('go'));
  assert.ok(m.findSkills('Wrote services in Go and Rust').includes('go'));
});

test('explainMatch: unavailable without a resume or without job text', () => {
  assert.equal(m.explainMatch({ resumeText: '', jobText: 'node' }).available, false);
  assert.equal(m.explainMatch({ resumeText: 'node dev', jobText: '' }).available, false);
});

test('explainMatch: same score as scoreJobAgainstResume, components add up, no fabricated skills', () => {
  const params = {
    resumeText: 'Full stack developer: React, Node.js, MongoDB, Docker. Wrote REST APIs.',
    jobText: 'Looking for Node.js and React developer. Kubernetes, AWS and MongoDB a plus. GraphQL.',
  };
  const exp = m.explainMatch(params);
  const plain = m.scoreJobAgainstResume(params);
  assert.equal(exp.score, plain.score);
  assert.deepEqual(exp.matchedSkills, plain.matchedKeywords);

  const rLower = params.resumeText.toLowerCase();
  const jLower = params.jobText.toLowerCase();
  exp.matchedSkills.forEach((s) => { assert.ok(jLower.includes(s.split(' ')[0]) && rLower.includes(s.split(' ')[0])); });
  // missing skills are in the job but NOT in the resume
  assert.deepEqual([...exp.missingSkills].sort(), ['aws', 'graphql', 'kubernetes']);
  exp.missingSkills.forEach((s) => assert.ok(!m.findSkills(params.resumeText).includes(s)));

  const pts = exp.components.reduce((a, c) => a + c.points, 0);
  assert.ok(Math.abs(pts - exp.score) <= 1, `components (${pts}) should sum to score (${exp.score}) within rounding`);
  assert.match(exp.explanation.join(' '), /not a prediction of hiring outcome/i);
});

test('explainMatch: job keywords are cleaned and flag presence in resume', () => {
  const exp = m.explainMatch({ resumeText: 'docker expert', jobText: 'Docker docker docker. Terraform. Terraform.' });
  const docker = exp.jobKeywords.find((k) => k.term === 'docker');
  const tf = exp.jobKeywords.find((k) => k.term === 'terraform');
  assert.equal(docker.inResume, true);
  assert.equal(tf.inResume, false);
  assert.ok(exp.jobKeywords.every((k) => !/[./]$/.test(k.term)));
});

test('explainMatch: mentions the fallback when embeddings are unavailable', () => {
  const exp = m.explainMatch({ resumeText: 'node dev', jobText: 'node role' });
  assert.equal(exp.method, 'keywords');
  assert.match(exp.explanation.join(' '), /fallback/i);
});

test('regression: scores are identical to the ORIGINAL pre-upgrade formula', () => {
  // Re-implementation of the original blend, kept independent of matcher internals.
  const e1 = Array.from({ length: 384 }, (_, i) => Math.sin(i));
  const e2 = Array.from({ length: 384 }, (_, i) => Math.cos(i * 0.9));
  const resumeText = 'Backend engineer Node.js MongoDB Docker AWS REST';
  const jobText = 'Node.js MongoDB Kubernetes AWS Docker REST apis';
  const overlap = m.findSkillOverlap(resumeText, jobText);
  const ratio = overlap.length / Math.max(6, overlap.length);
  const sim = Math.max(0, cosineSimilarity(e1, e2));
  const expected = Math.round(Math.min(Math.max(sim * 0.7 + Math.min(ratio, 1) * 0.3, 0), 1) * 100);
  assert.equal(m.scoreJobAgainstResume({ resumeText, resumeEmbedding: e1, jobText, jobEmbedding: e2 }).score, expected);
});
