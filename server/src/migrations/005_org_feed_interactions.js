// =============================================================================
// 005_org_feed_interactions
//
// Phase B: amens, comments, member prayer requests, and per-org moderation.
// Additive and idempotent. No drops. New columns on org_posts are nullable.
// activities.entity_type gains org_comment and prayer_request so a hide,
// approve, or reject can be logged against that row. Routes stay behind
// feature.home_org, the same guard as 001-004.
// =============================================================================

const { columnExists, indexExists } = require('./001_home_org_foundation');

const NAME = '005_org_feed_interactions';

const ENTITY_TYPES = [
  'contact', 'organization', 'deal', 'task', 'user', 'invoice', 'payment',
  'subscription', 'recurring_invoice', 'volunteer_compliance_item', 'role',
  'org_post', 'org_comment', 'prayer_request',
];

async function up(db) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS org_post_amens (
       id int unsigned NOT NULL AUTO_INCREMENT,
       post_id int unsigned NOT NULL,
       user_id int unsigned NOT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_org_post_amens_post_user (post_id, user_id),
       CONSTRAINT fk_org_post_amens_post FOREIGN KEY (post_id) REFERENCES org_posts (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_post_amens_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS org_post_comments (
       id int unsigned NOT NULL AUTO_INCREMENT,
       post_id int unsigned NOT NULL,
       organization_id int unsigned DEFAULT NULL,
       user_id int unsigned NOT NULL,
       author_name varchar(200) NOT NULL,
       body varchar(2000) NOT NULL,
       status enum('pending','published','rejected') NOT NULL DEFAULT 'published',
       review_note varchar(500) DEFAULT NULL,
       reviewed_by int unsigned DEFAULT NULL,
       reviewed_at datetime DEFAULT NULL,
       kc_hidden tinyint(1) NOT NULL DEFAULT 0,
       hidden_by int unsigned DEFAULT NULL,
       hidden_at datetime DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       KEY idx_org_post_comments_post_status_created (post_id, status, created_at, id),
       KEY idx_org_post_comments_org_status_created (organization_id, status, created_at, id),
       KEY idx_org_post_comments_status_created (status, created_at, id),
       CONSTRAINT fk_org_post_comments_post FOREIGN KEY (post_id) REFERENCES org_posts (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_post_comments_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_post_comments_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_post_comments_reviewer FOREIGN KEY (reviewed_by) REFERENCES users (id) ON DELETE SET NULL,
       CONSTRAINT fk_org_post_comments_hider FOREIGN KEY (hidden_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS prayer_requests (
       id int unsigned NOT NULL AUTO_INCREMENT,
       organization_id int unsigned NOT NULL,
       user_id int unsigned NOT NULL,
       author_name varchar(200) NOT NULL,
       body varchar(4000) NOT NULL,
       visibility enum('org_only','org_feed') NOT NULL DEFAULT 'org_only',
       status enum('pending','published','rejected') NOT NULL DEFAULT 'published',
       review_note varchar(500) DEFAULT NULL,
       reviewed_by int unsigned DEFAULT NULL,
       reviewed_at datetime DEFAULT NULL,
       kc_hidden tinyint(1) NOT NULL DEFAULT 0,
       hidden_by int unsigned DEFAULT NULL,
       hidden_at datetime DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       KEY idx_prayer_requests_org_status_created (organization_id, status, created_at, id),
       KEY idx_prayer_requests_feed (organization_id, visibility, status, kc_hidden, created_at, id),
       KEY idx_prayer_requests_user_created (user_id, created_at, id),
       KEY idx_prayer_requests_status_created (status, created_at, id),
       CONSTRAINT fk_prayer_requests_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_prayer_requests_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
       CONSTRAINT fk_prayer_requests_reviewer FOREIGN KEY (reviewed_by) REFERENCES users (id) ON DELETE SET NULL,
       CONSTRAINT fk_prayer_requests_hider FOREIGN KEY (hidden_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS org_moderation_settings (
       organization_id int unsigned NOT NULL,
       comment_mode enum('auto','approval') NOT NULL DEFAULT 'auto',
       prayer_mode enum('auto','approval') NOT NULL DEFAULT 'approval',
       viewer_post_mode enum('auto','approval') NOT NULL DEFAULT 'auto',
       updated_by int unsigned DEFAULT NULL,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (organization_id),
       CONSTRAINT fk_org_moderation_settings_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_moderation_settings_user FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS kc_feed_settings (
       id tinyint unsigned NOT NULL,
       comment_mode enum('auto','approval') NOT NULL DEFAULT 'auto',
       updated_by int unsigned DEFAULT NULL,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       CONSTRAINT fk_kc_feed_settings_user FOREIGN KEY (updated_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await ensureColumn(db, 'org_posts', 'moderation_status', "`moderation_status` enum('pending','rejected') NULL DEFAULT NULL");
  await ensureColumn(db, 'org_posts', 'moderation_note', '`moderation_note` varchar(500) NULL DEFAULT NULL');
  await ensureColumn(db, 'org_posts', 'reviewed_by', '`reviewed_by` int unsigned NULL DEFAULT NULL');
  await ensureColumn(db, 'org_posts', 'reviewed_at', '`reviewed_at` datetime NULL DEFAULT NULL');

  await ensureIndex(db, 'org_post_amens', 'uq_org_post_amens_post_user', 'UNIQUE KEY `uq_org_post_amens_post_user` (`post_id`, `user_id`)');
  await ensureIndex(db, 'org_post_comments', 'idx_org_post_comments_post_status_created', 'KEY `idx_org_post_comments_post_status_created` (`post_id`, `status`, `created_at`, `id`)');
  await ensureIndex(db, 'org_post_comments', 'idx_org_post_comments_org_status_created', 'KEY `idx_org_post_comments_org_status_created` (`organization_id`, `status`, `created_at`, `id`)');
  await ensureIndex(db, 'org_post_comments', 'idx_org_post_comments_status_created', 'KEY `idx_org_post_comments_status_created` (`status`, `created_at`, `id`)');
  await ensureIndex(db, 'prayer_requests', 'idx_prayer_requests_org_status_created', 'KEY `idx_prayer_requests_org_status_created` (`organization_id`, `status`, `created_at`, `id`)');
  await ensureIndex(db, 'prayer_requests', 'idx_prayer_requests_feed', 'KEY `idx_prayer_requests_feed` (`organization_id`, `visibility`, `status`, `kc_hidden`, `created_at`, `id`)');
  await ensureIndex(db, 'prayer_requests', 'idx_prayer_requests_user_created', 'KEY `idx_prayer_requests_user_created` (`user_id`, `created_at`, `id`)');
  await ensureIndex(db, 'prayer_requests', 'idx_prayer_requests_status_created', 'KEY `idx_prayer_requests_status_created` (`status`, `created_at`, `id`)');
  await ensureIndex(db, 'org_posts', 'idx_org_posts_moderation', 'KEY `idx_org_posts_moderation` (`organization_id`, `moderation_status`, `created_at`, `id`)');
  await ensureIndex(db, 'org_posts', 'idx_org_posts_moderation_status', 'KEY `idx_org_posts_moderation_status` (`moderation_status`, `created_at`, `id`)');

  await ensureInteractionEntityTypes(db);
}

async function ensureColumn(db, table, column, definition) {
  if (await columnExists(db, table, column)) return;
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
}

async function ensureIndex(db, table, indexName, definition) {
  if (await indexExists(db, table, indexName)) return;
  await db.query(`ALTER TABLE \`${table}\` ADD ${definition}`);
}

async function ensureInteractionEntityTypes(db) {
  const [[col]] = await db.query(
    `SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'activities' AND COLUMN_NAME = 'entity_type'`
  );
  if (!col) return;
  const type = String(col.column_type);
  if (type.includes("'org_comment'") && type.includes("'prayer_request'")) return;
  const list = ENTITY_TYPES.map((name) => `'${name}'`).join(',');
  await db.query(`ALTER TABLE activities MODIFY COLUMN entity_type ENUM(${list}) NOT NULL`);
}

module.exports = { name: NAME, up, ENTITY_TYPES };
