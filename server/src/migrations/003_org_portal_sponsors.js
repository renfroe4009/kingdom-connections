// =============================================================================
// 003_org_portal_sponsors
//
// Org portal roles, who may edit a sponsor card, portal.impersonate (admin
// only), and indexes for Home Org member and report queries. Additive and
// idempotent. No drops. No commission tables.
// =============================================================================

const { columnExists, indexExists, constraintExists } = require('./001_home_org_foundation');

const NAME = '003_org_portal_sponsors';

const PERMISSIONS = [
  {
    key: 'portal.impersonate',
    description: 'View the customer portal as a portal user (read-only)',
    moduleKey: 'portal',
    roles: ['admin'],
  },
];

async function up(db) {
  await addColumn(db, 'partner_profiles', 'card_editor_contact_id', 'int unsigned DEFAULT NULL');
  if (!(await indexExists(db, 'partner_profiles', 'idx_partner_profiles_card_editor'))) {
    await db.query(
      'ALTER TABLE `partner_profiles` ADD KEY `idx_partner_profiles_card_editor` (`card_editor_contact_id`)'
    );
  }
  if (!(await constraintExists(db, 'fk_partner_profiles_card_editor'))) {
    await db.query(
      `ALTER TABLE \`partner_profiles\`
         ADD CONSTRAINT \`fk_partner_profiles_card_editor\`
         FOREIGN KEY (\`card_editor_contact_id\`) REFERENCES \`contacts\` (\`id\`) ON DELETE SET NULL`
    );
  }

  await db.query(
    `CREATE TABLE IF NOT EXISTS org_portal_roles (
       id int unsigned NOT NULL AUTO_INCREMENT,
       organization_id int unsigned NOT NULL,
       user_id int unsigned NOT NULL,
       role enum('admin','viewer') NOT NULL DEFAULT 'viewer',
       updated_by int unsigned DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_org_portal_user (organization_id, user_id),
       KEY idx_org_portal_roles_user (user_id),
       CONSTRAINT fk_org_portal_roles_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_portal_roles_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_portal_roles_updater FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  if (!(await indexExists(db, 'home_org_history', 'idx_home_org_history_org_changed'))) {
    await db.query(
      'ALTER TABLE `home_org_history` ADD KEY `idx_home_org_history_org_changed` (`to_org_id`, `changed_at`)'
    );
  }
  if (!(await indexExists(db, 'contacts', 'idx_contacts_home_org_name'))) {
    await db.query(
      'ALTER TABLE `contacts` ADD KEY `idx_contacts_home_org_name` (`home_org_id`, `last_name`, `first_name`)'
    );
  }
  if (!(await indexExists(db, 'payments', 'idx_pay_received'))) {
    await db.query('ALTER TABLE `payments` ADD KEY `idx_pay_received` (`received_at`)');
  }
  if (!(await indexExists(db, 'subscriptions', 'idx_sub_membership_contact'))) {
    await db.query(
      'ALTER TABLE `subscriptions` ADD KEY `idx_sub_membership_contact` (`membership_tier_id`, `contact_id`)'
    );
  }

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
        'INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (:roleId, :permId)',
        { roleId: role.id, permId }
      );
    }
  }
}

async function addColumn(db, table, column, definition) {
  if (await columnExists(db, table, column)) return false;
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  return true;
}

module.exports = { name: NAME, up };
