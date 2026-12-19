// =============================================================================
// Phase B interactions.
//
// Amens, comments, and member prayer requests sit on the Phase A feed.
// A member can act only on a post their feed can already show. A comment on
// a followed org's post is queued to that org as name and text. No email,
// phone, or other member column is selected for that org. KC hide wins over
// an org approval. Amen clicks are not written to activities.
// =============================================================================

const { db } = require('../db');
const feed = require('./orgFeed');

const COMMENT_MAX = 1000;
const PRAYER_MAX = 2000;
const NOTE_MAX = 500;
const COMMENT_PAGE = 5;
const COMMENT_PAGE_MAX = 20;

const DEFAULT_SETTINGS = Object.freeze({
  comment_mode: 'auto',
  prayer_mode: 'approval',
  viewer_post_mode: 'auto',
});

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function normalizeMode(value, fallback) {
  return value === 'auto' || value === 'approval' ? value : fallback;
}

function viewerPostHeld({ role, viewerPostMode }) {
  return role === 'viewer' && viewerPostMode === 'approval';
}

function commentPublishStatus({ scope, orgMode, kcMode }) {
  if (scope === 'global') return kcMode === 'approval' ? 'pending' : 'published';
  return orgMode === 'approval' ? 'pending' : 'published';
}

function prayerPublishStatus({ visibility, prayerMode }) {
  if (visibility !== 'org_feed') return 'published';
  return prayerMode === 'approval' ? 'pending' : 'published';
}

function readVisibility(raw) {
  if (raw == null || raw === '' || raw === 'org_only') return 'org_only';
  if (raw === 'org_feed') return 'org_feed';
  throw httpError(400, 'Visibility must be org only or share to the org feed.');
}

function plainText(value, { max, empty, label }) {
  const text = String(value == null ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) throw httpError(400, empty);
  if (text.length > max) throw httpError(400, `${label} must be ${max} characters or fewer.`);
  return text;
}

function sanitizeComment(value) {
  return plainText(value, { max: COMMENT_MAX, empty: 'Comment is required', label: 'Comment' });
}

function sanitizePrayer(value) {
  return plainText(value, { max: PRAYER_MAX, empty: 'Prayer request is required', label: 'Prayer request' });
}

function sanitizeNote(value) {
  if (value == null || String(value).trim() === '') return null;
  const text = String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (text.length > NOTE_MAX) throw httpError(400, `Note must be ${NOTE_MAX} characters or fewer.`);
  return text;
}

function namedIn(ids, prefix) {
  const params = {};
  const marks = [];
  ids.forEach((id, index) => {
    const key = `${prefix}${index}`;
    marks.push(`:${key}`);
    params[key] = Number(id);
  });
  return { marks: marks.join(', '), params };
}

function pageLimit(raw, fallback, max) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, n);
}

function encodeTimeCursor(row, field = 'created_at') {
  return Buffer.from(`${feed.stamp(row[field])}|${Number(row.id)}`, 'utf8').toString('base64url');
}

function readTimeCursor(raw) {
  if (raw == null || raw === '') return null;
  let text = '';
  try {
    text = Buffer.from(String(raw), 'base64url').toString('utf8');
  } catch (_err) {
    text = '';
  }
  const match = text.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\|(\d+)$/);
  if (!match) throw httpError(400, 'Invalid cursor');
  return { t: match[1], id: Number(match[2]) };
}

function isOlderThan(row, cursor, field = 'created_at') {
  const t = feed.stamp(row[field]);
  if (t < cursor.t) return true;
  if (t > cursor.t) return false;
  return Number(row.id) < Number(cursor.id);
}

function sliceNewest(rows, cursor, limit, field = 'created_at') {
  const sorted = [...(rows || [])].sort((a, b) => {
    const ta = feed.stamp(a[field]);
    const tb = feed.stamp(b[field]);
    if (ta !== tb) return ta < tb ? 1 : -1;
    return Number(b.id) - Number(a.id);
  });
  const older = cursor ? sorted.filter((row) => isOlderThan(row, cursor, field)) : sorted;
  const page = older.slice(0, limit);
  const next = older.length > limit ? encodeTimeCursor(page[page.length - 1], field) : null;
  return { page, next };
}

async function getModerationSettings(organizationId) {
  const [[row]] = await db.query(
    `SELECT /* org-moderation */ comment_mode, prayer_mode, viewer_post_mode
       FROM org_moderation_settings
      WHERE organization_id = :id`,
    { id: Number(organizationId) }
  );
  if (!row) return { ...DEFAULT_SETTINGS };
  return {
    comment_mode: normalizeMode(row.comment_mode, DEFAULT_SETTINGS.comment_mode),
    prayer_mode: normalizeMode(row.prayer_mode, DEFAULT_SETTINGS.prayer_mode),
    viewer_post_mode: normalizeMode(row.viewer_post_mode, DEFAULT_SETTINGS.viewer_post_mode),
  };
}

async function saveModerationSettings(organizationId, input, userId) {
  const next = {
    comment_mode: normalizeMode(input.comment_mode, null),
    prayer_mode: normalizeMode(input.prayer_mode, null),
    viewer_post_mode: normalizeMode(input.viewer_post_mode, null),
  };
  if (!next.comment_mode || !next.prayer_mode || !next.viewer_post_mode) {
    throw httpError(400, 'Each setting must be auto or approval.');
  }
  await db.query(
    `INSERT /* org-moderation-upsert */ INTO org_moderation_settings
       (organization_id, comment_mode, prayer_mode, viewer_post_mode, updated_by)
     VALUES (:orgId, :commentMode, :prayerMode, :viewerPostMode, :userId)
     ON DUPLICATE KEY UPDATE
       comment_mode = VALUES(comment_mode),
       prayer_mode = VALUES(prayer_mode),
       viewer_post_mode = VALUES(viewer_post_mode),
       updated_by = VALUES(updated_by)`,
    {
      orgId: Number(organizationId),
      commentMode: next.comment_mode,
      prayerMode: next.prayer_mode,
      viewerPostMode: next.viewer_post_mode,
      userId,
    }
  );
  return next;
}

async function getKcCommentMode() {
  const [[row]] = await db.query(
    'SELECT /* kc-moderation */ comment_mode FROM kc_feed_settings WHERE id = 1'
  );
  return row?.comment_mode === 'approval' ? 'approval' : 'auto';
}

async function saveKcCommentMode(mode, userId) {
  const commentMode = normalizeMode(mode, null);
  if (!commentMode) throw httpError(400, 'Comment setting must be auto or approval.');
  await db.query(
    `INSERT /* kc-moderation-upsert */ INTO kc_feed_settings (id, comment_mode, updated_by)
     VALUES (1, :commentMode, :userId)
     ON DUPLICATE KEY UPDATE comment_mode = VALUES(comment_mode), updated_by = VALUES(updated_by)`,
    { commentMode, userId }
  );
  return { comment_mode: commentMode };
}

async function authorName(userId) {
  const [[row]] = await db.query(
    `SELECT /* feed-author */
            TRIM(CONCAT(COALESCE(c.first_name, ''), ' ', COALESCE(c.last_name, ''))) AS contact_name,
            TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))) AS user_name
       FROM users u
       LEFT JOIN contacts c ON c.id = u.contact_id
      WHERE u.id = :id`,
    { id: userId }
  );
  const contact = String(row?.contact_name || '').replace(/\s+/g, ' ').trim();
  const user = String(row?.user_name || '').replace(/\s+/g, ' ').trim();
  return (contact || user || 'Member').slice(0, 200);
}

async function assertVisiblePost(userId, postId) {
  const actor = await feed.loadActor(userId);
  const followOrgIds = await feed.loadFollowIds(actor.contactId);
  const audience = feed.audienceForMember({ homeOrgId: actor.homeOrgId, followOrgIds });
  const post = await feed.loadPost(postId);
  if (!feed.rowVisible(post, audience)) throw httpError(404, 'Post not found');
  return { post, actor, audience };
}

function shapeComment(row, userId) {
  const mine = Number(row.user_id) === Number(userId);
  const item = {
    id: Number(row.id),
    body: row.body,
    author_name: row.author_name || 'Member',
    created_at: feed.toIsoUtc(row.created_at),
    status: row.status,
    mine,
  };
  if (mine && row.review_note) item.review_note = row.review_note;
  return item;
}

function shapePrayer(row, { includeAuthor = true } = {}) {
  const item = {
    id: Number(row.id),
    body: row.body,
    visibility: row.visibility,
    status: row.status,
    review_note: row.review_note || null,
    kc_hidden: Number(row.kc_hidden) === 1,
    created_at: feed.toIsoUtc(row.created_at),
  };
  if (includeAuthor) item.author_name = row.author_name || 'Member';
  return item;
}

function shapeQueueItem(row) {
  return {
    kind: row.kind,
    id: Number(row.id),
    author_name: row.author_name || 'Member',
    title: row.title || null,
    text: row.body_text || row.text || row.body || '',
    post_id: row.post_id == null || row.post_id === '' ? null : Number(row.post_id),
    visibility: row.visibility || null,
    status: row.status,
    kc_hidden: Number(row.kc_hidden) === 1,
    created_at: feed.toIsoUtc(row.created_at),
    organization_name: row.organization_name || null,
  };
}

async function attachFeedCounts(rows, userId) {
  const ids = (rows || [])
    .filter((row) => row.item_kind !== 'prayer_request')
    .map((row) => Number(row.id))
    .filter(Boolean);
  if (!ids.length) return;
  const { marks, params } = namedIn(ids, 'post');
  const [amens] = await db.query(
    `SELECT /* amen-counts */ post_id, COUNT(*) AS amen_count,
            MAX(CASE WHEN user_id = :userId THEN 1 ELSE 0 END) AS amened
       FROM org_post_amens
      WHERE post_id IN (${marks})
      GROUP BY post_id`,
    { ...params, userId: Number(userId) }
  );
  const [comments] = await db.query(
    `SELECT /* comment-counts */ post_id, COUNT(*) AS comment_count
       FROM org_post_comments
      WHERE kc_hidden = 0 AND status = 'published' AND post_id IN (${marks})
      GROUP BY post_id`,
    params
  );
  const amenMap = new Map((amens || []).map((row) => [Number(row.post_id), row]));
  const commentMap = new Map((comments || []).map((row) => [Number(row.post_id), row]));
  for (const row of rows) {
    if (row.item_kind === 'prayer_request') continue;
    const amen = amenMap.get(Number(row.id));
    const comment = commentMap.get(Number(row.id));
    row.amen_count = Number(amen?.amen_count || 0);
    row.amened = Number(amen?.amened || 0) > 0;
    row.comment_count = Number(comment?.comment_count || 0);
  }
}

async function listFeedPrayers({ homeOrgId, cursor, limit }) {
  const size = feed.feedLimit(limit);
  const cursorIsPost = !cursor || cursor.kind !== 'prayer_request' ? 1 : 0;
  const [rows] = await db.query(
    `SELECT /* member-prayers */ pr.id, pr.organization_id, pr.body, pr.author_name,
            pr.created_at AS published_at, pr.kc_hidden, pr.status, pr.visibility,
            o.name AS organization_name, pp.logo_url
       FROM prayer_requests pr
       JOIN organizations o ON o.id = pr.organization_id
       LEFT JOIN partner_profiles pp ON pp.organization_id = pr.organization_id
      WHERE pr.organization_id = :homeOrgId
        AND pr.visibility = 'org_feed'
        AND pr.status = 'published'
        AND pr.kc_hidden = 0
        AND (:cursorAt IS NULL
             OR pr.created_at < :cursorAt
             OR (pr.created_at = :cursorAt AND :cursorIsPost = 1)
             OR (pr.created_at = :cursorAt AND :cursorIsPost = 0 AND pr.id < :cursorId))
      ORDER BY pr.created_at DESC, pr.id DESC
      LIMIT ${size + 1}`,
    {
      homeOrgId: Number(homeOrgId),
      cursorAt: cursor ? cursor.t : null,
      cursorId: cursor ? cursor.id : null,
      cursorIsPost,
    }
  );
  return (rows || []).map((row) => ({
    id: Number(row.id),
    organization_id: Number(row.organization_id),
    scope: 'org',
    post_type: 'prayer_request',
    title: 'Prayer request',
    body: row.body,
    org_status: 'published',
    kc_hidden: row.kc_hidden,
    published_at: row.published_at,
    organization_name: row.organization_name,
    logo_url: row.logo_url || null,
    visibility: row.visibility,
    status: row.status,
    author_name: row.author_name,
  }));
}

async function amenState(postId, userId) {
  const [[row]] = await db.query(
    `SELECT /* amen-count-one */ COUNT(*) AS n,
            SUM(CASE WHEN user_id = :userId THEN 1 ELSE 0 END) AS mine
       FROM org_post_amens
      WHERE post_id = :postId`,
    { postId: Number(postId), userId: Number(userId) }
  );
  return { amened: Number(row?.mine || 0) > 0, amen_count: Number(row?.n || 0) };
}

async function setAmen({ userId, postId, amened }) {
  await assertVisiblePost(userId, postId);
  let next = amened;
  if (typeof next !== 'boolean') {
    const current = await amenState(postId, userId);
    next = !current.amened;
  }
  if (next) {
    await db.query(
      `INSERT /* amen-insert */ INTO org_post_amens (post_id, user_id)
       VALUES (:postId, :userId)
       ON DUPLICATE KEY UPDATE user_id = user_id`,
      { postId: Number(postId), userId: Number(userId) }
    );
  } else {
    await db.query(
      'DELETE /* amen-delete */ FROM org_post_amens WHERE post_id = :postId AND user_id = :userId',
      { postId: Number(postId), userId: Number(userId) }
    );
  }
  return amenState(postId, userId);
}

async function loadCommentById(id) {
  const [[row]] = await db.query(
    `SELECT /* comment-by-id */ id, post_id, organization_id, user_id, author_name, body, status,
            review_note, kc_hidden, created_at
       FROM org_post_comments
      WHERE id = :id`,
    { id: Number(id) }
  );
  return row || null;
}

async function addComment({ userId, postId, body }) {
  const { post } = await assertVisiblePost(userId, postId);
  const text = sanitizeComment(body);
  const name = await authorName(userId);
  const global = post.scope === 'global' || post.organization_id == null;
  const orgId = global ? null : Number(post.organization_id);
  const status = commentPublishStatus({
    scope: global ? 'global' : 'org',
    orgMode: global ? 'auto' : (await getModerationSettings(orgId)).comment_mode,
    kcMode: global ? await getKcCommentMode() : 'auto',
  });
  const [result] = await db.query(
    `INSERT /* comment-insert */ INTO org_post_comments
       (post_id, organization_id, user_id, author_name, body, status)
     VALUES (:postId, :organizationId, :userId, :authorName, :body, :status)`,
    {
      postId: Number(post.id),
      organizationId: orgId,
      userId: Number(userId),
      authorName: name,
      body: text,
      status,
    }
  );
  const row = await loadCommentById(result.insertId);
  const notifications = require('./orgNotifications');
  if (status === 'published') {
    await notifications.onPublishedComment({ post, commenterUserId: userId, commentId: result.insertId });
  } else if (status === 'pending' && orgId) {
    await notifications.onQueueItem({
      organizationId: orgId,
      title: 'A comment is waiting in your queue',
      excludeUserId: userId,
      entityType: 'org_comment',
      entityId: result.insertId,
    });
  }
  return shapeComment(row || {
    id: result.insertId, user_id: userId, author_name: name, body: text, status, created_at: new Date().toISOString(),
  }, userId);
}

async function listComments({ userId, postId, cursor, limit }) {
  await assertVisiblePost(userId, postId);
  const size = pageLimit(limit, COMMENT_PAGE, COMMENT_PAGE_MAX);
  const decoded = readTimeCursor(cursor);
  const [rows] = await db.query(
    `SELECT /* comment-list */ id, post_id, user_id, author_name, body, status, review_note, created_at
       FROM org_post_comments
      WHERE post_id = :postId
        AND kc_hidden = 0
        AND (status = 'published' OR (user_id = :userId AND status IN ('pending', 'rejected')))
        AND (:cursorAt IS NULL OR created_at < :cursorAt OR (created_at = :cursorAt AND id < :cursorId))
      ORDER BY created_at DESC, id DESC
      LIMIT ${size + 1}`,
    {
      postId: Number(postId),
      userId: Number(userId),
      cursorAt: decoded ? decoded.t : null,
      cursorId: decoded ? decoded.id : null,
    }
  );
  const { page, next } = sliceNewest(rows || [], decoded, size);
  return { rows: page.map((row) => shapeComment(row, userId)), next_cursor: next };
}

async function deleteComment({ userId, postId, commentId }) {
  const [[row]] = await db.query(
    `SELECT /* comment-one */ id, post_id, user_id
       FROM org_post_comments
      WHERE id = :id AND post_id = :postId`,
    { id: Number(commentId), postId: Number(postId) }
  );
  if (!row || Number(row.user_id) !== Number(userId)) throw httpError(404, 'Comment not found');
  await db.query(
    'DELETE /* comment-delete */ FROM org_post_comments WHERE id = :id AND user_id = :userId',
    { id: Number(commentId), userId: Number(userId) }
  );
  return { deleted: true };
}

async function addPrayer({ userId, body, visibility }) {
  const actor = await feed.loadActor(userId);
  if (!actor.homeOrgId) {
    throw httpError(400, 'You need a Home Org before you can submit a prayer request.');
  }
  const text = sanitizePrayer(body);
  const audience = readVisibility(visibility);
  const settings = await getModerationSettings(actor.homeOrgId);
  const status = prayerPublishStatus({ visibility: audience, prayerMode: settings.prayer_mode });
  const name = await authorName(userId);
  const [result] = await db.query(
    `INSERT /* prayer-insert */ INTO prayer_requests
       (organization_id, user_id, author_name, body, visibility, status)
     VALUES (:organizationId, :userId, :authorName, :body, :visibility, :status)`,
    {
      organizationId: actor.homeOrgId,
      userId: Number(userId),
      authorName: name,
      body: text,
      visibility: audience,
      status,
    }
  );
  if (status === 'pending' && audience === 'org_feed') {
    const notifications = require('./orgNotifications');
    await notifications.onQueueItem({
      organizationId: actor.homeOrgId,
      title: 'A prayer request is waiting in your queue',
      excludeUserId: userId,
      entityType: 'prayer_request',
      entityId: result.insertId,
    });
  }
  return shapePrayer({
    id: result.insertId,
    body: text,
    author_name: name,
    visibility: audience,
    status,
    review_note: null,
    kc_hidden: 0,
    created_at: new Date().toISOString(),
  });
}

async function listOwnPrayers(userId, query) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const params = { userId: Number(userId) };
  const [[{ total }]] = await db.query(
    'SELECT COUNT(*) AS total FROM prayer_requests WHERE user_id = :userId',
    params
  );
  const [rows] = await db.query(
    `SELECT /* prayer-mine */ id, author_name, body, visibility, status, review_note, kc_hidden, created_at
       FROM prayer_requests
      WHERE user_id = :userId
      ORDER BY created_at DESC, id DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return {
    rows: (rows || []).map((row) => shapePrayer(row)),
    page,
    pageSize,
    total: Number(total || 0),
  };
}

async function listOrgPrayers(organizationId, query) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const params = { orgId: Number(organizationId) };
  const [[{ total }]] = await db.query(
    'SELECT COUNT(*) AS total FROM prayer_requests WHERE organization_id = :orgId',
    params
  );
  const [rows] = await db.query(
    `SELECT /* prayer-org-list */ id, author_name, body, visibility, status, review_note, kc_hidden, created_at
       FROM prayer_requests
      WHERE organization_id = :orgId
      ORDER BY created_at DESC, id DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return {
    rows: (rows || []).map((row) => shapePrayer(row)),
    page,
    pageSize,
    total: Number(total || 0),
  };
}

function buildQueueSql({ staffAll }) {
  const commentOrg = staffAll ? '1 = 1' : 'c.organization_id = :orgId';
  const prayerOrg = staffAll ? '1 = 1' : 'pr.organization_id = :orgId';
  const postOrg = staffAll ? "p.scope = 'org'" : 'p.organization_id = :orgId';
  const sql = `SELECT /* org-queue-page */ kind, id, author_name, title, body_text, post_id, visibility, status, kc_hidden, created_at, organization_name
    FROM (
      SELECT 'comment' AS kind, c.id AS id, c.author_name AS author_name, p.title AS title, c.body AS body_text,
             c.post_id AS post_id, NULL AS visibility, c.status AS status, c.kc_hidden AS kc_hidden,
             c.created_at AS created_at, COALESCE(o.name, 'Kingdom Connections') AS organization_name
        FROM org_post_comments c
        JOIN org_posts p ON p.id = c.post_id
        LEFT JOIN organizations o ON o.id = c.organization_id
       WHERE ${commentOrg} AND c.status = 'pending'
      UNION ALL
      SELECT 'prayer_request', pr.id, pr.author_name, 'Prayer request', pr.body,
             NULL, pr.visibility, pr.status, pr.kc_hidden,
             pr.created_at, o.name
        FROM prayer_requests pr
        LEFT JOIN organizations o ON o.id = pr.organization_id
       WHERE ${prayerOrg} AND pr.visibility = 'org_feed' AND pr.status = 'pending'
      UNION ALL
      SELECT 'post', p.id,
             COALESCE(NULLIF(TRIM(CONCAT(COALESCE(cu.first_name, ''), ' ', COALESCE(cu.last_name, ''))), ''),
                      NULLIF(TRIM(CONCAT(COALESCE(uu.first_name, ''), ' ', COALESCE(uu.last_name, ''))), ''),
                      'Member'),
             p.title, p.body,
             NULL, NULL, 'pending', p.kc_hidden,
             p.created_at, o.name
        FROM org_posts p
        LEFT JOIN users uu ON uu.id = p.created_by
        LEFT JOIN contacts cu ON cu.id = uu.contact_id
        LEFT JOIN organizations o ON o.id = p.organization_id
       WHERE ${postOrg} AND p.moderation_status = 'pending'
    ) queued`;
  const countSql = `SELECT /* org-queue-count */ (
      (SELECT COUNT(*) FROM org_post_comments c WHERE ${commentOrg} AND c.status = 'pending')
      + (SELECT COUNT(*) FROM prayer_requests pr WHERE ${prayerOrg} AND pr.visibility = 'org_feed' AND pr.status = 'pending')
      + (SELECT COUNT(*) FROM org_posts p WHERE ${postOrg} AND p.moderation_status = 'pending')
    ) AS n`;
  return { sql, countSql };
}

async function listQueue({ organizationId, staffAll, query }) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const built = buildQueueSql({ staffAll: !!staffAll });
  const params = staffAll ? {} : { orgId: Number(organizationId) };
  const [[countRow]] = await db.query(built.countSql, params);
  const [rows] = await db.query(
    `${built.sql} ORDER BY created_at DESC, id DESC LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return {
    rows: (rows || []).map(shapeQueueItem),
    page,
    pageSize,
    total: Number(countRow?.n || 0),
  };
}

async function queueCount(organizationId) {
  const built = buildQueueSql({ staffAll: false });
  const [[row]] = await db.query(built.countSql, { orgId: Number(organizationId) });
  const reports = require('./orgReports');
  const extra = await reports.openCount(organizationId);
  return Number(row?.n || 0) + Number(extra || 0);
}

async function loadQueueComment(id) {
  const [[row]] = await db.query(
    `SELECT /* queue-comment */ c.id, c.post_id, c.organization_id, c.user_id, c.author_name, c.body, c.status,
            c.kc_hidden, c.created_at, c.review_note, p.title AS post_title, p.scope AS post_scope,
            p.created_by AS post_created_by,
            COALESCE(o.name, 'Kingdom Connections') AS organization_name
       FROM org_post_comments c
       JOIN org_posts p ON p.id = c.post_id
       LEFT JOIN organizations o ON o.id = c.organization_id
      WHERE c.id = :id`,
    { id: Number(id) }
  );
  return row || null;
}

async function loadQueuePrayer(id) {
  const [[row]] = await db.query(
    `SELECT /* queue-prayer */ pr.id, pr.organization_id, pr.user_id, pr.author_name, pr.body, pr.visibility, pr.status,
            pr.kc_hidden, pr.created_at, pr.review_note, o.name AS organization_name
       FROM prayer_requests pr
       LEFT JOIN organizations o ON o.id = pr.organization_id
      WHERE pr.id = :id`,
    { id: Number(id) }
  );
  return row || null;
}

async function loadQueuePost(id) {
  const [[row]] = await db.query(
    `SELECT /* queue-post */ p.id, p.organization_id, p.scope, p.created_by, p.title, p.body, p.org_status,
            p.moderation_status, p.kc_hidden, p.created_at, p.moderation_note,
            o.name AS organization_name,
            COALESCE(NULLIF(TRIM(CONCAT(COALESCE(cu.first_name, ''), ' ', COALESCE(cu.last_name, ''))), ''),
                     NULLIF(TRIM(CONCAT(COALESCE(uu.first_name, ''), ' ', COALESCE(uu.last_name, ''))), ''),
                     'Member') AS author_name
       FROM org_posts p
       LEFT JOIN users uu ON uu.id = p.created_by
       LEFT JOIN contacts cu ON cu.id = uu.contact_id
       LEFT JOIN organizations o ON o.id = p.organization_id
      WHERE p.id = :id`,
    { id: Number(id) }
  );
  return row || null;
}

function assertQueueOrg(row, { staff, organizationId }) {
  if (!row) throw httpError(404, 'Not found');
  if (staff) return;
  if (row.organization_id == null || Number(row.organization_id) !== Number(organizationId)) {
    throw httpError(404, 'Not found');
  }
  if (row.post_scope === 'global') throw httpError(404, 'Not found');
}

function reviewLog({ staff, entityType, entityId, action, organizationId, kind, decision }) {
  const who = staff ? 'Kingdom Connections' : 'Organization';
  const verb = decision === 'approve' ? 'approved' : 'rejected';
  const noun = kind === 'prayer_request' ? 'a prayer request' : (kind === 'post' ? 'a post' : 'a comment');
  return {
    entityType,
    entityId,
    action,
    description: `${who} ${verb} ${noun}`,
    meta: { organization_id: organizationId || null, kind, decision },
  };
}

async function reviewItem({ organizationId, staff, kind, id, decision, note, userId }) {
  if (decision !== 'approve' && decision !== 'reject') throw httpError(400, 'Decision must be approve or reject.');
  const noteText = sanitizeNote(note);
  if (kind === 'comment') return reviewComment({ organizationId, staff, id, decision, noteText, userId });
  if (kind === 'prayer_request') return reviewPrayer({ organizationId, staff, id, decision, noteText, userId });
  if (kind === 'post') return reviewPost({ organizationId, staff, id, decision, noteText, userId });
  throw httpError(400, 'Unknown queue item.');
}

async function notifyDecision({ userId, kind, approved, note, entityType, entityId }) {
  const notifications = require('./orgNotifications');
  await notifications.onReviewed({ userId, kind, approved, note, entityType, entityId });
}

async function reviewComment({ organizationId, staff, id, decision, noteText, userId }) {
  const row = await loadQueueComment(id);
  assertQueueOrg(row, { staff, organizationId });
  if (row.status !== 'pending') throw httpError(400, 'That item is not waiting for review.');
  const status = decision === 'approve' ? 'published' : 'rejected';
  await db.query(
    `UPDATE /* queue-comment-review */ org_post_comments
        SET status = :status, review_note = :note, reviewed_by = :userId, reviewed_at = NOW()
      WHERE id = :id AND status = 'pending'`,
    { status, note: noteText, userId, id: Number(id) }
  );
  const next = await loadQueueComment(id);
  const approved = decision === 'approve';
  await notifyDecision({
    userId: row.user_id,
    kind: 'comment',
    approved,
    note: noteText,
    entityType: 'org_comment',
    entityId: Number(id),
  });
  if (approved) {
    const notifications = require('./orgNotifications');
    await notifications.onPublishedComment({
      post: { id: row.post_id, scope: row.post_scope, created_by: row.post_created_by, title: row.post_title },
      commenterUserId: row.user_id,
      commentId: Number(id),
    });
  }
  return {
    item: shapeQueueItem({
      kind: 'comment',
      id: next.id,
      author_name: next.author_name,
      title: next.post_title,
      body_text: next.body,
      post_id: next.post_id,
      status: next.status,
      kc_hidden: next.kc_hidden,
      created_at: next.created_at,
      organization_name: next.organization_name,
    }),
    log: reviewLog({
      staff,
      entityType: 'org_comment',
      entityId: Number(id),
      action: decision === 'approve' ? 'org_comment_approved' : 'org_comment_rejected',
      organizationId: row.organization_id,
      kind: 'comment',
      decision,
    }),
  };
}

async function reviewPrayer({ organizationId, staff, id, decision, noteText, userId }) {
  const row = await loadQueuePrayer(id);
  assertQueueOrg(row, { staff, organizationId });
  if (row.status !== 'pending') throw httpError(400, 'That item is not waiting for review.');
  const status = decision === 'approve' ? 'published' : 'rejected';
  await db.query(
    `UPDATE /* queue-prayer-review */ prayer_requests
        SET status = :status, review_note = :note, reviewed_by = :userId, reviewed_at = NOW()
      WHERE id = :id AND status = 'pending'`,
    { status, note: noteText, userId, id: Number(id) }
  );
  const next = await loadQueuePrayer(id);
  await notifyDecision({
    userId: row.user_id,
    kind: 'prayer_request',
    approved: decision === 'approve',
    note: noteText,
    entityType: 'prayer_request',
    entityId: Number(id),
  });
  return {
    item: shapeQueueItem({
      kind: 'prayer_request',
      id: next.id,
      author_name: next.author_name,
      title: 'Prayer request',
      body_text: next.body,
      visibility: next.visibility,
      status: next.status,
      kc_hidden: next.kc_hidden,
      created_at: next.created_at,
      organization_name: next.organization_name,
    }),
    log: reviewLog({
      staff,
      entityType: 'prayer_request',
      entityId: Number(id),
      action: decision === 'approve' ? 'prayer_request_approved' : 'prayer_request_rejected',
      organizationId: row.organization_id,
      kind: 'prayer_request',
      decision,
    }),
  };
}

async function reviewPost({ organizationId, staff, id, decision, noteText, userId }) {
  const row = await loadQueuePost(id);
  assertQueueOrg(row, { staff, organizationId });
  if (row.moderation_status !== 'pending') throw httpError(400, 'That item is not waiting for review.');
  const approve = decision === 'approve';
  await db.query(
    `UPDATE /* queue-post-review */ org_posts
        SET moderation_status = :moderationStatus,
            moderation_note = :note,
            org_status = :orgStatus,
            reviewed_by = :userId,
            reviewed_at = NOW(),
            published_at = CASE WHEN :goLive = 1 THEN NOW() ELSE published_at END
      WHERE id = :id AND moderation_status = 'pending'`,
    {
      moderationStatus: approve ? null : 'rejected',
      note: noteText,
      orgStatus: approve ? 'published' : 'unpublished',
      userId,
      goLive: approve ? 1 : 0,
      id: Number(id),
    }
  );
  const next = await loadQueuePost(id);
  await notifyDecision({
    userId: row.created_by,
    kind: 'post',
    approved: approve,
    note: noteText,
    entityType: 'org_post',
    entityId: Number(id),
  });
  return {
    item: shapeQueueItem({
      kind: 'post',
      id: next.id,
      author_name: next.author_name,
      title: next.title,
      body_text: next.body,
      status: approve ? 'published' : 'rejected',
      kc_hidden: next.kc_hidden,
      created_at: next.created_at,
      organization_name: next.organization_name,
    }),
    log: reviewLog({
      staff,
      entityType: 'org_post',
      entityId: Number(id),
      action: decision === 'approve' ? 'org_post_approved' : 'org_post_rejected',
      organizationId: row.organization_id,
      kind: 'post',
      decision,
    }),
  };
}

async function setCommentHidden(id, hidden, userId) {
  const row = await loadQueueComment(id);
  if (!row) throw httpError(404, 'Comment not found');
  await db.query(
    `UPDATE /* comment-hide */ org_post_comments
        SET kc_hidden = :hidden,
            hidden_by = :userId,
            hidden_at = CASE WHEN :hidden = 1 THEN NOW() ELSE NULL END
      WHERE id = :id`,
    { hidden: hidden ? 1 : 0, userId, id: Number(id) }
  );
  const next = await loadQueueComment(id);
  return {
    comment: shapeStaffComment(next),
    log: {
      entityType: 'org_comment',
      entityId: Number(id),
      action: hidden ? 'org_comment_hidden' : 'org_comment_unhidden',
      description: hidden ? 'Kingdom Connections hid a comment' : 'Kingdom Connections restored a comment',
      meta: { organization_id: row.organization_id || null, post_id: row.post_id, hidden: !!hidden },
    },
  };
}

async function setPrayerHidden(id, hidden, userId) {
  const row = await loadQueuePrayer(id);
  if (!row) throw httpError(404, 'Prayer request not found');
  await db.query(
    `UPDATE /* prayer-hide */ prayer_requests
        SET kc_hidden = :hidden,
            hidden_by = :userId,
            hidden_at = CASE WHEN :hidden = 1 THEN NOW() ELSE NULL END
      WHERE id = :id`,
    { hidden: hidden ? 1 : 0, userId, id: Number(id) }
  );
  const next = await loadQueuePrayer(id);
  return {
    prayer_request: shapePrayer(next),
    log: {
      entityType: 'prayer_request',
      entityId: Number(id),
      action: hidden ? 'prayer_request_hidden' : 'prayer_request_unhidden',
      description: hidden ? 'Kingdom Connections hid a prayer request' : 'Kingdom Connections restored a prayer request',
      meta: { organization_id: row.organization_id || null, hidden: !!hidden },
    },
  };
}

function shapeStaffComment(row) {
  return {
    id: Number(row.id),
    post_id: row.post_id == null ? null : Number(row.post_id),
    post_title: row.post_title || row.title || null,
    author_name: row.author_name || 'Member',
    body: row.body,
    status: row.status,
    kc_hidden: Number(row.kc_hidden) === 1,
    created_at: feed.toIsoUtc(row.created_at),
    organization_name: row.organization_name || (row.post_scope === 'global' ? 'Kingdom Connections' : null),
  };
}

async function listStaffComments(query) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM org_post_comments', {});
  const [rows] = await db.query(
    `SELECT /* staff-comments */ c.id, c.post_id, c.author_name, c.body, c.status, c.kc_hidden, c.created_at,
            p.title AS post_title, p.scope AS post_scope, COALESCE(o.name, 'Kingdom Connections') AS organization_name
       FROM org_post_comments c
       JOIN org_posts p ON p.id = c.post_id
       LEFT JOIN organizations o ON o.id = c.organization_id
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`
  );
  return { rows: (rows || []).map(shapeStaffComment), page, pageSize, total: Number(total || 0) };
}

async function listStaffPrayers(query) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM prayer_requests', {});
  const [rows] = await db.query(
    `SELECT /* staff-prayers */ pr.id, pr.author_name, pr.body, pr.visibility, pr.status, pr.review_note,
            pr.kc_hidden, pr.created_at, o.name AS organization_name
       FROM prayer_requests pr
       LEFT JOIN organizations o ON o.id = pr.organization_id
      ORDER BY pr.created_at DESC, pr.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`
  );
  return {
    rows: (rows || []).map((row) => ({ ...shapePrayer(row), organization_name: row.organization_name || null })),
    page,
    pageSize,
    total: Number(total || 0),
  };
}

module.exports = {
  COMMENT_MAX,
  PRAYER_MAX,
  DEFAULT_SETTINGS,
  viewerPostHeld,
  commentPublishStatus,
  prayerPublishStatus,
  sanitizeComment,
  sanitizePrayer,
  sanitizeNote,
  readVisibility,
  getModerationSettings,
  saveModerationSettings,
  getKcCommentMode,
  saveKcCommentMode,
  authorName,
  assertVisiblePost,
  attachFeedCounts,
  listFeedPrayers,
  setAmen,
  addComment,
  listComments,
  deleteComment,
  addPrayer,
  listOwnPrayers,
  listOrgPrayers,
  buildQueueSql,
  listQueue,
  queueCount,
  reviewItem,
  setCommentHidden,
  setPrayerHidden,
  listStaffComments,
  listStaffPrayers,
  shapeComment,
  shapePrayer,
  shapeQueueItem,
};
