// =============================================================================
// Phase C: class progress, completion badges, and event RSVPs.
//
// A class on the feed is still a post. Progress here is not an LMS enrollment.
// Badges are a fixed list in this file. RSVP is not an event_registrations row
// and does not send email or SMS. View-as cannot reach the writes (the route
// rejects non-GET). Counts for a page are grouped queries, not one per post.
// =============================================================================

const { db } = require('../db');
const feed = require('./orgFeed');

const PROGRESS_STATUSES = ['started', 'completed'];
const RSVP_RESPONSES = ['yes', 'maybe', 'no'];

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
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

function displayName(row) {
  const contact = String(row?.contact_name || '').replace(/\s+/g, ' ').trim();
  if (contact) return contact;
  const user = String(row?.user_name || '').replace(/\s+/g, ' ').trim();
  return user || 'Member';
}

function badgeSpecs({ completedCount, organizationId, organizationName, scope }) {
  const specs = [];
  const count = Number(completedCount || 0);
  if (count >= 1) specs.push({ key: 'first_class', label: 'First class completed', organizationId: null });
  if (count >= 5) specs.push({ key: 'five_classes', label: '5 classes completed', organizationId: null });
  if (scope === 'org' && organizationId) {
    const name = String(organizationName || 'Organization').replace(/\s+/g, ' ').trim().slice(0, 160) || 'Organization';
    specs.push({
      key: `org_class:${Number(organizationId)}`,
      label: `Completed a ${name} class`.slice(0, 200),
      organizationId: Number(organizationId),
    });
  }
  return specs;
}

function shapeBadge(row) {
  return {
    key: row.badge_key,
    label: row.label,
    earned_at: feed.toIsoUtc(row.earned_at),
    organization_id: row.organization_id == null ? null : Number(row.organization_id),
  };
}

function shapeProgress(row) {
  if (!row) return { status: null, started_at: null, completed_at: null };
  return {
    status: row.status,
    started_at: feed.toIsoUtc(row.started_at),
    completed_at: feed.toIsoUtc(row.completed_at),
  };
}

async function visiblePost(userId, postId) {
  const post = await feed.loadPost(postId);
  if (!post) throw httpError(404, 'Post not found');
  const actor = await feed.loadActor(userId);
  const followOrgIds = await feed.loadFollowIds(actor.contactId);
  const audience = feed.audienceForMember({ homeOrgId: actor.homeOrgId, followOrgIds });
  if (!feed.rowVisible(post, audience)) throw httpError(404, 'Post not found');
  return post;
}

async function loadProgress(userId, postId) {
  const [[row]] = await db.query(
    `SELECT /* progress-one */ post_id, user_id, status, started_at, completed_at
       FROM org_post_progress
      WHERE post_id = :postId AND user_id = :userId`,
    { postId: Number(postId), userId: Number(userId) }
  );
  return row || null;
}

async function listBadges(userId) {
  const [rows] = await db.query(
    `SELECT /* learning-badges */ badge_key, label, organization_id, earned_at
       FROM org_learning_badges
      WHERE user_id = :userId
      ORDER BY earned_at ASC, id ASC`,
    { userId: Number(userId) }
  );
  return (rows || []).map(shapeBadge);
}

async function awardBadges(userId, post) {
  const [[countRow]] = await db.query(
    `SELECT /* progress-count */ COUNT(*) AS n
       FROM org_post_progress pr
       JOIN org_posts p ON p.id = pr.post_id
      WHERE pr.user_id = :userId AND pr.status = 'completed' AND p.post_type = 'class'`,
    { userId: Number(userId) }
  );
  const specs = badgeSpecs({
    completedCount: countRow?.n,
    organizationId: post.organization_id,
    organizationName: post.organization_name,
    scope: post.scope,
  });
  for (const spec of specs) {
    const [result] = await db.query(
      `INSERT /* badge-insert */ INTO org_learning_badges
         (user_id, badge_key, organization_id, label, earned_at)
       VALUES (:userId, :badgeKey, :organizationId, :label, NOW())
       ON DUPLICATE KEY UPDATE user_id = user_id`,
      {
        userId: Number(userId),
        badgeKey: spec.key,
        organizationId: spec.organizationId,
        label: spec.label,
      }
    );
    if (Number(result?.affectedRows) === 1) {
      const notifications = require('./orgNotifications');
      await notifications.onBadge({ userId, label: spec.label, badgeKey: spec.key });
    }
  }
  return specs;
}

async function setProgress({ userId, postId, status }) {
  if (status != null && !PROGRESS_STATUSES.includes(status)) {
    throw httpError(400, 'Status must be started or completed.');
  }
  const post = await visiblePost(userId, postId);
  if (post.post_type !== 'class') throw httpError(400, 'Progress is for a class post.');
  if (status == null) {
    await db.query(
      `DELETE /* progress-clear */ FROM org_post_progress
        WHERE post_id = :postId AND user_id = :userId`,
      { postId: Number(postId), userId: Number(userId) }
    );
    const badges = await listBadges(userId);
    return { status: null, started_at: null, completed_at: null, badges, badge_count: badges.length };
  }
  const existing = await loadProgress(userId, postId);
  const now = feed.mysqlUtc(new Date());
  const startedAt = existing?.started_at ? feed.mysqlUtc(existing.started_at) : now;
  const completedAt = status === 'completed'
    ? (existing?.status === 'completed' && existing.completed_at ? feed.mysqlUtc(existing.completed_at) : now)
    : null;
  await db.query(
    `INSERT /* progress-upsert */ INTO org_post_progress
       (post_id, user_id, status, started_at, completed_at)
     VALUES (:postId, :userId, :status, :startedAt, :completedAt)
     ON DUPLICATE KEY UPDATE
       status = VALUES(status),
       completed_at = VALUES(completed_at),
       updated_at = NOW()`,
    {
      postId: Number(postId),
      userId: Number(userId),
      status,
      startedAt,
      completedAt,
    }
  );
  if (status === 'completed') await awardBadges(userId, post);
  const saved = await loadProgress(userId, postId);
  const badges = await listBadges(userId);
  return { ...shapeProgress(saved), badges, badge_count: badges.length };
}

async function rsvpCounts(postIds, userId) {
  const ids = (postIds || []).map(Number).filter(Boolean);
  if (!ids.length) return new Map();
  const { marks, params } = namedIn(ids, 'post');
  const [rows] = await db.query(
    `SELECT /* rsvp-counts */ post_id,
            SUM(response = 'yes') AS yes_count,
            SUM(response = 'maybe') AS maybe_count,
            SUM(response = 'no') AS no_count,
            MAX(CASE WHEN user_id = :userId THEN response ELSE NULL END) AS mine
       FROM org_post_rsvps
      WHERE post_id IN (${marks})
      GROUP BY post_id`,
    { ...params, userId: Number(userId || 0) }
  );
  return new Map((rows || []).map((row) => [Number(row.post_id), row]));
}

function countsFrom(row) {
  return {
    yes: Number(row?.yes_count || 0),
    maybe: Number(row?.maybe_count || 0),
    no: Number(row?.no_count || 0),
  };
}

async function setRsvp({ userId, postId, response }) {
  if (response != null && !RSVP_RESPONSES.includes(response)) {
    throw httpError(400, 'RSVP must be yes, maybe, or no.');
  }
  const post = await visiblePost(userId, postId);
  if (post.post_type !== 'event') throw httpError(400, 'RSVP is for an event post.');
  if (feed.isEventPast(post)) throw httpError(400, 'This event is past. RSVP is closed.');
  if (response == null) {
    await db.query(
      `DELETE /* rsvp-clear */ FROM org_post_rsvps
        WHERE post_id = :postId AND user_id = :userId`,
      { postId: Number(postId), userId: Number(userId) }
    );
  } else {
    await db.query(
      `INSERT /* rsvp-upsert */ INTO org_post_rsvps (post_id, user_id, response)
       VALUES (:postId, :userId, :response)
       ON DUPLICATE KEY UPDATE response = VALUES(response), updated_at = NOW()`,
      { postId: Number(postId), userId: Number(userId), response }
    );
    const notifications = require('./orgNotifications');
    await notifications.onRsvp({ post, actorUserId: userId });
  }
  const map = await rsvpCounts([postId], userId);
  const row = map.get(Number(postId));
  return {
    response: row?.mine || null,
    counts: countsFrom(row),
    event_past: false,
  };
}

async function attachMemberFeed(rows, userId) {
  const list = rows || [];
  const classIds = list.filter((row) => row.item_kind !== 'prayer_request' && row.type === 'class').map((row) => Number(row.id));
  const eventIds = list.filter((row) => row.item_kind !== 'prayer_request' && row.type === 'event').map((row) => Number(row.id));
  let progress = new Map();
  if (classIds.length) {
    const { marks, params } = namedIn(classIds, 'post');
    const [found] = await db.query(
      `SELECT /* progress-feed */ post_id, status, completed_at
         FROM org_post_progress
        WHERE user_id = :userId AND post_id IN (${marks})`,
      { ...params, userId: Number(userId) }
    );
    progress = new Map((found || []).map((row) => [Number(row.post_id), row]));
  }
  const rsvps = await rsvpCounts(eventIds, userId);
  for (const row of list) {
    if (row.item_kind === 'prayer_request') continue;
    if (row.type === 'class') {
      const mine = progress.get(Number(row.id));
      row.progress = mine?.status || null;
      row.progress_completed_at = feed.toIsoUtc(mine?.completed_at);
    }
    if (row.type === 'event') {
      const mine = rsvps.get(Number(row.id));
      row.rsvp = mine?.mine || null;
      row.rsvp_counts = countsFrom(mine);
    }
  }
}

async function attachManagedCounts(rows, { homeOrgId = null } = {}) {
  const list = rows || [];
  const classIds = list.filter((row) => row.type === 'class').map((row) => Number(row.id));
  const eventIds = list.filter((row) => row.type === 'event').map((row) => Number(row.id));
  let classes = new Map();
  if (classIds.length) {
    const { marks, params } = namedIn(classIds, 'post');
    const homeFilter = homeOrgId
      ? `JOIN users u ON u.id = pr.user_id
         JOIN contacts c ON c.id = u.contact_id AND c.home_org_id = :homeOrgId`
      : '';
    const countParams = { ...params };
    if (homeOrgId) countParams.homeOrgId = Number(homeOrgId);
    const [found] = await db.query(
      `SELECT /* class-counts */ pr.post_id,
              SUM(pr.status = 'started') AS started_count,
              SUM(pr.status = 'completed') AS completed_count
         FROM org_post_progress pr
         ${homeFilter}
        WHERE pr.post_id IN (${marks})
        GROUP BY pr.post_id`,
      countParams
    );
    classes = new Map((found || []).map((row) => [Number(row.post_id), row]));
  }
  const rsvps = await rsvpCounts(eventIds, 0);
  for (const row of list) {
    if (row.type === 'class') {
      const stat = classes.get(Number(row.id));
      row.started_count = Number(stat?.started_count || 0);
      row.completed_count = Number(stat?.completed_count || 0);
    }
    if (row.type === 'event') {
      row.rsvp_counts = countsFrom(rsvps.get(Number(row.id)));
    }
  }
}

async function listMine(userId) {
  const [rows] = await db.query(
    `SELECT /* learning-mine */ pr.status, pr.started_at, pr.completed_at,
            p.id AS post_id, p.title, p.link_url, p.scope,
            o.name AS organization_name
       FROM org_post_progress pr
       JOIN org_posts p ON p.id = pr.post_id
       LEFT JOIN organizations o ON o.id = p.organization_id
      WHERE pr.user_id = :userId
        AND p.post_type = 'class'
        AND p.org_status = 'published'
        AND p.kc_hidden = 0
        AND p.moderation_status IS NULL
      ORDER BY COALESCE(pr.completed_at, pr.started_at) DESC, pr.id DESC
      LIMIT 100`,
    { userId: Number(userId) }
  );
  const badges = await listBadges(userId);
  return {
    badge_count: badges.length,
    badges,
    classes: (rows || []).map((row) => ({
      post_id: Number(row.post_id),
      title: row.title,
      link_url: row.link_url || null,
      source_name: row.scope === 'global' ? feed.GLOBAL_SOURCE : (row.organization_name || 'Organization'),
      status: row.status,
      started_at: feed.toIsoUtc(row.started_at),
      completed_at: feed.toIsoUtc(row.completed_at),
    })),
  };
}

async function orgReport(organizationId, query) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const orgId = Number(organizationId);
  const [classes] = await db.query(
    `SELECT /* org-learning-classes */ p.id, p.title,
            SUM(CASE WHEN c.home_org_id = :orgId AND pr.status = 'started' THEN 1 ELSE 0 END) AS started_count,
            SUM(CASE WHEN c.home_org_id = :orgId AND pr.status = 'completed' THEN 1 ELSE 0 END) AS completed_count
       FROM org_posts p
       LEFT JOIN org_post_progress pr ON pr.post_id = p.id
       LEFT JOIN users u ON u.id = pr.user_id
       LEFT JOIN contacts c ON c.id = u.contact_id AND c.home_org_id = :orgId
      WHERE p.organization_id = :orgId AND p.scope = 'org' AND p.post_type = 'class'
      GROUP BY p.id, p.title, p.published_at
      ORDER BY p.published_at DESC, p.id DESC`,
    { orgId }
  );
  const [[{ total }]] = await db.query(
    `SELECT /* org-learning-total */ COUNT(*) AS total
       FROM org_post_progress pr
       JOIN org_posts p ON p.id = pr.post_id
        AND p.organization_id = :orgId AND p.scope = 'org' AND p.post_type = 'class'
       JOIN users u ON u.id = pr.user_id
       JOIN contacts c ON c.id = u.contact_id AND c.home_org_id = :orgId`,
    { orgId }
  );
  const [rows] = await db.query(
    `SELECT /* org-learning-rows */ p.id AS post_id, p.title AS class_title, pr.status,
            pr.started_at, pr.completed_at, pr.updated_at,
            TRIM(CONCAT(COALESCE(c.first_name, ''), ' ', COALESCE(c.last_name, ''))) AS member_name
       FROM org_post_progress pr
       JOIN org_posts p ON p.id = pr.post_id
        AND p.organization_id = :orgId AND p.scope = 'org' AND p.post_type = 'class'
       JOIN users u ON u.id = pr.user_id
       JOIN contacts c ON c.id = u.contact_id AND c.home_org_id = :orgId
      ORDER BY pr.updated_at DESC, pr.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    { orgId }
  );
  return {
    classes: (classes || []).map((row) => ({
      id: Number(row.id),
      title: row.title,
      started_count: Number(row.started_count || 0),
      completed_count: Number(row.completed_count || 0),
    })),
    rows: (rows || []).map((row) => ({
      member_name: displayName({ contact_name: row.member_name }),
      class_title: row.class_title,
      post_id: Number(row.post_id),
      status: row.status,
      started_at: feed.toIsoUtc(row.started_at),
      completed_at: feed.toIsoUtc(row.completed_at),
      updated_at: feed.toIsoUtc(row.updated_at),
    })),
    page,
    pageSize,
    total: Number(total || 0),
  };
}

async function staffReport(query) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const [[{ total }]] = await db.query(
    `SELECT /* staff-learning-total */ COUNT(*) AS total
       FROM org_posts
      WHERE post_type = 'class'`
  );
  const [rows] = await db.query(
    `SELECT /* staff-learning */ p.id, p.title, p.scope, p.organization_id,
            o.name AS organization_name,
            SUM(CASE WHEN pr.status = 'started' THEN 1 ELSE 0 END) AS started_count,
            SUM(CASE WHEN pr.status = 'completed' THEN 1 ELSE 0 END) AS completed_count
       FROM org_posts p
       LEFT JOIN org_post_progress pr ON pr.post_id = p.id
       LEFT JOIN organizations o ON o.id = p.organization_id
      WHERE p.post_type = 'class'
      GROUP BY p.id, p.title, p.scope, p.organization_id, o.name, p.published_at
      ORDER BY p.published_at DESC, p.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`
  );
  return {
    rows: (rows || []).map((row) => ({
      id: Number(row.id),
      title: row.title,
      scope: row.scope,
      source_name: row.scope === 'global' ? feed.GLOBAL_SOURCE : (row.organization_name || 'Organization'),
      started_count: Number(row.started_count || 0),
      completed_count: Number(row.completed_count || 0),
    })),
    page,
    pageSize,
    total: Number(total || 0),
  };
}

function shapeAttendee(row, organizationId, { staff = false } = {}) {
  const member = !staff && organizationId && Number(row.home_org_id) === Number(organizationId);
  const item = {
    name: displayName(row),
    response: row.response,
    updated_at: feed.toIsoUtc(row.updated_at),
    relationship: staff ? 'attendee' : (member ? 'member' : 'follower'),
  };
  if (member) {
    item.email = row.email || null;
    item.phone = row.phone || null;
  }
  return item;
}

async function listAttendees({ postId, organizationId = null, staff = false, query = {} }) {
  const post = await feed.loadPost(postId);
  if (!post || post.post_type !== 'event') throw httpError(404, 'Event not found');
  if (!staff && (post.scope !== 'org' || Number(post.organization_id) !== Number(organizationId))) {
    throw httpError(404, 'Event not found');
  }
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const [[{ total }]] = await db.query(
    `SELECT /* attendee-count */ COUNT(*) AS total FROM org_post_rsvps WHERE post_id = :postId`,
    { postId: Number(postId) }
  );
  const [rows] = await db.query(
    `SELECT /* attendee-list */ r.response, r.updated_at,
            TRIM(CONCAT(COALESCE(c.first_name, ''), ' ', COALESCE(c.last_name, ''))) AS contact_name,
            TRIM(CONCAT(COALESCE(u.first_name, ''), ' ', COALESCE(u.last_name, ''))) AS user_name,
            c.email, c.phone, c.home_org_id
       FROM org_post_rsvps r
       JOIN users u ON u.id = r.user_id
       LEFT JOIN contacts c ON c.id = u.contact_id
      WHERE r.post_id = :postId
      ORDER BY r.updated_at DESC, r.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    { postId: Number(postId) }
  );
  return {
    post_id: Number(post.id),
    title: post.title,
    event_past: feed.isEventPast(post),
    rows: (rows || []).map((row) => shapeAttendee(row, organizationId, { staff })),
    page,
    pageSize,
    total: Number(total || 0),
  };
}

module.exports = {
  PROGRESS_STATUSES,
  RSVP_RESPONSES,
  badgeSpecs,
  shapeAttendee,
  setProgress,
  setRsvp,
  attachMemberFeed,
  attachManagedCounts,
  listMine,
  orgReport,
  staffReport,
  listAttendees,
};
