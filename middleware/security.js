const cors = require('cors');

/** Minimal hardening headers (a dependency-free subset of what helmet sets). */
function securityHeaders(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  res.removeHeader('X-Powered-By');
  next();
}

/** CORS only for explicitly allowed origins; same-origin dashboard needs none. */
function corsMiddleware(origins) {
  if (!origins || origins.length === 0) return (req, res, next) => next();
  return cors({ origin: origins });
}

module.exports = { securityHeaders, corsMiddleware };
