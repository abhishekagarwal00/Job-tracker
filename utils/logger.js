// Tiny leveled logger. Keeps output greppable ("[scope] message") without
// adding a dependency. LOG_LEVEL = debug | info | warn | error (default info).
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function threshold() {
  if (process.env.NODE_ENV === 'test' && !process.env.LOG_LEVEL) return LEVELS.error + 1; // silent in tests
  return LEVELS[(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? LEVELS.info;
}

function emit(level, scope, message, meta) {
  if (LEVELS[level] < threshold()) return;
  const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${message}`;
  const out = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
  if (meta === undefined) out(line);
  else out(line, meta);
}

function createLogger(scope) {
  return {
    debug: (msg, meta) => emit('debug', scope, msg, meta),
    info: (msg, meta) => emit('info', scope, msg, meta),
    warn: (msg, meta) => emit('warn', scope, msg, meta),
    error: (msg, meta) => emit('error', scope, msg, meta),
  };
}

module.exports = { createLogger };
