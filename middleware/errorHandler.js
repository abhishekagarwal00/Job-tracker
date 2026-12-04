const multer = require('multer');
const { createLogger } = require('../utils/logger');

const log = createLogger('http');

/** Error carrying an HTTP status; message is safe to show to API clients. */
class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
    this.expose = true;
  }
}

/** Wraps an async route handler so rejected promises reach the error middleware. */
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function notFound(req, res) {
  res.status(404).json({ error: `Not found: ${req.method} ${req.originalUrl}` });
}

function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  // Any error flagged `expose` (HttpError, or service errors like FetchInProgressError) is safe to show.
  if (err?.expose === true && Number.isInteger(err.status)) {
    return res.status(err.status).json({ error: err.message, ...(err.details ? { details: err.details } : {}) });
  }
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'File is too large' : `Upload error: ${err.message}`;
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: msg });
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Request body is not valid JSON' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'Request body is too large' });
  if (err?.name === 'ValidationError') return res.status(400).json({ error: 'Validation failed', details: Object.keys(err.errors || {}) });
  if (err?.name === 'CastError') return res.status(400).json({ error: `Invalid ${err.path || 'value'}` });
  if (err?.name === 'MongoServerSelectionError' || err?.name === 'MongoNetworkError') {
    return res.status(503).json({ error: 'Database unavailable, please retry shortly' });
  }

  // Unknown: log full detail server-side, return a generic message (no stack/secret leakage).
  log.error(`${req.method} ${req.originalUrl} -> ${err?.stack || err}`);
  return res.status(500).json({ error: 'Internal server error' });
}

module.exports = { HttpError, asyncHandler, notFound, errorHandler };
