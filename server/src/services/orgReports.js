// =============================================================================
// Reports on a post, comment, or prayer request the caller can see.
// One open report per user per item. Org content goes to that org's queue
// and always to Kingdom Connections. Global content goes to KC only.
// =============================================================================

const { db } = require('../db');
const feed = require('./orgFeed');
const notifications = require('./orgNotifications');
const { round9Ready } = require('./orgRound9');

const REASONS = ['spam', 'inappropriate', 'other'];
const ITEM_TYPES = ['post', 'comment', 'prayer_request'];

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function plainNote(value) {
  if (value == null || value === '') return null;
  const text = String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (text.length > 500) throw httpError(400, 'Note must be 500 characters or fewer.');
  return text;
}

function displayName(row) {
  const contact = String(row?.contact_name || '').replace(/\s+/g, ' ').trim();
  if (contact) return contact;
  const user = String(row?.user_name || '').replace(/\s+/g, ' ').trim();
  return user || 'Member';
}

async function reporterProfile(userId) {
  const [[row]] = await db.query(
    `SELECT /* report-reporter */ u.id,
            TRIM(CONCAT(COALESCE(c.first_name, ''), ' ', COALESCE(c.last_name, ''))) AS contact_name,
            TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))) AS user_name,
            c.email, c.phone, c.home_org_id
       FROM users u
       LEFT JOIN contacts c ON c.id = u.contact_id
      WHERE u.id = :id`,
    { id: Number(userId) }
  );
  return row || null;
}

function shapeReport(row) {
  const orgId = row.organization_id == null ? null : Number(row.organization_id);
  const home = row.reporter_home_org_id == null ? null : Number(row.reporter_home_org_id);
  const follower = orgId != null && home !== orgId;
  const item = {
    kind: 'report',
    id: Number(row.id),
    item_type: row.item_type,
    item_id: Number(row.item_id),
    organization_id: orgId,
    organization_name: row.organization_name || (orgId == null ? 'Kingdom Connections' : null),
    reason: row.reason,
    note: row.note || null,
    status: row.status,
    title: row.item_title || null,
    text: row.item_text || '',
    reporter_name: row.reporter_name || 'Member',
    reporter_kind: follower ? 'follower' : 'member',
    open_count: Number(row.open_count || 0),
    created_at: feed.toIsoUtc(row.created_at),
  };
  if (!follower) {
    item.reporter_email = row.reporter_email || null;
    if (orgId != null) item.reporter_phone = row.reporter_phone || null;
  }
  return item;
}

async function visiblePost(userId, postId, orgAdminOrgId) {
  try {
    const { post } = await require('./orgInteractions').assertVisiblePost(userId, postId);
    return post;
  } catch (err) {
    if (!orgAdminOrgId) throw err;
    const post = await feed.loadPost(postId);
    if (post && post.scope === 'org' && Number(post.organization_id) === Number(orgAdminOrgId)) return post;
    throw err;
  }
}

async function loadComment(id) {
  const [[row]] = await db.query(
    `SELECT /* report-comment */ c.id, c.post_id, c.organization_id, c.user_id, c.body, c.status, c.kc_hidden,
            p.title AS post_title, p.scope AS post_scope
       FROM org_post_comments c
       JOIN org_posts p ON p.id = c.post_id
      WHERE c.id = :id`,
    { id: Number(id) }
  );
  return row || null;
}

async function loadPrayer(id) {
  const [[row]] = await db.query(
    `SELECT /* report-prayer */ id, organization_id, user_id, body, visibility, status, kc_hidden
       FROM prayer_requests
      WHERE id = :id`,
    { id: Number(id) }
  );
  return row || null;
}

async function resolveItem({ userId, itemType, itemId, orgAdminOrgId }) {
  if (!ITEM_TYPES.includes(itemType)) throw httpError(400, 'That item cannot be reported.');
  if (itemType === 'post') {
    const post = await visiblePost(userId, itemId, orgAdminOrgId);
    return {
      organizationId: post.scope === 'global' || post.organization_id == null ? null : Number(post.organization_id),
      title: post.title,
      text: post.body,
    };
  }
  if (itemType === 'comment') {
    const comment = await loadComment(itemId);
    if (!comment || Number(comment.kc_hidden) === 1) throw httpError(404, 'Not found');
    const post = await visiblePost(userId, comment.post_id, orgAdminOrgId);
    const mine = Number(comment.user_id) === Number(userId);
    const published = comment.status === 'published';
    if (!published && !mine) throw httpError(404, 'Not found');
    const global = post.scope === 'global' || comment.organization_id == null;
    return {
      organizationId: global ? null : Number(comment.organization_id),
      title: comment.post_title,
      text: comment.body,
    };
  }
  const prayer = await loadPrayer(itemId);
  if (!prayer || Number(prayer.kc_hidden) === 1) throw httpError(404, 'Not found');
  const actor = await feed.loadActor(userId);
  const home = actor.homeOrgId && Number(actor.homeOrgId) === Number(prayer.organization_id);
  const admin = orgAdminOrgId && Number(orgAdminOrgId) === Number(prayer.organization_id);
  const author = Number(prayer.user_id) === Number(userId);
  const shared = prayer.visibility === 'org_feed' && prayer.status === 'published' && home;
  if (!shared && !admin && !author) throw httpError(404, 'Not found');
  return {
    organizationId: Number(prayer.organization_id),
    title: 'Prayer request',
    text: prayer.body,
  };
}

async function createReport({ userId, itemType, itemId, reason, note, orgAdminOrgId }) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  if (!REASONS.includes(reason)) throw httpError(400, 'Choose spam, inappropriate, or other.');
  const text = plainNote(note);
  if (reason === 'other' && !text) throw httpError(400, 'Add a short note for Other.');
  const item = await resolveItem({ userId, itemType, itemId: Number(itemId), orgAdminOrgId });
  const [[open]] = await db.query(
    `SELECT /* report-open-one */ id
       FROM content_reports
      WHERE reporter_user_id = :userId AND item_type = :itemType AND item_id = :itemId
        AND status = 'open' AND open_slot = 1
      LIMIT 1`,
    { userId: Number(userId), itemType, itemId: Number(itemId) }
  );
  if (open) throw httpError(409, 'You already have an open report on that.');
  let result;
  try {
    [result] = await db.query(
      `INSERT /* report-insert */ INTO content_reports
         (item_type, item_id, organization_id, reporter_user_id, reason, note, status, open_slot)
       VALUES (:itemType, :itemId, :organizationId, :userId, :reason, :note, 'open', 1)`,
      {
        itemType,
        itemId: Number(itemId),
        organizationId: item.organizationId,
        userId: Number(userId),
        reason,
        note: text,
      }
    );
  } catch (err) {
    if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
      throw httpError(409, 'You already have an open report on that.');
    }
    throw err;
  }
  const id = result.insertId;
  await notifications.onReport({
    organizationId: item.organizationId,
    reportId: id,
    excludeUserId: userId,
  });
  return {
    report: { id: Number(id), status: 'open', item_type: itemType, item_id: Number(itemId) },
    log: {
      entityType: 'content_report',
      entityId: Number(id),
      action: 'report_created',
      description: 'A member reported an item',
      meta: {
        item_type: itemType,
        item_id: Number(itemId),
        organization_id: item.organizationId,
        reason,
      },
    },
  };
}

function reportSelect(where) {
  return `SELECT /* report-list */ r.id, r.item_type, r.item_id, r.organization_id, r.reason, r.note,
            r.status, r.created_at, o.name AS organization_name,
            TRIM(CONCAT(COALESCE(c.first_name, ''), ' ', COALESCE(c.last_name, ''))) AS contact_name,
            TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))) AS user_name,
            c.email AS reporter_email, c.phone AS reporter_phone, c.home_org_id AS reporter_home_org_id,
            COALESCE(pc.title, pp.title, 'Prayer request') AS item_title,
            COALESCE(cm.body, pr.body, pp.body, '') AS item_text,
            counts.open_count
       FROM content_reports r
       LEFT JOIN organizations o ON o.id = r.organization_id
       LEFT JOIN users u ON u.id = r.reporter_user_id
       LEFT JOIN contacts c ON c.id = u.contact_id
       LEFT JOIN org_posts pp ON r.item_type = 'post' AND pp.id = r.item_id
       LEFT JOIN org_post_comments cm ON r.item_type = 'comment' AND cm.id = r.item_id
       LEFT JOIN org_posts pc ON cm.post_id = pc.id
       LEFT JOIN prayer_requests pr ON r.item_type = 'prayer_request' AND pr.id = r.item_id
       LEFT JOIN (
         SELECT item_type, item_id, COUNT(*) AS open_count
           FROM content_reports
          WHERE status = 'open'
          GROUP BY item_type, item_id
       ) counts ON counts.item_type = r.item_type AND counts.item_id = r.item_id
      WHERE ${where}`;
}

async function listReports({ organizationId, staffAll, query }) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const where = ["r.status = 'open'"];
  const params = {};
  if (!staffAll) {
    where.push('r.organization_id = :orgId');
    params.orgId = Number(organizationId);
  }
  const whereSql = where.join(' AND ');
  const [countRows] = await db.query(
    `SELECT /* report-list-count */ COUNT(*) AS n FROM content_reports r WHERE ${whereSql}`,
    params
  );
  const [rows] = await db.query(
    `${reportSelect(whereSql)} ORDER BY r.created_at DESC, r.id DESC LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return {
    section: 'reports',
    rows: (rows || []).map((row) => shapeReport({ ...row, reporter_name: displayName(row) })),
    page,
    pageSize,
    total: Number(countRows?.[0]?.n || 0),
  };
}

async function openCount(organizationId) {
  if (!(await round9Ready())) return 0;
  const [rows] = await db.query(
    `SELECT /* report-open-count */ COUNT(*) AS n
       FROM content_reports
      WHERE organization_id = :orgId AND status = 'open'`,
    { orgId: Number(organizationId) }
  );
  return Number(rows?.[0]?.n || 0);
}

async function loadReport(id) {
  const [[row]] = await db.query(
    `SELECT /* report-one */ id, item_type, item_id, organization_id, status
       FROM content_reports
      WHERE id = :id`,
    { id: Number(id) }
  );
  return row || null;
}

function assertReportOrg(row, { staff, organizationId }) {
  if (!row || row.status !== 'open') throw httpError(404, 'Not found');
  if (staff) return;
  if (row.organization_id == null || Number(row.organization_id) !== Number(organizationId)) {
    throw httpError(404, 'Not found');
  }
}

async function closeReport(id, { status, action, userId }) {
  await db.query(
    `UPDATE /* report-close */ content_reports
        SET status = :status, open_slot = NULL, action_taken = :action,
            reviewed_by = :userId, reviewed_at = NOW()
      WHERE id = :id AND status = 'open'`,
    { status, action, userId, id: Number(id) }
  );
}

async function dismissReport({ id, staff, organizationId, userId }) {
  const row = await loadReport(id);
  assertReportOrg(row, { staff, organizationId });
  await closeReport(id, { status: 'dismissed', action: 'dismiss', userId });
  return {
    ok: true,
    log: {
      entityType: 'content_report',
      entityId: Number(id),
      action: 'report_dismissed',
      description: staff ? 'Kingdom Connections dismissed a report' : 'Organization dismissed a report',
      meta: {
        item_type: row.item_type,
        item_id: Number(row.item_id),
        organization_id: row.organization_id || null,
      },
    },
  };
}

async function orgHideItem(row, userId) {
  if (row.item_type === 'post') {
    const [result] = await db.query(
      `UPDATE /* report-org-hide-post */ org_posts
          SET org_status = 'unpublished'
        WHERE id = :id AND organization_id = :orgId AND scope = 'org'`,
      { id: Number(row.item_id), orgId: Number(row.organization_id) }
    );
    if (!result.affectedRows) throw httpError(404, 'Not found');
    return;
  }
  if (row.item_type === 'comment') {
    await db.query(
      `UPDATE /* report-org-hide-comment */ org_post_comments
          SET status = 'rejected', reviewed_by = :userId, reviewed_at = NOW()
        WHERE id = :id AND organization_id = :orgId`,
      { id: Number(row.item_id), orgId: Number(row.organization_id), userId }
    );
    return;
  }
  await db.query(
    `UPDATE /* report-org-hide-prayer */ prayer_requests
        SET status = 'rejected', reviewed_by = :userId, reviewed_at = NOW()
      WHERE id = :id AND organization_id = :orgId`,
    { id: Number(row.item_id), orgId: Number(row.organization_id), userId }
  );
}

async function kcHideItem(row, userId) {
  const interactions = require('./orgInteractions');
  if (row.item_type === 'post') {
    await feed.setPostHidden(row.item_id, true, userId);
    return {
      entityType: 'org_post',
      entityId: Number(row.item_id),
      action: 'org_post_hidden',
      description: 'Kingdom Connections hid a post',
      meta: { organization_id: row.organization_id || null, hidden: true, via: 'report' },
    };
  }
  if (row.item_type === 'comment') {
    const result = await interactions.setCommentHidden(row.item_id, true, userId);
    return result.log;
  }
  const result = await interactions.setPrayerHidden(row.item_id, true, userId);
  return result.log;
}

async function hideFromReport({ id, staff, organizationId, userId }) {
  const row = await loadReport(id);
  assertReportOrg(row, { staff, organizationId });
  const logs = [];
  if (staff) {
    const hideLog = await kcHideItem(row, userId);
    if (hideLog) logs.push(hideLog);
  } else {
    await orgHideItem(row, userId);
  }
  await db.query(
    `UPDATE /* report-action-siblings */ content_reports
        SET status = 'actioned', open_slot = NULL, action_taken = :action,
            reviewed_by = :userId, reviewed_at = NOW()
      WHERE item_type = :itemType AND item_id = :itemId AND status = 'open'`,
    {
      action: staff ? 'kc_hide' : 'hide',
      userId,
      itemType: row.item_type,
      itemId: Number(row.item_id),
    }
  );
  logs.push({
    entityType: 'content_report',
    entityId: Number(id),
    action: 'report_actioned',
    description: staff
      ? 'Kingdom Connections hid an item from a report'
      : 'Organization hid an item from a report',
    meta: {
      item_type: row.item_type,
      item_id: Number(row.item_id),
      organization_id: row.organization_id || null,
      action: staff ? 'kc_hide' : 'hide',
    },
  });
  return { ok: true, logs };
}

module.exports = {
  REASONS,
  createReport,
  listReports,
  openCount,
  dismissReport,
  hideFromReport,
  plainNote,
  reporterProfile,
};
