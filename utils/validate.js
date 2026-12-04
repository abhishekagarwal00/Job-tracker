const mongoose = require('mongoose');
const { HttpError } = require('../middleware/errorHandler');

const isObjectId = (id) => mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === String(id);

/** Express param validator: rejects malformed ObjectIds with 400 before hitting Mongo. */
function validateObjectIdParam(req, res, next, value) {
  if (!isObjectId(value)) return next(new HttpError(400, 'Invalid id'));
  return next();
}

/** Parses an optional number query param; throws 400 if present but invalid/out of range. */
function parseNumberParam(value, name, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new HttpError(400, `${name} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max}`);
  }
  return n;
}

/** Validates a string field's type and max length; returns trimmed value. */
function requireString(value, name, { max = 1000, allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be a string`);
  const v = value.trim();
  if (!allowEmpty && !v) throw new HttpError(400, `${name} is required`);
  if (v.length > max) throw new HttpError(400, `${name} must be at most ${max} characters`);
  return v;
}

module.exports = { isObjectId, validateObjectIdParam, parseNumberParam, requireString };
