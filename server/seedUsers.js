/**
 * NarcoTest Vision (NTV) — Admin Operator Account Seeder
 *
 * Run via: node server/seedUsers.js
 * Upserts initial team operator accounts using salted scrypt hashes.
 */

require('dotenv').config();

const { initDatabase, upsertUser } = require('./db');
const { hashPassword, normalizeAndValidateEmail } = require('./services/authService');

const SEED_SECRET = (process.env.SEED_OPERATOR_SECRET || 'Ntv26').trim();

const TEAM_OPERATORS = [
  { email: 'lit2025045@iiitl.ac.in', full_name: 'Nayan Gupta', branch: 'LIT', roll: '045' },
  { email: 'lit2025009@iiitl.ac.in', full_name: 'Bikash Kumar Meher', branch: 'LIT', roll: '009' },
  { email: 'lit2025059@iiitl.ac.in', full_name: 'Harsh Doud', branch: 'LIT', roll: '059' },
  { email: 'lit2025004@iiitl.ac.in', full_name: 'Forensic Operator 004 (LIT)', branch: 'LIT', roll: '004' }
];

async function seed() {
  await initDatabase();
  const createdAt = new Date().toISOString();

  console.log('[Seed] Provisioning NTV operator accounts:');
  for (const op of TEAM_OPERATORS) {
    const emailCheck = normalizeAndValidateEmail(op.email);
    if (!emailCheck.valid) {
      throw new Error(`Invalid seed email ${op.email}: ${emailCheck.error}`);
    }

    const password = `IIITL${op.branch}${op.roll}#${SEED_SECRET}`;
    const password_hash = hashPassword(password);

    await upsertUser({
      email: emailCheck.email,
      full_name: op.full_name,
      password_hash,
      created_at: createdAt
    });

    console.log(`  - ${emailCheck.email} | Name: ${op.full_name} | Password: ${password}`);
  }
  console.log('[Seed] Completed successfully.');
}

seed()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Seed] Failed:', err);
    process.exit(1);
  });
