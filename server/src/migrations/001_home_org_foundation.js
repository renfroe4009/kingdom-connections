// =============================================================================
// 001_home_org_foundation
//
// Phase 1 Home Org / Kingdom Partner tables. Additive and idempotent:
// new nullable columns, CREATE TABLE IF NOT EXISTS, no drops.
// home_org_history is append-only by convention (the app never updates or
// deletes rows). No bank account or routing numbers are stored.
// =============================================================================

const NAME = '001_home_org_foundation';

const PERMISSIONS = [
  {
    key: 'partners.read',
    description: 'View Kingdom Partner profiles and signup links',
    moduleKey: 'partners',
    roles: ['admin', 'manager', 'readonly'],
  },
  {
    key: 'partners.write',
    description: 'Create and edit Kingdom Partners, signup links, and Home Org assignments',
    moduleKey: 'partners',
    roles: ['admin'],
  },
];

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

async function constraintExists(db, name) {
  const [[row]] = await db.query(
    `SELECT 1 AS ok FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND CONSTRAINT_NAME = :name`,
    { name }
  );
  return !!row;
}

async function addColumn(db, table, column, definition) {
  if (await columnExists(db, table, column)) return false;
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  return true;
}

async function up(db) {
  await addColumn(db, 'contacts', 'home_org_id', 'int unsigned DEFAULT NULL');
  await addColumn(db, 'contacts', 'home_org_set_at', 'datetime DEFAULT NULL');
  await addColumn(
    db,
    'contacts',
    'home_org_source',
    "enum('signup_link','code','admin','import','migration','self_select') DEFAULT NULL"
  );
  if (!(await indexExists(db, 'contacts', 'idx_contacts_home_org'))) {
    await db.query('ALTER TABLE `contacts` ADD KEY `idx_contacts_home_org` (`home_org_id`)');
  }
  if (!(await constraintExists(db, 'fk_contacts_home_org'))) {
    await db.query(
      `ALTER TABLE \`contacts\`
         ADD CONSTRAINT \`fk_contacts_home_org\`
         FOREIGN KEY (\`home_org_id\`) REFERENCES \`organizations\` (\`id\`) ON DELETE SET NULL`
    );
  }

  await db.query(
    `CREATE TABLE IF NOT EXISTS partner_profiles (
       organization_id int unsigned NOT NULL,
       status enum('invited','active','paused','ended') NOT NULL DEFAULT 'invited',
       slug varchar(80) NOT NULL,
       signup_code varchar(32) NOT NULL,
       program_start_date date DEFAULT NULL,
       requires_review tinyint(1) NOT NULL DEFAULT 1,
       primary_contact_id int unsigned DEFAULT NULL,
       primary_contact_name varchar(150) DEFAULT NULL,
       primary_contact_title varchar(150) DEFAULT NULL,
       agreement_signed_at date DEFAULT NULL,
       w9_received_at date DEFAULT NULL,
       payment_method_note varchar(255) DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (organization_id),
       UNIQUE KEY uq_partner_profiles_slug (slug),
       UNIQUE KEY uq_partner_profiles_signup_code (signup_code),
       KEY idx_partner_profiles_status (status),
       KEY idx_partner_profiles_primary_contact (primary_contact_id),
       CONSTRAINT fk_partner_profiles_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_partner_profiles_contact FOREIGN KEY (primary_contact_id) REFERENCES contacts (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS home_org_history (
       id int unsigned NOT NULL AUTO_INCREMENT,
       contact_id int unsigned NOT NULL,
       from_org_id int unsigned DEFAULT NULL,
       to_org_id int unsigned DEFAULT NULL,
       changed_by int unsigned DEFAULT NULL,
       source enum('signup_link','code','admin','import','migration','self_select') NOT NULL,
       reason varchar(500) DEFAULT NULL,
       changed_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       KEY idx_home_org_history_contact (contact_id, changed_at),
       KEY idx_home_org_history_to (to_org_id),
       CONSTRAINT fk_home_org_history_contact FOREIGN KEY (contact_id) REFERENCES contacts (id) ON DELETE CASCADE,
       CONSTRAINT fk_home_org_history_from FOREIGN KEY (from_org_id) REFERENCES organizations (id) ON DELETE SET NULL,
       CONSTRAINT fk_home_org_history_to FOREIGN KEY (to_org_id) REFERENCES organizations (id) ON DELETE SET NULL,
       CONSTRAINT fk_home_org_history_user FOREIGN KEY (changed_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS partner_signup_links (
       id int unsigned NOT NULL AUTO_INCREMENT,
       organization_id int unsigned NOT NULL,
       code varchar(32) NOT NULL,
       label varchar(120) NOT NULL,
       is_active tinyint(1) NOT NULL DEFAULT 1,
       expires_at datetime DEFAULT NULL,
       default_tier_id int unsigned DEFAULT NULL,
       use_count int unsigned NOT NULL DEFAULT 0,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_partner_signup_links_code (code),
       KEY idx_partner_signup_links_org (organization_id),
       CONSTRAINT fk_partner_signup_links_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_partner_signup_links_tier FOREIGN KEY (default_tier_id) REFERENCES membership_tiers (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  for (const perm of PERMISSIONS) {
    const [[existing]] = await db.query(
      'SELECT id FROM permissions WHERE `key` = :key',
      { key: perm.key }
    );
    let permId = existing?.id;
    if (!permId) {
      const [ins] = await db.query(
        'INSERT INTO permissions (`key`, description, module_key) VALUES (:key, :description, :moduleKey)',
        { key: perm.key, description: perm.description, moduleKey: perm.moduleKey }
      );
      permId = ins.insertId;
    }
    const [roles] = await db.query(
      `SELECT id, name FROM roles WHERE name IN (${perm.roles.map(() => '?').join(',')})`,
      perm.roles
    );
    for (const role of roles) {
      await db.query(
        `INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (:roleId, :permId)`,
        { roleId: role.id, permId }
      );
    }
  }
}

module.exports = {
  name: NAME,
  up,
  columnExists,
  indexExists,
  constraintExists,
};
