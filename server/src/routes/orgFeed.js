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

const portalRouter = express.Router();
const staffRouter = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: feed.IMAGE_MAX_BYTES },
});

const postFields = {
  type: z.enum(['prayer', 'class', 'announcement']),
  title: z.string().max(400),
  body: z.string().max(20000),
  link_url: z.string().max(500).nullable().optional(),
  image_url: z.string().max(500).nullable().optional(),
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
    res.json({
      ...page,
      can_post: feed.canAuthorPosts(req.orgAccess) && !req.user.portal_view_as,
      follower_count: await feed.followerCount(req.orgAccess.organizationId),
    });
  } catch (err) { next(err); }
});

portalRouter.post('/org/posts', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    if (!feed.canAuthorPosts(req.orgAccess)) {
      return res.status(403).json({ error: 'Only an organization admin can post.' });
    }
    const body = createSchema.parse(req.body || {});
    const input = feed.normalizePostInput(body);
    const image = await imageFromBody(body);
    const row = await feed.insertPost({
      scope: 'org',
      organizationId: req.orgAccess.organizationId,
      input,
      imageUrl: image.url,
      userId: req.user.id,
    });
    res.status(201).json({ post: feed.shapeManagedPost(row) });
  } catch (err) { next(err); }
});

portalRouter.post('/org/posts/image', requireAuth, requirePortalUser, requireReady, requireOrg, imageUpload('image'), async (req, res, next) => {
  try {
    if (!feed.canAuthorPosts(req.orgAccess)) {
      return res.status(403).json({ error: 'Only an organization admin can post.' });
    }
    const image_url = await storeImage(req);
    res.status(201).json({ image_url });
  } catch (err) { next(err); }
});

portalRouter.patch('/org/posts/:id', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    if (!feed.canAuthorPosts(req.orgAccess)) {
      return res.status(403).json({ error: 'Only an organization admin can post.' });
    }
    const body = editSchema.parse(req.body || {});
    const input = feed.normalizePostInput(body, { partial: true });
    const image = await imageFromBody(body);
    const row = await feed.updateOrgPost(req.orgAccess.organizationId, req.params.id, input, image.url, image.provided);
    res.json({ post: feed.shapeManagedPost(row) });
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

module.exports = { portalRouter, staffRouter };
