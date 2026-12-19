// =============================================================================
// In-dashboard notifications. In-app only. No email, SMS, or push.
// Created in the same request as the action that caused them. A missing
// round-9 table skips the write so older databases keep working.
// =============================================================================

const { db } = require('../db');
const feed = require('./orgFeed');
const { round9Ready } = require('./orgRound9');

const PAGE_DEFAULT = 20;
const PAGE_MAX = 50;

function pageLimit(raw) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return PAGE_DEFAULT;
  return Math.min(PAGE_MAX, n);
}

function shape(row) {
  return {
    id: Number(row.id),
    kind: row.kind,
    title: row.title,
    body: row.body || null,
    link_path: row.link_path || null,
    entity_type: row.entity_type || null,
    entity_id: row.entity_id == null ? null : Number(row.entity_id),
    read_at: feed.toIsoUtc(row.read_at),
    created_at: feed.toIsoUtc(row.created_at),
    unread: row.read_at == null,
  };
}

async function insertRows(userIds, note) {
  if (!(await round9Ready())) return;
  const ids = [...new Set((userIds || []).map(Number).filter((id) => id > 0))];
  if (!ids.length) return;
  const params = {
    kind: String(note.kind || 'notice').slice(0, 40),
    title: String(note.title || 'Update').slice(0, 200),
    body: note.body ? String(note.body).slice(0, 500) : null,
    linkPath: note.linkPath ? String(note.linkPath).slice(0, 300) : null,
    entityType: note.entityType ? String(note.entityType).slice(0, 40) : null,
    entityId: note.entityId == null ? null : Number(note.entityId),
    dedupeKey: note.dedupeKey ? String(note.dedupeKey).slice(0, 120) : null,
  };
  const values = ids.map((id, index) => {
    params[`user${index}`] = id;
    return `(:user${index}, :kind, :title, :body, :linkPath, :entityType, :entityId, :dedupeKey)`;
  });
  await db.query(
    `INSERT /* dashboard-notification */ INTO dashboard_notifications
       (user_id, kind, title, body, link_path, entity_type, entity_id, dedupe_key)
     VALUES ${values.join(', ')}`,
    params
  );
}

async function notifyUser(userId, note) {
  await insertRows([userId], note);
}

async function orgAdminIds(organizationId) {
  if (!organizationId) return [];
  const [rows] = await db.query(
    `SELECT /* org-admin-users */ u.id
       FROM users u
       JOIN contacts c ON c.id = u.contact_id
       JOIN partner_profiles pp ON pp.organization_id = c.organization_id
       LEFT JOIN org_portal_roles r ON r.organization_id = c.organization_id AND r.user_id = u.id
      WHERE c.organization_id = :orgId
        AND u.is_active = 1
        AND (
          r.role = 'admin'
          OR (
            r.role IS NULL
            AND c.id = COALESCE(pp.card_editor_contact_id, pp.primary_contact_id)
          )
        )`,
    { orgId: Number(organizationId) }
  );
  return (rows || []).map((row) => Number(row.id));
}

async function kcStaffIds() {
  const [rows] = await db.query(
    `SELECT /* kc-staff-users */ DISTINCT u.id
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles ro ON ro.id = ur.role_id
       LEFT JOIN role_permissions rp ON rp.role_id = ro.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE u.is_active = 1
        AND (ro.name = 'admin' OR p.\`key\` = 'partners.read')`
  );
  return (rows || []).map((row) => Number(row.id));
}

async function notifyOrgAdmins(organizationId, note, excludeUserId) {
  if (!(await round9Ready())) return;
  const ids = (await orgAdminIds(organizationId)).filter((id) => Number(id) !== Number(excludeUserId));
  await insertRows(ids, note);
}

async function notifyKcStaff(note, excludeUserId) {
  if (!(await round9Ready())) return;
  const ids = (await kcStaffIds()).filter((id) => Number(id) !== Number(excludeUserId));
  await insertRows(ids, note);
}

async function upsertUnread(userId, note) {
  if (!userId || !note?.dedupeKey) return notifyUser(userId, note);
  if (!(await round9Ready())) return;
  const [[existing]] = await db.query(
    `SELECT /* notif-open-dedupe */ id
       FROM dashboard_notifications
      WHERE user_id = :userId AND dedupe_key = :dedupeKey AND read_at IS NULL
      ORDER BY id DESC
      LIMIT 1`,
    { userId: Number(userId), dedupeKey: String(note.dedupeKey).slice(0, 120) }
  );
  if (!existing) return notifyUser(userId, note);
  await db.query(
    `UPDATE /* notif-bump */ dashboard_notifications
        SET title = :title, body = :body, link_path = :linkPath, created_at = NOW()
      WHERE id = :id AND user_id = :userId AND read_at IS NULL`,
    {
      id: existing.id,
      userId: Number(userId),
      title: String(note.title || 'Update').slice(0, 200),
      body: note.body ? String(note.body).slice(0, 500) : null,
      linkPath: note.linkPath ? String(note.linkPath).slice(0, 300) : null,
    }
  );
}

function decisionNote({ kind, title, note, linkPath, entityType, entityId }) {
  const text = note ? String(note).trim() : '';
  return {
    kind,
    title,
    body: text ? text.slice(0, 500) : null,
    linkPath,
    entityType,
    entityId,
  };
}

async function onReviewed({ userId, kind, approved, note, entityType, entityId, linkPath }) {
  if (!userId) return;
  const noun = kind === 'prayer_request' ? 'prayer request' : (kind === 'post' ? 'post' : 'comment');
  await notifyUser(userId, decisionNote({
    kind: `${kind === 'prayer_request' ? 'prayer' : kind}_${approved ? 'approved' : 'rejected'}`,
    title: `Your ${noun} was ${approved ? 'approved' : 'not approved'}`,
    note,
    linkPath: linkPath || '/portal/dashboard',
    entityType,
    entityId,
  }));
}

async function onPublishedComment({ post, commenterUserId, commentId }) {
  if (!post || post.scope !== 'org') return;
  const authorId = Number(post.created_by || 0);
  if (!authorId || authorId === Number(commenterUserId)) return;
  await notifyUser(authorId, {
    kind: 'comment_on_post',
    title: `New comment on ${post.title || 'your post'}`,
    body: null,
    linkPath: '/portal/dashboard',
    entityType: 'org_comment',
    entityId: commentId,
  });
}

async function onQueueItem({ organizationId, kind, title, excludeUserId, entityType, entityId }) {
  await notifyOrgAdmins(organizationId, {
    kind: 'queue_item',
    title: title || 'Something is waiting in your queue',
    body: null,
    linkPath: '/portal/organization?tab=queue',
    entityType,
    entityId,
  }, excludeUserId);
}

async function onRsvp({ post, actorUserId }) {
  if (!post || post.post_type !== 'event') return;
  const authorId = Number(post.created_by || 0);
  if (!authorId || authorId === Number(actorUserId)) return;
  const linkPath = post.scope === 'global'
    ? '/admin/fundraising/feed'
    : '/portal/organization?tab=posts';
  await upsertUnread(authorId, {
    kind: 'event_rsvp',
    title: `New RSVP on ${post.title || 'your event'}`,
    body: null,
    linkPath,
    entityType: 'org_post',
    entityId: post.id,
    dedupeKey: `rsvp:${post.id}`,
  });
}

async function onBadge({ userId, label, badgeKey }) {
  await notifyUser(userId, {
    kind: 'badge_earned',
    title: 'You earned a badge',
    body: label || null,
    linkPath: '/portal/learning',
    entityType: 'badge',
    entityId: null,
    dedupeKey: badgeKey ? `badge:${badgeKey}` : null,
  });
}

async function onReport({ organizationId, reportId, excludeUserId }) {
  const note = {
    kind: 'content_report',
    title: 'New report waiting',
    body: null,
    linkPath: organizationId
      ? '/portal/organization?tab=queue&section=reports'
      : '/admin/fundraising/feed?tab=queue&section=reports',
    entityType: 'content_report',
    entityId: reportId,
  };
  if (organizationId) {
    await notifyOrgAdmins(organizationId, note, excludeUserId);
  }
  await notifyKcStaff({
    ...note,
    linkPath: '/admin/fundraising/feed?tab=queue&section=reports',
  }, excludeUserId);
}

async function onLibrarySubmitted({ submissionId, excludeUserId }) {
  await notifyKcStaff({
    kind: 'library_submission',
    title: 'New library submission',
    body: null,
    linkPath: '/admin/fundraising/feed?tab=library',
    entityType: 'library_submission',
    entityId: submissionId,
  }, excludeUserId);
}

async function onLibraryDecided({ userId, approved, note, submissionId }) {
  await notifyUser(userId, decisionNote({
    kind: approved ? 'library_approved' : 'library_rejected',
    title: approved
      ? 'Kingdom Connections approved your submission'
      : 'Kingdom Connections did not approve your submission',
    note,
    linkPath: '/portal/organization?tab=posts',
    entityType: 'library_submission',
    entityId: submissionId,
  }));
}

async function listForUser(userId, query) {
  if (!(await round9Ready())) {
    const err = new Error('Not found');
    err.status = 404;
    throw err;
  }
  const size = pageLimit(query?.limit);
  const cursorId = query?.cursor ? Number(query.cursor) : null;
  const [rows] = await db.query(
    `SELECT /* notif-page */ id, kind, title, body, link_path, entity_type, entity_id, read_at, created_at
       FROM dashboard_notifications
      WHERE user_id = :userId
        AND (:cursorId IS NULL OR id < :cursorId)
      ORDER BY id DESC
      LIMIT ${size + 1}`,
    { userId: Number(userId), cursorId: Number.isFinite(cursorId) && cursorId > 0 ? cursorId : null }
  );
  const list = rows || [];
  const page = list.slice(0, size);
  const next = list.length > size ? page[page.length - 1].id : null;
  return { rows: page.map(shape), next_cursor: next, unread_count: await unreadCount(userId) };
}

async function unreadCount(userId) {
  if (!(await round9Ready())) return 0;
  const [rows] = await db.query(
    `SELECT /* notif-unread */ COUNT(*) AS n
       FROM dashboard_notifications
      WHERE user_id = :userId AND read_at IS NULL`,
    { userId: Number(userId) }
  );
  return Number(rows?.[0]?.n || 0);
}

async function markRead(userId, id) {
  await db.query(
    `UPDATE /* notif-read */ dashboard_notifications
        SET read_at = NOW()
      WHERE id = :id AND user_id = :userId AND read_at IS NULL`,
    { id: Number(id), userId: Number(userId) }
  );
  return { ok: true, unread_count: await unreadCount(userId) };
}

async function markAllRead(userId) {
  await db.query(
    `UPDATE /* notif-read-all */ dashboard_notifications
        SET read_at = NOW()
      WHERE user_id = :userId AND read_at IS NULL`,
    { userId: Number(userId) }
  );
  return { ok: true, unread_count: 0 };
}

module.exports = {
  notifyUser,
  notifyOrgAdmins,
  notifyKcStaff,
  onReviewed,
  onPublishedComment,
  onQueueItem,
  onRsvp,
  onBadge,
  onReport,
  onLibrarySubmitted,
  onLibraryDecided,
  listForUser,
  unreadCount,
  markRead,
  markAllRead,
};
