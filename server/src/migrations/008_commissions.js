// =============================================================================
// 008_commissions
//
// $2 per member per membership year, owed by Kingdom Connections to the
// sponsor. Additive and idempotent: new nullable columns, CREATE TABLE IF
// NOT EXISTS, no drops. Does not turn feature.home_org on and does not
// turn commissions.payouts_enabled on.
//
// membership_events are append-only. commission_entries may only set
// close_id once, from NULL. Triggers enforce that when the DB user can
// create them. If TRIGGER privilege is missing, the migration continues
// and the service enforces the same rule in code.
// =============================================================================

const NAME = '008_commissions';
const { columnExists, indexExists, constraintExists } = require('./001_home_org_foundation');

const PERMISSIONS = [
  {
    key: 'commissions.manage',
    description: 'Draft, export, and mark sponsor commission closes paid',
    moduleKey: 'commissions',
    roles: ['admin'],
  },
  {
    key: 'commissions.approve',
    description: 'Approve a monthly sponsor commission close',
    moduleKey: 'commissions',
    roles: ['admin'],
  },
];

async function addColumn(db, table, column, definition) {
  if (await columnExists(db, table, column)) return false;
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${definition}`);
  return true;
}

async function triggerExists(db, name) {
  const [[row]] = await db.query(
    `SELECT 1 AS ok FROM information_schema.TRIGGERS
      WHERE TRIGGER_SCHEMA = DATABASE() AND TRIGGER_NAME = :name`,
    { name }
  );
  return !!row;
}

async function ensureTrigger(db, name, sql) {
  if (await triggerExists(db, name)) return;
  try {
    await db.query(sql);
  } catch (err) {
    console.warn(
      `[008_commissions] trigger ${name} was not created (${err.message}). ` +
      'The app still refuses updates and deletes on the ledger in code.'
    );
  }
}

async function up(db) {
  await addColumn(db, 'subscriptions', 'sponsor_org_id', 'int unsigned DEFAULT NULL');
  await addColumn(db, 'subscriptions', 'sponsor_locked_at', 'datetime DEFAULT NULL');
  await addColumn(
    db,
    'subscriptions',
    'sponsor_source',
    "enum('home_org','kingdom_direct','backfill') DEFAULT NULL"
  );
  if (!(await indexExists(db, 'subscriptions', 'idx_sub_sponsor'))) {
    await db.query('ALTER TABLE `subscriptions` ADD KEY `idx_sub_sponsor` (`sponsor_org_id`)');
  }
  if (!(await constraintExists(db, 'fk_sub_sponsor'))) {
    await db.query(
      `ALTER TABLE \`subscriptions\`
         ADD CONSTRAINT \`fk_sub_sponsor\`
         FOREIGN KEY (\`sponsor_org_id\`) REFERENCES \`organizations\` (\`id\`) ON DELETE SET NULL`
    );
  }
  await addColumn(db, 'payments', 'voided_at', 'datetime DEFAULT NULL');

  await db.query(
    `CREATE TABLE IF NOT EXISTS membership_years (
       id int unsigned NOT NULL AUTO_INCREMENT,
       contact_id int unsigned NOT NULL,
       subscription_id int unsigned NOT NULL,
       sponsor_org_id int unsigned DEFAULT NULL,
       year_number int unsigned NOT NULL,
       year_start date NOT NULL,
       year_end date NOT NULL,
       kind enum('new','renewal') NOT NULL,
       earned_at datetime DEFAULT NULL,
       first_payment_id int unsigned NOT NULL,
       excluded_reason varchar(40) DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_membership_years_contact_start (contact_id, year_start),
       UNIQUE KEY uq_membership_years_contact_number (contact_id, year_number),
       KEY idx_membership_years_sponsor_start (sponsor_org_id, year_start),
       KEY idx_membership_years_kind_start (kind, year_start),
       KEY idx_membership_years_first_payment (first_payment_id),
       CONSTRAINT fk_membership_years_contact FOREIGN KEY (contact_id) REFERENCES contacts (id) ON DELETE CASCADE,
       CONSTRAINT fk_membership_years_sub FOREIGN KEY (subscription_id) REFERENCES subscriptions (id) ON DELETE CASCADE,
       CONSTRAINT fk_membership_years_sponsor FOREIGN KEY (sponsor_org_id) REFERENCES organizations (id) ON DELETE SET NULL,
       CONSTRAINT fk_membership_years_payment FOREIGN KEY (first_payment_id) REFERENCES payments (id) ON DELETE RESTRICT
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS membership_events (
       id int unsigned NOT NULL AUTO_INCREMENT,
       event_type enum('payment','refund','chargeback','adjustment') NOT NULL,
       payment_id int unsigned NOT NULL,
       subscription_id int unsigned DEFAULT NULL,
       membership_year_id int unsigned DEFAULT NULL,
       contact_id int unsigned DEFAULT NULL,
       tier_id int unsigned DEFAULT NULL,
       sponsor_org_id int unsigned DEFAULT NULL,
       gross_cents int NOT NULL DEFAULT 0,
       occurred_at datetime NOT NULL,
       backfilled tinyint(1) NOT NULL DEFAULT 0,
       skip_reason varchar(80) DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_membership_events_payment_type (payment_id, event_type),
       KEY idx_membership_events_year (membership_year_id),
       KEY idx_membership_events_sponsor (sponsor_org_id, occurred_at),
       CONSTRAINT fk_membership_events_payment FOREIGN KEY (payment_id) REFERENCES payments (id) ON DELETE RESTRICT,
       CONSTRAINT fk_membership_events_sub FOREIGN KEY (subscription_id) REFERENCES subscriptions (id) ON DELETE SET NULL,
       CONSTRAINT fk_membership_events_year FOREIGN KEY (membership_year_id) REFERENCES membership_years (id) ON DELETE SET NULL,
       CONSTRAINT fk_membership_events_contact FOREIGN KEY (contact_id) REFERENCES contacts (id) ON DELETE SET NULL,
       CONSTRAINT fk_membership_events_sponsor FOREIGN KEY (sponsor_org_id) REFERENCES organizations (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS commission_closes (
       id int unsigned NOT NULL AUTO_INCREMENT,
       period char(7) NOT NULL,
       status enum('draft','approved','exported') NOT NULL DEFAULT 'draft',
       totals_json json DEFAULT NULL,
       created_by int unsigned DEFAULT NULL,
       approved_by int unsigned DEFAULT NULL,
       approved_at datetime DEFAULT NULL,
       exported_at datetime DEFAULT NULL,
       single_admin_warning varchar(500) DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_commission_closes_period (period),
       KEY idx_commission_closes_status (status, period),
       CONSTRAINT fk_commission_closes_creator FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
       CONSTRAINT fk_commission_closes_approver FOREIGN KEY (approved_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS commission_entries (
       id int unsigned NOT NULL AUTO_INCREMENT,
       membership_year_id int unsigned NOT NULL,
       sponsor_org_id int unsigned NOT NULL,
       kind enum('earned','clawback','adjustment') NOT NULL,
       amount_cents int NOT NULL,
       period char(7) NOT NULL,
       close_id int unsigned DEFAULT NULL,
       payment_id int unsigned DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       earned_year_key int unsigned GENERATED ALWAYS AS (CASE WHEN kind = 'earned' THEN membership_year_id ELSE NULL END) STORED,
       clawback_year_key int unsigned GENERATED ALWAYS AS (CASE WHEN kind = 'clawback' THEN membership_year_id ELSE NULL END) STORED,
       PRIMARY KEY (id),
       UNIQUE KEY uq_commission_entries_earned (earned_year_key),
       UNIQUE KEY uq_commission_entries_clawback (clawback_year_key),
       KEY idx_commission_entries_period_sponsor (period, sponsor_org_id),
       KEY idx_commission_entries_sponsor_period (sponsor_org_id, period),
       KEY idx_commission_entries_close (close_id),
       CONSTRAINT fk_commission_entries_year FOREIGN KEY (membership_year_id) REFERENCES membership_years (id) ON DELETE RESTRICT,
       CONSTRAINT fk_commission_entries_sponsor FOREIGN KEY (sponsor_org_id) REFERENCES organizations (id) ON DELETE RESTRICT,
       CONSTRAINT fk_commission_entries_close FOREIGN KEY (close_id) REFERENCES commission_closes (id) ON DELETE RESTRICT,
       CONSTRAINT fk_commission_entries_payment FOREIGN KEY (payment_id) REFERENCES payments (id) ON DELETE RESTRICT
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS commission_close_lines (
       id int unsigned NOT NULL AUTO_INCREMENT,
       close_id int unsigned NOT NULL,
       sponsor_org_id int unsigned NOT NULL,
       earned_cents int NOT NULL DEFAULT 0,
       clawback_cents int NOT NULL DEFAULT 0,
       prior_unclosed_cents int NOT NULL DEFAULT 0,
       carried_forward_cents int NOT NULL DEFAULT 0,
       net_cents int NOT NULL DEFAULT 0,
       PRIMARY KEY (id),
       UNIQUE KEY uq_commission_close_lines (close_id, sponsor_org_id),
       KEY idx_commission_close_lines_sponsor (sponsor_org_id, close_id),
       CONSTRAINT fk_commission_close_lines_close FOREIGN KEY (close_id) REFERENCES commission_closes (id) ON DELETE CASCADE,
       CONSTRAINT fk_commission_close_lines_sponsor FOREIGN KEY (sponsor_org_id) REFERENCES organizations (id) ON DELETE RESTRICT
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS commission_payments (
       id int unsigned NOT NULL AUTO_INCREMENT,
       close_id int unsigned NOT NULL,
       sponsor_org_id int unsigned NOT NULL,
       amount_cents int NOT NULL,
       paid_on date NOT NULL,
       method enum('check','ACH','other') NOT NULL,
       reference varchar(120) DEFAULT NULL,
       marked_by int unsigned DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       KEY idx_commission_payments_close_sponsor (close_id, sponsor_org_id),
       KEY idx_commission_payments_sponsor_paid (sponsor_org_id, paid_on),
       CONSTRAINT fk_commission_payments_close FOREIGN KEY (close_id) REFERENCES commission_closes (id) ON DELETE RESTRICT,
       CONSTRAINT fk_commission_payments_sponsor FOREIGN KEY (sponsor_org_id) REFERENCES organizations (id) ON DELETE RESTRICT,
       CONSTRAINT fk_commission_payments_user FOREIGN KEY (marked_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS commission_active_counts (
       id int unsigned NOT NULL AUTO_INCREMENT,
       close_id int unsigned NOT NULL,
       period char(7) NOT NULL,
       scope enum('sponsor','kingdom_direct','total','tier') NOT NULL,
       sponsor_org_id int unsigned DEFAULT NULL,
       sponsor_name varchar(255) DEFAULT NULL,
       tier_id int unsigned DEFAULT NULL,
       tier_name varchar(150) DEFAULT NULL,
       active_count int unsigned NOT NULL DEFAULT 0,
       PRIMARY KEY (id),
       KEY idx_commission_active_close (close_id, scope),
       KEY idx_commission_active_period_sponsor (period, sponsor_org_id),
       CONSTRAINT fk_commission_active_close FOREIGN KEY (close_id) REFERENCES commission_closes (id) ON DELETE CASCADE
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS commission_payout_dry_runs (
       id int unsigned NOT NULL AUTO_INCREMENT,
       close_id int unsigned NOT NULL,
       actor_id int unsigned DEFAULT NULL,
       payload_json json NOT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       KEY idx_commission_payout_dry_close (close_id, created_at),
       CONSTRAINT fk_commission_payout_dry_close FOREIGN KEY (close_id) REFERENCES commission_closes (id) ON DELETE CASCADE,
       CONSTRAINT fk_commission_payout_dry_actor FOREIGN KEY (actor_id) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await ensureTrigger(db, 'trg_membership_events_no_update',
    `CREATE TRIGGER trg_membership_events_no_update
     BEFORE UPDATE ON membership_events
     FOR EACH ROW
     SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'membership_events are append-only'`
  );
  await ensureTrigger(db, 'trg_membership_events_no_delete',
    `CREATE TRIGGER trg_membership_events_no_delete
     BEFORE DELETE ON membership_events
     FOR EACH ROW
     SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'membership_events are append-only'`
  );
  await ensureTrigger(db, 'trg_commission_entries_no_delete',
    `CREATE TRIGGER trg_commission_entries_no_delete
     BEFORE DELETE ON commission_entries
     FOR EACH ROW
     SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission_entries are append-only'`
  );
  await ensureTrigger(db, 'trg_commission_entries_no_update',
    `CREATE TRIGGER trg_commission_entries_no_update
     BEFORE UPDATE ON commission_entries
     FOR EACH ROW
     BEGIN
       IF NOT (
         OLD.membership_year_id <=> NEW.membership_year_id
         AND OLD.sponsor_org_id <=> NEW.sponsor_org_id
         AND OLD.kind <=> NEW.kind
         AND OLD.amount_cents <=> NEW.amount_cents
         AND OLD.period <=> NEW.period
         AND OLD.payment_id <=> NEW.payment_id
         AND OLD.created_at <=> NEW.created_at
         AND (OLD.close_id IS NULL OR OLD.close_id <=> NEW.close_id)
       ) THEN
         SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'commission_entries are append-only; only close_id may be set once';
       END IF;
     END`
  );

  await db.query(
    `INSERT INTO settings (\`key\`, value_json)
     SELECT 'commissions.payouts_enabled', CAST('false' AS JSON)
     FROM DUAL
     WHERE NOT EXISTS (SELECT 1 FROM settings WHERE \`key\` = 'commissions.payouts_enabled')`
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
        'INSERT IGNORE INTO role_permissions (role_id, permission_id) VALUES (:roleId, :permId)',
        { roleId: role.id, permId }
      );
    }
  }
}

module.exports = { name: NAME, up };
