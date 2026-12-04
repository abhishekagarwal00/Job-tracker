const mongoose = require('mongoose');
const { createLogger } = require('../utils/logger');
const { redactMongoUri } = require('./env');

const log = createLogger('db');

// Fail fast instead of Mongoose's default 30s hang when Mongo is unreachable.
const CONNECT_OPTIONS = { serverSelectionTimeoutMS: 5000 };

/** True when Mongoose has an open connection (readyState 1). */
function isDbReady() {
  return mongoose.connection.readyState === 1;
}

let listenersAttached = false;
function attachListeners() {
  if (listenersAttached) return;
  listenersAttached = true;
  mongoose.connection.on('disconnected', () => log.warn('disconnected (driver will auto-reconnect)'));
  mongoose.connection.on('reconnected', () => log.info('reconnected'));
  mongoose.connection.on('error', (err) => log.error(`connection error: ${err.message}`));
}

/**
 * Connects to MongoDB, retrying with capped exponential backoff.
 * Resolves true on success. With maxAttempts = Infinity it keeps trying
 * (used by the web server so the API can come up and report 503 meanwhile).
 * Resolves false if maxAttempts is exhausted — it never calls process.exit.
 */
async function connectDB(uri, { maxAttempts = 5, baseDelayMs = 1000, maxDelayMs = 15000 } = {}) {
  attachListeners();
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await mongoose.connect(uri, CONNECT_OPTIONS);
      log.info(`connected -> ${redactMongoUri(uri)}`);
      return true;
    } catch (err) {
      log.error(`connection attempt ${attempt} failed: ${err.message}`);
      if (attempt === maxAttempts) return false;
      const delay = Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  return false;
}

async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
}

module.exports = { connectDB, disconnectDB, isDbReady };
