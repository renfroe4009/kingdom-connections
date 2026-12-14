// =============================================================================
// 002_sponsor_directory
//
// Sponsor picker and the public Sponsors directory. Additive and idempotent:
// new nullable or defaulted columns, an extra Home Org source, no drops.
// Does not insert an organization, a partner profile, or a default Home Org.
// An admin marks the Kingdom Connections partner later (organization page or
// migrate.js --set-default-home-org). Nothing here turns feature.home_org on.
// =============================================================================

const NAME = '002_sponsor_directory';

const HOME_ORG_ENUM = "enum('signup_link','code','admin','import','migration','self_select','default_org')";

async function columnExists(db, table, column) {
  const [[row]] = await db.query(
    `SELECT 1 AS ok FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column`,
    { table, column }
  );
  return !!row;
}

async function indexExists(db, table, indexName) {
  const [[row]] = await db.query(
    `SELECT 1 AS ok FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND INDEX_NAME = :indexName`,
    { table, indexName }
  );
  return !!row;
}

async function addColumn(db, table, column, definition) {
  if (await columnExists(db, table, column)) return false;
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  return true;
}

async function ensureEnum(db, table, column, definition) {
  const [[row]] = await db.query(
    `SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table AND COLUMN_NAME = :column`,
    { table, column }
  );
  const type = String(row?.column_type || '');
  if (type.includes("'default_org'")) return false;
  await db.query(`ALTER TABLE \`${table}\` MODIFY COLUMN \`${column}\` ${definition}`);
  return true;
}

async function up(db) {
  await addColumn(db, 'partner_profiles', 'is_public', 'tinyint(1) NOT NULL DEFAULT 0');
  await addColumn(db, 'partner_profiles', 'public_description', 'varchar(500) DEFAULT NULL');
  await addColumn(db, 'partner_profiles', 'logo_url', 'varchar(500) DEFAULT NULL');
  await addColumn(db, 'partner_profiles', 'is_default_home_org', 'tinyint(1) NOT NULL DEFAULT 0');

  if (!(await indexExists(db, 'partner_profiles', 'idx_partner_profiles_public'))) {
    await db.query(
      'ALTER TABLE `partner_profiles` ADD KEY `idx_partner_profiles_public` (`is_public`, `status`)'
    );
  }
  if (!(await indexExists(db, 'partner_profiles', 'idx_partner_profiles_default_home'))) {
    await db.query(
      'ALTER TABLE `partner_profiles` ADD KEY `idx_partner_profiles_default_home` (`is_default_home_org`)'
    );
  }

  await ensureEnum(db, 'contacts', 'home_org_source', `${HOME_ORG_ENUM} DEFAULT NULL`);
  await ensureEnum(db, 'home_org_history', 'source', `${HOME_ORG_ENUM} NOT NULL`);
}

module.exports = { name: NAME, up };
