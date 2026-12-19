// =============================================================================
// Submit a published org post to the Kingdom Connections library.
// Approval always waits on KC staff. Credit is a label on the global copy.
// =============================================================================

const { db } = require('../db');
const feed = require('./orgFeed');
const notifications = require('./orgNotifications');
const { round9Ready } = require('./orgRound9');

const TYPES = ['prayer', 'class', 'announcement', 'event'];

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function shape(row) {
  return {
    id: Number(row.id),
    organization_id: row.organization_id == null ? null : Number(row.organization_id),
    organization_name: row.organization_name || null,
    source_post_id: Number(row.source_post_id),
    post_type: row.post_type,
    title: row.title,
    body: row.body,
    link_url: row.link_url || null,
    image_url: row.image_url || null,
    status: row.status,
    review_note: row.review_note || null,
    kc_post_id: row.kc_post_id == null ? null : Number(row.kc_post_id),
    created_at: feed.toIsoUtc(row.created_at),
    reviewed_at: feed.toIsoUtc(row.reviewed_at),
  };
}

async function loadSubmission(id) {
  const [[row]] = await db.query(
    `SELECT /* library-one */ s.id, s.organization_id, s.source_post_id, s.submitted_by, s.post_type,
            s.title, s.body, s.link_url, s.image_url, s.event_starts_at, s.event_ends_at, s.event_location,
            s.status, s.review_note, s.kc_post_id, s.created_at, s.reviewed_at,
            o.name AS organization_name
       FROM org_library_submissions s
       LEFT JOIN organizations o ON o.id = s.organization_id
      WHERE s.id = :id`,
    { id: Number(id) }
  );
  return row || null;
}

async function submit({ organizationId, postId, userId }) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  const post = await feed.loadPost(postId);
  if (!post || post.scope !== 'org' || Number(post.organization_id) !== Number(organizationId)) {
    throw httpError(404, 'Post not found');
  }
  if (!TYPES.includes(post.post_type)) throw httpError(400, 'That post cannot be submitted.');
  if (post.org_status !== 'published' || post.moderation_status || Number(post.kc_hidden) === 1) {
    throw httpError(400, 'Publish the post before submitting it to Kingdom Connections.');
  }
  const [[open]] = await db.query(
    `SELECT /* library-open */ id, status
       FROM org_library_submissions
      WHERE source_post_id = :postId AND status IN ('pending', 'approved')
      ORDER BY id DESC
      LIMIT 1`,
    { postId: Number(post.id) }
  );
  if (open?.status === 'pending') throw httpError(409, 'That post is already waiting for Kingdom Connections.');
  if (open?.status === 'approved') throw httpError(400, 'That post is already in the Kingdom Connections library.');
  const [result] = await db.query(
    `INSERT /* library-insert */ INTO org_library_submissions
       (organization_id, source_post_id, submitted_by, post_type, title, body, link_url, image_url,
        event_starts_at, event_ends_at, event_location, status)
     VALUES
       (:organizationId, :postId, :userId, :postType, :title, :body, :linkUrl, :imageUrl,
        :eventStartsAt, :eventEndsAt, :eventLocation, 'pending')`,
    {
      organizationId: Number(organizationId),
      postId: Number(post.id),
      userId: Number(userId),
      postType: post.post_type,
      title: post.title,
      body: post.body,
      linkUrl: post.link_url || null,
      imageUrl: post.image_url || null,
      eventStartsAt: post.event_starts_at || null,
      eventEndsAt: post.event_ends_at || null,
      eventLocation: post.event_location || null,
    }
  );
  const saved = await loadSubmission(result.insertId);
  await notifications.onLibrarySubmitted({ submissionId: result.insertId, excludeUserId: userId });
  return {
    submission: shape(saved || { id: result.insertId, organization_id: organizationId, source_post_id: post.id, post_type: post.post_type, title: post.title, body: post.body, status: 'pending' }),
    log: {
      entityType: 'library_submission',
      entityId: Number(result.insertId),
      action: 'library_submitted',
      description: 'An organization submitted a post to Kingdom Connections',
      meta: { organization_id: Number(organizationId), source_post_id: Number(post.id) },
    },
  };
}

async function listStaff(query) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const status = ['pending', 'approved', 'rejected'].includes(query.status) ? query.status : 'pending';
  const [countRows] = await db.query(
    `SELECT /* library-count */ COUNT(*) AS n
       FROM org_library_submissions
      WHERE status = :status`,
    { status }
  );
  const [rows] = await db.query(
    `SELECT /* library-list */ s.id, s.organization_id, s.source_post_id, s.post_type, s.title, s.body,
            s.link_url, s.image_url, s.status, s.review_note, s.kc_post_id, s.created_at, s.reviewed_at,
            o.name AS organization_name
       FROM org_library_submissions s
       LEFT JOIN organizations o ON o.id = s.organization_id
      WHERE s.status = :status
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    { status }
  );
  return {
    rows: (rows || []).map(shape),
    page,
    pageSize,
    total: Number(countRows?.[0]?.n || 0),
    status,
  };
}

function editedCopy(row, edits) {
  const next = {
    title: row.title,
    body: row.body,
    linkUrl: row.link_url || null,
  };
  if (edits && Object.prototype.hasOwnProperty.call(edits, 'title')) next.title = feed.sanitizeTitle(edits.title);
  if (edits && Object.prototype.hasOwnProperty.call(edits, 'body')) next.body = feed.sanitizeBody(edits.body);
  if (edits && Object.prototype.hasOwnProperty.call(edits, 'link_url')) next.linkUrl = feed.cleanPostLink(edits.link_url);
  return next;
}

async function approve({ id, userId, edits }) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  const row = await loadSubmission(id);
  if (!row || row.status !== 'pending') throw httpError(404, 'Not found');
  const copy = editedCopy(row, edits);
  const [inserted] = await db.query(
    `INSERT /* library-post-insert */ INTO org_posts
       (organization_id, scope, post_type, title, body, image_url, link_url,
        event_starts_at, event_ends_at, event_location, members_only,
        org_status, kc_hidden, moderation_status, published_at, created_by, credit_organization_id)
     VALUES
       (NULL, 'global', :postType, :title, :body, :imageUrl, :linkUrl,
        :eventStartsAt, :eventEndsAt, :eventLocation, 0,
        'published', 0, NULL, NOW(), :userId, :creditOrganizationId)`,
    {
      postType: row.post_type,
      title: copy.title,
      body: copy.body,
      imageUrl: row.image_url || null,
      linkUrl: copy.linkUrl,
      eventStartsAt: row.event_starts_at || null,
      eventEndsAt: row.event_ends_at || null,
      eventLocation: row.event_location || null,
      userId: row.submitted_by || userId,
      creditOrganizationId: Number(row.organization_id),
    }
  );
  await db.query(
    `UPDATE /* library-review */ org_library_submissions
        SET status = 'approved', review_note = NULL, reviewed_by = :userId, reviewed_at = NOW(),
            kc_post_id = :kcPostId, title = :title, body = :body, link_url = :linkUrl
      WHERE id = :id AND status = 'pending'`,
    {
      userId,
      kcPostId: inserted.insertId,
      title: copy.title,
      body: copy.body,
      linkUrl: copy.linkUrl,
      id: Number(id),
    }
  );
  await notifications.onLibraryDecided({
    userId: row.submitted_by,
    approved: true,
    note: null,
    submissionId: Number(id),
  });
  const saved = await loadSubmission(id);
  return {
    submission: shape(saved || row),
    log: {
      entityType: 'library_submission',
      entityId: Number(id),
      action: 'library_approved',
      description: 'Kingdom Connections approved a library submission',
      meta: {
        organization_id: Number(row.organization_id),
        source_post_id: Number(row.source_post_id),
        kc_post_id: Number(inserted.insertId),
      },
    },
  };
}

async function reject({ id, userId, note }) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  const text = note == null ? '' : String(note).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (!text) throw httpError(400, 'Add a note when you reject a submission.');
  if (text.length > 500) throw httpError(400, 'Note must be 500 characters or fewer.');
  const row = await loadSubmission(id);
  if (!row || row.status !== 'pending') throw httpError(404, 'Not found');
  await db.query(
    `UPDATE /* library-review */ org_library_submissions
        SET status = 'rejected', review_note = :note, reviewed_by = :userId, reviewed_at = NOW()
      WHERE id = :id AND status = 'pending'`,
    { note: text, userId, id: Number(id) }
  );
  await notifications.onLibraryDecided({
    userId: row.submitted_by,
    approved: false,
    note: text,
    submissionId: Number(id),
  });
  return {
    submission: shape({ ...row, status: 'rejected', review_note: text }),
    log: {
      entityType: 'library_submission',
      entityId: Number(id),
      action: 'library_rejected',
      description: 'Kingdom Connections rejected a library submission',
      meta: { organization_id: Number(row.organization_id), source_post_id: Number(row.source_post_id) },
    },
  };
}

async function attachLatest(rows) {
  const list = rows || [];
  if (!list.length || !(await round9Ready())) return;
  const ids = list.map((row) => Number(row.id)).filter(Boolean);
  if (!ids.length) return;
  const params = {};
  const marks = ids.map((id, index) => {
    params[`post${index}`] = id;
    return `:post${index}`;
  });
  const [found] = await db.query(
    `SELECT /* library-latest */ s.source_post_id, s.id, s.status, s.review_note, s.kc_post_id
       FROM org_library_submissions s
       JOIN (
         SELECT source_post_id, MAX(id) AS id
           FROM org_library_submissions
          WHERE source_post_id IN (${marks.join(', ')})
          GROUP BY source_post_id
       ) latest ON latest.id = s.id`,
    params
  );
  const byPost = new Map((found || []).map((row) => [Number(row.source_post_id), row]));
  for (const row of list) {
    const latest = byPost.get(Number(row.id));
    if (!latest) continue;
    row.library_submission = {
      id: Number(latest.id),
      status: latest.status,
      review_note: latest.review_note || null,
      kc_post_id: latest.kc_post_id == null ? null : Number(latest.kc_post_id),
    };
  }
}

module.exports = {
  submit,
  listStaff,
  approve,
  reject,
  attachLatest,
  shape,
};
