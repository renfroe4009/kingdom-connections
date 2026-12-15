// =============================================================================
// Phase A posts and follows.
// Portal routes take the org and the member from the logged-in user.
// Staff routes publish Kingdom Connections global posts and hide any post.
// feature.home_org off: 404.
// =============================================================================
const express = require('express');
const multer = require('multer');
const path = require('path');
const { z } = require('zod');
const { db } = require('../db');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { logActivity } = require('../services/activity');
const homeOrg = require('../services/homeOrg');
const storage = require('../services/storage');
const { validateUploadedFile } = require('../services/uploadValidation');
const feed = require('../services/orgFeed');
const interactions = require('../services/orgInteractions');
const learning = require('../services/orgLearning');
const reports = require('../services/orgReports');
const notifications = require('../services/orgNotifications');
const library = require('../services/orgLibrary');
const lmsAccess = require('../services/lmsOrgAccess');
const { round9Ready } = require('../services/orgRound9');

const portalRouter = express.Router();
const staffRouter = express.Router();

function isPositiveInt(value) {
  const text = String(value ?? '');
  if (!/^[1-9]\d*$/.test(text)) return false;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0;
}

function rejectBadId(req, res, next, value) {
  if (!isPositiveInt(value)) return res.status(400).json({ error: 'Invalid id' });
  return next();
}

portalRouter.param('id', rejectBadId);
portalRouter.param('commentId', rejectBadId);
staffRouter.param('id', rejectBadId);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: feed.IMAGE_MAX_BYTES },
});

const postFields = {
  type: z.enum(['prayer', 'class', 'announcement', 'event']),
  title: z.string().max(400),
  body: z.string().max(20000),
  link_url: z.string().max(500).nullable().optional(),
  image_url: z.string().max(500).nullable().optional(),
  event_starts_at: z.string().max(40).nullable().optional(),
  event_ends_at: z.string().max(40).nullable().optional(),
  event_location: z.string().max(300).nullable().optional(),
  members_only: z.boolean().optional(),
};

const createSchema = z.object(postFields).strict();
const editSchema = z.object({
  ...postFields,
  type: postFields.type.optional(),
  title: z.string().max(400).optional(),
  body: z.string().max(20000).optional(),
  org_status: z.enum(['published', 'unpublished']).optional(),
}).strict();
const hideSchema = z.object({ hidden: z.boolean() }).strict();
const followSchema = z.object({ slug: z.string().min(1).max(80) }).strict();
const amenSchema = z.object({ amened: z.boolean().optional() }).strict();
const progressSchema = z.object({ status: z.enum(['started', 'completed']).nullable() }).strict();
const rsvpSchema = z.object({ response: z.enum(['yes', 'maybe', 'no']).nullable() }).strict();
const commentSchema = z.object({ body: z.string().max(5000) }).strict();
const prayerSchema = z.object({
  body: z.string().max(10000),
  visibility: z.enum(['org_only', 'org_feed']).optional(),
}).strict();
const settingsSchema = z.object({
  comment_mode: z.enum(['auto', 'approval']),
  prayer_mode: z.enum(['auto', 'approval']),
  viewer_post_mode: z.enum(['auto', 'approval']),
}).strict();
const kcSettingsSchema = z.object({ comment_mode: z.enum(['auto', 'approval']) }).strict();
const rejectSchema = z.object({ note: z.string().max(500).optional().nullable() }).strict();
const queueKind = z.enum(['comment', 'prayer_request', 'post']);
const reportSchema = z.object({
  item_type: z.enum(['post', 'comment', 'prayer_request']),
  item_id: z.number().int().positive(),
  reason: z.enum(['spam', 'inappropriate', 'other']),
  note: z.string().max(500).optional().nullable(),
}).strict();
const libraryApproveSchema = z.object({
  title: z.string().max(400).optional(),
  body: z.string().max(20000).optional(),
  link_url: z.string().max(500).nullable().optional(),
}).strict();
const libraryRejectSchema = z.object({ note: z.string().min(1).max(500) }).strict();
const courseIdSchema = z.object({ course_id: z.string().min(1).max(36) }).strict();
const staffCourseSchema = courseIdSchema.extend({ organization_id: z.number().int().positive() }).strict();

async function writeAudit(userId, entry) {
  await logActivity({
    userId,
    entityType: entry.entityType,
    entityId: entry.entityId,
    action: entry.action,
    description: entry.description,
    meta: entry.meta || null,
    required: true,
  });
}

function requirePortalUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Unauthenticated' });
  if (req.user.portal_view_as && req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    return res.status(403).json({ error: 'View-as is read-only' });
  }
  if (req.user.roles?.includes('admin') && !req.user.portal_view_as) return next();
  if (req.user.roles?.includes('portal')) return next();
  return res.status(403).json({ error: 'Portal access required' });
}

async function requireReady(_req, res, next) {
  try {
    if (!(await homeOrg.homeOrgReady())) return res.status(404).json({ error: 'Not found' });
    next();
  } catch (err) { next(err); }
}

async function requireRound9(_req, res, next) {
  try {
    if (!(await round9Ready())) return res.status(404).json({ error: 'Not found' });
    next();
  } catch (err) { next(err); }
}

async function loadAccess(userId) {
  const [[row]] = await db.query(
    `SELECT /* org-portal-access */ u.id AS user_id, u.contact_id, c.organization_id,
            pp.organization_id AS partner_organization_id, pp.primary_contact_id,
            pp.card_editor_contact_id, r.role AS org_role
       FROM users u
       LEFT JOIN contacts c ON c.id = u.contact_id
       LEFT JOIN partner_profiles pp ON pp.organization_id = c.organization_id
       LEFT JOIN org_portal_roles r ON r.organization_id = c.organization_id AND r.user_id = u.id
      WHERE u.id = :id`,
    { id: userId }
  );
  const access = require('../services/orgAccess');
  return access.decideOrgAccess(row || null);
}

async function requireOrg(req, res, next) {
  try {
    const org = await loadAccess(req.user.id);
    if (!org.ok) return res.status(403).json({ error: 'This portal user is not linked to a Kingdom Partner organization.' });
    req.orgAccess = org;
    next();
  } catch (err) { next(err); }
}

function requireOrgAdmin(req, res, next) {
  if (req.orgAccess?.role !== 'admin') {
    return res.status(403).json({ error: 'Only an organization admin can do that.' });
  }
  return next();
}

function imageUpload(field) {
  return (req, res, next) => {
    upload.single(field)(req, res, (err) => {
      if (!err) return next();
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      return res.status(400).json({ error: tooBig ? 'Image must be 8 MB or smaller.' : (err.message || 'Upload failed') });
    });
  };
}

async function storeImage(req) {
  if (!req.file) throw Object.assign(new Error('Choose an image file.'), { status: 400 });
  const validation = await validateUploadedFile(req.file, feed.IMAGE_MIMES);
  if (!validation.ok) throw Object.assign(new Error(validation.error), { status: 400 });
  feed.assertPostImage({ size: req.file.size, detectedMime: validation.detectedMime });
  const { key } = await storage.put({
    entity_type: 'media',
    entity_id: 'feed',
    originalName: req.file.originalname || 'image',
    contentType: validation.detectedMime,
    buffer: req.file.buffer,
  });
  const fileUrl = storage.getPublicUrl(key) || `/api/website/media/file/${key}`;
  await db.query(
    `INSERT INTO media_files (filename, original_name, file_url, mime_type, file_size, folder_id, uploaded_by)
     VALUES (:filename, :originalName, :fileUrl, :mime, :size, NULL, :userId)`,
    {
      filename: key,
      originalName: path.basename(req.file.originalname || 'image').slice(0, 255),
      fileUrl,
      mime: validation.detectedMime,
      size: req.file.size,
      userId: req.user.id,
    }
  );
  return fileUrl;
}

async function imageFromBody(body) {
  if (!Object.prototype.hasOwnProperty.call(body, 'image_url')) return { provided: false, url: null };
  return { provided: true, url: await feed.assertStoredImage(body.image_url) };
}

portalRouter.get('/feed', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    const page = await feed.listMemberFeed({
      userId: req.user.id,
      type: req.query.type,
      cursor: req.query.cursor,
      limit: req.query.limit,
    });
    res.json(page);
  } catch (err) { next(err); }
});

portalRouter.get('/follows', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    res.json(await feed.listFollows(req.user.id, req.query));
  } catch (err) { next(err); }
});

portalRouter.post('/follows', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    const body = followSchema.parse(req.body || {});
    const result = await feed.followOrg({ userId: req.user.id, slug: body.slug });
    res.status(201).json(result);
  } catch (err) { next(err); }
});

portalRouter.delete('/follows/:slug', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    res.json(await feed.unfollowOrg({ userId: req.user.id, slug: req.params.slug }));
  } catch (err) { next(err); }
});

portalRouter.get('/org/posts', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    const page = await feed.listOrgPosts(req.orgAccess.organizationId, req.query);
    const settings = await interactions.getModerationSettings(req.orgAccess.organizationId);
    const viewAs = !!req.user.portal_view_as;
    res.json({
      ...page,
      rows: page.rows.map((row) => ({
        ...row,
        can_edit: !viewAs && (req.orgAccess.role === 'admin' || Number(row.created_by) === Number(req.user.id)),
      })),
      can_post: feed.canCreatePosts(req.orgAccess) && !viewAs,
      can_moderate: req.orgAccess.role === 'admin' && !viewAs,
      viewer_post_mode: settings.viewer_post_mode,
      follower_count: await feed.followerCount(req.orgAccess.organizationId),
    });
  } catch (err) { next(err); }
});

portalRouter.post('/org/posts', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    if (!feed.canCreatePosts(req.orgAccess)) {
      return res.status(403).json({ error: 'Only an organization admin can post.' });
    }
    const body = createSchema.parse(req.body || {});
    const input = feed.normalizePostInput(body);
    const image = await imageFromBody(body);
    const settings = await interactions.getModerationSettings(req.orgAccess.organizationId);
    const held = interactions.viewerPostHeld({
      role: req.orgAccess.role,
      viewerPostMode: settings.viewer_post_mode,
    });
    const row = await feed.insertPost({
      scope: 'org',
      organizationId: req.orgAccess.organizationId,
      input,
      imageUrl: image.url,
      userId: req.user.id,
      moderationStatus: held ? 'pending' : null,
    });
    if (held) {
      await notifications.onQueueItem({
        organizationId: req.orgAccess.organizationId,
        title: 'A post is waiting in your queue',
        excludeUserId: req.user.id,
        entityType: 'org_post',
        entityId: row.id,
      });
    }
    res.status(201).json({ post: feed.shapeManagedPost(row) });
  } catch (err) { next(err); }
});

portalRouter.post('/org/posts/image', requireAuth, requirePortalUser, requireReady, requireOrg, imageUpload('image'), async (req, res, next) => {
  try {
    if (!feed.canCreatePosts(req.orgAccess)) {
      return res.status(403).json({ error: 'Only an organization admin can post.' });
    }
    const image_url = await storeImage(req);
    res.status(201).json({ image_url });
  } catch (err) { next(err); }
});

portalRouter.patch('/org/posts/:id', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    if (!feed.canCreatePosts(req.orgAccess)) {
      return res.status(403).json({ error: 'Only an organization admin can post.' });
    }
    const body = editSchema.parse(req.body || {});
    const input = feed.normalizePostInput(body, { partial: true });
    const image = await imageFromBody(body);
    const row = await feed.updateOrgPost(
      req.orgAccess.organizationId,
      req.params.id,
      input,
      image.url,
      image.provided,
      { userId: req.user.id, role: req.orgAccess.role }
    );
    res.json({ post: feed.shapeManagedPost(row) });
  } catch (err) { next(err); }
});

portalRouter.get('/learning', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    res.json(await learning.listMine(req.user.id));
  } catch (err) { next(err); }
});

portalRouter.post('/posts/:id/progress', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    const body = progressSchema.parse(req.body || {});
    res.json(await learning.setProgress({ userId: req.user.id, postId: req.params.id, status: body.status }));
  } catch (err) { next(err); }
});

portalRouter.post('/posts/:id/rsvp', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    const body = rsvpSchema.parse(req.body || {});
    res.json(await learning.setRsvp({ userId: req.user.id, postId: req.params.id, response: body.response }));
  } catch (err) { next(err); }
});

portalRouter.get('/org/learning', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    res.json(await learning.orgReport(req.orgAccess.organizationId, req.query));
  } catch (err) { next(err); }
});

portalRouter.get('/org/posts/:id/rsvps', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    res.json(await learning.listAttendees({
      postId: req.params.id,
      organizationId: req.orgAccess.organizationId,
      staff: false,
      query: req.query,
    }));
  } catch (err) { next(err); }
});

portalRouter.post('/posts/:id/amen', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    const body = amenSchema.parse(req.body || {});
    const result = await interactions.setAmen({
      userId: req.user.id,
      postId: req.params.id,
      amened: body.amened,
    });
    res.json(result);
  } catch (err) { next(err); }
});

portalRouter.get('/posts/:id/comments', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    res.json(await interactions.listComments({
      userId: req.user.id,
      postId: req.params.id,
      cursor: req.query.cursor,
      limit: req.query.limit,
    }));
  } catch (err) { next(err); }
});

portalRouter.post('/posts/:id/comments', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    const body = commentSchema.parse(req.body || {});
    const comment = await interactions.addComment({ userId: req.user.id, postId: req.params.id, body: body.body });
    res.status(201).json({ comment });
  } catch (err) { next(err); }
});

portalRouter.delete('/posts/:id/comments/:commentId', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    res.json(await interactions.deleteComment({
      userId: req.user.id,
      postId: req.params.id,
      commentId: req.params.commentId,
    }));
  } catch (err) { next(err); }
});

portalRouter.get('/prayer-requests', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    res.json(await interactions.listOwnPrayers(req.user.id, req.query));
  } catch (err) { next(err); }
});

portalRouter.post('/prayer-requests', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    const body = prayerSchema.parse(req.body || {});
    const prayer = await interactions.addPrayer({
      userId: req.user.id,
      body: body.body,
      visibility: body.visibility,
    });
    res.status(201).json({ prayer_request: prayer });
  } catch (err) { next(err); }
});

portalRouter.get('/org/moderation', requireAuth, requirePortalUser, requireReady, requireOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    res.json(await interactions.getModerationSettings(req.orgAccess.organizationId));
  } catch (err) { next(err); }
});

portalRouter.put('/org/moderation', requireAuth, requirePortalUser, requireReady, requireOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const body = settingsSchema.parse(req.body || {});
    const settings = await interactions.saveModerationSettings(req.orgAccess.organizationId, body, req.user.id);
    await writeAudit(req.user.id, {
      entityType: 'organization',
      entityId: req.orgAccess.organizationId,
      action: 'org_moderation_settings_updated',
      description: 'Organization updated moderation settings',
      meta: settings,
    });
    res.json(settings);
  } catch (err) { next(err); }
});

portalRouter.get('/org/queue', requireAuth, requirePortalUser, requireReady, requireOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    if (req.query.section === 'reports') {
      res.json(await reports.listReports({
        organizationId: req.orgAccess.organizationId,
        staffAll: false,
        query: req.query,
      }));
      return;
    }
    res.json(await interactions.listQueue({
      organizationId: req.orgAccess.organizationId,
      staffAll: false,
      query: req.query,
    }));
  } catch (err) { next(err); }
});

portalRouter.get('/org/prayer-requests', requireAuth, requirePortalUser, requireReady, requireOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    res.json(await interactions.listOrgPrayers(req.orgAccess.organizationId, req.query));
  } catch (err) { next(err); }
});

async function reviewOrgQueue(req, res, next, decision) {
  try {
    const kind = queueKind.parse(req.params.kind);
    const body = rejectSchema.parse(req.body || {});
    const result = await interactions.reviewItem({
      organizationId: req.orgAccess.organizationId,
      staff: false,
      kind,
      id: req.params.id,
      decision,
      note: body.note,
      userId: req.user.id,
    });
    await writeAudit(req.user.id, result.log);
    res.json({ item: result.item });
  } catch (err) { next(err); }
}

portalRouter.post('/org/queue/:kind/:id/approve', requireAuth, requirePortalUser, requireReady, requireOrg, requireOrgAdmin, (req, res, next) => {
  reviewOrgQueue(req, res, next, 'approve');
});

portalRouter.post('/org/queue/:kind/:id/reject', requireAuth, requirePortalUser, requireReady, requireOrg, requireOrgAdmin, (req, res, next) => {
  reviewOrgQueue(req, res, next, 'reject');
});

staffRouter.get('/learning', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    res.json(await learning.staffReport(req.query));
  } catch (err) { next(err); }
});

staffRouter.get('/posts/:id/rsvps', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    res.json(await learning.listAttendees({
      postId: req.params.id,
      staff: true,
      query: req.query,
    }));
  } catch (err) { next(err); }
});

staffRouter.get('/posts', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    res.json(await feed.listStaffPosts(req.query));
  } catch (err) { next(err); }
});

staffRouter.post('/posts', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const body = createSchema.parse(req.body || {});
    const input = feed.normalizePostInput(body);
    const image = await imageFromBody(body);
    const row = await feed.insertPost({
      scope: 'global',
      organizationId: null,
      input,
      imageUrl: image.url,
      userId: req.user.id,
    });
    res.status(201).json({ post: feed.shapeManagedPost(row) });
  } catch (err) { next(err); }
});

staffRouter.post('/posts/image', requireAuth, requirePermission('partners.write'), requireReady, imageUpload('image'), async (req, res, next) => {
  try {
    const image_url = await storeImage(req);
    res.status(201).json({ image_url });
  } catch (err) { next(err); }
});

staffRouter.patch('/posts/:id', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const body = editSchema.parse(req.body || {});
    const input = feed.normalizePostInput(body, { partial: true });
    const image = await imageFromBody(body);
    const row = await feed.updateGlobalPost(req.params.id, input, image.url, image.provided);
    res.json({ post: feed.shapeManagedPost(row) });
  } catch (err) { next(err); }
});

staffRouter.get('/comments', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    res.json(await interactions.listStaffComments(req.query));
  } catch (err) { next(err); }
});

staffRouter.post('/comments/:id/hide', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const body = hideSchema.parse(req.body || {});
    const result = await interactions.setCommentHidden(req.params.id, body.hidden, req.user.id);
    await writeAudit(req.user.id, result.log);
    res.json({ comment: result.comment });
  } catch (err) { next(err); }
});

staffRouter.get('/prayer-requests', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    res.json(await interactions.listStaffPrayers(req.query));
  } catch (err) { next(err); }
});

staffRouter.post('/prayer-requests/:id/hide', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const body = hideSchema.parse(req.body || {});
    const result = await interactions.setPrayerHidden(req.params.id, body.hidden, req.user.id);
    await writeAudit(req.user.id, result.log);
    res.json({ prayer_request: result.prayer_request });
  } catch (err) { next(err); }
});

staffRouter.get('/queue', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    if (req.query.section === 'reports') {
      res.json(await reports.listReports({ staffAll: true, query: req.query }));
      return;
    }
    res.json(await interactions.listQueue({ staffAll: true, query: req.query }));
  } catch (err) { next(err); }
});

async function reviewStaffQueue(req, res, next, decision) {
  try {
    const kind = queueKind.parse(req.params.kind);
    const body = rejectSchema.parse(req.body || {});
    const result = await interactions.reviewItem({
      staff: true,
      kind,
      id: req.params.id,
      decision,
      note: body.note,
      userId: req.user.id,
    });
    await writeAudit(req.user.id, result.log);
    res.json({ item: result.item });
  } catch (err) { next(err); }
}

staffRouter.post('/queue/:kind/:id/approve', requireAuth, requirePermission('partners.write'), requireReady, (req, res, next) => {
  reviewStaffQueue(req, res, next, 'approve');
});

staffRouter.post('/queue/:kind/:id/reject', requireAuth, requirePermission('partners.write'), requireReady, (req, res, next) => {
  reviewStaffQueue(req, res, next, 'reject');
});

staffRouter.get('/moderation', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    res.json({ comment_mode: await interactions.getKcCommentMode() });
  } catch (err) { next(err); }
});

staffRouter.put('/moderation', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const body = kcSettingsSchema.parse(req.body || {});
    const settings = await interactions.saveKcCommentMode(body.comment_mode, req.user.id);
    await writeAudit(req.user.id, {
      entityType: 'organization',
      entityId: 0,
      action: 'kc_comment_mode_updated',
      description: 'Kingdom Connections updated global comment moderation',
      meta: settings,
    });
    res.json(settings);
  } catch (err) { next(err); }
});

staffRouter.post('/posts/:id/hide', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const body = hideSchema.parse(req.body || {});
    const post = await feed.setPostHidden(req.params.id, body.hidden, req.user.id);
    await logActivity({
      userId: req.user.id,
      entityType: 'org_post',
      entityId: Number(post.id),
      action: body.hidden ? 'org_post_hidden' : 'org_post_unhidden',
      description: body.hidden ? 'Kingdom Connections hid a post' : 'Kingdom Connections restored a post',
      meta: {
        organization_id: post.organization_id || null,
        scope: post.scope,
        post_type: post.post_type,
        hidden: body.hidden,
      },
      required: true,
    });
    res.json({ post: feed.shapeManagedPost(post) });
  } catch (err) { next(err); }
});

async function orgAdminOrgId(req) {
  const org = await loadAccess(req.user.id);
  if (org.ok && org.role === 'admin') return org.organizationId;
  return null;
}

portalRouter.post('/reports', requireAuth, requirePortalUser, requireReady, requireRound9, async (req, res, next) => {
  try {
    const body = reportSchema.parse(req.body || {});
    const result = await reports.createReport({
      userId: req.user.id,
      itemType: body.item_type,
      itemId: body.item_id,
      reason: body.reason,
      note: body.note,
      orgAdminOrgId: await orgAdminOrgId(req),
    });
    await writeAudit(req.user.id, result.log);
    res.status(201).json(result.report);
  } catch (err) { next(err); }
});

async function orgReportAction(req, res, next, action) {
  try {
    const result = action === 'hide'
      ? await reports.hideFromReport({
        id: req.params.id,
        staff: false,
        organizationId: req.orgAccess.organizationId,
        userId: req.user.id,
      })
      : await reports.dismissReport({
        id: req.params.id,
        staff: false,
        organizationId: req.orgAccess.organizationId,
        userId: req.user.id,
      });
    const logs = result.logs || [result.log];
    for (const entry of logs) await writeAudit(req.user.id, entry);
    res.json({ ok: true });
  } catch (err) { next(err); }
}

portalRouter.post('/org/queue/report/:id/dismiss', requireAuth, requirePortalUser, requireReady, requireRound9, requireOrg, requireOrgAdmin, (req, res, next) => {
  orgReportAction(req, res, next, 'dismiss');
});
portalRouter.post('/org/queue/report/:id/hide', requireAuth, requirePortalUser, requireReady, requireRound9, requireOrg, requireOrgAdmin, (req, res, next) => {
  orgReportAction(req, res, next, 'hide');
});

portalRouter.get('/notifications', requireAuth, requirePortalUser, requireReady, async (req, res, next) => {
  try {
    res.json(await notifications.listForUser(req.user.id, req.query));
  } catch (err) { next(err); }
});
portalRouter.post('/notifications/read-all', requireAuth, requirePortalUser, requireReady, requireRound9, async (req, res, next) => {
  try {
    res.json(await notifications.markAllRead(req.user.id));
  } catch (err) { next(err); }
});
portalRouter.post('/notifications/:id/read', requireAuth, requirePortalUser, requireReady, requireRound9, async (req, res, next) => {
  try {
    res.json(await notifications.markRead(req.user.id, req.params.id));
  } catch (err) { next(err); }
});

portalRouter.post('/org/posts/:id/library', requireAuth, requirePortalUser, requireReady, requireRound9, requireOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const result = await library.submit({
      organizationId: req.orgAccess.organizationId,
      postId: req.params.id,
      userId: req.user.id,
    });
    await writeAudit(req.user.id, result.log);
    res.status(201).json({ submission: result.submission });
  } catch (err) { next(err); }
});

portalRouter.get('/org/lms-access', requireAuth, requirePortalUser, requireReady, requireRound9, requireOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    res.json(await lmsAccess.listForOrg(req.orgAccess.organizationId));
  } catch (err) { next(err); }
});
portalRouter.post('/org/lms-access', requireAuth, requirePortalUser, requireReady, requireRound9, requireOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const body = courseIdSchema.parse(req.body || {});
    const result = await lmsAccess.grant({
      organizationId: req.orgAccess.organizationId,
      courseId: body.course_id,
      userId: req.user.id,
    });
    await writeAudit(req.user.id, result.log);
    res.status(201).json({ ok: true, course_id: result.course_id });
  } catch (err) { next(err); }
});
portalRouter.delete('/org/lms-access', requireAuth, requirePortalUser, requireReady, requireRound9, requireOrg, requireOrgAdmin, async (req, res, next) => {
  try {
    const body = courseIdSchema.parse(req.body || {});
    const result = await lmsAccess.revoke({
      organizationId: req.orgAccess.organizationId,
      courseId: body.course_id,
    });
    await writeAudit(req.user.id, result.log);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

async function staffReportAction(req, res, next, action) {
  try {
    const result = action === 'hide'
      ? await reports.hideFromReport({ id: req.params.id, staff: true, userId: req.user.id })
      : await reports.dismissReport({ id: req.params.id, staff: true, userId: req.user.id });
    const logs = result.logs || [result.log];
    for (const entry of logs) await writeAudit(req.user.id, entry);
    res.json({ ok: true });
  } catch (err) { next(err); }
}

staffRouter.post('/queue/report/:id/dismiss', requireAuth, requirePermission('partners.write'), requireReady, requireRound9, (req, res, next) => {
  staffReportAction(req, res, next, 'dismiss');
});
staffRouter.post('/queue/report/:id/hide', requireAuth, requirePermission('partners.write'), requireReady, requireRound9, (req, res, next) => {
  staffReportAction(req, res, next, 'hide');
});

staffRouter.get('/notifications', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    res.json(await notifications.listForUser(req.user.id, req.query));
  } catch (err) { next(err); }
});
staffRouter.post('/notifications/read-all', requireAuth, requirePermission('partners.read'), requireReady, requireRound9, async (req, res, next) => {
  try {
    res.json(await notifications.markAllRead(req.user.id));
  } catch (err) { next(err); }
});
staffRouter.post('/notifications/:id/read', requireAuth, requirePermission('partners.read'), requireReady, requireRound9, async (req, res, next) => {
  try {
    res.json(await notifications.markRead(req.user.id, req.params.id));
  } catch (err) { next(err); }
});

staffRouter.get('/library', requireAuth, requirePermission('partners.read'), requireReady, requireRound9, async (req, res, next) => {
  try {
    res.json(await library.listStaff(req.query));
  } catch (err) { next(err); }
});
staffRouter.post('/library/:id/approve', requireAuth, requirePermission('partners.write'), requireReady, requireRound9, async (req, res, next) => {
  try {
    const body = libraryApproveSchema.parse(req.body || {});
    const result = await library.approve({ id: req.params.id, userId: req.user.id, edits: body });
    await writeAudit(req.user.id, result.log);
    res.json({ submission: result.submission });
  } catch (err) { next(err); }
});
staffRouter.post('/library/:id/reject', requireAuth, requirePermission('partners.write'), requireReady, requireRound9, async (req, res, next) => {
  try {
    const body = libraryRejectSchema.parse(req.body || {});
    const result = await library.reject({ id: req.params.id, userId: req.user.id, note: body.note });
    await writeAudit(req.user.id, result.log);
    res.json({ submission: result.submission });
  } catch (err) { next(err); }
});

staffRouter.get('/lms-access', requireAuth, requirePermission('partners.read'), requireReady, requireRound9, async (req, res, next) => {
  try {
    const organizationId = Number(req.query.organization_id);
    if (!organizationId) return res.status(400).json({ error: 'organization_id is required' });
    res.json(await lmsAccess.listForOrg(organizationId));
  } catch (err) { next(err); }
});
staffRouter.post('/lms-access', requireAuth, requirePermission('partners.write'), requireReady, requireRound9, async (req, res, next) => {
  try {
    const body = staffCourseSchema.parse(req.body || {});
    const result = await lmsAccess.grant({
      organizationId: body.organization_id,
      courseId: body.course_id,
      userId: req.user.id,
    });
    await writeAudit(req.user.id, result.log);
    res.status(201).json({ ok: true, course_id: result.course_id });
  } catch (err) { next(err); }
});
staffRouter.delete('/lms-access', requireAuth, requirePermission('partners.write'), requireReady, requireRound9, async (req, res, next) => {
  try {
    const body = staffCourseSchema.parse(req.body || {});
    const result = await lmsAccess.revoke({
      organizationId: body.organization_id,
      courseId: body.course_id,
    });
    await writeAudit(req.user.id, result.log);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = { portalRouter, staffRouter };
