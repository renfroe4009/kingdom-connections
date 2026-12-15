// =============================================================================
// Repeatable migration runner.
//
// There is no migration framework in this repo. This runner applies a fixed
// list of migrations and records each name in schema_migrations. Every
// migration's up() must be safe to run again (CREATE TABLE IF NOT EXISTS,
// information_schema-guarded ADD COLUMN). MySQL commits DDL implicitly, so
// a migration that fails halfway is completed by running the script again.
//
//   node scripts/migrate.js
// =============================================================================
const foundation = require('./001_home_org_foundation');
const sponsorDirectory = require('./002_sponsor_directory');
const orgPortalSponsors = require('./003_org_portal_sponsors');
const orgFeedFollows = require('./004_org_feed_follows');
const orgFeedInteractions = require('./005_org_feed_interactions');
const orgFeedLearning = require('./006_org_feed_learning');
const orgFeedModeration = require('./007_org_feed_moderation');
const commissions = require('./008_commissions');

const MIGRATIONS = [foundation, sponsorDirectory, orgPortalSponsors, orgFeedFollows, orgFeedInteractions, orgFeedLearning, orgFeedModeration, commissions];

async function ensureMigrationsTable(db) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       id int unsigned NOT NULL AUTO_INCREMENT,
       name varchar(190) NOT NULL,
       applied_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_schema_migrations_name (name)
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );
}

async function applyMigrations(db, { log = () => {} } = {}) {
  if (!db || typeof db.query !== 'function') throw new Error('applyMigrations requires a queryable db');
  await ensureMigrationsTable(db);
  const applied = [];
  const skipped = [];
  for (const migration of MIGRATIONS) {
    if (!migration?.name || typeof migration.up !== 'function') {
      throw new Error('Migration is missing name or up()');
    }
    const [[row]] = await db.query(
      'SELECT name FROM schema_migrations WHERE name = :name',
      { name: migration.name }
    );
    if (row) {
      skipped.push(migration.name);
      log(`skip ${migration.name}`);
      continue;
    }
    log(`apply ${migration.name}`);
    await migration.up(db);
    await db.query(
      'INSERT INTO schema_migrations (name) VALUES (:name)',
      { name: migration.name }
    );
    applied.push(migration.name);
    log(`applied ${migration.name}`);
  }
  return { applied, skipped };
}

module.exports = { MIGRATIONS, applyMigrations, ensureMigrationsTable };
