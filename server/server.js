/**
 * NarcoTest Vision (NTV) — Express Backend & Cryptographic Evidence Lock Engine
 *
 * SPECIFICATION REFERENCE: README.md Section 8 & 9
 * Endpoints:
 * - POST /api/lock                (Generates case_id & timestamp, computes SHA-256 seal, commits to SQLite)
 * - GET  /api/evidence            (Retrieves evidence records in reverse chronological order)
 * - GET  /api/evidence/:id/verify (Recomputes canonical SHA-256 against stored record to verify tamper status)
 *
 * HARD PROHIBITIONS (README.md Section 3):
 * - NO PUT, PATCH, or DELETE endpoints on evidence (enforced via 405 Method Not Allowed).
 * - NO user authentication, sessions, or login screens.
 * - NO external AI/LLM API calls.
 * - NO file upload endpoints (JSON Base64 payloads only from live stream).
 */

const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const {
  initDatabase,
  insertEvidenceRecord,
  getAllEvidenceRecords,
  getEvidenceRecordById,
  createSession,
  getSession,
  deleteSession
} = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Initialize database schema on startup
initDatabase();

// Middleware
app.use(cors());
// 10MB payload limit to accommodate three Base64 JPEG frame strings
app.use(express.json({ limit: '10mb' }));

/* =============================================================================
   Hard Prohibition Enforcement: Forbid Mutating Routes on Evidence Records
   405 Method Not Allowed on PUT, PATCH, DELETE across /api/evidence and /api/lock.
   ============================================================================= */
app.use('/api/evidence', (req, res, next) => {
  if (['PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return res.status(405).json({
      error: 'Method Not Allowed — Evidence records are immutable and append-only.'
    });
  }
  next();
});

app.use('/api/lock', (req, res, next) => {
  if (['PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return res.status(405).json({
      error: 'Method Not Allowed — Evidence records are immutable and append-only.'
    });
  }
  next();
});

// Serve static frontend assets (zero build toolchain, pure Vanilla HTML/CSS/JS)
app.use(express.static(path.join(__dirname, '..', 'public')));

/**
 * Validates operator credentials:
 * - Email must be lit2025001@iiitl.ac.in through lit2025059@iiitl.ac.in (case-insensitive)
 * - Password must be exactly 'lit@123'
 */
function validateOperatorCredentials(email, password) {
  if (typeof email !== 'string' || typeof password !== 'string') {
    return { valid: false, error: 'Email and password are required.' };
  }

  const normalizedEmail = email.trim().toLowerCase();
  const match = /^lit2025(\d{3})@iiitl\.ac\.in$/.exec(normalizedEmail);
  if (!match) {
    return {
      valid: false,
      error: 'Access restricted to authorized IIITL accounts (lit2025001@iiitl.ac.in to lit2025059@iiitl.ac.in).'
    };
  }

  const rollNumber = Number.parseInt(match[1], 10);
  if (rollNumber < 1 || rollNumber > 59) {
    return {
      valid: false,
      error: 'Account ID must be between lit2025001@iiitl.ac.in and lit2025059@iiitl.ac.in.'
    };
  }

  if (password !== 'lit@123') {
    return { valid: false, error: 'Incorrect password.' };
  }

  return { valid: true, email: normalizedEmail };
}

/**
 * Extracts Bearer token from Authorization header.
 */
function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  return token || null;
}

/**
 * Middleware: Ensures request is from an authenticated operator before allowing uploads/locks.
 */
async function requireAuth(req, res, next) {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      return res.status(401).json({
        error: 'Authentication required. Please log in to upload and lock evidence.'
      });
    }

    const session = await getSession(token);
    if (!session) {
      return res.status(401).json({
        error: 'Invalid or expired session. Please log in again.'
      });
    }

    if (Date.now() > Date.parse(session.expires_at)) {
      await deleteSession(token).catch(() => {});
      return res.status(401).json({
        error: 'Session expired. Please log in again.'
      });
    }

    req.operator = { email: session.email, token: session.token };
    next();
  } catch (err) {
    console.error('[Auth] Session validation error:', err);
    return res.status(500).json({ error: 'Authentication verification failed.' });
  }
}

/**
 * 8. Cryptographic Integrity & Canonical Hashing Protocol
 * Strictly deterministic pipe-delimited canonical string to prevent formatting drift:
 * case_id|frame_1|frame_2|frame_3|delta_e_pre(4dp)|delta_e(4dp)|matched_result|gps_lat(6dp)|gps_lng(6dp)|server_timestamp|uploaded_by
 *
 * @param {Object} record
 * @returns {string} SHA-256 hex digest (64 characters)
 */
function computeEvidenceHash(record) {
  const canonicalPayload = [
    String(record.case_id),
    String(record.frame_1),
    String(record.frame_2),
    String(record.frame_3),
    Number(record.delta_e_pre).toFixed(4),
    Number(record.delta_e).toFixed(4),
    String(record.matched_result),
    Number(record.gps_lat).toFixed(6),
    Number(record.gps_lng).toFixed(6),
    String(record.server_timestamp),
    String(record.uploaded_by || 'anonymous')
  ].join('|');

  return crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

/**
 * Generates an authoritative server-side Case ID.
 * Format: NTV-YYYYMMDD-XXXXXX (README.md Section 8)
 *
 * @returns {string}
 */
function generateCaseId() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const dateStr = `${year}${month}${day}`;
  const randomSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `NTV-${dateStr}-${randomSuffix}`;
}

/* =============================================================================
   Authentication Endpoints (Required Only for Uploading / Locking Evidence)
   ============================================================================= */

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const check = validateOperatorCredentials(email, password);
    if (!check.valid) {
      return res.status(401).json({ error: check.error });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    await createSession(token, check.email, createdAt, expiresAt);

    return res.status(200).json({
      token,
      email: check.email,
      expires_at: expiresAt
    });
  } catch (err) {
    console.error('[API] POST /api/auth/login error:', err);
    return res.status(500).json({ error: 'Failed to authenticate operator' });
  }
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  return res.status(200).json({
    authenticated: true,
    email: req.operator.email
  });
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const token = extractBearerToken(req);
    if (token) {
      await deleteSession(token);
    }
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('[API] POST /api/auth/logout error:', err);
    return res.status(500).json({ error: 'Failed to log out' });
  }
});

/* =============================================================================
   REST API Endpoints (Append-Only Contract)
   ============================================================================= */

/**
 * POST /api/lock (Protected: requires valid operator login)
 * Receives: { frame_1, frame_2, frame_3, delta_e_pre, delta_e, matched_result, gps_lat, gps_lng }
 * Generates: case_id, server_timestamp, uploaded_by, sha256_hash
 * Returns: 201 Created with full locked record
 */
app.post('/api/lock', requireAuth, async (req, res) => {
  try {
    const { frame_1, frame_2, frame_3, delta_e_pre, delta_e, matched_result, gps_lat, gps_lng } = req.body;

    // Strict Request Body Validation
    if (!frame_1 || typeof frame_1 !== 'string' || !frame_1.trim()) {
      return res.status(400).json({ error: 'Missing or invalid frame_1 (Base64 JPEG string required)' });
    }
    if (!frame_2 || typeof frame_2 !== 'string' || !frame_2.trim()) {
      return res.status(400).json({ error: 'Missing or invalid frame_2 (Base64 JPEG string required)' });
    }
    if (!frame_3 || typeof frame_3 !== 'string' || !frame_3.trim()) {
      return res.status(400).json({ error: 'Missing or invalid frame_3 (Base64 JPEG string required)' });
    }
    if (delta_e_pre === undefined || typeof delta_e_pre !== 'number' || !Number.isFinite(delta_e_pre)) {
      return res.status(400).json({ error: 'Missing or invalid delta_e_pre (finite number required)' });
    }
    if (delta_e === undefined || typeof delta_e !== 'number' || !Number.isFinite(delta_e)) {
      return res.status(400).json({ error: 'Missing or invalid delta_e (finite number required)' });
    }
    if (!matched_result || typeof matched_result !== 'string' || !matched_result.trim()) {
      return res.status(400).json({ error: 'Missing or invalid matched_result' });
    }
    if (gps_lat === undefined || typeof gps_lat !== 'number' || !Number.isFinite(gps_lat) || gps_lat < -90 || gps_lat > 90) {
      return res.status(400).json({ error: 'Missing or invalid gps_lat (-90 to 90 required)' });
    }
    if (gps_lng === undefined || typeof gps_lng !== 'number' || !Number.isFinite(gps_lng) || gps_lng < -180 || gps_lng > 180) {
      return res.status(400).json({ error: 'Missing or invalid gps_lng (-180 to 180 required)' });
    }

    // Authoritative Server Telemetry Generation (Never trust client clock or ID)
    const case_id = generateCaseId();
    const server_timestamp = new Date().toISOString();

    const record = {
      case_id,
      frame_1,
      frame_2,
      frame_3,
      delta_e_pre,
      delta_e,
      matched_result,
      gps_lat,
      gps_lng,
      server_timestamp,
      uploaded_by: req.operator.email
    };

    // Compute Cryptographic SHA-256 Seal
    const sha256_hash = computeEvidenceHash(record);
    record.sha256_hash = sha256_hash;

    // Commit to SQLite (Append-Only)
    await insertEvidenceRecord(record);

    return res.status(201).json(record);
  } catch (err) {
    console.error('[API] POST /api/lock error:', err);
    return res.status(500).json({ error: 'Internal Server Error while locking evidence' });
  }
});

/**
 * GET /api/evidence
 * Retrieves all locked evidence records in reverse chronological order.
 */
app.get('/api/evidence', async (req, res) => {
  try {
    const records = await getAllEvidenceRecords();
    return res.status(200).json(records);
  } catch (err) {
    console.error('[API] GET /api/evidence error:', err);
    return res.status(500).json({ error: 'Failed to retrieve evidence vault records' });
  }
});

/**
 * GET /api/evidence/:id/verify
 * Fetches the stored record, re-computes its canonical SHA-256 hash, and performs
 * constant-time byte-for-byte comparison against stored sha256_hash.
 */
app.get('/api/evidence/:id/verify', async (req, res) => {
  try {
    const caseId = req.params.id;
    const storedRecord = await getEvidenceRecordById(caseId);

    if (!storedRecord) {
      return res.status(404).json({ error: `Evidence record ${caseId} not found` });
    }

    // Recompute hash using the exact canonical protocol
    const computed_hash = computeEvidenceHash(storedRecord);

    // Constant-time comparison (safe against differing buffer lengths)
    let isVerified = false;
    const computedBuf = Buffer.from(computed_hash, 'utf8');
    const storedBuf = Buffer.from(String(storedRecord.sha256_hash || ''), 'utf8');

    if (computedBuf.length === storedBuf.length) {
      isVerified = crypto.timingSafeEqual(computedBuf, storedBuf);
    }

    return res.status(200).json({
      status: isVerified ? 'VERIFIED' : 'TAMPERED',
      case_id: storedRecord.case_id,
      stored_hash: storedRecord.sha256_hash,
      computed_hash,
      record: storedRecord
    });
  } catch (err) {
    console.error('[API] GET /api/evidence/:id/verify error:', err);
    return res.status(500).json({ error: 'Failed to verify evidence record integrity' });
  }
});

// Start Server when invoked directly
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`[NTV Server] Running at http://localhost:${PORT}`);
  });
}

module.exports = { app, computeEvidenceHash, generateCaseId };
