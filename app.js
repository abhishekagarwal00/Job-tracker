const express = require('express');
const path = require('path');

const jobsRouter = require('./routes/jobs');
const resumesRouter = require('./routes/resumes');
const analyticsRouter = require('./routes/analytics');
const systemRouter = require('./routes/system');
const requireDb = require('./middleware/requireDb');
const { securityHeaders, corsMiddleware } = require('./middleware/security');
const { notFound, errorHandler } = require('./middleware/errorHandler');

/** Builds the Express app (no listening, no DB connection) so tests can mount it directly. */
function createApp({ corsOrigins = [] } = {}) {
  const app = express();
  app.disable('x-powered-by');

  app.use(securityHeaders);
  app.use(corsMiddleware(corsOrigins));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'ignore', index: 'index.html' }));

  app.use('/api', systemRouter); // /health, /sources, /fetch-runs
  app.use('/api/jobs', requireDb, jobsRouter);
  app.use('/api/resumes', requireDb, resumesRouter);
  app.use('/api/analytics', requireDb, analyticsRouter);

  app.use('/api', notFound);
  app.use(errorHandler);
  return app;
}

module.exports = { createApp };
