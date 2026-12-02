/**
 * NarcoTest Vision (NTV) — Express Backend & Cryptographic Evidence Lock Engine
 *
 * Public Endpoints (No Login Required):
 * - GET  /api/evidence            (Retrieves evidence summaries in reverse chronological order)
 * - GET  /api/evidence/:id/verify (Recomputes canonical SHA-256 & prev_hash chain continuity)
 * - GET  /api/auth/me             (Checks current session cookie status)
 * - POST /api/auth/login          (Authenticates provisioned IIITL operator, sets HttpOnly cookie)
 * - POST /api/auth/logout         (Deletes session and clears cookie)
 *
 * Admin Endpoint (Requires x-admin-secret header):
 * - POST /api/admin/users         (Provision/update an IIITL operator account)
 *
 * Protected Operator Endpoints (401 if not logged in):
 * - POST /api/verify-kit          (Step 0 Gemini Vision AI Kit Verification)
 * - POST /api/lock                (Server-side CIEDE2000 math, 4-frame continuity, prev_hash chain, SHA-256 seal)
 *
 * HARD PROHIBITIONS:
 * - 405 Method Not Allowed on PUT, PATCH, DELETE strictly for /api/evidence and /api/lock.
 * - NO file upload endpoints (JSON Base64 JPEG payloads only from live camera stream).
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const path = require('path');
const {
  GENESIS_HASH,
  initDatabase,
  ensureReady,
  upsertUser,
  getUserByEmail,
  createSession,
  getSession,
  deleteSession,
  insertKitVerification,
  getKitVerificationById,
  getLatestEvidenceHash,
  insertEvidenceRecord,
  getAllEvidenceRecords,
  getEvidenceRecordById,
  getPrecedingEvidenceRecord
} = require('./db');
const { analyzeThreeFramesFromJpegs } = require('./services/colorService');
const {
  verifyKitPhoto,
  verifyFrameContinuity,
  ALLOWED_STATUSES,
  ALLOWED_CONTINUITY_STATUSES
} = require('./services/kitVerificationService');
const {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  normalizeAndValidateEmail,
  hashPassword,
  verifyPassword,
  parseCookies
} = require('./services/authService');

const app = express();
const PORT = process.env.PORT || 3000;

// Initialize database connection and schema on startup
initDatabase().catch((err) => {
  console.error('[DB] Startup initialization error:', err);
});

app.use(cors());
// 12MB payload limit to accommodate kit photo + three Base64 JPEG frame strings
app.use(express.json({ limit: '12mb' }));

/* =============================================================================
   Hard Prohibition Enforcement: Forbid Mutating Routes on Evidence Records
   Scoped strictly to /api/evidence and /api/lock (does NOT block /api/auth or /api/admin).
   ============================================================================= */
function forbidEvidenceMutation(req, res, next) {
  if (['PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    return res.status(405).json({
      error: 'Method Not Allowed — Evidence records are immutable and append-only.'
    });
  }
  next();
}

app.use('/api/evidence', forbidEvidenceMutation);
app.use('/api/lock', forbidEvidenceMutation);

// Serve static frontend assets (zero build toolchain, pure Vanilla HTML/CSS/JS)
app.use(express.static(path.join(__dirname, '..', 'public')));

function isValidJpegDataUrl(value) {
  if (typeof value !== 'string' || !value.startsWith('data:image/jpeg;base64,')) {
    return false;
  }
  const base64Body = value.slice('data:image/jpeg;base64,'.length).trim();
  return base64Body.length > 0;
}

function setSessionCookie(res, req, token) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res, req) {
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https';
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (isHttps) parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

async function resolveSessionFromRequest(req) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies[SESSION_COOKIE_NAME] || null;

  if (!token) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim() || null;
    }
  }

  if (!token) return null;

  const session = await getSession(token);
  if (!session) return null;

  if (Date.now() > Date.parse(session.expires_at)) {
    await deleteSession(token).catch(() => {});
    return null;
  }

  return session;
}

/**
 * Middleware: Ensures request has a valid authenticated operator session.
 */
async function requireAuth(req, res, next) {
  try {
    await ensureReady();
    const session = await resolveSessionFromRequest(req);
    if (!session) {
      return res.status(401).json({
        error: 'Operator authentication required. Please sign in to perform kit verification and evidence locking.'
      });
    }
    req.user = {
      email: session.email,
      full_name: session.full_name,
      token: session.token
    };
    next();
  } catch (err) {
    console.error('[Auth] Session validation error:', err);
    return res.status(500).json({ error: 'Authentication verification failed.' });
  }
}

/**
 * Cryptographic Integrity & Canonical Hashing Protocol (Phase 2)
 * Strictly deterministic pipe-delimited canonical string (zero spaces around '|'):
 * case_id|prev_hash|uploaded_by|ai_verification_status|ai_continuity_status|frame_1|frame_2|frame_3|delta_e_pre(4dp)|delta_e(4dp)|matched_result|gps_lat(6dp)|gps_lng(6dp)|server_timestamp
 *
 * @param {Object} record
 * @returns {string} SHA-256 hex digest (64 characters)
 */
function computeEvidenceHash(record) {
  const aiStatus = ALLOWED_STATUSES.has(String(record.ai_verification_status || ''))
    ? String(record.ai_verification_status)
    : 'inconclusive';

  const continuityStatus = ALLOWED_CONTINUITY_STATUSES.has(String(record.ai_continuity_status || ''))
    ? String(record.ai_continuity_status)
    : 'inconclusive';

  const prevHash = String(record.prev_hash || GENESIS_HASH);
  const uploadedBy = String(record.uploaded_by || 'unknown');

  const canonicalPayload = [
    String(record.case_id),
    prevHash,
    uploadedBy,
    aiStatus,
    continuityStatus,
    String(record.frame_1),
    String(record.frame_2),
    String(record.frame_3),
    Number(record.delta_e_pre).toFixed(4),
    Number(record.delta_e).toFixed(4),
    String(record.matched_result),
    Number(record.gps_lat).toFixed(6),
    Number(record.gps_lng).toFixed(6),
    String(record.server_timestamp)
  ].join('|');

  return crypto.createHash('sha256').update(canonicalPayload, 'utf8').digest('hex');
}

function generateCaseId() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const dateStr = `${year}${month}${day}`;
  const randomSuffix = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `NTV-${dateStr}-${randomSuffix}`;
}

function generateVerificationId() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  const randomSuffix = crypto.randomBytes(4).toString('hex').toUpperCase();
  return `KIT-${year}${month}${day}-${randomSuffix}`;
}

/* =============================================================================
   Admin Provisioning & Operator Authentication Endpoints
   ============================================================================= */

/**
 * POST /api/admin/users
 * Protected by x-admin-secret matching process.env.ADMIN_SECRET.
 * Registers or updates an authorized IIITL operator account.
 */
app.post('/api/admin/users', async (req, res) => {
  try {
    await ensureReady();
    const configuredSecret = (process.env.ADMIN_SECRET || '').trim();
    if (!configuredSecret) {
      return res.status(503).json({ error: 'ADMIN_SECRET is not configured on the server.' });
    }

    const providedSecret = String(req.headers['x-admin-secret'] || '');
    const expectedBuf = Buffer.from(configuredSecret, 'utf8');
    const providedBuf = Buffer.from(providedSecret, 'utf8');
    const secretValid =
      expectedBuf.length === providedBuf.length &&
      crypto.timingSafeEqual(expectedBuf, providedBuf);

    if (!secretValid) {
      return res.status(401).json({ error: 'Unauthorized admin request.' });
    }

    const { email, full_name, password } = req.body || {};
    const emailCheck = normalizeAndValidateEmail(email);
    if (!emailCheck.valid) {
      return res.status(400).json({ error: emailCheck.error });
    }

    if (typeof full_name !== 'string' || !full_name.trim()) {
      return res.status(400).json({ error: 'full_name is required.' });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'password must be at least 6 characters.' });
    }

    const password_hash = hashPassword(password);
    const created_at = new Date().toISOString();

    await upsertUser({
      email: emailCheck.email,
      full_name: full_name.trim(),
      password_hash,
      created_at
    });

    return res.status(201).json({
      ok: true,
      email: emailCheck.email,
      full_name: full_name.trim(),
      created_at
    });
  } catch (err) {
    console.error('[API] POST /api/admin/users error:', err);
    return res.status(500).json({ error: 'Failed to provision operator user' });
  }
});

/**
 * POST /api/auth/login
 * Validates IIITL email regex + scrypt password against users table.
 * Creates 24h session and sets HttpOnly SameSite=Lax cookie.
 */
app.post('/api/auth/login', async (req, res) => {
  try {
    await ensureReady();
    const { email, password } = req.body || {};
    const emailCheck = normalizeAndValidateEmail(email);
    if (!emailCheck.valid) {
      return res.status(401).json({ error: emailCheck.error });
    }

    if (typeof password !== 'string' || !password) {
      return res.status(401).json({ error: 'Password is required.' });
    }

    const user = await getUserByEmail(emailCheck.email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid operator email or password.' });
    }

    const token = crypto.randomBytes(32).toString('hex');
    const created_at = new Date().toISOString();
    const expires_at = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    await createSession({
      token,
      email: user.email,
      full_name: user.full_name,
      created_at,
      expires_at
    });

    setSessionCookie(res, req, token);

    return res.status(200).json({
      authenticated: true,
      email: user.email,
      full_name: user.full_name,
      expires_at
    });
  } catch (err) {
    console.error('[API] POST /api/auth/login error:', err);
    return res.status(500).json({ error: 'Failed to authenticate operator' });
  }
});

/**
 * GET /api/auth/me
 * Returns { authenticated: true, email, full_name } or { authenticated: false }.
 */
app.get('/api/auth/me', async (req, res) => {
  try {
    await ensureReady();
    const session = await resolveSessionFromRequest(req);
    if (!session) {
      return res.status(200).json({ authenticated: false });
    }
    return res.status(200).json({
      authenticated: true,
      email: session.email,
      full_name: session.full_name
    });
  } catch (err) {
    console.error('[API] GET /api/auth/me error:', err);
    return res.status(200).json({ authenticated: false });
  }
});

/**
 * POST /api/auth/logout
 * Deletes session from sessions table and clears cookie.
 */
app.post('/api/auth/logout', async (req, res) => {
  try {
    await ensureReady();
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[SESSION_COOKIE_NAME];
    if (token) {
      await deleteSession(token);
    }
    clearSessionCookie(res, req);
    return res.status(200).json({ ok: true, authenticated: false });
  } catch (err) {
    console.error('[API] POST /api/auth/logout error:', err);
    return res.status(500).json({ error: 'Failed to log out' });
  }
});

/* =============================================================================
   Protected Operator Capture & Lock Endpoints
   ============================================================================= */

/**
 * POST /api/verify-kit (Protected: 401 if not logged in)
 */
app.post('/api/verify-kit', requireAuth, async (req, res) => {
  try {
    const { kit_photo } = req.body || {};

    if (!isValidJpegDataUrl(kit_photo)) {
      return res.status(400).json({
        error: 'Missing or invalid kit_photo (must start with data:image/jpeg;base64,)'
      });
    }

    const aiResult = await verifyKitPhoto(kit_photo);
    const verification_id = generateVerificationId();
    const created_at = new Date().toISOString();

    const verificationRecord = {
      verification_id,
      email: req.user.email,
      kit_photo,
      ai_verification_status: aiResult.ai_verification_status,
      ai_detected_object: aiResult.ai_detected_object,
      ai_reason: aiResult.ai_reason,
      ai_confidence: aiResult.ai_confidence,
      created_at
    };

    await insertKitVerification(verificationRecord);

    return res.status(200).json({
      verification_id,
      ai_verification_status: verificationRecord.ai_verification_status,
      ai_detected_object: verificationRecord.ai_detected_object,
      ai_reason: verificationRecord.ai_reason,
      ai_confidence: verificationRecord.ai_confidence
    });
  } catch (err) {
    console.error('[API] POST /api/verify-kit error:', err);
    return res.status(500).json({ error: 'Internal Server Error during kit verification' });
  }
});

/**
 * POST /api/lock (Protected: 401 if not logged in)
 */
app.post('/api/lock', requireAuth, async (req, res) => {
  try {
    const { frame_1, frame_2, frame_3, gps_lat, gps_lng, verification_id } = req.body || {};

    if (!isValidJpegDataUrl(frame_1)) {
      return res.status(400).json({ error: 'Missing or invalid frame_1 (data:image/jpeg;base64, required)' });
    }
    if (!isValidJpegDataUrl(frame_2)) {
      return res.status(400).json({ error: 'Missing or invalid frame_2 (data:image/jpeg;base64, required)' });
    }
    if (!isValidJpegDataUrl(frame_3)) {
      return res.status(400).json({ error: 'Missing or invalid frame_3 (data:image/jpeg;base64, required)' });
    }
    if (gps_lat === undefined || typeof gps_lat !== 'number' || !Number.isFinite(gps_lat) || gps_lat < -90 || gps_lat > 90) {
      return res.status(400).json({ error: 'Missing or invalid gps_lat (-90 to 90 required)' });
    }
    if (gps_lng === undefined || typeof gps_lng !== 'number' || !Number.isFinite(gps_lng) || gps_lng < -180 || gps_lng > 180) {
      return res.status(400).json({ error: 'Missing or invalid gps_lng (-180 to 180 required)' });
    }

    let analysis;
    try {
      analysis = analyzeThreeFramesFromJpegs(frame_1, frame_2, frame_3);
    } catch (decodeErr) {
      return res.status(400).json({ error: `Invalid JPEG frame payload: ${decodeErr.message}` });
    }

    if (!analysis.valid) {
      return res.status(400).json({ error: analysis.reason });
    }

    let kitRecord = null;
    if (typeof verification_id === 'string' && verification_id.trim()) {
      kitRecord = await getKitVerificationById(verification_id.trim());
    }

    let ai_verification_status =
      kitRecord && ALLOWED_STATUSES.has(kitRecord.ai_verification_status)
        ? kitRecord.ai_verification_status
        : 'inconclusive';

    const kit_photo = kitRecord ? kitRecord.kit_photo : null;
    const ai_detected_object = kitRecord
      ? kitRecord.ai_detected_object
      : 'No kit verification linked';
    let ai_reason = kitRecord
      ? kitRecord.ai_reason
      : 'No authoritative kit verification record was associated with this submission.';
    const ai_confidence = kitRecord ? kitRecord.ai_confidence : null;

    // Pass 2: 4-Frame Visual Continuity Check (Anti-Bait-and-Switch)
    const continuity = await verifyFrameContinuity(kit_photo, frame_1, frame_2, frame_3);
    const ai_continuity_status = ALLOWED_CONTINUITY_STATUSES.has(continuity.ai_continuity_status)
      ? continuity.ai_continuity_status
      : 'inconclusive';
    const ai_continuity_reason = continuity.ai_continuity_reason || null;

    if (ai_verification_status === 'verified' && ai_continuity_status === 'swap_detected') {
      ai_verification_status = 'not_verified';
      ai_reason = `${ai_reason ? ai_reason + ' ' : ''}Bait-and-switch override: ${ai_continuity_reason}`;
    }

    // Authoritative operator identity & hash-chain link
    const uploaded_by = req.user.email;
    const prev_hash = await getLatestEvidenceHash();
    const case_id = generateCaseId();
    const server_timestamp = new Date().toISOString();

    const record = {
      case_id,
      frame_1,
      frame_2,
      frame_3,
      delta_e_pre: analysis.delta_e_pre,
      delta_e: analysis.delta_e,
      matched_result: analysis.matched_result,
      gps_lat,
      gps_lng,
      server_timestamp,
      kit_photo,
      ai_verification_status,
      ai_detected_object,
      ai_reason,
      ai_confidence,
      centroid_distance: analysis.centroid_distance,
      calibration_applied: analysis.calibration_applied,
      ai_continuity_status,
      ai_continuity_reason,
      uploaded_by,
      prev_hash
    };

    record.sha256_hash = computeEvidenceHash(record);

    const inserted = await insertEvidenceRecord(record);

    return res.status(201).json(inserted);
  } catch (err) {
    console.error('[API] POST /api/lock error:', err);
    return res.status(500).json({ error: 'Internal Server Error while locking evidence' });
  }
});

/* =============================================================================
   Public Read-Only Evidence Vault & Chain Verification Endpoints
   ============================================================================= */

app.get('/api/evidence', async (req, res) => {
  try {
    await ensureReady();
    const records = await getAllEvidenceRecords();
    return res.status(200).json(records);
  } catch (err) {
    console.error('[API] GET /api/evidence error:', err);
    return res.status(500).json({ error: 'Failed to retrieve evidence vault records' });
  }
});

app.get('/api/evidence/:id/verify', async (req, res) => {
  try {
    await ensureReady();
    const caseId = req.params.id;
    const storedRecord = await getEvidenceRecordById(caseId);

    if (!storedRecord) {
      return res.status(404).json({ error: `Evidence record ${caseId} not found` });
    }

    // 1. Verify row canonical SHA-256
    const computed_hash = computeEvidenceHash(storedRecord);
    const computedBuf = Buffer.from(computed_hash, 'utf8');
    const storedBuf = Buffer.from(String(storedRecord.sha256_hash || ''), 'utf8');
    const rowHashValid =
      computedBuf.length === storedBuf.length &&
      crypto.timingSafeEqual(computedBuf, storedBuf);

    // 2. Verify prev_hash chain continuity against preceding record
    const preceding = await getPrecedingEvidenceRecord(storedRecord);
    const expectedPrevHash = preceding ? String(preceding.sha256_hash || '') : GENESIS_HASH;
    const storedPrevBuf = Buffer.from(String(storedRecord.prev_hash || ''), 'utf8');
    const expectedPrevBuf = Buffer.from(expectedPrevHash, 'utf8');
    const chain_valid =
      storedPrevBuf.length === expectedPrevBuf.length &&
      crypto.timingSafeEqual(storedPrevBuf, expectedPrevBuf);

    const isVerified = rowHashValid && chain_valid;

    return res.status(200).json({
      status: isVerified ? 'VERIFIED' : 'TAMPERED',
      row_hash_valid: rowHashValid,
      chain_valid,
      expected_prev_hash: expectedPrevHash,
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

if (require.main === module) {
  initDatabase()
    .then(() => {
      app.listen(PORT, () => {
        console.log(`[NTV Server] Running at http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('[NTV Server] Failed to initialize database:', err);
      process.exit(1);
    });
}

module.exports = { app, computeEvidenceHash, generateCaseId, generateVerificationId };
