/**
 * NarcoTest Vision (NTV) — Unified PostgreSQL + SQLite Persistence Layer
 *
 * - If process.env.DATABASE_URL is set, connects to PostgreSQL via pg.Pool
 *   (with ssl: { rejectUnauthorized: false } for remote cloud URLs).
 * - If process.env.DATABASE_URL is empty, falls back to local SQLite (WAL mode).
 * - 100% parameterized queries ($1, $2... for Postgres, ? for SQLite).
 */

const path = require('path');

const DB_PATH = process.env.NTV_DB_PATH || path.join(__dirname, '..', 'narcotest.db');
const GENESIS_HASH = '0'.repeat(64);

let dbMode = null; // 'postgres' | 'sqlite'
let pgPool = null;
let sqliteDb = null;
let sqliteDriver = null; // 'better-sqlite3' | 'node-sqlite' | 'sqlite3'
let initPromise = null;

/**
 * Initializes PostgreSQL (if DATABASE_URL is set) or SQLite fallback.
 * Safe to call multiple times; returns a Promise that resolves once schema is ready.
 */
function initDatabase(customSqlitePath) {
  if (initPromise && !customSqlitePath) {
    return initPromise;
  }

  initPromise = (async () => {
    const databaseUrl = (process.env.DATABASE_URL || '').trim();

    if (databaseUrl && !customSqlitePath) {
      const { Pool } = require('pg');
      const isLocal = /@(localhost|127\.0\.0\.1)(:|\/)/i.test(databaseUrl);
      const sslDisabled = /sslmode=disable/i.test(databaseUrl);

      pgPool = new Pool({
        connectionString: databaseUrl,
        ssl: !isLocal && !sslDisabled ? { rejectUnauthorized: false } : false
      });
      dbMode = 'postgres';

      await pgPool.query('SELECT 1');
      console.log('[DB] Connected to PostgreSQL via pg.Pool');
      await createPostgresSchema();
      return { mode: dbMode };
    }

    const targetPath = customSqlitePath || DB_PATH;
    dbMode = 'sqlite';

    try {
      const Database = require('better-sqlite3');
      sqliteDb = new Database(targetPath);
      sqliteDriver = 'better-sqlite3';
      sqliteDb.pragma('journal_mode = WAL');
      console.log('[DB] Connected to SQLite via better-sqlite3:', targetPath);
    } catch {
      try {
        const { DatabaseSync } = require('node:sqlite');
        sqliteDb = new DatabaseSync(targetPath);
        sqliteDriver = 'node-sqlite';
        sqliteDb.exec('PRAGMA journal_mode = WAL;');
        console.log('[DB] Connected to SQLite via node:sqlite:', targetPath);
      } catch {
        const sqlite3 = require('sqlite3').verbose();
        sqliteDb = new sqlite3.Database(targetPath);
        sqliteDriver = 'sqlite3';
        console.log('[DB] Connected to SQLite via sqlite3 fallback:', targetPath);
      }
    }

    await createSqliteSchema();
    return { mode: dbMode };
  })();

  return initPromise;
}

async function ensureReady() {
  if (!initPromise) {
    await initDatabase();
  } else {
    await initPromise;
  }
}

async function createPostgresSchema() {
  await pgPool.query(`
    CREATE TABLE IF NOT EXISTS users (
      email TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      full_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kit_verifications (
      verification_id TEXT PRIMARY KEY,
      email TEXT NOT NULL DEFAULT 'unknown',
      kit_photo TEXT NOT NULL,
      ai_verification_status TEXT NOT NULL,
      ai_detected_object TEXT,
      ai_reason TEXT,
      ai_confidence DOUBLE PRECISION,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS evidence_records (
      id SERIAL PRIMARY KEY,
      case_id TEXT NOT NULL UNIQUE,
      frame_1 TEXT NOT NULL,
      frame_2 TEXT NOT NULL,
      frame_3 TEXT NOT NULL,
      delta_e_pre DOUBLE PRECISION NOT NULL,
      delta_e DOUBLE PRECISION NOT NULL,
      matched_result TEXT NOT NULL,
      gps_lat DOUBLE PRECISION NOT NULL,
      gps_lng DOUBLE PRECISION NOT NULL,
      server_timestamp TEXT NOT NULL,
      sha256_hash TEXT NOT NULL,
      kit_photo TEXT,
      ai_verification_status TEXT NOT NULL DEFAULT 'inconclusive',
      ai_detected_object TEXT,
      ai_reason TEXT,
      ai_confidence DOUBLE PRECISION,
      centroid_distance DOUBLE PRECISION,
      calibration_applied INTEGER NOT NULL DEFAULT 0,
      ai_continuity_status TEXT NOT NULL DEFAULT 'inconclusive',
      ai_continuity_reason TEXT,
      uploaded_by TEXT NOT NULL DEFAULT 'unknown',
      prev_hash TEXT NOT NULL DEFAULT '${GENESIS_HASH}'
    );
  `);

  // Safe idempotent column migrations for existing Postgres deployments
  await pgPool.query(`
    ALTER TABLE kit_verifications ADD COLUMN IF NOT EXISTS email TEXT NOT NULL DEFAULT 'unknown';
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS kit_photo TEXT;
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS ai_verification_status TEXT NOT NULL DEFAULT 'inconclusive';
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS ai_detected_object TEXT;
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS ai_reason TEXT;
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS ai_confidence DOUBLE PRECISION;
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS centroid_distance DOUBLE PRECISION;
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS calibration_applied INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS ai_continuity_status TEXT NOT NULL DEFAULT 'inconclusive';
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS ai_continuity_reason TEXT;
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS uploaded_by TEXT NOT NULL DEFAULT 'unknown';
    ALTER TABLE evidence_records ADD COLUMN IF NOT EXISTS prev_hash TEXT NOT NULL DEFAULT '${GENESIS_HASH}';
  `);
}

function createSqliteSchema() {
  const schemaSql = `
    CREATE TABLE IF NOT EXISTS users (
      email TEXT PRIMARY KEY,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      email TEXT NOT NULL,
      full_name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kit_verifications (
      verification_id TEXT PRIMARY KEY,
      email TEXT NOT NULL DEFAULT 'unknown',
      kit_photo TEXT NOT NULL,
      ai_verification_status TEXT NOT NULL,
      ai_detected_object TEXT,
      ai_reason TEXT,
      ai_confidence REAL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS evidence_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      case_id TEXT NOT NULL UNIQUE,
      frame_1 TEXT NOT NULL,
      frame_2 TEXT NOT NULL,
      frame_3 TEXT NOT NULL,
      delta_e_pre REAL NOT NULL,
      delta_e REAL NOT NULL,
      matched_result TEXT NOT NULL,
      gps_lat REAL NOT NULL,
      gps_lng REAL NOT NULL,
      server_timestamp TEXT NOT NULL,
      sha256_hash TEXT NOT NULL,
      kit_photo TEXT,
      ai_verification_status TEXT NOT NULL DEFAULT 'inconclusive',
      ai_detected_object TEXT,
      ai_reason TEXT,
      ai_confidence REAL,
      centroid_distance REAL,
      calibration_applied INTEGER NOT NULL DEFAULT 0,
      ai_continuity_status TEXT NOT NULL DEFAULT 'inconclusive',
      ai_continuity_reason TEXT,
      uploaded_by TEXT NOT NULL DEFAULT 'unknown',
      prev_hash TEXT NOT NULL DEFAULT '${GENESIS_HASH}'
    );
  `;

  const kitMigrations = [
    { name: 'email', def: "TEXT NOT NULL DEFAULT 'unknown'" }
  ];

  const evidenceMigrations = [
    { name: 'frame_3', def: "TEXT NOT NULL DEFAULT ''" },
    { name: 'delta_e_pre', def: 'REAL NOT NULL DEFAULT 0.0' },
    { name: 'kit_photo', def: 'TEXT' },
    { name: 'ai_verification_status', def: "TEXT NOT NULL DEFAULT 'inconclusive'" },
    { name: 'ai_detected_object', def: 'TEXT' },
    { name: 'ai_reason', def: 'TEXT' },
    { name: 'ai_confidence', def: 'REAL' },
    { name: 'centroid_distance', def: 'REAL' },
    { name: 'calibration_applied', def: 'INTEGER NOT NULL DEFAULT 0' },
    { name: 'ai_continuity_status', def: "TEXT NOT NULL DEFAULT 'inconclusive'" },
    { name: 'ai_continuity_reason', def: 'TEXT' },
    { name: 'uploaded_by', def: "TEXT NOT NULL DEFAULT 'unknown'" },
    { name: 'prev_hash', def: `TEXT NOT NULL DEFAULT '${GENESIS_HASH}'` }
  ];

  if (sqliteDriver === 'better-sqlite3' || sqliteDriver === 'node-sqlite') {
    sqliteDb.exec(schemaSql);
    const migrateTable = (tableName, cols) => {
      try {
        const info = sqliteDb.prepare(`PRAGMA table_info(${tableName})`).all();
        if (info && info.length > 0) {
          const existing = info.map((c) => c.name);
          for (const col of cols) {
            if (!existing.includes(col.name)) {
              sqliteDb.exec(`ALTER TABLE ${tableName} ADD COLUMN ${col.name} ${col.def}`);
            }
          }
        }
      } catch (err) {
        console.error(`[DB] Migration warning (${tableName}):`, err.message);
      }
    };
    migrateTable('kit_verifications', kitMigrations);
    migrateTable('evidence_records', evidenceMigrations);
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    sqliteDb.serialize(() => {
      sqliteDb.exec('PRAGMA journal_mode = WAL;');
      sqliteDb.exec(schemaSql, (err) => {
        if (err) return reject(err);
        const migrateAsync = (tableName, cols, cb) => {
          sqliteDb.all(`PRAGMA table_info(${tableName})`, [], (infoErr, rows) => {
            if (!infoErr && rows) {
              const existing = rows.map((c) => c.name);
              for (const col of cols) {
                if (!existing.includes(col.name)) {
                  sqliteDb.run(`ALTER TABLE ${tableName} ADD COLUMN ${col.name} ${col.def}`);
                }
              }
            }
            cb();
          });
        };
        migrateAsync('kit_verifications', kitMigrations, () => {
          migrateAsync('evidence_records', evidenceMigrations, () => resolve());
        });
      });
    });
  });
}

function sqliteRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    if (sqliteDriver === 'better-sqlite3' || sqliteDriver === 'node-sqlite') {
      try {
        const info = sqliteDb.prepare(sql).run(...params);
        resolve(info);
      } catch (err) {
        reject(err);
      }
    } else {
      sqliteDb.run(sql, params, function (err) {
        if (err) return reject(err);
        resolve({ lastInsertRowid: this.lastID, changes: this.changes });
      });
    }
  });
}

function sqliteGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    if (sqliteDriver === 'better-sqlite3' || sqliteDriver === 'node-sqlite') {
      try {
        const row = sqliteDb.prepare(sql).get(...params);
        resolve(row ? { ...row } : null);
      } catch (err) {
        reject(err);
      }
    } else {
      sqliteDb.get(sql, params, (err, row) => {
        if (err) return reject(err);
        resolve(row ? { ...row } : null);
      });
    }
  });
}

function sqliteAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    if (sqliteDriver === 'better-sqlite3' || sqliteDriver === 'node-sqlite') {
      try {
        const rows = sqliteDb.prepare(sql).all(...params);
        resolve(rows.map((r) => ({ ...r })));
      } catch (err) {
        reject(err);
      }
    } else {
      sqliteDb.all(sql, params, (err, rows) => {
        if (err) return reject(err);
        resolve((rows || []).map((r) => ({ ...r })));
      });
    }
  });
}

/* =============================================================================
   Users & Sessions Queries
   ============================================================================= */

async function upsertUser({ email, full_name, password_hash, created_at }) {
  await ensureReady();
  const params = [String(email), String(full_name), String(password_hash), String(created_at)];

  if (dbMode === 'postgres') {
    await pgPool.query(
      `INSERT INTO users (email, full_name, password_hash, created_at)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         password_hash = EXCLUDED.password_hash`,
      params
    );
  } else {
    await sqliteRun(
      `INSERT INTO users (email, full_name, password_hash, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (email) DO UPDATE SET
         full_name = excluded.full_name,
         password_hash = excluded.password_hash`,
      params
    );
  }
  return { email: params[0], full_name: params[1], created_at: params[3] };
}

async function getUserByEmail(email) {
  await ensureReady();
  if (dbMode === 'postgres') {
    const res = await pgPool.query(
      `SELECT email, full_name, password_hash, created_at FROM users WHERE email = $1`,
      [String(email)]
    );
    return res.rows[0] || null;
  }
  return sqliteGet(
    `SELECT email, full_name, password_hash, created_at FROM users WHERE email = ?`,
    [String(email)]
  );
}

async function createSession({ token, email, full_name, created_at, expires_at }) {
  await ensureReady();
  const params = [String(token), String(email), String(full_name), String(created_at), String(expires_at)];

  if (dbMode === 'postgres') {
    await pgPool.query(
      `INSERT INTO sessions (token, email, full_name, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      params
    );
  } else {
    await sqliteRun(
      `INSERT INTO sessions (token, email, full_name, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)`,
      params
    );
  }
  return { token: params[0], email: params[1], full_name: params[2], created_at: params[3], expires_at: params[4] };
}

async function getSession(token) {
  await ensureReady();
  if (dbMode === 'postgres') {
    const res = await pgPool.query(
      `SELECT token, email, full_name, created_at, expires_at FROM sessions WHERE token = $1`,
      [String(token)]
    );
    return res.rows[0] || null;
  }
  return sqliteGet(
    `SELECT token, email, full_name, created_at, expires_at FROM sessions WHERE token = ?`,
    [String(token)]
  );
}

async function deleteSession(token) {
  await ensureReady();
  if (dbMode === 'postgres') {
    await pgPool.query(`DELETE FROM sessions WHERE token = $1`, [String(token)]);
  } else {
    await sqliteRun(`DELETE FROM sessions WHERE token = ?`, [String(token)]);
  }
}

/* =============================================================================
   Kit Verifications Queries
   ============================================================================= */

async function insertKitVerification(verification) {
  await ensureReady();
  const params = [
    String(verification.verification_id),
    String(verification.email || 'unknown'),
    String(verification.kit_photo),
    String(verification.ai_verification_status),
    verification.ai_detected_object != null ? String(verification.ai_detected_object) : null,
    verification.ai_reason != null ? String(verification.ai_reason) : null,
    verification.ai_confidence != null && Number.isFinite(Number(verification.ai_confidence))
      ? Number(verification.ai_confidence)
      : null,
    String(verification.created_at)
  ];

  if (dbMode === 'postgres') {
    await pgPool.query(
      `INSERT INTO kit_verifications (
         verification_id, email, kit_photo, ai_verification_status,
         ai_detected_object, ai_reason, ai_confidence, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      params
    );
  } else {
    await sqliteRun(
      `INSERT INTO kit_verifications (
         verification_id, email, kit_photo, ai_verification_status,
         ai_detected_object, ai_reason, ai_confidence, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params
    );
  }
  return verification;
}

async function getKitVerificationById(verificationId) {
  await ensureReady();
  if (dbMode === 'postgres') {
    const res = await pgPool.query(
      `SELECT * FROM kit_verifications WHERE verification_id = $1`,
      [String(verificationId)]
    );
    return res.rows[0] || null;
  }
  return sqliteGet(
    `SELECT * FROM kit_verifications WHERE verification_id = ?`,
    [String(verificationId)]
  );
}

/* =============================================================================
   Evidence Records & Hash Chain Queries (Append-Only)
   ============================================================================= */

async function getLatestEvidenceHash() {
  await ensureReady();
  if (dbMode === 'postgres') {
    const res = await pgPool.query(
      `SELECT sha256_hash FROM evidence_records ORDER BY id DESC LIMIT 1`
    );
    return res.rows[0] ? String(res.rows[0].sha256_hash) : GENESIS_HASH;
  }
  const row = await sqliteGet(
    `SELECT sha256_hash FROM evidence_records ORDER BY COALESCE(id, rowid) DESC LIMIT 1`
  );
  return row ? String(row.sha256_hash) : GENESIS_HASH;
}

async function insertEvidenceRecord(record) {
  await ensureReady();
  const params = [
    String(record.case_id),
    String(record.frame_1),
    String(record.frame_2),
    String(record.frame_3),
    Number(record.delta_e_pre),
    Number(record.delta_e),
    String(record.matched_result),
    Number(record.gps_lat),
    Number(record.gps_lng),
    String(record.server_timestamp),
    String(record.sha256_hash),
    record.kit_photo != null ? String(record.kit_photo) : null,
    String(record.ai_verification_status || 'inconclusive'),
    record.ai_detected_object != null ? String(record.ai_detected_object) : null,
    record.ai_reason != null ? String(record.ai_reason) : null,
    record.ai_confidence != null && Number.isFinite(Number(record.ai_confidence))
      ? Number(record.ai_confidence)
      : null,
    record.centroid_distance != null && Number.isFinite(Number(record.centroid_distance))
      ? Number(record.centroid_distance)
      : null,
    record.calibration_applied ? 1 : 0,
    String(record.ai_continuity_status || 'inconclusive'),
    record.ai_continuity_reason != null ? String(record.ai_continuity_reason) : null,
    String(record.uploaded_by || 'unknown'),
    String(record.prev_hash || GENESIS_HASH)
  ];

  if (dbMode === 'postgres') {
    const res = await pgPool.query(
      `INSERT INTO evidence_records (
         case_id, frame_1, frame_2, frame_3, delta_e_pre, delta_e, matched_result,
         gps_lat, gps_lng, server_timestamp, sha256_hash,
         kit_photo, ai_verification_status, ai_detected_object, ai_reason,
         ai_confidence, centroid_distance, calibration_applied,
         ai_continuity_status, ai_continuity_reason, uploaded_by, prev_hash
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)
       RETURNING id`,
      params
    );
    return { ...record, id: res.rows[0]?.id };
  }

  const info = await sqliteRun(
    `INSERT INTO evidence_records (
       case_id, frame_1, frame_2, frame_3, delta_e_pre, delta_e, matched_result,
       gps_lat, gps_lng, server_timestamp, sha256_hash,
       kit_photo, ai_verification_status, ai_detected_object, ai_reason,
       ai_confidence, centroid_distance, calibration_applied,
       ai_continuity_status, ai_continuity_reason, uploaded_by, prev_hash
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params
  );
  return { ...record, id: Number(info.lastInsertRowid) };
}

async function getAllEvidenceRecords() {
  await ensureReady();
  const cols = `
    id, case_id, delta_e_pre, delta_e, matched_result,
    gps_lat, gps_lng, server_timestamp, sha256_hash,
    ai_verification_status, ai_detected_object, ai_reason,
    ai_confidence, centroid_distance, calibration_applied,
    ai_continuity_status, ai_continuity_reason, uploaded_by, prev_hash
  `;

  if (dbMode === 'postgres') {
    const res = await pgPool.query(`SELECT ${cols} FROM evidence_records ORDER BY id DESC`);
    return res.rows;
  }
  return sqliteAll(`SELECT ${cols} FROM evidence_records ORDER BY COALESCE(id, rowid) DESC`);
}

async function getEvidenceRecordById(caseId) {
  await ensureReady();
  if (dbMode === 'postgres') {
    const res = await pgPool.query(
      `SELECT * FROM evidence_records WHERE case_id = $1`,
      [String(caseId)]
    );
    return res.rows[0] || null;
  }
  return sqliteGet(
    `SELECT * FROM evidence_records WHERE case_id = ?`,
    [String(caseId)]
  );
}

/**
 * Returns the immediately preceding record in the append-only chain,
 * or null if the given record is the genesis (first) record.
 */
async function getPrecedingEvidenceRecord(record) {
  await ensureReady();
  if (!record || record.id == null) {
    return null;
  }

  if (dbMode === 'postgres') {
    const res = await pgPool.query(
      `SELECT id, case_id, sha256_hash FROM evidence_records WHERE id < $1 ORDER BY id DESC LIMIT 1`,
      [Number(record.id)]
    );
    return res.rows[0] || null;
  }

  return sqliteGet(
    `SELECT id, case_id, sha256_hash FROM evidence_records WHERE COALESCE(id, rowid) < ? ORDER BY COALESCE(id, rowid) DESC LIMIT 1`,
    [Number(record.id)]
  );
}

function getDbMode() {
  return dbMode || ((process.env.DATABASE_URL || '').trim() ? 'postgres' : 'sqlite');
}

module.exports = {
  GENESIS_HASH,
  DB_PATH,
  initDatabase,
  ensureReady,
  getDbMode,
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
};
