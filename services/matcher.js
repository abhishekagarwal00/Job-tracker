// Resume <-> job description scoring.
//
// Primary signal: cosine similarity between precomputed sentence embeddings
// (see services/embeddings.js) — this captures genuine semantic overlap, so
// "led a team of engineers" and "managed a software team" score as similar
// even with no shared keywords.
//
// Secondary signal: overlap on a curated list of recognizable tech/skill
// keywords — kept because it's precise and gives the user an interpretable
// "why did this score well" list, which pure embeddings can't provide.
//
// Fallback: if embeddings aren't available for either document (model failed
// to load, or a legacy record predates this feature), scoring degrades
// gracefully to plain TF-based cosine similarity so the app still works.

const { cosineSimilarity: embeddingCosine } = require('./embeddings');
const { escapeRegex } = require('../utils/text');

const STOPWORDS = new Set(
  (
    'a an the and or but if then else for while with without of to in on at ' +
    'by from as is are was were be been being this that these those it its ' +
    'you your we our they their he she his her i me my will would can could ' +
    'should must shall may might have has had do does did not no yes about ' +
    'into over under again further out up down job role team work years ' +
    'experience required requirements responsibilities skills strong good ' +
    'plus etc using use used per most also company looking ideal candidate'
  ).split(/\s+/)
);

const SKILL_DICTIONARY = [
  'javascript', 'typescript', 'python', 'java', 'c++', 'c#', 'go', 'golang',
  'rust', 'ruby', 'php', 'kotlin', 'swift', 'scala', 'sql', 'nosql',
  'react', 'reactjs', 'angular', 'vue', 'nextjs', 'node', 'nodejs', 'express',
  'django', 'flask', 'fastapi', 'spring', 'springboot', 'rails',
  'mongodb', 'postgresql', 'postgres', 'mysql', 'redis', 'elasticsearch',
  'docker', 'kubernetes', 'aws', 'azure', 'gcp', 'terraform', 'ansible',
  'ci/cd', 'jenkins', 'github actions', 'git', 'linux',
  'machine learning', 'deep learning', 'nlp', 'tensorflow', 'pytorch',
  'data structures', 'algorithms', 'system design', 'microservices',
  'rest', 'graphql', 'grpc', 'kafka', 'rabbitmq', 'websocket',
  'html', 'css', 'tailwind', 'sass', 'webpack', 'vite',
  'agile', 'scrum', 'testing', 'jest', 'pytest', 'selenium', 'playwright',
];

function tokenize(text) {
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9+#./\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function termFrequency(tokens) {
  const tf = {};
  for (const t of tokens) tf[t] = (tf[t] || 0) + 1;
  return tf;
}

function tfCosineSimilarity(resumeText, jobText) {
  const tfA = termFrequency(tokenize(resumeText));
  const tfB = termFrequency(tokenize(jobText));
  const keys = new Set([...Object.keys(tfA), ...Object.keys(tfB)]);

  let dot = 0;
  let magA = 0;
  let magB = 0;
  for (const k of keys) {
    const a = tfA[k] || 0;
    const b = tfB[k] || 0;
    dot += a * b;
    magA += a * a;
    magB += b * b;
  }
  if (magA === 0 || magB === 0) return 0;
  return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

// Word-boundary match so short tokens like "go" or "r" don't false-positive
// inside unrelated words (e.g. "go" inside "MongoDB").
function containsSkill(lowerText, skill) {
  const pattern = new RegExp(`(?<![a-z0-9])${escapeRegex(skill)}(?![a-z0-9])`, 'i');
  return pattern.test(lowerText);
}

function findSkillOverlap(resumeText, jobText) {
  const rLower = resumeText.toLowerCase();
  const jLower = jobText.toLowerCase();
  return SKILL_DICTIONARY.filter(
    (skill) => containsSkill(rLower, skill) && containsSkill(jLower, skill)
  );
}

// Blend weights. Embeddings are trusted more heavily (70/30) since they
// capture meaning, not just shared words; the TF fallback is weighted evenly
// with the skill list (50/50) since plain word-overlap alone is a weaker signal.
const WEIGHTS = { embeddings: 0.7, keywords: 0.5 };
// The skill-overlap ratio saturates once 6 dictionary skills are shared.
const SKILL_SATURATION = 6;

/** Skills from the dictionary that appear in a piece of text. */
function findSkills(text) {
  const lower = (text || '').toLowerCase();
  return SKILL_DICTIONARY.filter((skill) => containsSkill(lower, skill));
}

/**
 * Computes every intermediate value of the score so the same numbers drive
 * both the stored 0-100 score and the user-facing explanation (no duplicated logic).
 * Returns null when there is no resume text.
 */
function computeScoreParts({ resumeText, resumeEmbedding = [], jobText, jobEmbedding = [] }) {
  if (!resumeText || !resumeText.trim()) return null;
  if (!jobText || !jobText.trim()) {
    return { empty: true, score: 0, method: 'none', skillOverlap: [], skillRatio: 0, topicalSim: 0, topicalWeight: 0, skillWeight: 0 };
  }

  const skillOverlap = findSkillOverlap(resumeText, jobText);
  const skillRatio = skillOverlap.length === 0 ? 0 : skillOverlap.length / Math.max(SKILL_SATURATION, skillOverlap.length);

  const haveEmbeddings = resumeEmbedding.length > 0 && jobEmbedding.length > 0;
  const method = haveEmbeddings ? 'embeddings' : 'keywords';
  const topicalSim = haveEmbeddings
    ? Math.max(0, embeddingCosine(resumeEmbedding, jobEmbedding))
    : tfCosineSimilarity(resumeText, jobText);

  const topicalWeight = WEIGHTS[method];
  const skillWeight = 1 - topicalWeight;
  const blended = topicalSim * topicalWeight + Math.min(skillRatio, 1) * skillWeight;
  const score = Math.round(Math.min(Math.max(blended, 0), 1) * 100);

  return { empty: false, score, method, skillOverlap, skillRatio, topicalSim, topicalWeight, skillWeight };
}

/**
 * Score a job description against a resume.
 *
 * @param {object} params
 * @param {string} params.resumeText
 * @param {number[]} [params.resumeEmbedding] - precomputed, from services/embeddings.js
 * @param {string} params.jobText
 * @param {number[]} [params.jobEmbedding] - precomputed, from services/embeddings.js
 * @returns {{ score: number|null, matchedKeywords: string[], method: 'embeddings'|'keywords'|'none' }}
 */
function scoreJobAgainstResume(params) {
  const parts = computeScoreParts(params);
  if (!parts) return { score: null, matchedKeywords: [], method: 'none' };
  if (parts.empty) return { score: 0, matchedKeywords: [], method: 'none' };
  return { score: parts.score, matchedKeywords: parts.skillOverlap, method: parts.method };
}

const TOP_KEYWORD_COUNT = 12;

/**
 * Most frequent meaningful terms in the job text. tokenize() (used by the TF
 * fallback score) keeps trailing punctuation such as "docker." — that is left
 * untouched so existing scores don't shift — so terms are cleaned here for display.
 */
function topJobKeywords(jobText, limit = TOP_KEYWORD_COUNT) {
  const cleaned = tokenize(jobText)
    .map((t) => t.replace(/^[./]+|[./]+$/g, ''))
    .filter((t) => t.length > 2 && !/^\d+$/.test(t) && !STOPWORDS.has(t));
  const tf = termFrequency(cleaned);
  return Object.entries(tf)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([term]) => term);
}

const pct = (x) => Math.round(x * 100);

/**
 * Builds a user-facing breakdown of a score. Everything here is derived from
 * the same inputs as the score — nothing is invented: matched/missing skills
 * come from the dictionary lookup against the two texts, and the explanation
 * restates the actual numbers.
 */
function explainMatch(params) {
  const parts = computeScoreParts(params);
  if (!parts) {
    return { available: false, reason: 'No active resume. Add or activate a resume to see a match breakdown.' };
  }
  if (parts.empty) {
    return { available: false, reason: 'This posting has no description text to compare against.' };
  }

  const { resumeText, jobText } = params;
  const jobSkills = findSkills(jobText);
  const resumeSkills = new Set(findSkills(resumeText));
  const matchedSkills = parts.skillOverlap;
  const missingSkills = jobSkills.filter((s) => !resumeSkills.has(s));

  const resumeLower = resumeText.toLowerCase();
  const jobKeywords = topJobKeywords(jobText).map((term) => ({
    term,
    inResume: containsSkill(resumeLower, term),
  }));

  const semanticLabel = parts.method === 'embeddings' ? 'Semantic similarity (embeddings)' : 'Text similarity (TF cosine fallback)';
  const topicalPoints = Math.round(parts.topicalSim * parts.topicalWeight * 100);
  const skillPoints = Math.round(Math.min(parts.skillRatio, 1) * parts.skillWeight * 100);

  const lines = [
    `${semanticLabel} is ${pct(parts.topicalSim)}%, weighted ${pct(parts.topicalWeight)}% of the score (≈${topicalPoints} points).`,
    jobSkills.length === 0
      ? 'No skills from the tracked skill list were found in this posting, so the skill component is 0.'
      : `${matchedSkills.length} of ${jobSkills.length} tracked skills in the posting also appear in your resume; the skill component reaches its maximum at ${SKILL_SATURATION} shared skills, giving ${pct(Math.min(parts.skillRatio, 1))}% weighted ${pct(parts.skillWeight)}% (≈${skillPoints} points).`,
  ];
  if (parts.method === 'keywords') {
    lines.push('The embedding model was not available for this comparison, so a plain word-overlap fallback was used.');
  }
  lines.push('This score measures how similar the texts are. It is not a prediction of hiring outcome.');

  return {
    available: true,
    score: parts.score,
    method: parts.method,
    components: [
      { name: semanticLabel, similarity: pct(parts.topicalSim), weight: pct(parts.topicalWeight), points: topicalPoints },
      { name: 'Skill overlap', similarity: pct(Math.min(parts.skillRatio, 1)), weight: pct(parts.skillWeight), points: skillPoints },
    ],
    matchedSkills,
    missingSkills,
    jobKeywords,
    explanation: lines,
  };
}

module.exports = {
  scoreJobAgainstResume,
  explainMatch,
  computeScoreParts,
  findSkills,
  topJobKeywords,
  tokenize,
  findSkillOverlap,
  tfCosineSimilarity,
  SKILL_DICTIONARY,
  WEIGHTS,
  SKILL_SATURATION,
};
