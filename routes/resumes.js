const express = require('express');
const multer = require('multer');
const pdfParse = require('pdf-parse');
const router = express.Router();

const Resume = require('../models/Resume');
const { rescoreAllJobs } = require('../services/jobFetcher');
const { createAndActivateResume, MIN_TEXT_CHARS, MAX_TEXT_CHARS, MAX_RESUMES } = require('../services/resumeService');
const { getActiveResumeId, setActiveResume, clearActiveIfMatches } = require('../services/activeResume');
const { loadConfig } = require('../config/env');
const { HttpError, asyncHandler } = require('../middleware/errorHandler');
const { validateObjectIdParam, requireString } = require('../utils/validate');

router.param('id', validateObjectIdParam);

const { config } = loadConfig();

// Files are held in memory only (never written to disk) and only the extracted
// text is stored, so there is no upload directory to expose or clean up.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxResumeBytes, files: 1, fields: 5 },
});

const PDF_MAGIC = Buffer.from('%PDF-');

/** Validates that the uploaded buffer really is a PDF (extension/MIME can be spoofed; magic bytes can't be skipped). */
function assertPdf(file) {
  const nameOk = /\.pdf$/i.test(file.originalname || '');
  const mimeOk = file.mimetype === 'application/pdf';
  if (!nameOk || !mimeOk) throw new HttpError(415, 'Only PDF files are supported (.pdf, application/pdf)');
  if (!file.buffer?.length) throw new HttpError(400, 'Uploaded file is empty');
  if (!file.buffer.subarray(0, 1024).includes(PDF_MAGIC)) throw new HttpError(415, 'File content is not a valid PDF');
}

/**
 * Parses a PDF buffer to text. pdf-parse bundles an old pdf.js that misreads a
 * Buffer which is a *view* into a larger ArrayBuffer (non-zero byteOffset, as
 * produced by Node's buffer pool), failing with "bad XRef entry". Handing it a
 * fresh, exactly-sized copy avoids that.
 */
function parsePdf(buffer) {
  return pdfParse(new Uint8Array(buffer));
}

/** Strips control characters and caps length for names that came from a filename or user input. */
// eslint-disable-next-line no-control-regex -- intentionally strips control characters
const cleanName = (s) => String(s || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 100);

async function assertRoom() {
  if ((await Resume.countDocuments()) >= MAX_RESUMES) {
    throw new HttpError(409, `You can keep at most ${MAX_RESUMES} resumes. Delete one first.`);
  }
}

function assertEnoughText(text) {
  if (!text || text.trim().length < MIN_TEXT_CHARS) {
    throw new HttpError(422, `Not enough text to score against (need at least ${MIN_TEXT_CHARS} characters). Scanned/image-only PDFs have no extractable text.`);
  }
}

// GET /api/resumes — list all saved resumes (without text/embeddings) plus which one is active.
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const [resumes, activeId] = await Promise.all([Resume.find().sort({ createdAt: -1 }).lean(), getActiveResumeId()]);
    res.json({ resumes, activeResumeId: activeId, limits: { maxResumes: MAX_RESUMES, maxFileBytes: config.maxResumeBytes } });
  })
);

// GET /api/resumes/:id — full resume including extracted text (no embedding vector)
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const resume = await Resume.findById(req.params.id).select('+rawText').lean();
    if (!resume) throw new HttpError(404, 'Resume not found');
    res.json(resume);
  })
);

// POST /api/resumes/text — add a new resume from pasted text. Becomes active immediately.
router.post(
  '/text',
  asyncHandler(async (req, res) => {
    const name = requireString(req.body?.name, 'name', { max: 100 });
    const text = requireString(req.body?.text, 'text', { max: MAX_TEXT_CHARS });
    assertEnoughText(text);
    await assertRoom();

    res.status(201).json(await createAndActivateResume({ name, text, source: 'text' }));
  })
);

// POST /api/resumes/upload — add a new resume from a PDF (field name: resume). Becomes active.
router.post(
  '/upload',
  upload.single('resume'),
  asyncHandler(async (req, res) => {
    if (!req.file) throw new HttpError(400, 'No file uploaded (field name: resume)');
    assertPdf(req.file);
    await assertRoom();

    let parsed;
    try {
      parsed = await parsePdf(req.file.buffer);
    } catch {
      throw new HttpError(422, 'Could not read this PDF. It may be corrupted or password-protected.');
    }
    assertEnoughText(parsed.text);

    const fileName = cleanName(req.file.originalname);
    const name = cleanName(req.body?.name) || fileName.replace(/\.pdf$/i, '') || 'Resume';
    res.status(201).json(
      await createAndActivateResume({
        name,
        text: parsed.text,
        source: 'pdf',
        fileName,
        fileSize: req.file.size,
        pageCount: parsed.numpages || 0,
      })
    );
  })
);

// PATCH /api/resumes/:id — rename
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const name = requireString(req.body?.name, 'name', { max: 100 });
    const resume = await Resume.findByIdAndUpdate(req.params.id, { name }, { new: true }).lean();
    if (!resume) throw new HttpError(404, 'Resume not found');
    res.json(resume);
  })
);

// POST /api/resumes/:id/activate — switch which resume scores your jobs.
// Fast: job embeddings are already cached, so this is just vector math.
router.post(
  '/:id/activate',
  asyncHandler(async (req, res) => {
    const resume = await Resume.findById(req.params.id).select('_id');
    if (!resume) throw new HttpError(404, 'Resume not found');

    await setActiveResume(resume._id);
    const { updated } = await rescoreAllJobs();
    res.json({ activeResumeId: String(resume._id), rescored: updated });
  })
);

// DELETE /api/resumes/:id
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const resume = await Resume.findByIdAndDelete(req.params.id);
    if (!resume) throw new HttpError(404, 'Resume not found');

    // If the deleted resume was active, clear the pointer — jobs keep their
    // last scores until another resume is activated (avoids surprise wipes).
    await clearActiveIfMatches(resume._id);
    res.json({ message: 'Deleted' });
  })
);

module.exports = router;
module.exports.assertPdf = assertPdf;
module.exports.parsePdf = parsePdf;
