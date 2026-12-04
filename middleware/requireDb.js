const { isDbReady } = require('../config/db');

/** Short-circuits data routes with 503 while MongoDB is unavailable (instead of hanging on buffered queries). */
function requireDb(req, res, next) {
  if (isDbReady()) return next();
  return res.status(503).json({ error: 'Database unavailable, please retry shortly' });
}

module.exports = requireDb;
