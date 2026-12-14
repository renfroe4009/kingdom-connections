/**
 * Org portal, sponsor reports, and portal view-as.
 * No database and no dotenv. Run: node tests/org-portal.test.js
 */
const path = require('path');
const fs = require('fs');
const express = require('express');
const request = require('supertest');

const state = {
  user: null,
  access: null,
  partners: [],
  revenue: [],
  members: [],
  memberOrg: null,
  profile: { public_description: 'Old', logo_url: null },
  portalAccount: null,
  roleTarget: null,
  activities: [],
  tokens: [],
  queries: [],
};

function reset() {
  state.user = null;
  state.access = null;
  state.partners = [];
  state.revenue = [];
  state.members = [];
  state.memberOrg = null;
  state.profile = { public_description: 'Old', logo_url: null, organization_id: 10 };
  state.portalAccount = null;
  state.roleTarget = null;
  state.activities = [];
  state.tokens = [];
  state.queries = [];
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
  if (s.includes('portal-user-contact')) return [state.portalAccount ? [state.portalAccount] : []];
  if (s.includes('sponsor-scope') || s.includes('sponsor-admin-list')) return [state.partners];
  if (s.includes('sponsor-report-revenue')) return [state.revenue];
  if (s.includes('sponsor-report-signups') || s.includes('sponsor-report-members')) return [[]];
  if (s.includes('org-portal-members')) {
    state.memberOrg = Number(p.orgId);
    return [state.members.filter((row) => Number(row.home_org_id) === Number(p.orgId))];
  }
  if (s.startsWith('SELECT COUNT') && s.includes('home_org_id')) {
    const n = state.members.filter((row) => Number(row.home_org_id) === Number(p.orgId)).length;
    return [[{ total: n }]];
  }
  if (s.startsWith('SELECT COUNT')) return [[{ total: 0 }]];
  if (s.startsWith('UPDATE partner_profiles')) {
    if (Object.prototype.hasOwnProperty.call(p, 'description')) state.profile.public_description = p.description;
    if (Object.prototype.hasOwnProperty.call(p, 'logoUrl')) state.profile.logo_url = p.logoUrl;
    return [{ affectedRows: 1 }];
  }
  if (s.includes('FROM partner_profiles WHERE organization_id')) return [[state.profile]];
  if (s.includes('SELECT id, name FROM organizations')) return [[{ id: p.id, name: 'Grace Church' }]];
  if (s.includes('token_epoch')) return [state.portalAccount ? [state.portalAccount] : []];
  if (s.includes("r.name = 'portal'") && s.includes('u.id = :id')) {
    const ok = state.roleTarget && Number(p.id) === Number(state.roleTarget.id);
    return [ok ? [{ id: state.roleTarget.id }] : []];
  }
  if (s.startsWith('UPDATE contacts SET organization_id')) return [{ affectedRows: 1 }];
  if (s.startsWith('INSERT INTO org_portal_roles')) return [{ affectedRows: 1 }];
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
  signToken: (user, extra) => {
    state.tokens.push({ user, extra });
    return 'signed-view-as-token';
  },
});

const homeOrg = require(path.join(serverSrc, 'services', 'homeOrg.js'));
const access = require(path.join(serverSrc, 'services', 'orgAccess.js'));
const reports = require(path.join(serverSrc, 'services', 'sponsorReports.js'));
const viewAs = require(path.join(serverSrc, 'services', 'viewAs.js'));
const orgPortal = require(path.join(serverSrc, 'routes', 'orgPortal.js'));
const sponsorAdmin = require(path.join(serverSrc, 'routes', 'sponsorAdmin.js'));
const portal = require(path.join(serverSrc, 'routes', 'portal.js'));

const app = express();
app.use(express.json());
app.use('/api/partners', sponsorAdmin);
app.use('/api/portal', orgPortal);
app.use('/api/portal', portal);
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

function admin() {
  state.user = { id: 1, email: 'admin@example.com', roles: ['admin'], permissions: ['partners.read', 'partners.write', 'portal.manage', 'portal.impersonate'] };
}

function portalUser(extra) {
  state.user = { id: 5, email: 'ada@example.com', roles: ['portal'], permissions: [], ...extra };
}

async function run() {
  console.log('\n== Org portal and view-as ==');

  await test('membership revenue math keeps gross, refunds, and net', async () => {
    const rows = reports.summarizeMembershipRevenue([
      { status: 'captured', amount: 100, refund_amount: 0, home_org_id: 10, sponsor_name: 'Grace' },
      { status: 'refunded', amount: 40, refund_amount: 40, home_org_id: 10, sponsor_name: 'Grace' },
      { status: 'failed', amount: 999, home_org_id: 10, sponsor_name: 'Grace' },
    ]);
    assertEq(rows[0].gross, 140, 'gross');
    assertEq(rows[0].refunds, 40, 'refunds');
    assertEq(rows[0].net, 100, 'net');
    assertEq(reports.shapeRevenueRow({ organization_id: 10, sponsor_name: 'Grace', gross: 140, refunds: 40 }).net, 100, 'shape');
    const signups = reports.signupsBySponsor([
      { to_org_id: 10, sponsor_name: 'Grace', changed_at: '2026-03-02 10:00:00' },
      { to_org_id: 10, sponsor_name: 'Grace', changed_at: '2026-03-03 10:00:00' },
      { to_org_id: null, changed_at: '2026-03-02 10:00:00' },
      { to_org_id: 10, changed_at: '2026-01-01 00:00:00' },
    ], { from: '2026-03-01 00:00:00', to: '2026-03-31 23:59:59' });
    assertEq(signups[0].signups, 2, 'signups in range');
  });

  await test('logo, description, and extra card fields are limited', async () => {
    let pdf = false;
    try { access.assertLogoUpload({ size: 100, detectedMime: 'application/pdf' }); } catch (err) { pdf = err.status === 400; }
    assert(pdf, 'pdf rejected');
    let huge = false;
    try { access.assertLogoUpload({ size: 3 * 1024 * 1024, detectedMime: 'image/png' }); } catch (err) { huge = err.status === 400; }
    assert(huge, 'oversize rejected');
    access.assertLogoUpload({ size: 20, detectedMime: 'image/jpeg' });
    assertEq(access.sanitizePlainText('  <b>Hello</b>  there ', 500), 'Hello there', 'plain text');
    let long = false;
    try { access.sanitizePlainText('a'.repeat(501), 500); } catch (err) { long = err.status === 400; }
    assert(long, '501 rejected');
    let extra = false;
    try { access.pickCardEdit({ public_description: 'Hi', status: 'ended' }); } catch (err) { extra = err.status === 400; }
    assert(extra, 'status rejected');
  });

  await test('org access follows the link, the designated editor, and the org role', async () => {
    assertEq(access.decideOrgAccess({ contact_id: null }).ok, false, 'unlinked');
    const designated = access.decideOrgAccess({
      contact_id: 5, partner_organization_id: 10, primary_contact_id: 5, card_editor_contact_id: null, org_role: null,
    });
    assertEq(designated.role, 'admin', 'designated defaults to admin');
    assertEq(designated.canEditCard, true, 'designated edits');
    const viewer = access.decideOrgAccess({
      contact_id: 8, partner_organization_id: 10, primary_contact_id: 5, org_role: 'viewer',
    });
    assertEq(viewer.canEditCard, false, 'viewer cannot edit');
    assertEq(viewer.canManageRoles, false, 'viewer cannot manage roles');
    const explicitAdmin = access.decideOrgAccess({
      contact_id: 8, partner_organization_id: 10, primary_contact_id: 5, org_role: 'admin',
    });
    assertEq(explicitAdmin.canManageRoles, true, 'org admin manages roles');
    const designatedViewer = access.decideOrgAccess({
      contact_id: 5, partner_organization_id: 10, primary_contact_id: 5, org_role: 'viewer',
    });
    assertEq(designatedViewer.canEditCard, true, 'designated still edits');
    assertEq(designatedViewer.canManageRoles, false, 'explicit viewer does not manage roles');
  });

  await test('view-as masks card and bank fields and blocks writes', async () => {
    const masked = viewAs.maskPaymentPayload({
      card_number: '4111111111111234',
      last4: '1234',
      account_number: '9999888877776666',
      routing_number: '021000021',
      cvv: '123',
      expiry: '2029-12-31',
      vault_token: 'tok_secret',
      card_token: 'ctok',
      payment_token: 'ptok',
      password_hash: 'hash',
      amount: 10,
      payment_method: { profile_id: 'vault-1', last4: '4242' },
    });
    assertEq(masked.card_number, '•••• 1234', 'card');
    assertEq(masked.last4, '•••• 1234', 'last4');
    assertEq(masked.account_number, '•••• 6666', 'account');
    assertEq(masked.expiry, '12/2029', 'expiry month year');
    assertEq(masked.amount, 10, 'amount kept');
    assert(!('routing_number' in masked), 'routing dropped');
    assert(!('cvv' in masked), 'cvv dropped');
    assert(!('vault_token' in masked), 'vault token dropped');
    assert(!('card_token' in masked), 'card token dropped');
    assert(!('payment_token' in masked), 'payment token dropped');
    assert(!('password_hash' in masked), 'password dropped');
    assert(!masked.payment_method.profile_id, 'vault profile dropped');
    assertEq(masked.payment_method.last4, '•••• 4242', 'nested last4');
    let rejected = false;
    try { viewAs.assertCanStartPortalViewAs({ roles: ['manager'], permissions: ['portal.impersonate'] }); }
    catch (err) { rejected = err.status === 403; }
    assert(rejected, 'non-admin cannot start');
    const blocked = { statusCode: null, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
    const wrote = viewAs.applyViewAsGuard(
      { user: { portal_view_as: true }, method: 'POST', originalUrl: '/api/portal/me/password' },
      blocked
    );
    assert(wrote, 'write blocked');
    assertEq(blocked.statusCode, 403, '403');
    const res = { json(body) { this.body = body; return this; } };
    const passed = viewAs.applyViewAsGuard(
      { user: { portal_view_as: true }, method: 'GET', originalUrl: '/api/portal/payment-methods' },
      res
    );
    assert(!passed, 'get continues');
    res.json({ card_number: '4111111111114242', routing_number: '111000025' });
    assertEq(res.body.card_number, '•••• 4242', 'response masked');
    assert(!('routing_number' in res.body), 'routing not sent');
    const authSrc = fs.readFileSync(path.join(serverSrc, 'middleware', 'auth.js'), 'utf8');
    assert(authSrc.includes('applyViewAsGuard'), 'auth uses the same guard');
  });

  await test('sponsor reports require partners.read and stay hidden when the flag is off', async () => {
    state.user = { id: 2, roles: ['manager'], permissions: [] };
    enable();
    const denied = await request(app).get('/api/partners/reports/revenue?from=2026-03-01&to=2026-03-31');
    assertEq(denied.status, 403, 'no permission');
    admin();
    delete process.env.HOME_ORG_ENABLED;
    process.env.HOME_ORG_ENABLED = '0';
    homeOrg.resetHomeOrgCache();
    const hidden = await request(app).get('/api/partners/reports/revenue?from=2026-03-01&to=2026-03-31');
    assertEq(hidden.status, 404, 'flag off');
  });

  await test('revenue report uses fixture gross, refunds, and net', async () => {
    enable();
    admin();
    state.partners = [{ organization_id: 10, name: 'Grace', status: 'active', is_public: 1, is_default_home_org: 0 }];
    state.revenue = [{ organization_id: 10, sponsor_name: 'Grace', gross: 140, refunds: 40 }];
    const res = await request(app).get('/api/partners/reports/revenue?from=2026-03-01&to=2026-03-31');
    assertEq(res.status, 200, 'ok');
    const grace = res.body.rows.find((row) => row.organization_id === 10);
    assertEq(grace.net, 100, 'net');
    assertEq(grace.gross, 140, 'gross');
    assertEq(grace.refunds, 40, 'refunds');
    assert(String(res.body.note).includes('current Home Org'), 'attribution note');
    assert(!JSON.stringify(res.body).toLowerCase().includes('commission'), 'no commission');
  });

  await test('designated contact can edit the card and a viewer cannot', async () => {
    enable();
    portalUser();
    state.access = {
      user_id: 5, contact_id: 5, organization_id: 10, partner_organization_id: 10,
      primary_contact_id: 5, card_editor_contact_id: null, org_role: null,
    };
    const ok = await request(app).patch('/api/portal/org/card').send({ public_description: 'Hello <b>there</b>' });
    assertEq(ok.status, 200, 'designated');
    assertEq(state.profile.public_description, 'Hello there', 'sanitized');
    assert(state.activities.some((row) => row.action === 'partner_card_updated'), 'logged');
    state.access = {
      user_id: 5, contact_id: 8, organization_id: 10, partner_organization_id: 10,
      primary_contact_id: 5, card_editor_contact_id: null, org_role: 'viewer',
    };
    state.profile.public_description = 'Old';
    const denied = await request(app).patch('/api/portal/org/card').send({ public_description: 'Nope' });
    assertEq(denied.status, 403, 'viewer rejected');
    assertEq(state.profile.public_description, 'Old', 'unchanged');
  });

  await test('card edits reject status and a bad logo url', async () => {
    enable();
    portalUser();
    state.access = {
      user_id: 5, contact_id: 5, organization_id: 10, partner_organization_id: 10,
      primary_contact_id: 5, org_role: 'admin',
    };
    const extra = await request(app).patch('/api/portal/org/card').send({ public_description: 'Hi', status: 'ended', is_public: 1 });
    assertEq(extra.status, 400, 'extra fields');
    assertEq(state.profile.public_description, 'Old', 'not applied');
    const logo = await request(app).patch('/api/portal/org/card').send({ logo_url: 'javascript:alert(1)' });
    assertEq(logo.status, 400, 'logo rejected');
  });

  await test('members stay inside the linked org', async () => {
    enable();
    portalUser();
    state.access = {
      user_id: 5, contact_id: 5, organization_id: 10, partner_organization_id: 10,
      primary_contact_id: 5, org_role: 'admin',
    };
    state.members = [
      { id: 1, home_org_id: 10, first_name: 'Ada', last_name: 'Lovelace', email: 'ada@example.com', phone: '555', tier_name: 'Friend', membership_status: 'active', card_number: '4111111111111234' },
      { id: 2, home_org_id: 20, first_name: 'Other', last_name: 'Org' },
    ];
    const res = await request(app).get('/api/portal/org/members?organization_id=999');
    assertEq(res.status, 200, 'ok');
    assertEq(state.memberOrg, 10, 'server org');
    assertEq(res.body.organization_id, 10, 'response org');
    assertEq(res.body.rows.length, 1, 'only this org');
    assert(!JSON.stringify(res.body).includes('4111'), 'no card number');
    state.access = { user_id: 5, contact_id: null, organization_id: null, partner_organization_id: null };
    const denied = await request(app).get('/api/portal/org/members');
    assertEq(denied.status, 403, 'unlinked');
  });

  await test('org admin can set a role and a viewer cannot', async () => {
    enable();
    portalUser();
    state.roleTarget = { id: 9, orgId: 10 };
    state.access = {
      user_id: 5, contact_id: 8, organization_id: 10, partner_organization_id: 10,
      primary_contact_id: 5, org_role: 'viewer',
    };
    const denied = await request(app).put('/api/portal/org/users/9').send({ role: 'admin' });
    assertEq(denied.status, 403, 'viewer');
    state.access.org_role = 'admin';
    const ok = await request(app).put('/api/portal/org/users/9').send({ role: 'viewer' });
    assertEq(ok.status, 200, 'admin');
    assert(state.activities.some((row) => row.action === 'org_portal_role_updated'), 'role logged');
  });

  await test('portal user org link writes organization_id and unlinks', async () => {
    enable();
    admin();
    state.portalAccount = { id: 5, email: 'ada@example.com', contact_id: 5, organization_id: null };
    const linked = await request(app).patch('/api/portal/admin/users/5/organization').send({ organization_id: 44 });
    assertEq(linked.status, 200, 'linked');
    const update = state.queries.find((sql) => sql.startsWith('UPDATE contacts SET organization_id'));
    assert(update && !update.includes('home_org_id'), 'billing org only');
    assert(state.activities.some((row) => row.action === 'portal_user_org_linked'), 'link logged');
    state.portalAccount.organization_id = 44;
    const cleared = await request(app).patch('/api/portal/admin/users/5/organization').send({ organization_id: null });
    assertEq(cleared.status, 200, 'unlinked');
    assert(state.activities.some((row) => row.action === 'portal_user_org_unlinked'), 'unlink logged');
  });

  await test('view-as is admin only, read-only, short-lived, and logged', async () => {
    enable();
    state.user = { id: 2, email: 'mgr@example.com', roles: ['manager'], permissions: ['portal.impersonate'] };
    state.portalAccount = { id: 5, email: 'ada@example.com', first_name: 'Ada', last_name: 'Lovelace', is_active: 1, token_epoch: 3 };
    const denied = await request(app).post('/api/portal/admin/view-as/5');
    assertEq(denied.status, 403, 'manager rejected');
    assert(!JSON.stringify(denied.body).includes('password'), 'no password');
    assertEq(state.activities.length, 0, 'no start log');
    admin();
    const started = await request(app).post('/api/portal/admin/view-as/5');
    assertEq(started.status, 200, 'started');
    assertEq(started.body.expires_in, '15m', 'ttl');
    assertEq(started.body.read_only, true, 'read only');
    assertEq(state.tokens[0].extra.portal_view_as, true, 'claim');
    assertEq(state.tokens[0].extra.expiresIn, '15m', 'token ttl');
    assertEq(state.tokens[0].extra.impersonating_as, 5, 'target');
    assert(!JSON.stringify(started.body).includes('password'), 'response has no password');
    assert(state.activities.some((row) => row.action === 'portal_view_as_start'), 'start logged');
    portalUser({ portal_view_as: true, impersonated_by: 1 });
    const write = await request(app).patch('/api/portal/org/card').send({ public_description: 'Nope' });
    assertEq(write.status, 403, 'view-as cannot save');
    const stopped = await request(app).post('/api/portal/view-as/stop');
    assertEq(stopped.status, 200, 'stopped');
    assert(state.activities.some((row) => row.action === 'portal_view_as_stop'), 'stop logged');
    delete process.env.HOME_ORG_ENABLED;
    process.env.HOME_ORG_ENABLED = '0';
    homeOrg.resetHomeOrgCache();
    admin();
    const hidden = await request(app).post('/api/portal/admin/view-as/5');
    assertEq(hidden.status, 404, 'flag off');
    const linkHidden = await request(app).patch('/api/portal/admin/users/5/organization').send({ organization_id: 1 });
    assertEq(linkHidden.status, 404, 'link flag off');
  });

  await test('sponsor section is visible only for a linked kingdom partner', async () => {
    assert(!access.sponsorSectionVisible({ ok: false }), 'hidden');
    assert(access.sponsorSectionVisible({ ok: true }), 'visible');
    enable();
    portalUser();
    state.access = null;
    const hidden = await request(app).get('/api/portal/org');
    assertEq(hidden.status, 403, 'not linked');
    state.access = {
      user_id: 5, contact_id: 8, organization_id: 10, partner_organization_id: 10,
      primary_contact_id: 5, org_role: 'viewer', slug: 'grace', public_description: 'Hi',
    };
    const shown = await request(app).get('/api/portal/org');
    assertEq(shown.status, 200, 'linked');
    assertEq(shown.body.visible, true, 'section');
    assertEq(shown.body.can_edit_card, false, 'viewer');
  });

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
