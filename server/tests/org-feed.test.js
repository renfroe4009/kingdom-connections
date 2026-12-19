/**
 * Phase A feed, follow, and the sponsors default that hides ended partners.
 * No database and no dotenv. Run: node tests/org-feed.test.js
 */
const path = require('path');
const express = require('express');
const request = require('supertest');

const state = {
  user: null,
  access: null,
  actor: null,
  partners: [],
  posts: [],
  follows: [],
  activities: [],
  queries: [],
  nextId: 1,
};

function reset() {
  state.user = null;
  state.access = null;
  state.actor = null;
  state.partners = [];
  state.posts = [];
  state.follows = [];
  state.activities = [];
  state.queries = [];
  state.nextId = 1;
  delete process.env.HOME_ORG_ENABLED;
}

function norm(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

async function mockQuery(sql, params) {
  const s = norm(sql);
  const p = params && !Array.isArray(params) ? params : {};
  state.queries.push(s);
  if (s.includes('information_schema') && (s.includes('home_org_id') || s.includes('is_public'))) {
    return [[{ ok: 1 }]];
  }
  if (s.includes('information_schema')) return [[]];
  if (s.includes('FROM settings')) return [[]];
  if (s.includes('org-portal-access')) return [state.access ? [state.access] : []];
  if (s.includes('feed-actor')) return [state.actor ? [state.actor] : []];
  if (s.includes('member-follow-ids')) {
    const rows = state.follows.filter((row) => {
      if (Number(row.contact_id) !== Number(p.contactId)) return false;
      const partner = state.partners.find((item) => Number(item.organization_id) === Number(row.organization_id));
      return partner && Number(partner.is_public) === 1 && partner.status === 'active';
    });
    return [rows.map((row) => ({ organization_id: row.organization_id }))];
  }
  if (s.includes('member-feed') || s.includes('org-post-list') || s.includes('staff-posts')) return [state.posts];
  if (s.includes('follow-partner')) {
    const partner = state.partners.find((row) => row.slug === p.slug);
    return [partner ? [partner] : []];
  }
  if (s.includes('follow-list')) {
    const rows = state.follows
      .filter((row) => Number(row.contact_id) === Number(p.contactId))
      .map((row) => state.partners.find((item) => Number(item.organization_id) === Number(row.organization_id)))
      .filter(Boolean);
    return [rows];
  }
  if (s.includes('org-follower-count')) {
    const n = state.follows.filter((row) => Number(row.organization_id) === Number(p.id)).length;
    return [[{ n }]];
  }
  if (s.includes('feed-image')) return [p.url === '/api/website/media/file/ok' ? [{ id: 1 }] : []];
  if (s.includes('sponsor-scope') || s.includes('sponsor-admin-list')) return [state.partners];
  if (s.includes('sponsor-report-members') || s.includes('sponsor-report-signups') || s.includes('sponsor-report-revenue')) {
    return [[]];
  }
  if (s.startsWith('SELECT COUNT') && s.includes('org_follows')) {
    return [[{ total: state.follows.length }]];
  }
  if (s.startsWith('SELECT COUNT')) return [[{ total: state.posts.length }]];
  if (s.includes('org-post-insert')) {
    const id = state.nextId++;
    state.posts.push({
      id,
      organization_id: p.organizationId,
      scope: p.scope,
      post_type: p.postType,
      title: p.title,
      body: p.body,
      image_url: p.imageUrl,
      link_url: p.linkUrl,
      org_status: 'published',
      kc_hidden: 0,
      published_at: '2026-12-14 12:00:00',
      organization_name: p.scope === 'global' ? null : 'Grace',
      logo_url: null,
      is_public: 1,
      partner_status: 'active',
      email: 'hidden@example.com',
    });
    return [{ insertId: id }];
  }
  if (s.includes('org-post-hide')) {
    const post = state.posts.find((row) => Number(row.id) === Number(p.id));
    if (post) post.kc_hidden = Number(p.hidden);
    return [{ affectedRows: post ? 1 : 0 }];
  }
  if (s.includes('WHERE p.id = :id') || s.includes('WHERE p.id = :id')) {
    const post = state.posts.find((row) => Number(row.id) === Number(p.id));
    return [post ? [post] : []];
  }
  if (s.includes('follow-insert')) {
    if (!state.follows.some((row) => Number(row.contact_id) === Number(p.contactId) && Number(row.organization_id) === Number(p.organizationId))) {
      state.follows.push({ contact_id: p.contactId, organization_id: p.organizationId });
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('follow-delete')) {
    state.follows = state.follows.filter((row) => !(Number(row.contact_id) === Number(p.contactId) && Number(row.organization_id) === Number(p.organizationId)));
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('SELECT')) return [[]];
  if (s.startsWith('INSERT')) return [{ insertId: 1 }];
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
const reports = require(path.join(serverSrc, 'services', 'sponsorReports.js'));
const orgFeedRoutes = require(path.join(serverSrc, 'routes', 'orgFeed.js'));
const sponsorAdmin = require(path.join(serverSrc, 'routes', 'sponsorAdmin.js'));

const app = express();
app.use(express.json());
app.use('/api/partners', sponsorAdmin);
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

function portalUser(extra) {
  state.user = { id: 5, roles: ['portal'], permissions: [], ...extra };
}

function admin() {
  state.user = { id: 1, roles: ['admin'], permissions: ['partners.read', 'partners.write'] };
}

function samplePosts() {
  return [
    { id: 1, organization_id: null, scope: 'global', post_type: 'announcement', title: 'KC', body: 'Global', org_status: 'published', kc_hidden: 0, published_at: '2026-12-01 09:00:00', organization_name: null, is_public: null, partner_status: null, email: 'kc@example.com' },
    { id: 2, organization_id: 10, scope: 'org', post_type: 'prayer', title: 'Home', body: 'Sponsor', org_status: 'published', kc_hidden: 0, published_at: '2026-12-01 10:00:00', organization_name: 'Grace', is_public: 0, partner_status: 'paused', email: 'ada@example.com' },
    { id: 3, organization_id: 20, scope: 'org', post_type: 'class', title: 'Class', body: 'Followed', org_status: 'published', kc_hidden: 0, published_at: '2026-12-01 11:00:00', organization_name: 'Hope', logo_url: '/logo.png', is_public: 1, partner_status: 'active' },
    { id: 4, organization_id: 30, scope: 'org', post_type: 'prayer', title: 'Other', body: 'Nope', org_status: 'published', kc_hidden: 0, published_at: '2026-12-01 12:00:00', organization_name: 'Other', is_public: 1, partner_status: 'active' },
    { id: 5, organization_id: 10, scope: 'org', post_type: 'prayer', title: 'Hidden', body: 'Secret', org_status: 'published', kc_hidden: 1, published_at: '2026-12-01 13:00:00', organization_name: 'Grace', is_public: 1, partner_status: 'active' },
    { id: 6, organization_id: 10, scope: 'org', post_type: 'announcement', title: 'Draft', body: 'Off', org_status: 'unpublished', kc_hidden: 0, published_at: '2026-12-01 14:00:00', organization_name: 'Grace', is_public: 1, partner_status: 'active' },
    { id: 7, organization_id: 20, scope: 'org', post_type: 'prayer', title: 'Private follow', body: 'No', org_status: 'published', kc_hidden: 0, published_at: '2026-12-01 15:00:00', organization_name: 'Quiet', is_public: 0, partner_status: 'active' },
    { id: 8, organization_id: 10, scope: 'org', post_type: 'announcement', title: 'Tied', body: 'Newer id', org_status: 'published', kc_hidden: 0, published_at: '2026-12-01 10:00:00', organization_name: 'Grace', is_public: 1, partner_status: 'active' },
  ];
}

function audience() {
  return feed.audienceForMember({ homeOrgId: 10, followOrgIds: [20, 10, 40] });
}

async function run() {
  console.log('\n== Phase A feed and follow ==');

  await test('feed keeps sponsor, global, and followed posts and drops everyone else', async () => {
    const page = feed.composeFeed(samplePosts(), audience(), { limit: 20 });
    assertEq(page.rows.map((row) => row.id), [3, 8, 2, 1], 'newest visible ids');
    assertEq(page.rows.map((row) => row.source.name), ['Hope', 'Grace', 'Grace', 'Kingdom Connections'], 'source labels');
    assertEq(page.rows.map((row) => row.type), ['class', 'announcement', 'prayer', 'announcement'], 'types');
    assertEq(page.next_cursor, null, 'one page');
    const dumped = JSON.stringify(page);
    assert(!dumped.includes('ada@example.com'), 'no member email');
    assert(!dumped.includes('Secret'), 'hidden body absent');
    assert(!dumped.includes('Other'), 'unrelated org absent');
    assert(!dumped.includes('Quiet'), 'non-public follow absent');
  });

  await test('type filter and cursor pagination do not skip or repeat', async () => {
    const posts = samplePosts();
    const prayers = feed.composeFeed(posts, audience(), { type: 'prayer', limit: 20 });
    assertEq(prayers.rows.map((row) => row.id), [2], 'prayers only');
    const first = feed.composeFeed(posts, audience(), { limit: 2 });
    assertEq(first.rows.map((row) => row.id), [3, 8], 'first page');
    assert(first.next_cursor, 'cursor set');
    const second = feed.composeFeed(posts, audience(), { limit: 2, cursor: feed.decodeCursor(first.next_cursor) });
    assertEq(second.rows.map((row) => row.id), [2, 1], 'second page');
    const overlap = first.rows.map((row) => row.id).filter((id) => second.rows.some((row) => row.id === id));
    assertEq(overlap, [], 'no overlap');
    assertEq([...first.rows, ...second.rows].map((row) => row.id), [3, 8, 2, 1], 'no skip');
    assertEq(second.next_cursor, null, 'exact last page has no cursor');
    const tail = feed.composeFeed(posts, audience(), {
      limit: 2,
      cursor: feed.decodeCursor(feed.encodeCursor(second.rows[second.rows.length - 1])),
    });
    assertEq(tail.rows, [], 'exhausted');
  });

  await test('KC hide overrides a published org post', async () => {
    const posts = samplePosts().map((row) => (row.id === 2 ? { ...row, kc_hidden: 1 } : row));
    const page = feed.composeFeed(posts, audience(), { limit: 20 });
    assert(!page.rows.some((row) => row.id === 2), 'hidden home post dropped');
    assert(page.rows.some((row) => row.id === 8), 'other home post stays');
    const restored = feed.composeFeed(samplePosts(), audience(), { limit: 20 });
    assert(restored.rows.some((row) => row.id === 2), 'unhide restores it');
  });

  await test('follow rules refuse a private org and the member home org', async () => {
    const own = feed.followDecision({
      partner: { organization_id: 10, is_public: 1, status: 'active' },
      homeOrgId: 10,
      contactId: 5,
    });
    assertEq(own.ok, false, 'home org refused');
    const priv = feed.followDecision({
      partner: { organization_id: 30, is_public: 0, status: 'active' },
      homeOrgId: 10,
      contactId: 5,
    });
    assertEq(priv.status, 400, 'private refused');
    const ended = feed.followDecision({
      partner: { organization_id: 30, is_public: 1, status: 'ended' },
      homeOrgId: 10,
      contactId: 5,
    });
    assertEq(ended.ok, false, 'ended refused');
    const ok = feed.followDecision({
      partner: { organization_id: 20, is_public: 1, status: 'active' },
      homeOrgId: 10,
      contactId: 5,
    });
    assertEq(ok.ok, true, 'public follow allowed');
    const noContact = feed.followDecision({
      partner: { organization_id: 20, is_public: 1, status: 'active' },
      homeOrgId: null,
      contactId: null,
    });
    assertEq(noContact.status, 403, 'contact required');
    const row = feed.publicFollowRow({ name: 'Hope', slug: 'hope', city: 'Tulsa', logo_url: null, email: 'a@b.c', phone: '555' });
    assertEq(Object.keys(row).sort(), ['city', 'logo_url', 'name', 'slug'], 'count-safe fields');
  });

  await test('feed SQL binds org ids and keeps the published, not-hidden predicate', async () => {
    const built = feed.buildFeedBranches({
      homeOrgId: 10,
      followOrgIds: [20, 10],
      type: 'prayer',
      cursor: { t: '2026-12-01 10:00:00', id: 8 },
      limit: 20,
    });
    assertEq(built.branches.length, 3, 'global, home, follow');
    const sql = built.branches.map((branch) => branch.sql).join('\n');
    assert(sql.includes('kc_hidden = 0'), 'not hidden');
    assert(sql.includes("org_status = 'published'"), 'published');
    assert(sql.includes(':follow0'), 'follow placeholder');
    assert(sql.includes(':homeOrgId'), 'home placeholder');
    assert(sql.includes('LIMIT 21'), 'one extra row for the cursor');
    assert(!sql.includes(' 20'), 'follow id is not spliced');
    assertEq(built.branches[2].params.follow0, 20, 'bound follow id');
    assertEq(built.branches[1].params.homeOrgId, 10, 'bound home id');
    assert(!sql.toLowerCase().includes('email'), 'feed sql has no member email');
    let bad = false;
    try { feed.readCursor('not-a-cursor'); } catch (err) { bad = err.status === 400; }
    assert(bad, 'bad cursor rejected');
  });

  await test('post text is plain and images are type and size limited', async () => {
    assertEq(feed.sanitizeBody('Line\n<b>two</b>'), 'Line\ntwo', 'tags stripped, newline kept');
    assertEq(feed.sanitizeTitle('  <i>Hello</i>  there '), 'Hello there', 'title');
    let huge = false;
    try { feed.assertPostImage({ size: feed.IMAGE_MAX_BYTES + 1, detectedMime: 'image/png' }); } catch (err) { huge = err.status === 400; }
    assert(huge, 'oversize rejected');
    let pdf = false;
    try { feed.assertPostImage({ size: 20, detectedMime: 'application/pdf' }); } catch (err) { pdf = err.status === 400; }
    assert(pdf, 'pdf rejected');
    feed.assertPostImage({ size: 20, detectedMime: 'image/jpeg' });
    assertEq(feed.cleanPostLink('https://example.com/watch'), 'https://example.com/watch', 'link');
    let script = false;
    try { feed.cleanPostLink('javascript:alert(1)'); } catch (err) { script = err.status === 400; }
    assert(script, 'script link rejected');
    assertEq(feed.canAuthorPosts({ ok: true, role: 'admin' }), true, 'admin posts');
    assertEq(feed.canAuthorPosts({ ok: true, role: 'viewer' }), false, 'viewer is not the org admin');
    assertEq(feed.canCreatePosts({ ok: true, role: 'viewer' }), true, 'viewer may submit a post');
    assertEq(feed.canCreatePosts({ ok: false, role: 'viewer' }), false, 'unlinked cannot post');
  });

  await test('ended sponsors are hidden until the status filter selects them', async () => {
    const rows = [
      { organization_id: 1, name: 'Open', status: 'active' },
      { organization_id: 2, name: 'Done', status: 'ended' },
      { organization_id: 3, name: 'Paused', status: 'paused' },
    ];
    assertEq(reports.filterSponsorRows(rows).map((row) => row.name), ['Open', 'Paused'], 'default');
    assertEq(reports.filterSponsorRows(rows, 'ended').map((row) => row.name), ['Done'], 'ended filter');
    assertEq(reports.sponsorStatusSql().sql, "pp.status <> 'ended'", 'default sql');
    assertEq(reports.sponsorStatusSql('ended').params.status, 'ended', 'ended param');
    enable();
    admin();
    state.partners = rows.map((row) => ({ ...row, is_public: 1, is_default_home_org: 0 }));
    const list = await request(app).get('/api/partners/sponsors');
    assertEq(list.status, 200, 'list ok');
    assertEq(list.body.rows.map((row) => row.name), ['Open', 'Paused'], 'list default');
    const ended = await request(app).get('/api/partners/sponsors?status=ended');
    assertEq(ended.body.rows.map((row) => row.name), ['Done'], 'list ended');
    const members = await request(app).get('/api/partners/reports/members');
    assert(!members.body.rows.some((row) => row.sponsor_name === 'Done'), 'report hides ended');
    assert(members.body.rows.some((row) => row.sponsor_name === 'Kingdom Direct'), 'direct stays on the open report');
    const onlyEnded = await request(app).get('/api/partners/reports/members?status=ended');
    assertEq(onlyEnded.body.rows.map((row) => row.sponsor_name), ['Done'], 'report ended filter');
  });

  await test('flag off hides feed, follow, org posts, and staff posts', async () => {
    process.env.HOME_ORG_ENABLED = '0';
    homeOrg.resetHomeOrgCache();
    portalUser();
    state.actor = { contact_id: 5, home_org_id: 10 };
    const feedRes = await request(app).get('/api/portal/feed');
    const followRes = await request(app).post('/api/portal/follows').send({ slug: 'hope' });
    const orgRes = await request(app).get('/api/portal/org/posts');
    admin();
    const staffRes = await request(app).get('/api/partners/posts');
    assertEq([feedRes.status, followRes.status, orgRes.status, staffRes.status], [404, 404, 404, 404], 'all 404');
  });

  await test('a member can follow and unfollow without Home Org writes or member data', async () => {
    enable();
    portalUser();
    state.actor = { contact_id: 5, home_org_id: 10, home_slug: 'grace', home_name: 'Grace' };
    state.partners = [
      { organization_id: 20, slug: 'hope', status: 'active', is_public: 1, name: 'Hope', city: 'Tulsa', logo_url: null },
      { organization_id: 10, slug: 'grace', status: 'active', is_public: 1, name: 'Grace', city: null, logo_url: null },
    ];
    const followed = await request(app).post('/api/portal/follows').send({ slug: 'hope' });
    assertEq(followed.status, 201, 'followed');
    assertEq(followed.body.following, true, 'following');
    assert(!JSON.stringify(followed.body).includes('email'), 'no email');
    assert(!state.queries.some((sql) => sql.includes('home_org_history') || sql.includes('SET home_org_id')), 'home org untouched');
    const again = await request(app).post('/api/portal/follows').send({ slug: 'hope' });
    assertEq(again.status, 201, 'idempotent');
    assertEq(state.follows.length, 1, 'one row');
    const own = await request(app).post('/api/portal/follows').send({ slug: 'grace' });
    assertEq(own.status, 400, 'cannot follow home org');
    const removed = await request(app).delete('/api/portal/follows/hope');
    assertEq(removed.status, 200, 'unfollowed');
    assertEq(removed.body.following, false, 'not following');
    assertEq(state.follows.length, 0, 'row removed');
    const listed = await request(app).get('/api/portal/follows');
    assertEq(listed.body.home_org.slug, 'grace', 'home org label');
    assertEq(listed.body.rows, [], 'empty follows');
  });

  await test('org viewers can submit a post, cannot edit another author, and posts stay on that org', async () => {
    enable();
    portalUser();
    state.access = {
      user_id: 5, contact_id: 8, organization_id: 10, partner_organization_id: 10,
      primary_contact_id: 5, org_role: 'viewer',
    };
    state.posts = [
      { id: 9, organization_id: 20, scope: 'org', post_type: 'prayer', title: 'Elsewhere', body: 'No', org_status: 'published', kc_hidden: 0, published_at: '2026-12-01 08:00:00', organization_name: 'Other' },
      { id: 11, organization_id: 10, created_by: 99, scope: 'org', post_type: 'prayer', title: 'Staff', body: 'Theirs', org_status: 'published', kc_hidden: 0, published_at: '2026-12-01 08:30:00', organization_name: 'Grace' },
    ];
    const viewerPost = await request(app).post('/api/portal/org/posts').send({ type: 'prayer', title: 'Hi', body: 'There' });
    assertEq(viewerPost.status, 201, 'viewer can post');
    assertEq(viewerPost.body.post.title, 'Hi', 'viewer title');
    const deniedEdit = await request(app).patch('/api/portal/org/posts/11').send({ title: 'Nope' });
    assertEq(deniedEdit.status, 403, 'cannot edit another author');
    state.access.org_role = 'admin';
    const created = await request(app).post('/api/portal/org/posts').send({ type: 'class', title: 'Study', body: 'Read <b>this</b>', link_url: 'https://example.com/class' });
    assertEq(created.status, 201, 'admin posted');
    assertEq(created.body.post.title, 'Study', 'title');
    assertEq(created.body.post.body, 'Read this', 'sanitized');
    assertEq(created.body.post.organization_id, 10, 'session org');
    const list = await request(app).get('/api/portal/org/posts');
    assertEq(list.status, 200, 'list');
    assert(list.body.can_post, 'can post');
    assert(!list.body.rows.some((row) => row.id === 9), 'other org hidden');
    assert(list.body.rows.some((row) => row.title === 'Study'), 'own post listed');
  });

  await test('KC hide is logged and drops the post from the member feed', async () => {
    enable();
    admin();
    state.posts = samplePosts();
    state.actor = { contact_id: 5, home_org_id: 10, home_slug: 'grace', home_name: 'Grace' };
    state.follows = [{ contact_id: 5, organization_id: 20 }];
    state.partners = [
      { organization_id: 20, status: 'active', is_public: 1, slug: 'hope' },
      { organization_id: 10, status: 'active', is_public: 1, slug: 'grace' },
    ];
    portalUser();
    const before = await request(app).get('/api/portal/feed?limit=20');
    assert(before.body.rows.some((row) => row.id === 2), 'visible before hide');
    admin();
    const hidden = await request(app).post('/api/partners/posts/2/hide').send({ hidden: true });
    assertEq(hidden.status, 200, 'hidden');
    assertEq(hidden.body.post.kc_hidden, true, 'flag set');
    const log = state.activities.find((row) => row.action === 'org_post_hidden');
    assert(log, 'logged');
    assertEq(log.entityType, 'org_post', 'entity');
    assertEq(log.entityId, 2, 'post id');
    assertEq(log.required, true, 'required audit');
    portalUser();
    const after = await request(app).get('/api/portal/feed?limit=20');
    assert(!after.body.rows.some((row) => row.id === 2), 'feed drops it');
    assert(after.body.rows.some((row) => row.id === 8), 'sibling stays');
    admin();
    const restored = await request(app).post('/api/partners/posts/2/hide').send({ hidden: false });
    assertEq(restored.status, 200, 'restored');
    assert(state.activities.some((row) => row.action === 'org_post_unhidden'), 'unhide logged');
    portalUser();
    const back = await request(app).get('/api/portal/feed?type=prayer&limit=20');
    assertEq(back.body.rows.map((row) => row.id), [2], 'prayer filter after restore');
  });

  await test('the member feed route pages with a cursor and isolates orgs', async () => {
    enable();
    portalUser();
    state.actor = { contact_id: 5, home_org_id: 10, home_slug: 'grace', home_name: 'Grace' };
    state.follows = [{ contact_id: 5, organization_id: 20 }];
    state.partners = [{ organization_id: 20, status: 'active', is_public: 1 }];
    state.posts = samplePosts();
    const first = await request(app).get('/api/portal/feed?limit=2');
    assertEq(first.status, 200, 'ok');
    assertEq(first.body.rows.map((row) => row.id), [3, 8], 'page one');
    const second = await request(app).get(`/api/portal/feed?limit=2&cursor=${encodeURIComponent(first.body.next_cursor)}`);
    assertEq(second.body.rows.map((row) => row.id), [2, 1], 'page two');
    const classes = await request(app).get('/api/portal/feed?type=class');
    assertEq(classes.body.rows.map((row) => row.id), [3], 'class filter');
    assertEq(classes.body.rows[0].source.name, 'Hope', 'followed source');
  });

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
