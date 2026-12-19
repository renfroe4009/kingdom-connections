/**
 * Phase C class progress, badges, and event RSVPs.
 * No database and no dotenv. Run: node tests/org-feed-phase-c.test.js
 */
const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');

const state = {
  user: null,
  access: null,
  actor: null,
  posts: [],
  follows: [],
  partners: [],
  progress: [],
  badges: [],
  rsvps: [],
  activities: [],
  queries: [],
  nextId: 1,
};

const PEOPLE = {
  5: { contact_name: 'Ada Member', user_name: 'Ada User', email: 'ada@example.com', phone: '555-0100', home_org_id: 10 },
  6: { contact_name: 'Bea Hope', user_name: 'Bea User', email: 'bea@example.com', phone: '555-0200', home_org_id: 20 },
  7: { contact_name: 'Sam Follower', user_name: 'Sam User', email: 'secret@example.com', phone: '999-0000', home_org_id: 99 },
};

function reset() {
  state.user = null;
  state.access = null;
  state.actor = null;
  state.posts = [];
  state.follows = [];
  state.partners = [
    { organization_id: 10, is_public: 1, status: 'active' },
    { organization_id: 20, is_public: 1, status: 'active' },
  ];
  state.progress = [];
  state.badges = [];
  state.rsvps = [];
  state.activities = [];
  state.queries = [];
  state.nextId = 100;
  delete process.env.HOME_ORG_ENABLED;
}

function norm(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

function homeOf(userId) {
  return PEOPLE[Number(userId)]?.home_org_id ?? null;
}

function findPost(id) {
  return state.posts.find((row) => Number(row.id) === Number(id)) || null;
}

function classIds() {
  return new Set(state.posts.filter((row) => row.post_type === 'class').map((row) => Number(row.id)));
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
  if (s.includes('member-follow-ids')) {
    const rows = state.follows.filter((row) => {
      if (Number(row.contact_id) !== Number(p.contactId)) return false;
      const partner = state.partners.find((item) => Number(item.organization_id) === Number(row.organization_id));
      return partner && Number(partner.is_public) === 1 && partner.status === 'active';
    });
    return [rows.map((row) => ({ organization_id: row.organization_id }))];
  }
  if (s.includes('member-feed') || s.includes('org-post-list') || s.includes('staff-posts')) return [state.posts];
  if (s.includes('WHERE p.id = :id')) {
    const row = findPost(p.id);
    return [row ? [row] : []];
  }
  if (s.includes('progress-one')) {
    const row = state.progress.find((item) => Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId));
    return [row ? [row] : []];
  }
  if (s.includes('progress-clear')) {
    state.progress = state.progress.filter((item) => !(Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId)));
    return [{ affectedRows: 1 }];
  }
  if (s.includes('progress-upsert')) {
    const existing = state.progress.find((item) => Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId));
    if (existing) {
      existing.status = p.status;
      existing.completed_at = p.completedAt;
    } else {
      state.progress.push({
        id: state.nextId++,
        post_id: Number(p.postId),
        user_id: Number(p.userId),
        status: p.status,
        started_at: p.startedAt,
        completed_at: p.completedAt,
        updated_at: p.startedAt,
      });
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('progress-count')) {
    const classes = classIds();
    const n = state.progress.filter((item) => (
      Number(item.user_id) === Number(p.userId) && item.status === 'completed' && classes.has(Number(item.post_id))
    )).length;
    return [[{ n }]];
  }
  if (s.includes('badge-insert')) {
    const existing = state.badges.find((item) => Number(item.user_id) === Number(p.userId) && item.badge_key === p.badgeKey);
    if (!existing) {
      state.badges.push({
        id: state.nextId++,
        user_id: Number(p.userId),
        badge_key: p.badgeKey,
        organization_id: p.organizationId,
        label: p.label,
        earned_at: '2026-06-01 15:00:00',
      });
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('learning-badges')) {
    const rows = state.badges
      .filter((item) => Number(item.user_id) === Number(p.userId))
      .sort((a, b) => a.id - b.id);
    return [rows];
  }
  if (s.includes('rsvp-counts')) {
    const ids = Object.keys(p).filter((key) => /^post\d+$/.test(key)).map((key) => Number(p[key]));
    const grouped = ids.map((id) => {
      const rows = state.rsvps.filter((item) => Number(item.post_id) === id);
      const mine = rows.find((item) => Number(item.user_id) === Number(p.userId));
      return {
        post_id: id,
        yes_count: rows.filter((item) => item.response === 'yes').length,
        maybe_count: rows.filter((item) => item.response === 'maybe').length,
        no_count: rows.filter((item) => item.response === 'no').length,
        mine: mine ? mine.response : null,
      };
    }).filter((row) => row.yes_count || row.maybe_count || row.no_count || row.mine);
    return [grouped];
  }
  if (s.includes('rsvp-clear')) {
    state.rsvps = state.rsvps.filter((item) => !(Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId)));
    return [{ affectedRows: 1 }];
  }
  if (s.includes('rsvp-upsert')) {
    const existing = state.rsvps.find((item) => Number(item.post_id) === Number(p.postId) && Number(item.user_id) === Number(p.userId));
    if (existing) {
      existing.response = p.response;
      existing.updated_at = '2026-12-14 18:00:00';
    } else {
      state.rsvps.push({
        id: state.nextId++,
        post_id: Number(p.postId),
        user_id: Number(p.userId),
        response: p.response,
        updated_at: '2026-12-14 18:00:00',
      });
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('progress-feed')) {
    const ids = Object.keys(p).filter((key) => /^post\d+$/.test(key)).map((key) => Number(p[key]));
    const rows = state.progress.filter((item) => Number(item.user_id) === Number(p.userId) && ids.includes(Number(item.post_id)));
    return [rows.map((item) => ({ post_id: item.post_id, status: item.status, completed_at: item.completed_at }))];
  }
  if (s.includes('class-counts')) {
    const ids = Object.keys(p).filter((key) => /^post\d+$/.test(key)).map((key) => Number(p[key]));
    const home = p.homeOrgId == null ? null : Number(p.homeOrgId);
    const rows = ids.map((id) => {
      const mine = state.progress.filter((item) => Number(item.post_id) === id && (home == null || homeOf(item.user_id) === home));
      return {
        post_id: id,
        started_count: mine.filter((item) => item.status === 'started').length,
        completed_count: mine.filter((item) => item.status === 'completed').length,
      };
    }).filter((row) => row.started_count || row.completed_count);
    return [rows];
  }
  if (s.includes('learning-mine')) {
    const classes = classIds();
    const rows = state.progress
      .filter((item) => Number(item.user_id) === Number(p.userId) && classes.has(Number(item.post_id)))
      .map((item) => {
        const post = findPost(item.post_id);
        if (!post || post.org_status !== 'published' || Number(post.kc_hidden) === 1 || post.moderation_status) return null;
        return {
          status: item.status,
          started_at: item.started_at,
          completed_at: item.completed_at,
          post_id: post.id,
          title: post.title,
          link_url: post.link_url || null,
          scope: post.scope,
          organization_name: post.organization_name,
        };
      })
      .filter(Boolean);
    return [rows];
  }
  if (s.includes('org-learning-classes')) {
    const orgId = Number(p.orgId);
    const classes = state.posts.filter((post) => post.post_type === 'class' && post.scope === 'org' && Number(post.organization_id) === orgId);
    return [classes.map((post) => {
      const rows = state.progress.filter((item) => Number(item.post_id) === Number(post.id) && homeOf(item.user_id) === orgId);
      return {
        id: post.id,
        title: post.title,
        started_count: rows.filter((item) => item.status === 'started').length,
        completed_count: rows.filter((item) => item.status === 'completed').length,
      };
    })];
  }
  if (s.includes('org-learning-total')) {
    const orgId = Number(p.orgId);
    const total = state.progress.filter((item) => {
      const post = findPost(item.post_id);
      return post && post.post_type === 'class' && post.scope === 'org' && Number(post.organization_id) === orgId && homeOf(item.user_id) === orgId;
    }).length;
    return [[{ total }]];
  }
  if (s.includes('org-learning-rows')) {
    const orgId = Number(p.orgId);
    const rows = state.progress.filter((item) => {
      const post = findPost(item.post_id);
      return post && post.post_type === 'class' && post.scope === 'org' && Number(post.organization_id) === orgId && homeOf(item.user_id) === orgId;
    }).map((item) => ({
      post_id: item.post_id,
      class_title: findPost(item.post_id).title,
      status: item.status,
      started_at: item.started_at,
      completed_at: item.completed_at,
      updated_at: item.updated_at,
      member_name: PEOPLE[item.user_id]?.contact_name || 'Member',
    }));
    return [rows];
  }
  if (s.includes('staff-learning-total')) {
    return [[{ total: state.posts.filter((post) => post.post_type === 'class').length }]];
  }
  if (s.includes('staff-learning')) {
    const rows = state.posts.filter((post) => post.post_type === 'class').map((post) => {
      const mine = state.progress.filter((item) => Number(item.post_id) === Number(post.id));
      return {
        id: post.id,
        title: post.title,
        scope: post.scope,
        organization_id: post.organization_id,
        organization_name: post.organization_name,
        started_count: mine.filter((item) => item.status === 'started').length,
        completed_count: mine.filter((item) => item.status === 'completed').length,
      };
    });
    return [rows];
  }
  if (s.includes('attendee-count')) {
    return [[{ total: state.rsvps.filter((item) => Number(item.post_id) === Number(p.postId)).length }]];
  }
  if (s.includes('attendee-list')) {
    const rows = state.rsvps.filter((item) => Number(item.post_id) === Number(p.postId)).map((item) => ({
      response: item.response,
      updated_at: item.updated_at,
      ...(PEOPLE[item.user_id] || { contact_name: 'Member', user_name: 'Member', email: null, phone: null, home_org_id: null }),
    }));
    return [rows];
  }
  if (s.includes('org-post-insert')) {
    const id = state.nextId++;
    state.posts.push({
      id,
      organization_id: p.organizationId == null ? null : Number(p.organizationId),
      scope: p.scope,
      post_type: p.postType,
      title: p.title,
      body: p.body,
      link_url: p.linkUrl || null,
      event_starts_at: p.eventStartsAt,
      event_ends_at: p.eventEndsAt,
      event_location: p.eventLocation,
      members_only: p.membersOnly,
      org_status: 'published',
      kc_hidden: 0,
      moderation_status: p.moderationStatus || null,
      published_at: '2026-12-14 18:00:00',
      organization_name: Number(p.organizationId) === 10 ? 'Grace' : (Number(p.organizationId) === 20 ? 'Hope' : 'Kingdom Connections'),
      is_public: 1,
      partner_status: 'active',
      created_by: Number(p.userId),
    });
    state.lastInsert = p;
    return [{ insertId: id }];
  }
  if (s.startsWith('SELECT COUNT')) return [[{ total: 0 }]];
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
const learning = require(path.join(serverSrc, 'services', 'orgLearning.js'));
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

function schemaColumns(schemaSql, table) {
  const match = schemaSql.match(new RegExp(`CREATE TABLE \`${table}\` \\(([\\s\\S]*?)\\n\\) ENGINE`));
  if (!match) throw new Error(`schema is missing ${table}`);
  const columns = new Set();
  for (const line of match[1].split('\n')) {
    const col = line.match(/^\s*`([a-zA-Z0-9_]+)`/);
    if (col) columns.add(col[1]);
  }
  if (!columns.size) throw new Error(`schema parsed no columns for ${table}`);
  return columns;
}

function assertSqlColumnsExist(sql, schemaSql) {
  const aliases = {};
  for (const [, table, alias] of sql.matchAll(/\b(?:FROM|JOIN)\s+`?([a-z0-9_]+)`?\s+([a-z][a-z0-9_]*)/gi)) {
    aliases[alias] = schemaColumns(schemaSql, table);
  }
  const refs = [...sql.matchAll(/\b([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\b/gi)];
  assert(refs.length > 0, 'SQL has qualified columns');
  for (const [, alias, column] of refs) {
    assert(aliases[alias], `${alias}.${column} uses an unknown table alias`);
    assert(aliases[alias].has(column), `${alias}.${column} is not a column in db/schema.sql`);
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
    home_name: homeOrgId === 10 ? 'Grace' : (homeOrgId === 20 ? 'Hope' : 'Other'),
    home_slug: 'org',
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
    post_type: fields.post_type || 'class',
    title: fields.title || 'Class',
    body: fields.body || 'Body',
    org_status: fields.org_status || 'published',
    kc_hidden: fields.kc_hidden || 0,
    moderation_status: fields.moderation_status || null,
    published_at: fields.published_at || '2026-12-14 18:00:00',
    organization_name: fields.organization_name || (fields.scope === 'global' ? 'Kingdom Connections' : (fields.organization_id === 20 ? 'Hope' : 'Grace')),
    is_public: fields.is_public == null ? 1 : fields.is_public,
    partner_status: fields.partner_status || 'active',
    created_by: fields.created_by || 5,
    link_url: fields.link_url || null,
    members_only: fields.members_only || 0,
    event_starts_at: fields.event_starts_at || null,
    event_ends_at: fields.event_ends_at || null,
    event_location: fields.event_location || null,
  };
  state.posts.push(row);
  return row;
}

function badgeKeys() {
  return state.badges.filter((row) => Number(row.user_id) === 5).map((row) => row.badge_key).sort();
}

(async () => {
  await test('Central wall times become UTC', async () => {
    assertEq(feed.centralWallToUtc('2026-07-04T12:00').toISOString(), '2026-07-04T17:00:00.000Z', 'July CDT');
    assertEq(feed.centralWallToUtc('2026-12-14 17:30').toISOString(), '2026-12-14T23:30:00.000Z', 'December CST');
    assertEq(feed.mysqlUtc(feed.centralWallToUtc('2026-07-04T12:00')), '2026-07-04 17:00:00', 'mysql utc');
  });

  await test('plural feed labels are Prayers, Classes, Announcements, Events, and Prayer requests', async () => {
    const root = path.resolve(__dirname, '..', '..');
    const feedSrc = fs.readFileSync(path.join(root, 'client', 'src', 'components', 'MemberFeed.jsx'), 'utf8');
    const composer = fs.readFileSync(path.join(root, 'client', 'src', 'components', 'PostComposer.jsx'), 'utf8');
    assert(!feedSrc.includes('${item.label}s'), 'no Classs suffix');
    assert(!composer.includes('Classs'), 'composer has no Classs');
    assert(feedSrc.includes('postTypePlural'), 'feed uses the plural map');
    ['Prayers', 'Classes', 'Announcements', 'Events', 'Prayer requests'].forEach((label) => {
      assert(composer.includes(`'${label}'`) || composer.includes(`"${label}"`), label);
    });
  });

  await test('a member can start, complete, step back, and clear a class', async () => {
    enable();
    seeAs(5, 10);
    const klass = addPost({ id: 1, title: 'Grace basics', post_type: 'class' });
    const started = await request(app).post(`/api/portal/posts/${klass.id}/progress`).send({ status: 'started' });
    assertEq(started.status, 200, 'started');
    assertEq(started.body.status, 'started', 'status started');
    assertEq(started.body.badge_count, 0, 'started is not a badge');
    assertEq(state.progress.length, 1, 'one progress row');
    const firstStarted = state.progress[0].started_at;

    const done = await request(app).post(`/api/portal/posts/${klass.id}/progress`).send({ status: 'completed' });
    assertEq(done.status, 200, 'completed');
    assertEq(done.body.status, 'completed', 'status completed');
    assert(done.body.completed_at, 'completion time');
    assertEq(state.progress[0].started_at, firstStarted, 'started time stays');
    assertEq(badgeKeys(), ['first_class', 'org_class:10'], 'first and org badges');

    const again = await request(app).post(`/api/portal/posts/${klass.id}/progress`).send({ status: 'completed' });
    assertEq(again.body.badge_count, 2, 'second complete does not add a badge');
    assertEq(state.badges.length, 2, 'two badge rows');
    assertEq(state.badges.map((row) => row.earned_at), ['2026-06-01 15:00:00', '2026-06-01 15:00:00'], 'earned time sticks');
    assertEq(state.progress[0].completed_at, state.progress[0].completed_at, 'row remains');
    const completedAt = state.progress[0].completed_at;

    const back = await request(app).post(`/api/portal/posts/${klass.id}/progress`).send({ status: 'started' });
    assertEq(back.body.status, 'started', 'toggled back');
    assertEq(back.body.completed_at, null, 'completion cleared');
    assertEq(back.body.badge_count, 2, 'badges stay after toggle back');
    assertEq(state.progress[0].completed_at, null, 'stored completion cleared');
    assert(completedAt, 'had a completion');

    const cleared = await request(app).post(`/api/portal/posts/${klass.id}/progress`).send({ status: null });
    assertEq(cleared.body.status, null, 'cleared');
    assertEq(state.progress.length, 0, 'progress row removed');
    assertEq(cleared.body.badge_count, 2, 'badges are not revoked');
    assertEq(state.activities.length, 0, 'progress is not an activity');
  });

  await test('five completions award one five-class badge and a global class has no org badge', async () => {
    enable();
    seeAs(5, 10);
    const global = addPost({ id: 3, title: 'KC class', scope: 'global', organization_id: null, organization_name: 'Kingdom Connections' });
    const first = await request(app).post(`/api/portal/posts/${global.id}/progress`).send({ status: 'completed' });
    assertEq(first.body.badges.map((row) => row.key), ['first_class'], 'global completion is the first badge only');
    const repeat = await request(app).post(`/api/portal/posts/${global.id}/progress`).send({ status: 'completed' });
    assertEq(repeat.body.badges.length, 1, 'repeat does not duplicate');
    assertEq(state.badges[0].earned_at, '2026-06-01 15:00:00', 'first badge time stays');

    const extras = [11, 12, 13, 14].map((id) => addPost({ id, title: `Class ${id}` }));
    for (const post of extras) {
      const res = await request(app).post(`/api/portal/posts/${post.id}/progress`).send({ status: 'completed' });
      assertEq(res.status, 200, `complete ${post.id}`);
    }
    assert(badgeKeys().includes('five_classes'), 'five classes badge');
    assert(badgeKeys().includes('org_class:10'), 'org badge from an org class');
    assertEq(state.badges.filter((row) => row.badge_key === 'five_classes').length, 1, 'one five-class row');
    const earned = state.badges.find((row) => row.badge_key === 'five_classes').earned_at;
    await request(app).post('/api/portal/posts/11/progress').send({ status: 'completed' });
    assertEq(state.badges.find((row) => row.badge_key === 'five_classes').earned_at, earned, 'five-class time stays');
    assertEq(state.badges.filter((row) => row.badge_key === 'five_classes').length, 1, 'still one');
  });

  await test('an org report lists only that Home Org and not another org or a follower', async () => {
    enable();
    const grace = addPost({ id: 1, organization_id: 10, title: 'Grace class', organization_name: 'Grace' });
    const hope = addPost({ id: 2, organization_id: 20, title: 'Hope class', organization_name: 'Hope' });
    seeAs(5, 10);
    assertEq((await request(app).post(`/api/portal/posts/${grace.id}/progress`).send({ status: 'completed' })).status, 200, 'ada');
    seeAs(6, 20);
    assertEq((await request(app).post(`/api/portal/posts/${hope.id}/progress`).send({ status: 'completed' })).status, 200, 'bea');
    seeAs(7, 99);
    state.follows.push({ contact_id: 1007, organization_id: 10 });
    assertEq((await request(app).post(`/api/portal/posts/${grace.id}/progress`).send({ status: 'started' })).status, 200, 'follower can mark a public class');

    seeAs(5, 10);
    linkOrg('admin', 10);
    state.queries = [];
    const report = await request(app).get('/api/portal/org/learning');
    assertEq(report.status, 200, 'report');
    const sql = state.queries.filter((item) => item.includes('org-learning-')).join('\n');
    assert(sql.includes('c.home_org_id = :orgId'), 'home org members only');
    assert(sql.includes('p.organization_id = :orgId'), 'this org posts only');
    assert(!sql.includes('email') && !sql.includes('phone'), 'report sql has no contact fields');
    assertEq(report.body.rows.map((row) => row.member_name), ['Ada Member'], 'only the home member');
    assertEq(report.body.classes.map((row) => row.title), ['Grace class'], 'only this org class');
    assertEq(report.body.classes[0].completed_count, 1, 'follower progress is not counted');
    assert(!JSON.stringify(report.body).includes('Bea'), 'other org member is absent');
    assert(!JSON.stringify(report.body).includes('Sam'), 'follower is absent');
    assert(!JSON.stringify(report.body).includes('Hope class'), 'other org class is absent');

    linkOrg('viewer', 10);
    const viewer = await request(app).get('/api/portal/org/learning');
    assertEq(viewer.status, 200, 'viewer can read the report');
    assertEq(viewer.body.rows[0].member_name, 'Ada Member', 'same rows');
  });

  await test('RSVP can be set, changed, and cleared, and a past event is closed', async () => {
    enable();
    seeAs(5, 10);
    const upcoming = addPost({
      id: 4,
      post_type: 'event',
      title: 'Picnic',
      event_starts_at: '2027-06-01 17:00:00',
      event_location: 'Park',
    });
    const past = addPost({
      id: 5,
      post_type: 'event',
      title: 'Old picnic',
      event_starts_at: '2020-01-01 16:00:00',
    });
    const yes = await request(app).post(`/api/portal/posts/${upcoming.id}/rsvp`).send({ response: 'yes' });
    assertEq(yes.status, 200, 'yes');
    assertEq(yes.body.response, 'yes', 'choice');
    assertEq(yes.body.counts, { yes: 1, maybe: 0, no: 0 }, 'yes count');
    const maybe = await request(app).post(`/api/portal/posts/${upcoming.id}/rsvp`).send({ response: 'maybe' });
    assertEq(maybe.body.response, 'maybe', 'changed');
    assertEq(maybe.body.counts.maybe, 1, 'maybe count');
    assertEq(maybe.body.counts.yes, 0, 'yes cleared by the change');
    assertEq(state.rsvps.length, 1, 'one rsvp row');
    const cleared = await request(app).post(`/api/portal/posts/${upcoming.id}/rsvp`).send({ response: null });
    assertEq(cleared.body.response, null, 'cleared');
    assertEq(cleared.body.counts, { yes: 0, maybe: 0, no: 0 }, 'counts empty');
    assertEq(state.rsvps.length, 0, 'row removed');

    await request(app).post(`/api/portal/posts/${upcoming.id}/rsvp`).send({ response: 'no' });
    state.queries = [];
    const page = await request(app).get('/api/portal/feed?type=event');
    assertEq(page.status, 200, 'feed');
    assertEq(state.queries.filter((sql) => sql.includes('rsvp-counts')).length, 1, 'one count query');
    const card = page.body.rows.find((row) => row.id === upcoming.id);
    assertEq(card.rsvp, 'no', 'own choice');
    assertEq(card.rsvp_counts, { yes: 0, maybe: 0, no: 1 }, 'feed counts');
    assertEq(card.event_past, false, 'upcoming');
    const old = page.body.rows.find((row) => row.id === past.id);
    assertEq(old.event_past, true, 'past label');

    const closed = await request(app).post(`/api/portal/posts/${past.id}/rsvp`).send({ response: 'yes' });
    assertEq(closed.status, 400, 'past closed');
    assertEq(closed.body.error, 'This event is past. RSVP is closed.', 'message');
    assertEq(state.rsvps.filter((row) => row.post_id === past.id).length, 0, 'no past row');
    assertEq(state.activities.length, 0, 'rsvp is not an activity');
  });

  await test('a follower is on the attendee list by name only', async () => {
    enable();
    const upcoming = addPost({
      id: 4,
      post_type: 'event',
      title: 'Picnic',
      event_starts_at: '2027-06-01 17:00:00',
    });
    seeAs(5, 10);
    await request(app).post(`/api/portal/posts/${upcoming.id}/rsvp`).send({ response: 'yes' });
    seeAs(7, 99);
    state.follows.push({ contact_id: 1007, organization_id: 10 });
    await request(app).post(`/api/portal/posts/${upcoming.id}/rsvp`).send({ response: 'maybe' });

    seeAs(5, 10);
    linkOrg('admin', 10);
    const list = await request(app).get(`/api/portal/org/posts/${upcoming.id}/rsvps`);
    assertEq(list.status, 200, 'list');
    const ada = list.body.rows.find((row) => row.name === 'Ada Member');
    const sam = list.body.rows.find((row) => row.name === 'Sam Follower');
    assertEq(ada.relationship, 'member', 'home member');
    assertEq(ada.email, 'ada@example.com', 'member email');
    assertEq(ada.phone, '555-0100', 'member phone');
    assertEq(ada.response, 'yes', 'member rsvp');
    assertEq(sam.relationship, 'follower', 'follower');
    assertEq(sam.response, 'maybe', 'follower rsvp');
    assert(!Object.prototype.hasOwnProperty.call(sam, 'email'), 'no follower email field');
    assert(!Object.prototype.hasOwnProperty.call(sam, 'phone'), 'no follower phone field');
    assert(!JSON.stringify(sam).includes('secret@example.com'), 'email value hidden');
    assert(!JSON.stringify(sam).includes('999-0000'), 'phone value hidden');

    staff();
    const staffList = await request(app).get(`/api/partners/posts/${upcoming.id}/rsvps`);
    assertEq(staffList.status, 200, 'staff list');
    assert(staffList.body.rows.some((row) => row.name === 'Sam Follower' && row.response === 'maybe'), 'staff sees the name');
    assert(!JSON.stringify(staffList.body).includes('secret@example.com'), 'staff list has no follower email');
    assert(!JSON.stringify(staffList.body).includes('ada@example.com'), 'staff list has no member email');
    assert(!JSON.stringify(staffList.body).includes('phone'), 'staff list has no phone');
  });

  await test('view-as cannot write progress or an RSVP', async () => {
    enable();
    seeAs(5, 10);
    state.user.portal_view_as = true;
    addPost({ id: 1, post_type: 'class', title: 'Grace class' });
    addPost({ id: 4, post_type: 'event', title: 'Picnic', event_starts_at: '2027-06-01 17:00:00' });
    const progress = await request(app).post('/api/portal/posts/1/progress').send({ status: 'completed' });
    const rsvp = await request(app).post('/api/portal/posts/4/rsvp').send({ response: 'yes' });
    assertEq(progress.status, 403, 'progress blocked');
    assertEq(rsvp.status, 403, 'rsvp blocked');
    assertEq(state.progress.length, 0, 'no progress row');
    assertEq(state.rsvps.length, 0, 'no rsvp row');
    const mine = await request(app).get('/api/portal/learning');
    assertEq(mine.status, 200, 'read is allowed');
    assertEq(mine.body.classes, [], 'nothing started');
  });

  await test('members-only classes stay off a follower feed and the flag hides the routes', async () => {
    enable();
    const hidden = addPost({ id: 8, title: 'Members class', members_only: 1 });
    addPost({ id: 1, title: 'Open class', members_only: 0 });
    const follower = feed.audienceForMember({ homeOrgId: 99, followOrgIds: [10] });
    const home = feed.audienceForMember({ homeOrgId: 10, followOrgIds: [] });
    assert(!feed.rowVisible(hidden, follower), 'follower cannot see members only');
    assert(feed.rowVisible(hidden, home), 'home member can');
    seeAs(7, 99);
    state.follows.push({ contact_id: 1007, organization_id: 10 });
    const denied = await request(app).post('/api/portal/posts/8/progress').send({ status: 'started' });
    assertEq(denied.status, 404, 'follower cannot mark it');
    assertEq(state.progress.length, 0, 'no row');
    seeAs(5, 10);
    const allowed = await request(app).post('/api/portal/posts/8/progress').send({ status: 'started' });
    assertEq(allowed.status, 200, 'home member can mark it');

    process.env.HOME_ORG_ENABLED = '0';
    homeOrg.resetHomeOrgCache();
    const off = await request(app).post('/api/portal/posts/8/progress').send({ status: 'completed' });
    const offRsvp = await request(app).post('/api/portal/posts/4/rsvp').send({ response: 'yes' });
    const offReport = await request(app).get('/api/portal/org/learning');
    assertEq(off.status, 404, 'progress');
    assertEq(offRsvp.status, 404, 'rsvp');
    assertEq(offReport.status, 404, 'report');
  });

  await test('an event stores Central Time as UTC and a global class cannot be members only', async () => {
    enable();
    staff();
    const created = await request(app).post('/api/partners/posts').send({
      type: 'event',
      title: 'Picnic',
      body: 'Bring a chair',
      event_starts_at: '2026-07-04T12:00',
      event_ends_at: '2026-07-04T13:00',
      event_location: 'Park <b>north</b>',
      link_url: 'https://example.com/picnic',
    });
    assertEq(created.status, 201, 'created');
    assertEq(created.body.post.event_starts_at, '2026-07-04T17:00:00.000Z', 'start utc');
    assertEq(created.body.post.event_ends_at, '2026-07-04T18:00:00.000Z', 'end utc');
    assertEq(created.body.post.event_location, 'Park north', 'location text');
    assertEq(state.lastInsert.eventStartsAt, '2026-07-04 17:00:00', 'stored utc');
    const past = await request(app).post('/api/partners/posts').send({
      type: 'event',
      title: 'Already happened',
      body: 'Done',
      event_starts_at: '2020-01-01T10:00',
    });
    assertEq(past.status, 201, 'past events can be created');
    assertEq(past.body.post.event_past, true, 'labeled past');
    const globalClass = await request(app).post('/api/partners/posts').send({
      type: 'class',
      title: 'For everyone',
      body: 'Watch',
      members_only: true,
    });
    assertEq(globalClass.status, 201, 'global class');
    assertEq(globalClass.body.post.members_only, false, 'global ignores members only');
    assertEq(Number(state.lastInsert.membersOnly), 0, 'stored 0');

    seeAs(5, 10);
    linkOrg('admin', 10);
    const orgClass = await request(app).post('/api/portal/org/posts').send({
      type: 'class',
      title: 'Just us',
      body: 'Members',
      members_only: true,
    });
    assertEq(orgClass.status, 201, 'org class');
    assertEq(orgClass.body.post.members_only, true, 'members only stored');
  });

  await test('staff learning counts every member and org post counts do not', async () => {
    enable();
    const grace = addPost({ id: 1, title: 'Grace class' });
    seeAs(5, 10);
    await request(app).post(`/api/portal/posts/${grace.id}/progress`).send({ status: 'completed' });
    seeAs(7, 99);
    state.follows.push({ contact_id: 1007, organization_id: 10 });
    await request(app).post(`/api/portal/posts/${grace.id}/progress`).send({ status: 'started' });
    staff();
    const report = await request(app).get('/api/partners/learning');
    assertEq(report.status, 200, 'staff report');
    const row = report.body.rows.find((item) => item.id === grace.id);
    assertEq(row.completed_count, 1, 'staff completed');
    assertEq(row.started_count, 1, 'staff includes the follower');
    assertEq(row.source_name, 'Grace', 'source');

    seeAs(5, 10);
    linkOrg('admin', 10);
    state.queries = [];
    const posts = await request(app).get('/api/portal/org/posts');
    assertEq(posts.status, 200, 'org posts');
    const listed = posts.body.rows.find((item) => item.id === grace.id);
    assertEq(listed.completed_count, 1, 'home member completed');
    assertEq(listed.started_count, 0, 'follower is not in the org count');
    const countSql = state.queries.find((sql) => sql.includes('class-counts'));
    assert(countSql && countSql.includes('c.home_org_id = :homeOrgId'), 'org counts join home org');
  });

  await test('attendee SQL only references columns in the schema', async () => {
    const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'db', 'schema.sql'), 'utf8');
    const users = schemaColumns(schema, 'users');
    const contacts = schemaColumns(schema, 'contacts');
    assert(!users.has('name'), 'users has first_name and last_name, not name');
    assert(users.has('first_name') && users.has('last_name'), 'users name columns');
    assert(contacts.has('first_name') && contacts.has('last_name'), 'contacts name columns');

    enable();
    const upcoming = addPost({
      id: 4,
      post_type: 'event',
      title: 'Picnic',
      event_starts_at: '2027-06-01 17:00:00',
    });
    const saved = { ...PEOPLE[5] };
    PEOPLE[5] = { ...saved, contact_name: '' };
    try {
      seeAs(5, 10);
      await request(app).post(`/api/portal/posts/${upcoming.id}/rsvp`).send({ response: 'yes' });
      linkOrg('admin', 10);
      state.queries = [];
      const list = await request(app).get(`/api/portal/org/posts/${upcoming.id}/rsvps`);
      assertEq(list.status, 200, 'list');
      const sql = state.queries.find((item) => item.includes('attendee-list'));
      assert(sql, 'attendee query ran');
      assertSqlColumnsExist(sql, schema);
      assert(sql.includes('u.first_name') && sql.includes('u.last_name'), 'user name is first and last');
      assert(sql.includes('c.first_name') && sql.includes('c.last_name'), 'contact name is first and last');
      assert(!/\bu\.name\b/.test(sql), 'query does not select users.name');
      assertEq(list.body.rows[0].name, 'Ada User', 'blank contact name falls back to the user name');
      assertEq(list.body.rows[0].relationship, 'member', 'home member');
      assertEq(list.body.rows[0].email, 'ada@example.com', 'member email stays');
      assert(!Object.prototype.hasOwnProperty.call(
        learning.shapeAttendee({
          contact_name: 'Sam Follower',
          user_name: 'Sam User',
          email: 'secret@example.com',
          phone: '999-0000',
          home_org_id: 99,
          response: 'maybe',
          updated_at: '2026-06-01 15:00:00',
        }, 10),
        'email'
      ), 'a non-member row is name only');
    } finally {
      PEOPLE[5] = saved;
    }
  });

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) process.exit(1);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
