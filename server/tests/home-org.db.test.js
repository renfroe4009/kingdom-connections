/**
 * Optional MySQL check for the Home Org migration and assignment.
 * Does not load dotenv and does not run unless RUN_DB_TESTS=1.
 *
 *   RUN_DB_TESTS=1 DB_HOST=127.0.0.1 DB_USER=root DB_NAME=localcrm node tests/home-org.db.test.js
 */
if (process.env.RUN_DB_TESTS !== '1') {
  console.log('skip home-org.db.test.js — set RUN_DB_TESTS=1 with DB_HOST, DB_USER, and DB_NAME to run');
  process.exit(0);
}

const required = ['DB_HOST', 'DB_USER', 'DB_NAME'];
const missing = required.filter((key) => !process.env[key]);
if (missing.length) {
  console.error(`RUN_DB_TESTS=1 but missing ${missing.join(', ')}. This file does not read .env.`);
  process.exit(1);
}

const mysql = require('mysql2/promise');
const { applyMigrations } = require('../src/migrations/runner');

async function main() {
  const db = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME,
    namedPlaceholders: true,
    dateStrings: true,
    multipleStatements: false,
  });
  const stamp = `phase1-${Date.now()}`;
  let orgId = null;
  let contactId = null;
  try {
    const first = await applyMigrations(db, { log: (line) => console.log(line) });
    const second = await applyMigrations(db, { log: (line) => console.log(line) });
    if (!second.skipped.includes('001_home_org_foundation')) {
      throw new Error('second migrate did not skip 001_home_org_foundation');
    }
    console.log('migrations', first);

    const [orgIns] = await db.query(
      'INSERT INTO organizations (name) VALUES (:name)',
      { name: stamp }
    );
    orgId = orgIns.insertId;
    const [contactIns] = await db.query(
      `INSERT INTO contacts (first_name, last_name, email, organization_id)
       VALUES ('Phase', 'One', :email, :organizationId)`,
      { email: `${stamp}@example.test`, organizationId: orgId }
    );
    contactId = contactIns.insertId;
    const [[before]] = await db.query(
      'SELECT organization_id, home_org_id FROM contacts WHERE id = :id',
      { id: contactId }
    );
    if (Number(before.organization_id) !== Number(orgId) || before.home_org_id != null) {
      throw new Error('fresh contact home org or billing org was unexpected');
    }
    await db.query(
      `UPDATE contacts SET home_org_id = NULL WHERE id = :id`,
      { id: contactId }
    );
    const [[after]] = await db.query(
      'SELECT organization_id, home_org_id FROM contacts WHERE id = :id',
      { id: contactId }
    );
    if (Number(after.organization_id) !== Number(orgId)) {
      throw new Error('organization_id changed');
    }
    if (after.home_org_id != null) {
      throw new Error('home_org_id did not stay null');
    }
    console.log('PASS home-org.db.test.js');
  } finally {
    if (contactId) await db.query('DELETE FROM contacts WHERE id = :id', { id: contactId });
    if (orgId) await db.query('DELETE FROM organizations WHERE id = :id', { id: orgId });
    await db.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
