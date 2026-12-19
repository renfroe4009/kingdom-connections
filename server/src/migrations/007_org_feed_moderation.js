// =============================================================================
// 007_org_feed_moderation
//
// Reports, in-dashboard notifications, Submit-to-KC library submissions,
// and a host-side LMS org-only access list. Additive and idempotent.
// No drops. New columns are nullable. Routes stay behind feature.home_org,
// the same guard as 001-006. activities.entity_type gains content_report
// and library_submission so those actions can be logged.
// =============================================================================

const { columnExists, indexExists } = require('./001_home_org_foundation');

const NAME = '007_org_feed_moderation';

const ENTITY_TYPES = [
  'contact', 'organization', 'deal', 'task', 'user', 'invoice', 'payment',
  'subscription', 'recurring_invoice', 'volunteer_compliance_item', 'role',
  'org_post', 'org_comment', 'prayer_request', 'content_report', 'library_submission',
];

async function up(db) {
  await ensureColumn(
    db,
    'org_posts',
    'credit_organization_id',
    '`credit_organization_id` int unsigned NULL DEFAULT NULL'
  );
  await ensureCreditForeignKey(db);

  await db.query(
    `CREATE TABLE IF NOT EXISTS content_reports (
       id int unsigned NOT NULL AUTO_INCREMENT,
       item_type enum('post','comment','prayer_request') NOT NULL,
       item_id int unsigned NOT NULL,
       organization_id int unsigned DEFAULT NULL,
       reporter_user_id int unsigned NOT NULL,
       reason enum('spam','inappropriate','other') NOT NULL,
       note varchar(500) DEFAULT NULL,
       status enum('open','dismissed','actioned') NOT NULL DEFAULT 'open',
       open_slot tinyint(1) DEFAULT 1,
       reviewed_by int unsigned DEFAULT NULL,
       reviewed_at datetime DEFAULT NULL,
       action_taken varchar(40) DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_content_reports_open (reporter_user_id, item_type, item_id, open_slot),
       KEY idx_content_reports_item (item_type, item_id, status),
       KEY idx_content_reports_org_status (organization_id, status, created_at),
       KEY idx_content_reports_status_created (status, created_at, id),
       CONSTRAINT fk_content_reports_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE SET NULL,
       CONSTRAINT fk_content_reports_reporter FOREIGN KEY (reporter_user_id) REFERENCES users (id) ON DELETE CASCADE,
       CONSTRAINT fk_content_reports_reviewer FOREIGN KEY (reviewed_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS dashboard_notifications (
       id int unsigned NOT NULL AUTO_INCREMENT,
       user_id int unsigned NOT NULL,
       kind varchar(40) NOT NULL,
       title varchar(200) NOT NULL,
       body varchar(500) DEFAULT NULL,
       link_path varchar(300) DEFAULT NULL,
       entity_type varchar(40) DEFAULT NULL,
       entity_id int unsigned DEFAULT NULL,
       dedupe_key varchar(120) DEFAULT NULL,
       read_at datetime DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       KEY idx_dashboard_notifications_user_read (user_id, read_at, id),
       KEY idx_dashboard_notifications_dedupe (user_id, dedupe_key, read_at),
       CONSTRAINT fk_dashboard_notifications_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS org_library_submissions (
       id int unsigned NOT NULL AUTO_INCREMENT,
       organization_id int unsigned NOT NULL,
       source_post_id int unsigned NOT NULL,
       submitted_by int unsigned NOT NULL,
       post_type enum('prayer','class','announcement','event') NOT NULL,
       title varchar(200) NOT NULL,
       body text NOT NULL,
       link_url varchar(500) DEFAULT NULL,
       image_url varchar(500) DEFAULT NULL,
       event_starts_at datetime DEFAULT NULL,
       event_ends_at datetime DEFAULT NULL,
       event_location varchar(255) DEFAULT NULL,
       status enum('pending','approved','rejected') NOT NULL DEFAULT 'pending',
       review_note varchar(500) DEFAULT NULL,
       reviewed_by int unsigned DEFAULT NULL,
       reviewed_at datetime DEFAULT NULL,
       kc_post_id int unsigned DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       KEY idx_org_library_status_created (status, created_at),
       KEY idx_org_library_org_created (organization_id, created_at),
       CONSTRAINT fk_org_library_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_library_post FOREIGN KEY (source_post_id) REFERENCES org_posts (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_library_submitter FOREIGN KEY (submitted_by) REFERENCES users (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_library_reviewer FOREIGN KEY (reviewed_by) REFERENCES users (id) ON DELETE SET NULL,
       CONSTRAINT fk_org_library_kc_post FOREIGN KEY (kc_post_id) REFERENCES org_posts (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS lms_org_course_access (
       id int unsigned NOT NULL AUTO_INCREMENT,
       organization_id int unsigned NOT NULL,
       course_id char(36) NOT NULL,
       created_by int unsigned DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_lms_org_course (organization_id, course_id),
       KEY idx_lms_org_course_course (course_id),
       CONSTRAINT fk_lms_org_course_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_lms_org_course_user FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await ensureIndex(db, 'content_reports', 'uq_content_reports_open', 'UNIQUE KEY `uq_content_reports_open` (`reporter_user_id`, `item_type`, `item_id`, `open_slot`)');
  await ensureIndex(db, 'content_reports', 'idx_content_reports_item', 'KEY `idx_content_reports_item` (`item_type`, `item_id`, `status`)');
  await ensureIndex(db, 'content_reports', 'idx_content_reports_org_status', 'KEY `idx_content_reports_org_status` (`organization_id`, `status`, `created_at`)');
  await ensureIndex(db, 'dashboard_notifications', 'idx_dashboard_notifications_user_read', 'KEY `idx_dashboard_notifications_user_read` (`user_id`, `read_at`, `id`)');
  await ensureIndex(db, 'org_library_submissions', 'idx_org_library_status_created', 'KEY `idx_org_library_status_created` (`status`, `created_at`)');
  await ensureIndex(db, 'org_library_submissions', 'idx_org_library_org_created', 'KEY `idx_org_library_org_created` (`organization_id`, `created_at`)');
  await ensureIndex(db, 'lms_org_course_access', 'uq_lms_org_course', 'UNIQUE KEY `uq_lms_org_course` (`organization_id`, `course_id`)');
  await ensureIndex(db, 'lms_org_course_access', 'idx_lms_org_course_course', 'KEY `idx_lms_org_course_course` (`course_id`)');

  await ensureReportEntityTypes(db);
}

async function ensureColumn(db, table, column, definition) {
  if (await columnExists(db, table, column)) return;
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
}

async function ensureIndex(db, table, indexName, definition) {
  if (await indexExists(db, table, indexName)) return;
  await db.query(`ALTER TABLE \`${table}\` ADD ${definition}`);
}

async function ensureCreditForeignKey(db) {
  const [[row]] = await db.query(
    `SELECT CONSTRAINT_NAME AS name
       FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'org_posts'
        AND CONSTRAINT_NAME = 'fk_org_posts_credit'
        AND CONSTRAINT_TYPE = 'FOREIGN KEY'`
  );
  if (row) return;
  if (!(await columnExists(db, 'org_posts', 'credit_organization_id'))) return;
  await db.query(
    `ALTER TABLE org_posts
       ADD CONSTRAINT fk_org_posts_credit
       FOREIGN KEY (credit_organization_id) REFERENCES organizations (id) ON DELETE SET NULL`
  );
}

async function ensureReportEntityTypes(db) {
  const [[col]] = await db.query(
    `SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'activities' AND COLUMN_NAME = 'entity_type'`
  );
  if (!col) return;
  const type = String(col.column_type);
  if (type.includes("'content_report'") && type.includes("'library_submission'")) return;
  const list = ENTITY_TYPES.map((name) => `'${name}'`).join(',');
  await db.query(`ALTER TABLE activities MODIFY COLUMN entity_type ENUM(${list}) NOT NULL`);
}

module.exports = { name: NAME, up, ENTITY_TYPES };
