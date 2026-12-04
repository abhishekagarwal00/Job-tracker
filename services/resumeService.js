const Resume = require('../models/Resume');
const { embedText } = require('./embeddings');
const { findSkills } = require('./matcher');
const { setActiveResume } = require('./activeResume');
const { rescoreAllJobs } = require('./jobFetcher');

const MIN_TEXT_CHARS = 50;
const MAX_TEXT_CHARS = 100000;
const MAX_RESUMES = 20;

/**
 * Single code path for "add a resume": derive metadata + skills, embed once,
 * persist, make it active, and rescore all jobs. Shared by paste and PDF upload.
 */
async function createAndActivateResume({ name, text, source, fileName = '', fileSize = 0, pageCount = 0 }) {
  const clean = text.slice(0, MAX_TEXT_CHARS);
  const embedding = await embedText(clean);
  const resume = await Resume.create({
    name,
    rawText: clean,
    skills: findSkills(clean),
    source,
    fileName,
    fileSize,
    pageCount,
    wordCount: clean.split(/\s+/).filter(Boolean).length,
    embedding,
  });
  await setActiveResume(resume._id);
  const { updated } = await rescoreAllJobs();

  const { rawText: _rawText, embedding: _e, ...publicFields } = resume.toObject();
  return { resume: { ...publicFields, hasEmbedding: embedding.length > 0 }, rescored: updated };
}

module.exports = { createAndActivateResume, MIN_TEXT_CHARS, MAX_TEXT_CHARS, MAX_RESUMES };
