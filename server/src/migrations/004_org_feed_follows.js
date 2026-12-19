// =============================================================================
// 004_org_feed_follows
//
// Member follows and the org/KC post feed (Phase A). Additive and idempotent.
// No drops. Follow does not write contacts.home_org_id or home_org_history.
// activities.entity_type gains 'org_post' so a KC hide can be logged against
// the post. The enum change is a MODIFY, guarded by the current column type,
// the same kind of change as adding 'role'.
// =============================================================================

const { indexExists } = require('./001_home_org_foundation');

const NAME = '004_org_feed_follows';

const ENTITY_TYPES = [
  'contact', 'organization', 'deal', 'task', 'user', 'invoice', 'payment',
  'subscription', 'recurring_invoice', 'volunteer_compliance_item', 'role', 'org_post',
];

async function up(db) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS org_follows (
       id int unsigned NOT NULL AUTO_INCREMENT,
       contact_id int unsigned NOT NULL,
       organization_id int unsigned NOT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       UNIQUE KEY uq_org_follows_contact_org (contact_id, organization_id),
       KEY idx_org_follows_org (organization_id),
       CONSTRAINT fk_org_follows_contact FOREIGN KEY (contact_id) REFERENCES contacts (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_follows_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  await db.query(
    `CREATE TABLE IF NOT EXISTS org_posts (
       id int unsigned NOT NULL AUTO_INCREMENT,
       organization_id int unsigned DEFAULT NULL,
       scope enum('org','global') NOT NULL,
       post_type enum('prayer','class','announcement') NOT NULL,
       title varchar(200) NOT NULL,
       body text NOT NULL,
       image_url varchar(500) DEFAULT NULL,
       link_url varchar(500) DEFAULT NULL,
       org_status enum('published','unpublished') NOT NULL DEFAULT 'published',
       kc_hidden tinyint(1) NOT NULL DEFAULT 0,
       published_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       created_by int unsigned DEFAULT NULL,
       hidden_by int unsigned DEFAULT NULL,
       hidden_at datetime DEFAULT NULL,
       created_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
       updated_at datetime NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
       PRIMARY KEY (id),
       KEY idx_org_posts_org_feed (organization_id, org_status, kc_hidden, published_at, id),
       KEY idx_org_posts_scope_feed (scope, org_status, kc_hidden, published_at, id),
       CONSTRAINT fk_org_posts_org FOREIGN KEY (organization_id) REFERENCES organizations (id) ON DELETE CASCADE,
       CONSTRAINT fk_org_posts_author FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL,
       CONSTRAINT fk_org_posts_hider FOREIGN KEY (hidden_by) REFERENCES users (id) ON DELETE SET NULL
     ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`
  );

  if (!(await indexExists(db, 'org_follows', 'idx_org_follows_org'))) {
    await db.query('ALTER TABLE `org_follows` ADD KEY `idx_org_follows_org` (`organization_id`)');
  }
  if (!(await indexExists(db, 'org_posts', 'idx_org_posts_org_feed'))) {
    await db.query(
      'ALTER TABLE `org_posts` ADD KEY `idx_org_posts_org_feed` (`organization_id`, `org_status`, `kc_hidden`, `published_at`, `id`)'
    );
  }
  if (!(await indexExists(db, 'org_posts', 'idx_org_posts_scope_feed'))) {
    await db.query(
      'ALTER TABLE `org_posts` ADD KEY `idx_org_posts_scope_feed` (`scope`, `org_status`, `kc_hidden`, `published_at`, `id`)'
    );
  }

  await ensureOrgPostEntityType(db);
}

async function ensureOrgPostEntityType(db) {
  const [[col]] = await db.query(
    `SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'activities' AND COLUMN_NAME = 'entity_type'`
  );
  if (!col) return;
  if (String(col.column_type).includes("'org_post'")) return;
  const list = ENTITY_TYPES.map((name) => `'${name}'`).join(',');
  await db.query(
    `ALTER TABLE activities MODIFY COLUMN entity_type ENUM(${list}) NOT NULL`
  );
}

module.exports = { name: NAME, up, ENTITY_TYPES };
