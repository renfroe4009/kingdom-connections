#!/usr/bin/env node
// Apply pending schema migrations. Safe to run on every deploy.
// Does not read a committed secret. Connection settings come from the
// process environment (or server/.env via dotenv, same as the other
// ensure-*.js scripts) and optional CLI flags.
//
//   node scripts/migrate.js
//   node scripts/migrate.js --enable-home-org
//   node scripts/migrate.js --disable-home-org
//   node scripts/migrate.js --set-default-home-org kingdom-connections
//
// --enable-home-org writes settings.key = 'feature.home_org' to {"enabled":true}.
// The migration itself does not turn the flag on. With no row and no
// HOME_ORG_ENABLED override, the flag is off unless the process environment
// name is staging (see services/homeOrg.js).
//
// --set-default-home-org <slug> marks an existing Kingdom Partner as the
// Home Org used when a member joins without choosing a sponsor. It does not
// create an organization or a partner profile. The same switch is the
// "Default Home Org" checkbox on the organization page.

const path = require('path');
const mysql = require('mysql2/promise');
const { applyMigrations } = require('../src/migrations/runner');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index > -1 ? process.argv[index + 1] : fallback;
}

const CONFIG = {
  host: arg('host', process.env.DB_HOST),
  port: Number(arg('port', process.env.DB_PORT || 3306)),
  user: arg('user', process.env.DB_USER),
  password: arg('password', process.env.DB_PASSWORD),
  database: arg('database', process.env.DB_NAME),
  namedPlaceholders: true,
  multipleStatements: false,
};

async function setHomeOrgFlag(db, enabled) {
  await db.query(
    `INSERT INTO settings (\`key\`, value_json)
     VALUES ('feature.home_org', CAST(:value AS JSON))
     ON DUPLICATE KEY UPDATE value_json = CAST(:value AS JSON)`,
    { value: JSON.stringify({ enabled: !!enabled }) }
  );
  console.log(`feature.home_org enabled=${!!enabled}`);
}

async function setDefaultHomeOrg(db, slug) {
  const clean = String(slug || '').trim();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(clean)) {
    console.error('--set-default-home-org needs the partner slug, for example --set-default-home-org kingdom-connections');
    process.exit(1);
  }
  const [[row]] = await db.query(
    `SELECT pp.organization_id, pp.status, o.name
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE pp.slug = :slug`,
    { slug: clean }
  );
  if (!row) {
    console.error(`No Kingdom Partner with slug "${clean}". Create that partner in Admin first. This command does not create an organization or a partner profile.`);
    process.exit(1);
  }
  await db.query('UPDATE partner_profiles SET is_default_home_org = 0 WHERE is_default_home_org = 1');
  await db.query(
    'UPDATE partner_profiles SET is_default_home_org = 1 WHERE organization_id = :id',
    { id: row.organization_id }
  );
  console.log(`Default Home Org is ${row.name} (slug=${clean}, status=${row.status}).`);
  if (row.status !== 'active') {
    console.log('That partner is not active, so public signup will not use it until the status is active.');
  }
}

(async () => {
  if (!CONFIG.host || !CONFIG.user || !CONFIG.database) {
    console.error('Missing DB connection. Set DB_HOST, DB_USER, and DB_NAME (or pass --host --user --database).');
    process.exit(1);
  }
  console.log(`Target: ${CONFIG.user}@${CONFIG.host}:${CONFIG.port}/${CONFIG.database}`);
  const db = await mysql.createConnection(CONFIG);
  try {
    const result = await applyMigrations(db, { log: (line) => console.log(line) });
    console.log(`Done. Applied: ${result.applied.join(', ') || '(none)'}. Skipped: ${result.skipped.join(', ') || '(none)'}.`);
    if (process.argv.includes('--enable-home-org')) await setHomeOrgFlag(db, true);
    if (process.argv.includes('--disable-home-org')) await setHomeOrgFlag(db, false);
    if (process.argv.includes('--set-default-home-org')) {
      await setDefaultHomeOrg(db, arg('set-default-home-org', ''));
    }
  } finally {
    await db.end();
  }
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
