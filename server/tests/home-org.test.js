/**
 * Home Org / Kingdom Partner — in-memory tests.
 * No database and no dotenv. Run: node tests/home-org.test.js
 */
const path = require('path');
const fs = require('fs');
const express = require('express');
const request = require('supertest');

const state = {
  columnReady: true,
  settings: {},
  contacts: new Map(),
  orgs: new Map(),
  profiles: new Map(),
  links: [],
  history: [],
  tags: [],
  contactTags: [],
  jobs: [],
  queries: [],
  migrations: new Set(),
  nextId: 100,
};

function resetState() {
  state.columnReady = true;
  state.settings = {};
  state.contacts = new Map();
  state.orgs = new Map();
  state.profiles = new Map();
  state.links = [];
  state.history = [];
  state.tags = [];
  state.contactTags = [];
  state.jobs = [];
  state.queries = [];
  state.migrations = new Set();
  state.nextId = 100;
}

function norm(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

function seedPartner({
  id = 10, name = 'Grace Church', slug = 'grace-church', code = 'GRACE123', status = 'active', linkId = 1,
  isPublic = 0, description = null, logoUrl = null, city = null, isDefault = 0,
} = {}) {
  state.orgs.set(id, { id, name, owner_id: 1, city });
  state.profiles.set(id, {
    organization_id: id, status, slug, signup_code: code, name, city,
    is_public: isPublic ? 1 : 0,
    public_description: description,
    logo_url: logoUrl,
    is_default_home_org: isDefault ? 1 : 0,
  });
  state.links.push({
    id: linkId, organization_id: id, code, label: 'Default', is_active: 1, expires_at: null,
    use_count: 0, default_tier_slug: 'friend', status, name, slug,
  });
}

function seedContact({ id = 5, organizationId = 99, homeOrgId = null, ownerId = 1 } = {}) {
  state.contacts.set(id, {
    id, organization_id: organizationId, home_org_id: homeOrgId, owner_id: ownerId,
  });
}

async function mockQuery(sql, params) {
  const s = norm(sql);
  const p = params && !Array.isArray(params) ? params : {};
  state.queries.push(s);

  if (s.includes('information_schema.COLUMNS') && (s.includes('home_org_id') || s.includes('is_public'))) {
    return [state.columnReady ? [{ ok: 1 }] : []];
  }
  if (s.includes('information_schema')) return [[]];
  if (s.includes('FROM settings')) {
    const value = state.settings[p.k];
    return [value == null ? [] : [{ value_json: value }]];
  }
  if (s.includes('FROM schema_migrations WHERE name')) {
    return [state.migrations.has(p.name) ? [{ name: p.name }] : []];
  }
  if (s.startsWith('INSERT INTO schema_migrations')) {
    state.migrations.add(p.name);
    return [{ insertId: 1 }];
  }
  if (s.includes('FROM roles WHERE name IN')) {
    const names = Array.isArray(params) ? params : [];
    return [names.map((name, i) => ({ id: i + 1, name }))];
  }
  if (s.startsWith('SELECT id, organization_id, home_org_id, owner_id FROM contacts')) {
    const contact = state.contacts.get(Number(p.id));
    return [contact ? [contact] : []];
  }
  if (s.includes('SELECT id, owner_id, name FROM organizations') || s.includes('SELECT id, name, owner_id FROM organizations') || s.startsWith('SELECT id, owner_id FROM organizations')) {
    const org = state.orgs.get(Number(p.id));
    return [org ? [org] : []];
  }
  if (s.includes('pp.organization_id, pp.status, o.name') && s.includes('pp.organization_id = :id')) {
    const profile = state.profiles.get(Number(p.id));
    return [profile ? [profile] : []];
  }
  if (s.startsWith('UPDATE contacts')) {
    if (s.includes('organization_id')) throw new Error('Home Org update must not write organization_id');
    const contact = state.contacts.get(Number(p.id));
    if (!contact) return [{ affectedRows: 0 }];
    contact.home_org_id = p.homeOrgId;
    contact.home_org_source = p.source;
    contact.home_org_set_at = '2026-01-01 00:00:00';
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('INSERT INTO home_org_history')) {
    state.history.push({ id: ++state.nextId, ...p });
    return [{ insertId: state.nextId }];
  }
  if (s.includes("t.name LIKE 'Partner: %'")) {
    const rows = state.contactTags
      .filter((row) => row.contact_id === Number(p.id))
      .map((row) => state.tags.find((tag) => tag.id === row.tag_id))
      .filter((tag) => tag && tag.name.startsWith('Partner: '));
    return [rows];
  }
  if (s.startsWith('DELETE FROM contact_tags')) {
    state.contactTags = state.contactTags.filter((row) => !(row.contact_id === Number(p.id) && row.tag_id === Number(p.tagId)));
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('SELECT id FROM tags WHERE name')) {
    const tag = state.tags.find((row) => row.name === p.name);
    return [tag ? [tag] : []];
  }
  if (s.startsWith('INSERT INTO tags')) {
    const tag = { id: ++state.nextId, name: p.name, color: '#2E6B4F' };
    state.tags.push(tag);
    return [{ insertId: tag.id }];
  }
  if (s.startsWith('INSERT IGNORE INTO contact_tags')) {
    const row = { contact_id: Number(p.id), tag_id: Number(p.tagId) };
    if (!state.contactTags.some((existing) => existing.contact_id === row.contact_id && existing.tag_id === row.tag_id)) {
      state.contactTags.push(row);
    }
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('UPDATE partner_signup_links SET use_count')) {
    const link = state.links.find((row) => row.id === Number(p.id));
    if (link) link.use_count += 1;
    return [{ affectedRows: link ? 1 : 0 }];
  }
  if (s.includes('FROM partner_signup_links l') && s.includes('WHERE l.code = :code')) {
    const link = state.links.find((row) => row.code === p.code);
    return [link ? [link] : []];
  }
  if (s.includes('WHERE pp.slug = :slug')) {
    const profile = [...state.profiles.values()].find((row) => row.slug === p.slug);
    return [profile ? [profile] : []];
  }
  if (s.includes('WHERE pp.signup_code = :code')) {
    const profile = [...state.profiles.values()].find((row) => row.signup_code === p.code);
    return [profile ? [profile] : []];
  }
  if (s.includes('FROM partner_signup_links l') && s.includes('l.organization_id = :organizationId AND l.code = :code')) {
    const link = state.links.find((row) => row.organization_id === Number(p.organizationId) && row.code === p.code);
    return [link ? [link] : []];
  }
  if (s.includes('FROM partner_signup_links l') && s.includes('ORDER BY l.id ASC')) {
    const link = state.links
      .filter((row) => row.organization_id === Number(p.organizationId))
      .sort((a, b) => a.id - b.id)[0];
    return [link ? [link] : []];
  }
  if (s.includes('default-home-org')) {
    const rows = [...state.profiles.values()]
      .filter((row) => Number(row.is_default_home_org) === 1)
      .sort((a, b) => a.organization_id - b.organization_id);
    return [rows];
  }
  if (s.includes('public-sponsor-directory')) {
    let rows = [...state.profiles.values()];
    if (s.includes("pp.status = 'active'")) rows = rows.filter((row) => row.status === 'active');
    if (s.includes('pp.is_public = 1')) rows = rows.filter((row) => Number(row.is_public) === 1);
    if (p.q) {
      const needle = String(p.q).replace(/[\\%_]/g, '').toLowerCase();
      rows = rows.filter((row) => (
        (row.name || '').toLowerCase().includes(needle)
        || (row.city || '').toLowerCase().includes(needle)
        || (row.public_description || '').toLowerCase().includes(needle)
      ));
    }
    return [rows.map((row) => ({
      name: row.name,
      city: row.city || null,
      public_description: row.public_description,
      logo_url: row.logo_url,
      slug: row.slug,
      signup_code: row.signup_code,
      payment_method_note: 'secret note',
      w9_received_at: '2020-01-01',
    }))];
  }
  if (s.includes('public-sponsor-options')) {
    let rows = [...state.profiles.values()].filter((row) => row.status === 'active');
    if (p.q) {
      const needle = String(p.q).replace(/[\\%_]/g, '').toLowerCase();
      rows = rows.filter((row) => (
        (row.name || '').toLowerCase().includes(needle)
        || (row.city || '').toLowerCase().includes(needle)
        || (row.slug || '').toLowerCase().includes(needle)
      ));
    }
    return [rows.map((row) => ({
      name: row.name, city: row.city || null, slug: row.slug, signup_code: row.signup_code,
    }))];
  }
  if (s.includes('LOWER(o.name)')) {
    const matches = [...state.profiles.values()].filter((row) => (
      row.name.toLowerCase() === String(p.text).toLowerCase() && (row.status === 'active' || row.status === 'paused')
    ));
    return [matches];
  }
  if (s.startsWith('SELECT id FROM organizations WHERE name')) {
    const org = [...state.orgs.values()].find((row) => row.name === p.name);
    return [org ? [org] : []];
  }
  if (s.startsWith('INSERT INTO csv_import_jobs')) {
    const job = { id: ++state.nextId, ...p };
    state.jobs.push(job);
    return [{ insertId: job.id }];
  }
  if (s.startsWith('UPDATE csv_import_jobs')) {
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('INSERT INTO contacts')) {
    const id = ++state.nextId;
    state.contacts.set(id, {
      id,
      organization_id: p.organization_id || null,
      home_org_id: p.home_org_id || null,
      owner_id: p.owner_id || null,
      ...p,
    });
    return [{ insertId: id }];
  }
  if (s.startsWith('INSERT INTO organizations')) {
    const id = ++state.nextId;
    state.orgs.set(id, { id, ...p });
    return [{ insertId: id }];
  }
  if (s.startsWith('SELECT')) return [[]];
  if (s.startsWith('INSERT')) return [{ insertId: ++state.nextId }];
  return [{ affectedRows: 1 }];
}

function mockModule(id, exports) {
  const resolved = require.resolve(id);
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports };
}

const serverSrc = path.resolve(__dirname, '..', 'src');
mockModule(path.join(serverSrc, 'db.js'), {
  db: {
    query: mockQuery,
    getConnection: async () => ({
      query: mockQuery,
      beginTransaction: async () => {},
      commit: async () => {},
      rollback: async () => {},
      release() {},
    }),
  },
});
mockModule(path.join(serverSrc, 'services', 'activity.js'), {
  logActivity: async (entry) => { state.activities = state.activities || []; state.activities.push(entry); },
});
mockModule(path.join(serverSrc, 'middleware', 'auth.js'), {
  requireAuth: (req, _res, next) => {
    req.user = { id: 7, roles: ['admin'], permissions: ['partners.read', 'partners.write', 'contacts.read'] };
    next();
  },
  requirePermission: () => (_req, _res, next) => next(),
});

const homeOrg = require(path.join(serverSrc, 'services', 'homeOrg.js'));
const { runImport } = require(path.join(serverSrc, 'services', 'contactImport.js'));
const { applyMigrations } = require(path.join(serverSrc, 'migrations', 'runner.js'));
const partnersRouter = require(path.join(serverSrc, 'routes', 'partners.js'));

const app = express();
app.use(express.json());
app.use('/api/partners', partnersRouter);
app.use((err, _req, res, _next) => {
  if (err?.issues) return res.status(400).json({ error: 'Validation failed', issues: err.issues });
  res.status(err.status || 500).json({ error: err.message });
});

const results = [];
async function test(name, fn) {
  resetState();
  state.activities = [];
  delete process.env.HOME_ORG_ENABLED;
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

function partnerTags(contactId) {
  return state.contactTags
    .filter((row) => row.contact_id === contactId)
    .map((row) => state.tags.find((tag) => tag.id === row.tag_id)?.name)
    .filter(Boolean);
}

async function run() {
  console.log('\n== Home Org foundation ==');

  await test('assignment writes home_org_id, history, and tag without touching organization_id', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    seedPartner();
    seedContact({ organizationId: 99 });
    state.tags.push({ id: 3, name: 'Partner: Old Chapel', color: '#2E6B4F' });
    state.contactTags.push({ contact_id: 5, tag_id: 3 });
    state.tags.push({ id: 4, name: 'Donor', color: '#000' });
    state.contactTags.push({ contact_id: 5, tag_id: 4 });

    const result = await homeOrg.assignHomeOrg({
      contactId: 5, homeOrgId: 10, source: 'admin', reason: 'Moved', userId: 7,
    });
    assert(result.changed, 'expected a change');
    const contact = state.contacts.get(5);
    assertEq(contact.organization_id, 99, 'billing organization_id');
    assertEq(contact.home_org_id, 10, 'home org');
    assertEq(contact.home_org_source, 'admin', 'source');
    assertEq(state.history.length, 1, 'one history row');
    assertEq(state.history[0].fromOrgId, null, 'from');
    assertEq(state.history[0].toOrgId, 10, 'to');
    assertEq(state.history[0].source, 'admin', 'history source');
    assert(partnerTags(5).includes('Partner: Grace Church'), 'new partner tag');
    assert(!partnerTags(5).includes('Partner: Old Chapel'), 'old partner tag removed');
    assert(state.contactTags.some((row) => row.tag_id === 4), 'unrelated tag kept');
    assert(state.activities.some((row) => row.action === 'home_org_changed'), 'contact activity');
    assert(state.activities.some((row) => row.action === 'home_org_member_assigned'), 'org activity');
    assert(!state.queries.some((sql) => sql.startsWith('UPDATE contacts') && sql.includes('organization_id')), 'no billing update');
  });

  await test('clearing Home Org removes Partner tags and keeps organization_id', async () => {
    seedPartner();
    seedContact({ homeOrgId: 10, organizationId: 42 });
    state.tags.push({ id: 3, name: 'Partner: Grace Church', color: '#2E6B4F' });
    state.contactTags.push({ contact_id: 5, tag_id: 3 });
    const result = await homeOrg.assignHomeOrg({
      contactId: 5, homeOrgId: null, source: 'admin', userId: 7,
    });
    assert(result.changed, 'cleared');
    assertEq(state.contacts.get(5).organization_id, 42, 'billing org');
    assertEq(state.contacts.get(5).home_org_id, null, 'kingdom direct');
    assertEq(partnerTags(5).length, 0, 'partner tags removed');
    assertEq(state.history[0].toOrgId, null, 'history to null');
  });

  await test('signup slug sets source signup_link and code sets source code', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    seedPartner();
    seedContact({ id: 5 });
    seedContact({ id: 6 });
    const bySlug = await homeOrg.attributeSignup({ contactId: 5, partner: 'grace-church' });
    assertEq(bySlug.applied, true, 'slug applied');
    assertEq(bySlug.source, 'signup_link', 'slug source');
    assertEq(state.contacts.get(5).home_org_source, 'signup_link', 'stored slug source');
    const byCode = await homeOrg.attributeSignup({ contactId: 6, code: 'GRACE123' });
    assertEq(byCode.applied, true, 'code applied');
    assertEq(byCode.source, 'code', 'code source');
    assertEq(state.links[0].use_count, 2, 'each new signup counts');
  });

  await test('public signup does not overwrite a different Home Org or increment use count', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    seedPartner();
    seedContact({ homeOrgId: 77, organizationId: 3 });
    const result = await homeOrg.attributeSignup({ contactId: 5, partner: 'grace-church' });
    assertEq(result.applied, false, 'not applied');
    assertEq(result.reason, 'already_assigned', 'reason');
    assertEq(state.contacts.get(5).home_org_id, 77, 'kept existing');
    assertEq(state.contacts.get(5).organization_id, 3, 'billing org');
    assertEq(state.history.length, 0, 'no history');
    assertEq(state.links[0].use_count, 0, 'no use count');
  });

  await test('same Home Org increments use count without a new history row', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    seedPartner();
    seedContact({ homeOrgId: 10 });
    const result = await homeOrg.attributeSignup({ contactId: 5, code: 'GRACE123' });
    assertEq(result.applied, false, 'already set');
    assertEq(state.history.length, 0, 'no history');
    assertEq(state.links[0].use_count, 1, 'counted');
    assertEq(state.contacts.get(5).organization_id, 99, 'billing org');
  });

  await test('flag off skips attribution and ignores a home_org import mapping', async () => {
    process.env.HOME_ORG_ENABLED = '0';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    const signup = await homeOrg.attributeSignup({ contactId: 5, partner: 'grace-church' });
    assertEq(signup, { applied: false, reason: 'disabled' }, 'signup disabled');
    const imported = await runImport({
      records: [{ Name: 'Ada', Home: 'Grace Church' }],
      mapping: { Name: 'first_name', Home: 'home_org' },
      entityType: 'contact',
      canAssignHomeOrg: true,
      userId: 7,
      filename: 'people.csv',
    });
    assertEq(imported.success, 1, 'row imported');
    assertEq(imported.home_org_assigned, 0, 'no home org write');
    assertEq(state.history.length, 0, 'no history');
    const contact = [...state.contacts.values()][0];
    assertEq(contact.home_org_id, null, 'left null');
    assertEq(contact.first_name, 'Ada', 'name stored');
  });

  await test('import dry run writes nothing and commit assigns Home Org beside billing org', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    state.orgs.set(50, { id: 50, name: 'Billing Co', owner_id: 1 });
    const records = [{ Name: 'Ada', Org: 'Billing Co', Sponsor: 'GRACE123' }];
    const mapping = { Name: 'first_name', Org: 'organization_name', Sponsor: 'home_org' };
    const preview = await runImport({
      records, mapping, entityType: 'contact', dryRun: true, canAssignHomeOrg: true,
      organizationMatchField: 'Org', userId: 7, filename: 'people.csv',
    });
    assertEq(preview.dry_run, true, 'dry run');
    assertEq(preview.would_succeed, 1, 'would succeed');
    assertEq(preview.rows[0].organization_id, 50, 'billing preview');
    assertEq(preview.rows[0].home_org_name, 'Grace Church', 'home org preview');
    assertEq(state.contacts.size, 0, 'no contact written');
    assertEq(state.jobs.length, 0, 'no job written');
    assertEq(state.history.length, 0, 'no history');

    const committed = await runImport({
      records, mapping, entityType: 'contact', dryRun: false, canAssignHomeOrg: true,
      organizationMatchField: 'Org', userId: 7, filename: 'people.csv',
    });
    assertEq(committed.success, 1, 'committed');
    assertEq(committed.home_org_assigned, 1, 'assigned');
    const contact = [...state.contacts.values()][0];
    assertEq(contact.organization_id, 50, 'billing org on insert');
    assertEq(contact.home_org_id, 10, 'home org');
    assertEq(state.jobs.length, 1, 'job row');
    assert(!Object.prototype.hasOwnProperty.call(contact, 'home_org'), 'home_org is not a contacts column');
  });

  await test('unknown Home Org fails the import row and Kingdom Direct does not assign', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    const bad = await runImport({
      records: [{ Name: 'Bea', Sponsor: 'Nope' }],
      mapping: { Name: 'first_name', Sponsor: 'home_org' },
      entityType: 'contact',
      dryRun: true,
      canAssignHomeOrg: true,
    });
    assertEq(bad.would_fail, 1, 'unknown fails');
    assertEq(state.contacts.size, 0, 'nothing written');
    const direct = await runImport({
      records: [{ Name: 'Cara', Sponsor: 'Kingdom Direct' }],
      mapping: { Name: 'first_name', Sponsor: 'home_org' },
      entityType: 'contact',
      canAssignHomeOrg: true,
    });
    assertEq(direct.success, 1, 'direct imports');
    assertEq(direct.home_org_assigned, 0, 'no assignment');
    assertEq([...state.contacts.values()][0].home_org_id, null, 'stays null');
    assertEq(state.history.length, 0, 'no history for direct');
  });

  await test('home org import without partners.write is forbidden when the flag is on', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    let status = null;
    try {
      await runImport({
        records: [{ Name: 'Ada', Sponsor: 'Grace Church' }],
        mapping: { Name: 'first_name', Sponsor: 'home_org' },
        entityType: 'contact',
        canAssignHomeOrg: false,
      });
    } catch (err) {
      status = err.status;
    }
    assertEq(status, 403, 'forbidden');
    assertEq(state.contacts.size, 0, 'no write');
  });

  await test('bank numbers are rejected and dates are not', async () => {
    let rejected = false;
    try {
      homeOrg.assertNoBankFields({ payment_method_note: 'routing 021000021' });
    } catch (err) {
      rejected = err.status === 400;
    }
    assert(rejected, 'routing note rejected');
    homeOrg.assertNoBankFields({
      payment_method_note: 'Check',
      agreement_signed_at: '2024-01-15',
      w9_received_at: '2024-02-02',
    });
    let keyRejected = false;
    try {
      homeOrg.assertNoBankFields({ routing_number: '021000021' });
    } catch (err) {
      keyRejected = err.status === 400;
    }
    assert(keyRejected, 'bank key rejected');
    assert(homeOrg.partnerTagName('X'.repeat(80)).length <= 64, 'tag name fits varchar(64)');
  });

  await test('migration is idempotent and has no destructive SQL', async () => {
    for (const file of ['001_home_org_foundation.js', '002_sponsor_directory.js', '003_org_portal_sponsors.js', '004_org_feed_follows.js', '005_org_feed_interactions.js', '006_org_feed_learning.js']) {
      const src = fs.readFileSync(path.join(serverSrc, 'migrations', file), 'utf8');
      assert(!/DROP\s+TABLE/i.test(src), `${file} no drop table`);
      assert(!/\bTRUNCATE\b/i.test(src), `${file} no truncate`);
      assert(!/DELETE\s+FROM/i.test(src), `${file} no delete from`);
    }
    const db = { query: mockQuery };
    const first = await applyMigrations(db, { log() {} });
    assertEq(first.applied, ['001_home_org_foundation', '002_sponsor_directory', '003_org_portal_sponsors', '004_org_feed_follows', '005_org_feed_interactions', '006_org_feed_learning'], 'applied once');
    const second = await applyMigrations(db, { log() {} });
    assertEq(second.skipped, ['001_home_org_foundation', '002_sponsor_directory', '003_org_portal_sponsors', '004_org_feed_follows', '005_org_feed_interactions', '006_org_feed_learning'], 'skipped second time');
    assertEq(second.applied.length, 0, 'not applied twice');
    assert(!state.queries.some((sql) => /DROP\s+TABLE|TRUNCATE|DELETE\s+FROM/i.test(sql)), 'runner issued no destructive SQL');
  });

  await test('empty sponsor uses the active default Home Org and ignores the signup link', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    seedPartner({
      id: 20, name: 'Kingdom Connections', slug: 'kingdom-connections', code: 'KC123456',
      linkId: 3, isDefault: 1, city: 'Tulsa',
    });
    seedContact();
    const result = await homeOrg.attributeSignup({
      contactId: 5, partner: 'grace-church', sponsor: '',
    });
    assertEq(result.applied, true, 'default applied');
    assertEq(result.source, 'default_org', 'default source');
    assertEq(state.contacts.get(5).home_org_id, 20, 'default org');
    assertEq(state.contacts.get(5).organization_id, 99, 'billing org');
    assertEq(state.history.length, 1, 'one history row');
    assertEq(state.history[0].source, 'default_org', 'history source');
    assertEq(state.history[0].toOrgId, 20, 'history target');
    assertEq(state.links.find((row) => row.id === 1).use_count, 0, 'link not counted');
  });

  await test('empty sponsor leaves Kingdom Direct when no active default is configured', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    seedPartner({
      id: 21, name: 'Paused Default', slug: 'paused-default', code: 'PAUSEDEF',
      status: 'paused', linkId: 5, isDefault: 1,
    });
    seedContact();
    const result = await homeOrg.attributeSignup({ contactId: 5, sponsor: '' });
    assertEq(result.applied, false, 'not applied');
    assertEq(result.reason, 'no_default', 'no active default');
    assertEq(state.contacts.get(5).home_org_id, null, 'stays null');
    assertEq(state.history.length, 0, 'no history');
  });

  await test('picker choice overrides the link pre-select', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    seedPartner({ id: 11, name: 'Hope Chapel', slug: 'hope-chapel', code: 'HOPE1234', linkId: 2, city: 'Dallas' });
    seedContact();
    const result = await homeOrg.attributeSignup({
      contactId: 5, partner: 'grace-church', code: 'GRACE123', sponsor: 'hope-chapel',
    });
    assertEq(result.applied, true, 'choice applied');
    assertEq(result.source, 'self_select', 'self select');
    assertEq(state.contacts.get(5).home_org_id, 11, 'chosen org');
    assertEq(state.history[0].source, 'self_select', 'history source');
    assertEq(state.links.find((row) => row.id === 1).use_count, 0, 'original link not counted');
    assertEq(state.links.find((row) => row.id === 2).use_count, 0, 'choice is not a link use');
    assert(partnerTags(5).includes('Partner: Hope Chapel'), 'chosen tag');
  });

  await test('portal registration builder keeps a blank sponsor and drops an omitted one', async () => {
    const blank = homeOrg.buildRegistrationAttribution({ partner: 'grace-church', code: 'GRACE123', sponsor: '' });
    assert(Object.prototype.hasOwnProperty.call(blank, 'sponsor'), 'blank sponsor is present');
    assertEq(blank.sponsor, '', 'blank value');
    assertEq(blank.partner, 'grace-church', 'partner kept');
    assertEq(blank.code, 'GRACE123', 'code kept');
    const chosen = homeOrg.buildRegistrationAttribution({ partner: 'grace-church', sponsor: 'hope-chapel' });
    assertEq(chosen.sponsor, 'hope-chapel', 'override slug');
    const omitted = homeOrg.buildRegistrationAttribution({ partner: 'grace-church' });
    assert(!Object.prototype.hasOwnProperty.call(omitted, 'sponsor'), 'omitted key stays omitted');
    assertEq(omitted.partner, 'grace-church', 'link still sent');
    assertEq(homeOrg.buildRegistrationAttribution({}), null, 'nothing to attribute');
    assertEq(homeOrg.buildRegistrationAttribution(null), null, 'null body');
    const portalSrc = fs.readFileSync(path.join(serverSrc, 'routes', 'portal.js'), 'utf8');
    assert(portalSrc.includes('buildRegistrationAttribution(req.body'), 'register uses the builder');
  });

  await test('keeping the pre-selected sponsor still attributes the signup link', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    seedContact();
    const result = await homeOrg.attributeSignup({
      contactId: 5, partner: 'grace-church', sponsor: 'grace-church',
    });
    assertEq(result.applied, true, 'applied');
    assertEq(result.source, 'signup_link', 'link source');
    assertEq(state.contacts.get(5).home_org_id, 10, 'link org');
    assertEq(state.links[0].use_count, 1, 'link counted');
  });

  await test('a paused sponsor choice does not assign and does not fall back to the link', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    seedPartner({
      id: 12, name: 'Paused Chapel', slug: 'paused-chapel', code: 'PAUSE123', status: 'paused', linkId: 4,
    });
    seedContact();
    const result = await homeOrg.attributeSignup({
      contactId: 5, partner: 'grace-church', sponsor: 'paused-chapel',
    });
    assertEq(result.applied, false, 'not applied');
    assertEq(result.reason, 'inactive', 'inactive');
    assertEq(state.contacts.get(5).home_org_id, null, 'unchanged');
    assertEq(state.history.length, 0, 'no history');
    assertEq(state.links[0].use_count, 0, 'link not counted');
  });

  await test('public directory returns only active public partners with safe fields', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner({
      id: 30, name: 'Open Chapel', slug: 'open-chapel', code: 'SECRET99', linkId: 8,
      isPublic: 1, description: 'A short public line', logoUrl: '/uploads/open.png', city: 'Austin',
    });
    seedPartner({
      id: 31, name: 'Quiet Church', slug: 'quiet-church', code: 'SECRET88', linkId: 9, isPublic: 0, city: 'Austin',
    });
    seedPartner({
      id: 32, name: 'Paused Public', slug: 'paused-public', code: 'SECRET77', linkId: 10,
      status: 'paused', isPublic: 1, description: 'Should stay hidden', city: 'Austin',
    });
    const directory = await request(app).get('/api/partners/public/directory');
    assertEq(directory.status, 200, 'directory status');
    assertEq(directory.body.enabled, true, 'directory on');
    assertEq(directory.body.rows.length, 1, 'only one card');
    const card = directory.body.rows[0];
    assertEq(Object.keys(card).sort(), ['city', 'description', 'logo_url', 'name', 'signup_path'], 'safe keys');
    assertEq(card, {
      name: 'Open Chapel',
      city: 'Austin',
      description: 'A short public line',
      logo_url: '/uploads/open.png',
      signup_path: '/join?partner=open-chapel',
    }, 'card');
    const dumped = JSON.stringify(directory.body);
    assert(!dumped.includes('SECRET'), 'no signup code');
    assert(!dumped.includes('w9'), 'no w9');
    assert(!dumped.includes('secret note'), 'no payment note');
    assert(!dumped.includes('Quiet'), 'private partner hidden');
    assert(!dumped.includes('Paused'), 'paused partner hidden');

    const searched = await request(app).get('/api/partners/public/directory').query({ q: 'Austin' });
    assertEq(searched.body.rows.length, 1, 'search hits the public partner');
    const missed = await request(app).get('/api/partners/public/directory').query({ q: 'Quiet' });
    assertEq(missed.body.rows.length, 0, 'search does not reveal a private partner');

    const options = await request(app).get('/api/partners/public/options');
    assertEq(options.body.enabled, true, 'options on');
    const names = options.body.rows.map((row) => row.name).sort();
    assertEq(names, ['Open Chapel', 'Quiet Church'], 'active partners only');
    assert(options.body.rows.every((row) => Object.keys(row).sort().join() === 'city,name,slug'), 'option keys');
    assert(!JSON.stringify(options.body).includes('SECRET'), 'options omit codes');
  });

  await test('flag off hides the directory, the picker, and sponsor attribution', async () => {
    process.env.HOME_ORG_ENABLED = '0';
    homeOrg.resetHomeOrgCache();
    seedPartner({ isPublic: 1, isDefault: 1, code: 'SECRET99' });
    seedContact();
    const directory = await request(app).get('/api/partners/public/directory');
    assertEq(directory.body, { enabled: false, rows: [] }, 'directory off');
    const options = await request(app).get('/api/partners/public/options');
    assertEq(options.body, { enabled: false, default_name: null, rows: [] }, 'options off');
    const signup = await homeOrg.attributeSignup({
      contactId: 5, partner: 'grace-church', sponsor: 'grace-church',
    });
    assertEq(signup, { applied: false, reason: 'disabled' }, 'sponsor ignored');
    assertEq(state.history.length, 0, 'no history');
    assert(!JSON.stringify(directory.body).includes('Grace'), 'no partner leaked');
  });

  await test('flag off hides partner writes and public resolve reports disabled', async () => {
    process.env.HOME_ORG_ENABLED = '0';
    homeOrg.resetHomeOrgCache();
    const feature = await request(app).get('/api/partners/feature');
    assertEq(feature.status, 200, 'feature status');
    assertEq(feature.body.enabled, false, 'feature off');
    const list = await request(app).get('/api/partners');
    assertEq(list.status, 404, 'list hidden');
    const pub = await request(app).get('/api/partners/public/resolve').query({ partner: 'grace-church' });
    assertEq(pub.body, { enabled: false, found: false }, 'public resolve off');
    const denied = await request(app).put('/api/partners/10').send({ status: 'active' });
    assertEq(denied.status, 404, 'write hidden');
  });

  await test('partner profile rejects a bank-like payment note', async () => {
    process.env.HOME_ORG_ENABLED = '1';
    homeOrg.resetHomeOrgCache();
    seedPartner();
    const res = await request(app).put('/api/partners/10').send({ payment_method_note: 'account 123456789' });
    assertEq(res.status, 400, 'rejected');
    assert(!state.queries.some((sql) => sql.startsWith('INSERT INTO partner_profiles')), 'nothing stored');
  });

  const failed = results.filter((row) => !row.ok);
  console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
  if (failed.length) process.exit(1);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
