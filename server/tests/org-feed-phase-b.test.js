/**
 * Phase B amens, comments, prayer requests, and moderation.
 * No database and no dotenv. Run: node tests/org-feed-phase-b.test.js
 */
const path = require('path');
const express = require('express');
const request = require('supertest');

const state = {
  user: null,
  access: null,
  actor: null,
  posts: [],
  comments: [],
  amens: [],
  prayers: [],
  follows: [],
  partners: [],
  settings: {},
  kcMode: null,
  activities: [],
  queries: [],
  nextId: 1,
};

function reset() {
  state.user = null;
  state.access = null;
  state.actor = null;
  state.posts = [];
  state.comments = [];
  state.amens = [];
  state.prayers = [];
  state.follows = [];
  state.partners = [];
  state.settings = {};
  state.kcMode = null;
  state.activities = [];
  state.queries = [];
  state.nextId = 1;
  delete process.env.HOME_ORG_ENABLED;
}

function norm(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

function pendingQueue(orgId) {
  const comments = state.comments
    .filter((row) => row.status === 'pending' && (orgId == null || Number(row.organization_id) === orgId))
    .map((row) => {
      const post = state.posts.find((item) => Number(item.id) === Number(row.post_id));
      return {
        kind: 'comment',
        id: row.id,
        author_name: row.author_name,
        title: post ? post.title : null,
        body_text: row.body,
        post_id: row.post_id,
        visibility: null,
        status: row.status,
        kc_hidden: row.kc_hidden,
        created_at: row.created_at,
        organization_name: row.organization_id ? 'Grace' : 'Kingdom Connections',
      };
    });
  const prayers = state.prayers
    .filter((row) => row.status === 'pending' && row.visibility === 'org_feed' && (orgId == null || Number(row.organization_id) === orgId))
    .map((row) => ({
      kind: 'prayer_request',
      id: row.id,
      author_name: row.author_name,
      title: 'Prayer request',
      body_text: row.body,
      post_id: null,
      visibility: row.visibility,
      status: row.status,
      kc_hidden: row.kc_hidden,
      created_at: row.created_at,
      organization_name: 'Grace',
    }));
  const posts = state.posts
    .filter((row) => row.moderation_status === 'pending' && (orgId == null ? row.scope === 'org' : Number(row.organization_id) === orgId))
    .map((row) => ({
      kind: 'post',
      id: row.id,
      author_name: 'Ada Member',
      title: row.title,
      body_text: row.body,
      post_id: null,
      visibility: null,
      status: 'pending',
      kc_hidden: row.kc_hidden,
      created_at: row.published_at,
      organization_name: 'Grace',
    }));
  return comments.concat(prayers, posts);
}

async function mockQuery(sql, params) {
  const s = norm(sql);
  const p = params && !Array.isArray(params) ? params : {};
  state.queries.push(s);
  if (s.includes('information_schema') && (s.includes('home_org_id') || s.includes('is_public'))) return [[{ ok: 1 }]];
  if (s.includes('information_schema')) return [[]];
  if (s.includes('FROM settings')) return [[]];
  if (s.includes('org-portal-access')) return [state.access ? [state.access] : []];
  if (s.includes('feed-actor')) return [state.actor ? [state.actor] : []];
  if (s.includes('feed-author')) {
    return [[{ contact_name: 'Ada Member', user_name: 'Ada User' }]];
  }
  if (s.includes('member-follow-ids')) {
    const rows = state.follows.filter((row) => {
      if (Number(row.contact_id) !== Number(p.contactId)) return false;
      const partner = state.partners.find((item) => Number(item.organization_id) === Number(row.organization_id));
      return partner && Number(partner.is_public) === 1 && partner.status === 'active';
    });
    return [rows.map((row) => ({ organization_id: row.organization_id }))];
  }
  if (s.includes('member-feed') || s.includes('org-post-list') || s.includes('staff-posts')) return [state.posts];
  if (s.includes('member-prayers')) {
    return [state.prayers.map((row) => ({
      id: row.id,
      organization_id: row.organization_id,
      body: row.body,
      author_name: row.author_name,
      published_at: row.created_at,
      kc_hidden: row.kc_hidden,
      status: row.status,
      visibility: row.visibility,
      organization_name: 'Grace',
      logo_url: null,
    }))];
  }
  if (s.includes('org-moderation-upsert')) {
    state.settings[Number(p.orgId)] = {
      comment_mode: p.commentMode,
      prayer_mode: p.prayerMode,
      viewer_post_mode: p.viewerPostMode,
    };
    return [{ affectedRows: 1 }];
  }
  if (s.includes('org-moderation')) {
    const row = state.settings[Number(p.id)];
    return [row ? [row] : []];
  }
  if (s.includes('kc-moderation-upsert')) {
    state.kcMode = p.commentMode;
    return [{ affectedRows: 1 }];
  }
  if (s.includes('kc-moderation')) return [state.kcMode ? [{ comment_mode: state.kcMode }] : []];
  if (s.includes('amen-counts')) {
    const ids = Object.keys(p).filter((key) => /^post\d+$/.test(key)).map((key) => Number(p[key]));
    const grouped = ids.map((id) => {
      const rows = state.amens.filter((row) => Number(row.post_id) === id);
      return {
        post_id: id,
        amen_count: rows.length,
        amened: rows.some((row) => Number(row.user_id) === Number(p.userId)) ? 1 : 0,
      };
    }).filter((row) => row.amen_count);
    return [grouped];
  }
  if (s.includes('comment-counts')) {
    const ids = Object.keys(p).filter((key) => /^post\d+$/.test(key)).map((key) => Number(p[key]));
    const grouped = ids.map((id) => ({
      post_id: id,
      comment_count: state.comments.filter((row) => Number(row.post_id) === id && row.status === 'published' && Number(row.kc_hidden) !== 1).length,
    })).filter((row) => row.comment_count);
    return [grouped];
  }
  if (s.includes('amen-count-one')) {
    const rows = state.amens.filter((row) => Number(row.post_id) === Number(p.postId));
    return [[{
      n: rows.length,
      mine: rows.some((row) => Number(row.user_id) === Number(p.userId)) ? 1 : 0,
    }]];
  }
  if (s.includes('amen-insert')) {
    if (!state.amens.some((row) => Number(row.post_id) === Number(p.postId) && Number(row.user_id) === Number(p.userId))) {
      state.amens.push({ post_id: Number(p.postId), user_id: Number(p.userId) });
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('amen-delete')) {
    state.amens = state.amens.filter((row) => !(Number(row.post_id) === Number(p.postId) && Number(row.user_id) === Number(p.userId)));
    return [{ affectedRows: 1 }];
  }
  if (s.includes('comment-insert')) {
    const id = state.nextId++;
    state.comments.push({
      id,
      post_id: Number(p.postId),
      organization_id: p.organizationId == null ? null : Number(p.organizationId),
      user_id: Number(p.userId),
      author_name: p.authorName,
      body: p.body,
      status: p.status,
      review_note: null,
      kc_hidden: 0,
      created_at: '2026-12-14 23:30:24',
    });
    return [{ insertId: id }];
  }
  if (s.includes('queue-comment-review')) {
    const row = state.comments.find((item) => Number(item.id) === Number(p.id));
    if (row && row.status === 'pending') {
      row.status = p.status;
      row.review_note = p.note;
    }
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('comment-by-id') || s.includes('comment-one') || s.includes('queue-comment')) {
    const row = state.comments.find((item) => Number(item.id) === Number(p.id));
    if (!row) return [[]];
    if (s.includes('comment-one') && Number(row.post_id) !== Number(p.postId)) return [[]];
    const post = state.posts.find((item) => Number(item.id) === Number(row.post_id));
    return [[{
      ...row,
      post_title: post ? post.title : null,
      post_scope: post ? post.scope : null,
      organization_name: row.organization_id ? 'Grace' : 'Kingdom Connections',
    }]];
  }
  if (s.includes('comment-list')) {
    const rows = state.comments.filter((row) => {
      if (Number(row.post_id) !== Number(p.postId) || Number(row.kc_hidden) === 1) return false;
      if (row.status === 'published') return true;
      return Number(row.user_id) === Number(p.userId) && (row.status === 'pending' || row.status === 'rejected');
    });
    return [rows];
  }
  if (s.includes('comment-delete')) {
    state.comments = state.comments.filter((row) => !(Number(row.id) === Number(p.id) && Number(row.user_id) === Number(p.userId)));
    return [{ affectedRows: 1 }];
  }
  if (s.includes('comment-hide')) {
    const row = state.comments.find((item) => Number(item.id) === Number(p.id));
    if (row) row.kc_hidden = Number(p.hidden);
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('prayer-insert')) {
    const id = state.nextId++;
    state.prayers.push({
      id,
      organization_id: Number(p.organizationId),
      user_id: Number(p.userId),
      author_name: p.authorName,
      body: p.body,
      visibility: p.visibility,
      status: p.status,
      review_note: null,
      kc_hidden: 0,
      created_at: '2026-12-14 23:00:00',
    });
    return [{ insertId: id }];
  }
  if (s.includes('queue-prayer-review') || s.includes('prayer-hide')) {
    const row = state.prayers.find((item) => Number(item.id) === Number(p.id));
    if (row && s.includes('prayer-hide')) row.kc_hidden = Number(p.hidden);
    if (row && s.includes('queue-prayer-review') && row.status === 'pending') {
      row.status = p.status;
      row.review_note = p.note;
    }
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('queue-prayer') || s.includes('prayer-mine') || s.includes('prayer-org-list') || s.includes('staff-prayers')) {
    let rows = state.prayers;
    if (s.includes('queue-prayer')) rows = rows.filter((row) => Number(row.id) === Number(p.id));
    if (s.includes('prayer-mine')) rows = rows.filter((row) => Number(row.user_id) === Number(p.userId));
    if (s.includes('prayer-org-list')) rows = rows.filter((row) => Number(row.organization_id) === Number(p.orgId));
    return [rows.map((row) => ({ ...row, organization_name: 'Grace' }))];
  }
  if (s.includes('queue-post-review')) {
    const row = state.posts.find((item) => Number(item.id) === Number(p.id));
    if (row && row.moderation_status === 'pending') {
      row.moderation_status = p.moderationStatus;
      row.moderation_note = p.note;
      row.org_status = p.orgStatus;
    }
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('queue-post') || s.includes('WHERE p.id = :id')) {
    const row = state.posts.find((item) => Number(item.id) === Number(p.id));
    if (!row) return [[]];
    return [[{ ...row, author_name: 'Ada Member', organization_name: row.organization_name || 'Grace' }]];
  }
  if (s.includes('org-post-insert')) {
    const id = state.nextId++;
    state.posts.push({
      id,
      organization_id: p.organizationId,
      scope: p.scope,
      post_type: p.postType,
      title: p.title,
      body: p.body,
      link_url: p.linkUrl || null,
      image_url: p.imageUrl || null,
      org_status: 'published',
      kc_hidden: 0,
      moderation_status: p.moderationStatus || null,
      published_at: '2026-12-14 23:30:24',
      organization_name: 'Grace',
      is_public: 1,
      partner_status: 'active',
      created_by: p.userId,
    });
    return [{ insertId: id }];
  }
  if (s.includes('org-post-update')) {
    const row = state.posts.find((item) => Number(item.id) === Number(p.id));
    if (row) {
      row.title = p.title;
      row.body = p.body;
      row.org_status = p.orgStatus;
      row.moderation_status = p.moderationStatus;
    }
    return [{ affectedRows: row ? 1 : 0 }];
  }
  if (s.includes('org-queue-count')) {
    const orgId = p.orgId == null ? null : Number(p.orgId);
    return [[{ n: pendingQueue(orgId).length }]];
  }
  if (s.includes('org-queue-page')) {
    const orgId = p.orgId == null ? null : Number(p.orgId);
    return [pendingQueue(orgId)];
  }
  if (s.includes('staff-comments')) {
    return [state.comments.map((row) => {
      const post = state.posts.find((item) => Number(item.id) === Number(row.post_id));
      return {
        ...row,
        post_title: post ? post.title : null,
        post_scope: post ? post.scope : null,
        organization_name: row.organization_id ? 'Grace' : 'Kingdom Connections',
      };
    })];
  }
  if (s.startsWith('SELECT COUNT')) {
    if (s.includes('prayer_requests') && s.includes('user_id')) {
      return [[{ total: state.prayers.filter((row) => Number(row.user_id) === Number(p.userId)).length }]];
    }
    if (s.includes('prayer_requests') && s.includes('organization_id')) {
      return [[{ total: state.prayers.filter((row) => Number(row.organization_id) === Number(p.orgId)).length }]];
    }
    if (s.includes('prayer_requests')) return [[{ total: state.prayers.length }]];
    if (s.includes('org_post_comments')) return [[{ total: state.comments.length }]];
    if (s.includes('org_posts')) return [[{ total: state.posts.length }]];
    return [[{ total: 0 }]];
  }
  if (s.startsWith('SELECT')) return [[]];
  if (s.startsWith('INSERT')) return [{ insertId: state.nextId++ }];
  return [{ affectedRows: 1 }];
}

function mockModule(id, exports) {
  const resolved = require.resolve(id);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

const serverSrc = path.resolve(__dirname, '..', 'src');
mockModule(path.join(serverSrc, 'db.js'), { db: { query: mockQuery } });
mockModule(path.join(serverSrc, 'services', 'activity.js'), {
  logActivity: async (entry) => { state.activities.push(entry); },
});
mockModule(path.join(serverSrc, 'middleware', 'auth.js'), {
  requireAuth: (req, res, next) => {
    if (!state.user) return res.status(401).json({ error: 'Unauthenticated' });
    req.user = state.user;
    next();
  },
  requirePermission: (perm) => (req, res, next) => {
    if (req.user?.roles?.includes('admin')) return next();
    if (req.user?.permissions?.includes(perm)) return next();
    return res.status(403).json({ error: 'Forbidden' });
  },
});

const homeOrg = require(path.join(serverSrc, 'services', 'homeOrg.js'));
const feed = require(path.join(serverSrc, 'services', 'orgFeed.js'));
const interactions = require(path.join(serverSrc, 'services', 'orgInteractions.js'));
const orgFeedRoutes = require(path.join(serverSrc, 'routes', 'orgFeed.js'));

const app = express();
app.use(express.json());
app.use('/api/partners', orgFeedRoutes.staffRouter);
app.use('/api/portal', orgFeedRoutes.portalRouter);
app.use((err, _req, res, _next) => {
  if (err?.issues) return res.status(400).json({ error: 'Validation failed', issues: err.issues });
  res.status(err.status || 500).json({ error: err.message });
});

const results = [];
async function test(name, fn) {
  reset();
  homeOrg.resetHomeOrgCache();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assert failed'); }
function assertEq(actual, expected, msg) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${msg || 'assertEq'}: expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`);
  }
}

function enable() {
  process.env.HOME_ORG_ENABLED = '1';
  homeOrg.resetHomeOrgCache();
}

function seeAs(userId, homeOrgId) {
  state.user = { id: userId, roles: ['portal'], permissions: [] };
  state.actor = {
    contact_id: 1000 + Number(userId),
    home_org_id: homeOrgId,
    home_name: homeOrgId === 10 ? 'Grace' : 'Hope',
    home_slug: 'grace',
  };
}

function staff() {
  state.user = { id: 1, roles: ['admin'], permissions: ['partners.read', 'partners.write'] };
}

function linkOrg(role, orgId = 10) {
  state.access = {
    user_id: state.user.id,
    contact_id: state.actor ? state.actor.contact_id : 50,
    organization_id: orgId,
    partner_organization_id: orgId,
    primary_contact_id: 1,
    card_editor_contact_id: null,
    org_role: role,
  };
}

function addPost(fields) {
  const row = {
    id: fields.id || state.nextId++,
    organization_id: Object.prototype.hasOwnProperty.call(fields, 'organization_id') ? fields.organization_id : 10,
    scope: fields.scope || 'org',
    post_type: fields.post_type || 'announcement',
    title: fields.title || 'Hello',
    body: fields.body || 'Body',
    org_status: fields.org_status || 'published',
    kc_hidden: fields.kc_hidden || 0,
    moderation_status: fields.moderation_status || null,
    published_at: fields.published_at || '2026-12-14 23:30:24',
    organization_name: fields.organization_name || 'Grace',
    is_public: fields.is_public == null ? 1 : fields.is_public,
    partner_status: fields.partner_status || 'active',
    created_by: fields.created_by || 5,
    link_url: fields.link_url || null,
  };
  state.posts.push(row);
  return row;
}

function hasKey(value, key) {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => hasKey(item, key));
  if (Object.prototype.hasOwnProperty.call(value, key)) return true;
  return Object.values(value).some((item) => hasKey(item, key));
}

function assertNoMemberData(payload, label) {
  ['email', 'phone', 'user_id', 'contact_id'].forEach((key) => {
    assert(!hasKey(payload, key), `${label} includes ${key}`);
  });
}

(async () => {
  await test('UTC timestamps become ISO strings with Z', async () => {
    assertEq(feed.toIsoUtc('2026-12-14 23:30:24'), '2026-12-14T23:30:24.000Z', 'mysql utc');
    const shaped = { id: 4, post_type: 'announcement', published_at: '2026-12-14T23:30:24.000Z', scope: 'global', title: 'KC' };
    const decoded = feed.decodeCursor(feed.encodeCursor(shaped));
    assertEq(decoded, { t: '2026-12-14 23:30:24', id: 4, kind: 'post' }, 'shaped cursor');
  });

  await test('prayer requests and held posts stay off the wrong feeds', async () => {
    const home = { homeOrgId: 10, followOrgIds: [] };
    const follower = { homeOrgId: 99, followOrgIds: [10] };
    const rows = [
      { id: 1, post_type: 'prayer_request', organization_id: 10, status: 'published', visibility: 'org_feed', org_status: 'published', kc_hidden: 0, published_at: '2026-12-14 23:30:24', title: 'Prayer request', body: 'Please pray', author_name: 'Ada', email: 'secret@example.com' },
      { id: 2, post_type: 'prayer_request', organization_id: 10, status: 'published', visibility: 'org_only', org_status: 'published', kc_hidden: 0, published_at: '2026-12-14 23:00:00', title: 'Prayer request', body: 'Private' },
      { id: 3, post_type: 'prayer_request', organization_id: 10, status: 'pending', visibility: 'org_feed', org_status: 'published', kc_hidden: 0, published_at: '2026-12-14 22:00:00', title: 'Prayer request', body: 'Waiting' },
      { id: 4, post_type: 'prayer_request', organization_id: 10, status: 'published', visibility: 'org_feed', org_status: 'published', kc_hidden: 1, published_at: '2026-12-14 21:00:00', title: 'Prayer request', body: 'Hidden prayer' },
      { id: 5, post_type: 'prayer_request', organization_id: 20, status: 'published', visibility: 'org_feed', org_status: 'published', kc_hidden: 0, published_at: '2026-12-14 20:00:00', title: 'Prayer request', body: 'Other org' },
      { id: 8, post_type: 'announcement', scope: 'org', organization_id: 10, title: 'Held', body: 'Held body', org_status: 'published', kc_hidden: 0, moderation_status: 'pending', published_at: '2026-12-14 19:00:00' },
      { id: 9, post_type: 'announcement', scope: 'org', organization_id: 10, title: 'Live', body: 'Live body', org_status: 'published', kc_hidden: 0, moderation_status: null, published_at: '2026-12-14 18:00:00' },
    ];
    const page = feed.composeFeed(rows, home);
    const keys = page.rows.map((row) => `${row.item_kind}:${row.id}`);
    assert(keys.includes('prayer_request:1'), 'shared prayer is on the home feed');
    assert(keys.includes('post:9'), 'live post stays');
    assert(!keys.includes('prayer_request:2'), 'org only stays off the feed');
    assert(!keys.includes('prayer_request:3'), 'pending prayer stays off');
    assert(!keys.includes('prayer_request:4'), 'hidden prayer stays off');
    assert(!keys.includes('prayer_request:5'), 'another org prayer stays off');
    assert(!keys.includes('post:8'), 'pending post stays off');
    assert(!JSON.stringify(page).includes('secret@example.com'), 'no email');
    const followed = feed.composeFeed(rows, follower);
    assert(!followed.rows.some((row) => row.item_kind === 'prayer_request'), 'followers do not see prayers');
  });

  await test('queue SQL is org scoped and does not select member contact fields', async () => {
    const orgSql = interactions.buildQueueSql({ staffAll: false });
    assert(orgSql.sql.includes('c.organization_id = :orgId'), 'comments stay on that org');
    assert(orgSql.sql.includes("pr.visibility = 'org_feed'"), 'only shared prayers are queued');
    assert(orgSql.sql.includes("p.moderation_status = 'pending'"), 'held posts are queued');
    assert(!orgSql.sql.includes('email') && !orgSql.sql.includes('phone'), 'queue sql');
    const staffSql = interactions.buildQueueSql({ staffAll: true });
    assert(staffSql.sql.includes('1 = 1'), 'staff sees every org');
    assert(!staffSql.sql.includes('c.organization_id = :orgId'), 'staff comments are not one org');
  });

  await test('amen toggles once per member and the feed counts in one query', async () => {
    enable();
    addPost({ id: 1, title: 'Live' });
    addPost({ id: 2, title: 'Hidden', kc_hidden: 1 });
    seeAs(5, 10);
    const first = await request(app).post('/api/portal/posts/1/amen').send({});
    assertEq(first.status, 200, 'amen');
    assertEq(first.body, { amened: true, amen_count: 1 }, 'first amen');
    const again = await request(app).post('/api/portal/posts/1/amen').send({ amened: true });
    assertEq(again.body.amen_count, 1, 'second amen does not double');
    assertEq(state.amens.length, 1, 'one row');
    seeAs(6, 10);
    state.queries = [];
    const feedRes = await request(app).get('/api/portal/feed');
    const row = feedRes.body.rows.find((item) => item.id === 1 && item.item_kind !== 'prayer_request');
    assertEq(row.amened, false, 'other member has not said amen');
    assertEq(row.amen_count, 1, 'count is shared');
    assertEq(state.queries.filter((sql) => sql.includes('amen-counts')).length, 1, 'one amen query');
    assertEq(state.queries.filter((sql) => sql.includes('comment-counts')).length, 1, 'one comment query');
    seeAs(5, 10);
    const off = await request(app).post('/api/portal/posts/1/amen').send({});
    assertEq(off.body, { amened: false, amen_count: 0 }, 'toggle off');
    const hidden = await request(app).post('/api/portal/posts/2/amen').send({});
    assertEq(hidden.status, 404, 'hidden post');
    assertEq(state.activities.length, 0, 'amen is not logged');
  });

  await test('comments follow the org setting, and the author can delete their own', async () => {
    enable();
    addPost({ id: 1, organization_id: 10, title: 'Live' });
    state.settings[10] = { comment_mode: 'approval', prayer_mode: 'approval', viewer_post_mode: 'auto' };
    seeAs(5, 10);
    const pending = await request(app).post('/api/portal/posts/1/comments').send({ body: '<b>Please</b> pray' });
    assertEq(pending.status, 201, 'created');
    assertEq(pending.body.comment.body, 'Please pray', 'tags stripped');
    assertEq(pending.body.comment.status, 'pending', 'needs approval');
    assertEq(pending.body.comment.author_name, 'Ada Member', 'display name');
    assertNoMemberData(pending.body, 'create comment');
    seeAs(6, 10);
    const others = await request(app).get('/api/portal/posts/1/comments');
    assertEq(others.body.rows.length, 0, 'others do not see a pending comment');
    seeAs(5, 10);
    const mine = await request(app).get('/api/portal/posts/1/comments');
    assertEq(mine.body.rows[0].status, 'pending', 'author sees it');
    seeAs(7, 10);
    linkOrg('admin', 10);
    const approved = await request(app).post('/api/portal/org/queue/comment/1/approve').send({});
    assertEq(approved.status, 200, 'approved');
    const log = state.activities.find((row) => row.action === 'org_comment_approved');
    assert(log && log.required === true && log.entityType === 'org_comment', 'approval logged');
    seeAs(6, 10);
    const visible = await request(app).get('/api/portal/posts/1/comments');
    assertEq(visible.body.rows.length, 1, 'published comment is visible');
    assertNoMemberData(visible.body, 'comment list');
    const stolen = await request(app).delete('/api/portal/posts/1/comments/1');
    assertEq(stolen.status, 404, 'another member cannot delete it');
    seeAs(5, 10);
    const removed = await request(app).delete('/api/portal/posts/1/comments/1');
    assertEq(removed.status, 200, 'author deletes');
    const tooLong = await request(app).post('/api/portal/posts/1/comments').send({ body: 'a'.repeat(1001) });
    assertEq(tooLong.status, 400, 'length limit');
    const empty = await request(app).post('/api/portal/posts/1/comments').send({ body: '   ' });
    assertEq(empty.status, 400, 'empty comment');
  });

  await test('a followed org receives the comment as name and text, and global comments stay with KC', async () => {
    enable();
    addPost({ id: 3, organization_id: 20, organization_name: 'Hope', title: 'Followed' });
    addPost({ id: 4, organization_id: null, scope: 'global', title: 'KC', organization_name: null });
    state.partners = [{ organization_id: 20, is_public: 1, status: 'active', slug: 'hope' }];
    state.settings[20] = { comment_mode: 'approval', prayer_mode: 'approval', viewer_post_mode: 'auto' };
    state.kcMode = 'approval';
    seeAs(5, 10);
    state.follows = [{ contact_id: state.actor.contact_id, organization_id: 20 }];
    const followed = await request(app).post('/api/portal/posts/3/comments').send({ body: 'From a follower' });
    assertEq(followed.status, 201, 'followed comment');
    assertEq(state.comments[0].organization_id, 20, 'queued to the post org');
    assertEq(state.comments[0].author_name, 'Ada Member', 'name only');
    seeAs(8, 10);
    linkOrg('admin', 10);
    const wrongOrg = await request(app).get('/api/portal/org/queue');
    assert(!wrongOrg.body.rows.some((row) => row.text === 'From a follower'), 'home org does not moderate a followed org');
    seeAs(9, 20);
    linkOrg('admin', 20);
    const rightOrg = await request(app).get('/api/portal/org/queue');
    assert(rightOrg.body.rows.some((row) => row.text === 'From a follower' && row.author_name === 'Ada Member'), 'followed org sees name and text');
    assertNoMemberData(rightOrg.body, 'org queue');
    seeAs(5, 10);
    const global = await request(app).post('/api/portal/posts/4/comments').send({ body: 'On the global post' });
    assertEq(global.body.comment.status, 'pending', 'KC approval');
    assertEq(state.comments.find((row) => row.body === 'On the global post').organization_id, null, 'no org on a global comment');
    seeAs(9, 20);
    linkOrg('admin', 20);
    const orgQueue = await request(app).get('/api/portal/org/queue');
    assert(!orgQueue.body.rows.some((row) => row.text === 'On the global post'), 'global comment is not in an org queue');
    const denied = await request(app).post(`/api/portal/org/queue/comment/${global.body.comment.id}/approve`).send({});
    assertEq(denied.status, 404, 'org cannot approve a global comment');
    staff();
    const staffQueue = await request(app).get('/api/partners/queue');
    assert(staffQueue.body.rows.some((row) => row.text === 'On the global post'), 'KC queue includes it');
    assert(!state.queries.some((sql) => (
      sql.includes('comment-list') || sql.includes('org-queue') || sql.includes('feed-author')
    ) && (sql.includes('email') || sql.includes('phone'))), 'queries do not select email or phone');
  });

  await test('prayer requests stay with the home org until a shared one is approved', async () => {
    enable();
    seeAs(5, null);
    const blocked = await request(app).post('/api/portal/prayer-requests').send({ body: 'No home' });
    assertEq(blocked.status, 400, 'no home org');
    assertEq(blocked.body.error, 'You need a Home Org before you can submit a prayer request.', 'message');
    seeAs(5, 10);
    const only = await request(app).post('/api/portal/prayer-requests').send({ body: 'Just the admins' });
    assertEq(only.body.prayer_request.visibility, 'org_only', 'default visibility');
    assertEq(only.body.prayer_request.status, 'published', 'org only is not queued');
    const shared = await request(app).post('/api/portal/prayer-requests').send({ body: 'Please share', visibility: 'org_feed' });
    assertEq(shared.body.prayer_request.status, 'pending', 'shared waits');
    const homeFeed = await request(app).get('/api/portal/feed');
    assert(!JSON.stringify(homeFeed.body).includes('Just the admins'), 'org only is not on the feed');
    assert(!JSON.stringify(homeFeed.body).includes('Please share'), 'pending share is not on the feed');
    seeAs(6, 99);
    state.follows = [{ contact_id: state.actor.contact_id, organization_id: 10 }];
    state.partners = [{ organization_id: 10, is_public: 1, status: 'active' }];
    const followFeed = await request(app).get('/api/portal/feed');
    assert(!followFeed.body.rows.some((row) => row.item_kind === 'prayer_request'), 'a follower does not see prayers');
    seeAs(7, 10);
    linkOrg('admin', 10);
    const orgList = await request(app).get('/api/portal/org/prayer-requests');
    assert(orgList.body.rows.some((row) => row.body === 'Just the admins'), 'org admins see org only');
    const approved = await request(app).post(`/api/portal/org/queue/prayer_request/${shared.body.prayer_request.id}/approve`).send({});
    assertEq(approved.status, 200, 'approved');
    assert(state.activities.some((row) => row.action === 'prayer_request_approved' && row.required === true), 'logged');
    seeAs(5, 10);
    const after = await request(app).get('/api/portal/feed');
    assert(after.body.rows.some((row) => row.item_kind === 'prayer_request' && row.body === 'Please share'), 'home feed shows the shared request');
    assert(!after.body.rows.some((row) => row.body === 'Just the admins'), 'org only still hidden');
    seeAs(6, 99);
    const still = await request(app).get('/api/portal/feed');
    assert(!still.body.rows.some((row) => row.body === 'Please share'), 'followers still do not see it');
  });

  await test('org A cannot review org B, and a second decision is rejected', async () => {
    enable();
    addPost({ id: 1, organization_id: 20, title: 'Theirs' });
    state.comments.push({
      id: 15, post_id: 1, organization_id: 20, user_id: 5, author_name: 'Ada Member',
      body: 'Waiting', status: 'pending', review_note: null, kc_hidden: 0, created_at: '2026-12-14 23:30:24',
    });
    seeAs(8, 10);
    linkOrg('admin', 10);
    const denied = await request(app).post('/api/portal/org/queue/comment/15/approve').send({});
    assertEq(denied.status, 404, 'other org');
    assertEq(state.comments[0].status, 'pending', 'unchanged');
    assert(!state.activities.some((row) => row.action === 'org_comment_approved'), 'not logged');
    seeAs(9, 20);
    linkOrg('admin', 20);
    const rejected = await request(app).post('/api/portal/org/queue/comment/15/reject').send({ note: 'Not now' });
    assertEq(rejected.status, 200, 'rejected');
    assert(state.activities.some((row) => row.action === 'org_comment_rejected' && row.required === true && row.entityType === 'org_comment'), 'reject logged');
    const again = await request(app).post('/api/portal/org/queue/comment/15/approve').send({});
    assertEq(again.status, 400, 'already reviewed');
  });

  await test('viewer posts follow the setting and viewers cannot moderate', async () => {
    enable();
    state.settings[10] = { comment_mode: 'auto', prayer_mode: 'approval', viewer_post_mode: 'approval' };
    seeAs(5, 10);
    linkOrg('viewer', 10);
    const held = await request(app).post('/api/portal/org/posts').send({ type: 'announcement', title: 'Needs a look', body: 'Please' });
    assertEq(held.status, 201, 'viewer can submit');
    assertEq(held.body.post.moderation_status, 'pending', 'held');
    const feedBefore = await request(app).get('/api/portal/feed');
    assert(!feedBefore.body.rows.some((row) => row.title === 'Needs a look'), 'not live yet');
    const queueDenied = await request(app).get('/api/portal/org/queue');
    assertEq(queueDenied.status, 403, 'viewer queue');
    const settingsDenied = await request(app).put('/api/portal/org/moderation').send({
      comment_mode: 'auto', prayer_mode: 'auto', viewer_post_mode: 'auto',
    });
    assertEq(settingsDenied.status, 403, 'viewer settings');
    addPost({ id: 40, created_by: 99, title: 'Someone else' });
    const editDenied = await request(app).patch('/api/portal/org/posts/40').send({ title: 'Nope' });
    assertEq(editDenied.status, 403, 'cannot edit another author');
    seeAs(7, 10);
    linkOrg('admin', 10);
    const approved = await request(app).post(`/api/portal/org/queue/post/${held.body.post.id}/approve`).send({});
    assertEq(approved.status, 200, 'admin approves');
    assert(state.activities.some((row) => row.action === 'org_post_approved' && row.required === true), 'post approval logged');
    seeAs(5, 10);
    const feedAfter = await request(app).get('/api/portal/feed');
    assert(feedAfter.body.rows.some((row) => row.title === 'Needs a look'), 'live after approval');
    delete state.settings[10];
    linkOrg('viewer', 10);
    const live = await request(app).post('/api/portal/org/posts').send({ type: 'announcement', title: 'Straight out', body: 'Live' });
    assertEq(live.body.post.moderation_status, null, 'default auto publishes');
  });

  await test('KC hide is logged and overrides an approved comment or prayer', async () => {
    enable();
    addPost({ id: 1, title: 'Live' });
    seeAs(5, 10);
    const created = await request(app).post('/api/portal/posts/1/comments').send({ body: 'Amen to that' });
    assertEq(created.body.comment.status, 'published', 'default auto');
    const prayer = await request(app).post('/api/portal/prayer-requests').send({ body: 'Shared openly', visibility: 'org_feed' });
    state.prayers.find((row) => row.id === prayer.body.prayer_request.id).status = 'published';
    staff();
    const hidden = await request(app).post(`/api/partners/comments/${created.body.comment.id}/hide`).send({ hidden: true });
    assertEq(hidden.status, 200, 'comment hidden');
    const commentLog = state.activities.find((row) => row.action === 'org_comment_hidden');
    assert(commentLog && commentLog.required === true && commentLog.entityType === 'org_comment', 'comment hide logged');
    seeAs(5, 10);
    const comments = await request(app).get('/api/portal/posts/1/comments');
    assertEq(comments.body.rows.length, 0, 'hidden comment is gone');
    staff();
    await request(app).post(`/api/partners/comments/${created.body.comment.id}/hide`).send({ hidden: false });
    assert(state.activities.some((row) => row.action === 'org_comment_unhidden'), 'unhide logged');
    seeAs(5, 10);
    const restored = await request(app).get('/api/portal/posts/1/comments');
    assertEq(restored.body.rows.length, 1, 'comment restored');
    const before = await request(app).get('/api/portal/feed');
    assert(before.body.rows.some((row) => row.body === 'Shared openly'), 'prayer visible');
    staff();
    const prayerHide = await request(app).post(`/api/partners/prayer-requests/${prayer.body.prayer_request.id}/hide`).send({ hidden: true });
    assertEq(prayerHide.status, 200, 'prayer hidden');
    assert(state.activities.some((row) => row.action === 'prayer_request_hidden' && row.entityType === 'prayer_request' && row.required === true), 'prayer hide logged');
    seeAs(5, 10);
    const after = await request(app).get('/api/portal/feed');
    assert(!after.body.rows.some((row) => row.body === 'Shared openly'), 'hidden prayer leaves the feed');
    staff();
    await request(app).post(`/api/partners/prayer-requests/${prayer.body.prayer_request.id}/hide`).send({ hidden: false });
    seeAs(5, 10);
    const back = await request(app).get('/api/portal/feed');
    assert(back.body.rows.some((row) => row.body === 'Shared openly'), 'prayer restored');
  });

  await test('view-as cannot amen, comment, or submit a prayer request', async () => {
    enable();
    addPost({ id: 1, title: 'Live' });
    state.user = { id: 5, roles: ['portal'], permissions: [], portal_view_as: true };
    state.actor = { contact_id: 1005, home_org_id: 10, home_name: 'Grace', home_slug: 'grace' };
    const amen = await request(app).post('/api/portal/posts/1/amen').send({});
    const comment = await request(app).post('/api/portal/posts/1/comments').send({ body: 'Hi' });
    const prayer = await request(app).post('/api/portal/prayer-requests').send({ body: 'Pray' });
    assertEq(amen.status, 403, 'amen');
    assertEq(comment.status, 403, 'comment');
    assertEq(prayer.status, 403, 'prayer');
    assertEq(state.amens.length, 0, 'no amen row');
  });

  await test('the feature flag hides the new routes', async () => {
    process.env.HOME_ORG_ENABLED = '0';
    homeOrg.resetHomeOrgCache();
    seeAs(5, 10);
    linkOrg('admin', 10);
    const amen = await request(app).post('/api/portal/posts/1/amen').send({});
    const prayer = await request(app).post('/api/portal/prayer-requests').send({ body: 'Pray' });
    const queue = await request(app).get('/api/portal/org/queue');
    assertEq(amen.status, 404, 'amen');
    assertEq(prayer.status, 404, 'prayer');
    assertEq(queue.status, 404, 'queue');
  });

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
