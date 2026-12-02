/**
 * NarcoTest Vision (NTV) — Operator Authentication & Scrypt Password Helpers
 */

const crypto = require('crypto');

const ALLOWED_EMAIL_REGEX = /^l(it|cs|ci|cb)2025(00[1-9]|0[1-5][0-9]|060)@iiitl\.ac\.in$/;
const SESSION_COOKIE_NAME = 'ntv_session';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Normalizes and validates an IIITL operator email address.
 * Allowed: lit/lcs/lci/lcb + 2025001..2025060 @iiitl.ac.in
 */
function normalizeAndValidateEmail(email) {
  if (typeof email !== 'string') {
    return { valid: false, error: 'Email is required.' };
  }
  const normalized = email.trim().toLowerCase();
  if (!ALLOWED_EMAIL_REGEX.test(normalized)) {
    return {
      valid: false,
      error: 'Email must match an authorized IIITL operator ID (l{it|cs|ci|cb}2025001–060@iiitl.ac.in).'
    };
  }
  return { valid: true, email: normalized };
}

/**
 * Hashes a plaintext password using salted crypto.scryptSync (salt:hash).
 */
function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 6) {
    throw new Error('Password must be at least 6 characters.');
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verifies a plaintext password against a stored "salt:hash" using timingSafeEqual.
 */
function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || typeof storedHash !== 'string') {
    return false;
  }
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;

  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  try {
    const derived = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(expectedHex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Parses cookies from the incoming HTTP Cookie header.
 */
function parseCookies(cookieHeader) {
  const cookies = {};
  if (typeof cookieHeader !== 'string' || !cookieHeader) return cookies;

  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx < 0) continue;
    const key = pair.slice(0, eqIdx).trim();
    const val = pair.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

module.exports = {
  ALLOWED_EMAIL_REGEX,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  normalizeAndValidateEmail,
  hashPassword,
  verifyPassword,
  parseCookies
};
