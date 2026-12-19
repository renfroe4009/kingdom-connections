// =============================================================================
// 006_org_feed_learning
//
// Phase C: class progress, completion badges, and event RSVPs.
// Additive and idempotent. No drops. New columns on org_posts are nullable
// (members_only is a defaulted flag so existing rows stay visible to
// followers). post_type gains 'event'. Routes stay behind feature.home_org,
// the same guard as 001-005.
// =============================================================================

const { columnExists, indexExists } = require('./001_home_org_foundation');

const NAME = '006_org_feed_learning';

async function up(db) {
  await ensureColumn(db, 'org_posts', 'event_starts_at', '`event_starts_at` datetime NULL DEFAULT NULL');
  await ensureColumn(db, 'org_posts', 'event_ends_at', '`event_ends_at` datetime NULL DEFAULT NULL');
  await ensureColumn(db, 'org_posts', 'event_location', '`event_location` varchar(255) NULL DEFAULT NULL');
  await ensureColumn(db, 'org_posts', 'members_only', '`members_only` tinyint(1) NOT NULL DEFAULT 0');
  await ensureEventPostType(db);

  await db.query(
    `CREATE TABLE IF NOT EXISTS org_post_progress (
       id int unsigned NOT NULL AUTO_INCREMENT,
       post_id int unsigned NOT NULL,
       user_id int unsigned NOT NULL,
       status enum('started','completed') NOT NULL,
       started_at datetime NOT NULL,
       completed_at datetime DEFAULT NULL,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_org_post_progress_user_post (user_id, post_id),
       KEY idx_org_post_progress_post_status (post_id, status),
       CONSTRAINT fk_org_post_progress_post FOREIGN KEY (post_id) REFERENCES org_posts (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_post_progress_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS org_learning_badges (
       id int unsigned NOT NULL AUTO_INCREMENT,
       user_id int unsigned NOT NULL,
       badge_key varchar(80) NOT NULL,
       organization_id int unsigned DEFAULT NULL,
       label varchar(200) NOT NULL,
       earned_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_org_learning_badges_user_badge (user_id, badge_key),
       KEY idx_org_learning_badges_user (user_id, earned_at),
       CONSTRAINT fk_org_learning_badges_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_learning_badges_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS org_post_rsvps (
       id int unsigned NOT NULL AUTO_INCREMENT,
       post_id int unsigned NOT NULL,
       user_id int unsigned NOT NULL,
       response enum('yes','maybe','no') NOT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_org_post_rsvps_post_user (post_id, user_id),
       KEY idx_org_post_rsvps_post_response (post_id, response),
       CONSTRAINT fk_org_post_rsvps_post FOREIGN KEY (post_id) REFERENCES org_posts (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_post_rsvps_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await ensureIndex(db, 'org_post_progress', 'uq_org_post_progress_user_post', 'UNIQUE KEY `uq_org_post_progress_user_post` (`user_id`, `post_id`)');
  await ensureIndex(db, 'org_post_progress', 'idx_org_post_progress_post_status', 'KEY `idx_org_post_progress_post_status` (`post_id`, `status`)');
  await ensureIndex(db, 'org_learning_badges', 'uq_org_learning_badges_user_badge', 'UNIQUE KEY `uq_org_learning_badges_user_badge` (`user_id`, `badge_key`)');
  await ensureIndex(db, 'org_post_rsvps', 'uq_org_post_rsvps_post_user', 'UNIQUE KEY `uq_org_post_rsvps_post_user` (`post_id`, `user_id`)');
  await ensureIndex(db, 'org_post_rsvps', 'idx_org_post_rsvps_post_response', 'KEY `idx_org_post_rsvps_post_response` (`post_id`, `response`)');
}

async function ensureColumn(db, table, column, definition) {
  if (await columnExists(db, table, column)) return;
  await db.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
}

async function ensureIndex(db, table, indexName, definition) {
  if (await indexExists(db, table, indexName)) return;
  await db.query(`ALTER TABLE \`${table}\` ADD ${definition}`);
}

async function ensureEventPostType(db) {
  const [[col]] = await db.query(
    `SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'org_posts' AND COLUMN_NAME = 'post_type'`
  );
  if (!col) return;
  if (String(col.column_type).includes("'event'")) return;
  await db.query(
    "ALTER TABLE org_posts MODIFY COLUMN post_type ENUM('prayer','class','announcement','event') NOT NULL"
  );
}

module.exports = { name: NAME, up };
