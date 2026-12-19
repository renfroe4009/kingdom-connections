// =============================================================================
// Home Org and Kingdom Partner (Phase 1).
//
// contacts.home_org_id is the member's Home Organization. Null means
// "Kingdom Direct". contacts.organization_id is unchanged: it is still the
// employer / billing org used by portal invoices and the mobile app.
// This module never writes organization_id and never stores bank numbers.
// =============================================================================
const crypto = require('crypto');
const { db } = require('../db');
const { logActivity } = require('./activity');

const FLAG_KEY = 'feature.home_org';
const KINGDOM_DIRECT = 'Kingdom Direct';
const PARTNER_TAG_PREFIX = 'Partner: ';
const SOURCES = ['signup_link', 'code', 'admin', 'import', 'migration', 'self_select', 'default_org'];
const ASSIGNABLE_STATUSES = new Set(['active', 'paused']);
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const BANK_KEY = /routing|account[_\s-]?number|aba|iban|swift|bank[_\s-]?account|acct/i;

let readyCache = null;

function resetHomeOrgCache() {
  readyCache = null;
}

function envOverride() {
  const raw = process.env.HOME_ORG_ENABLED;
  if (raw == null || String(raw).trim() === '') return null;
  return /^(1|true|on|yes)$/i.test(String(raw).trim());
}

function environmentIsStaging() {
  const values = [process.env.APP_ENV, process.env.RAILWAY_ENVIRONMENT_NAME, process.env.VERCEL_ENV];
  return values.some((value) => value && String(value).toLowerCase().includes('staging'));
}

function flagValueIsOn(value) {
  if (value == null) return false;
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^(1|true|on|yes)$/i.test(trimmed)) return true;
    try { return flagValueIsOn(JSON.parse(trimmed)); } catch (_e) { return false; }
  }
  if (typeof value === 'object') {
    if (value.enabled === true || value.enabled === 1) return true;
    if (typeof value.enabled === 'string' && /^(1|true|on|yes)$/i.test(value.enabled)) return true;
  }
  return false;
}

async function isHomeOrgEnabled() {
  const forced = envOverride();
  if (forced !== null) return forced;
  const [[row]] = await db.query(
    'SELECT value_json FROM settings WHERE `key` = :k',
    { k: FLAG_KEY }
  );
  if (!row || row.value_json == null) return environmentIsStaging();
  return flagValueIsOn(row.value_json);
}

async function homeOrgReady() {
  const now = Date.now();
  if (readyCache && now - readyCache.at < 15000) return readyCache.value;
  let value = false;
  try {
    if (await isHomeOrgEnabled()) {
      const [[contactCol]] = await db.query(
        `SELECT 1 AS ok FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'contacts' AND COLUMN_NAME = 'home_org_id'`
      );
      const [[directoryCol]] = await db.query(
        `SELECT 1 AS ok FROM information_schema.COLUMNS
          WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'partner_profiles' AND COLUMN_NAME = 'is_public'`
      );
      value = !!contactCol && !!directoryCol;
    }
  } catch (_err) {
    value = false;
  }
  readyCache = { at: now, value };
  return value;
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function looksLikeBankValue(text) {
  if (text == null || text === '') return false;
  const raw = String(text);
  if (BANK_KEY.test(raw)) return true;
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 8;
}

function assertNoBankFields(body) {
  if (!body || typeof body !== 'object') return;
  for (const [key, value] of Object.entries(body)) {
    if (BANK_KEY.test(key)) {
      throw httpError(400, 'Bank account and routing numbers are not stored in Kingdom Connections.');
    }
    if (key === 'payment_method_note' && looksLikeBankValue(value)) {
      throw httpError(400, 'Payment method note cannot include a bank account or routing number. Use a note such as "Check" or "Paid outside the app".');
    }
  }
}

function partnerTagName(orgName) {
  const name = String(orgName || '').trim().replace(/\s+/g, ' ');
  return (PARTNER_TAG_PREFIX + name).slice(0, 64);
}

function slugify(name) {
  const slug = String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return slug || 'partner';
}

function generateCode(length = 8) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function sameId(a, b) {
  const left = a == null || a === '' ? null : Number(a);
  const right = b == null || b === '' ? null : Number(b);
  return left === right;
}

function linkIsOpen(link, now = new Date()) {
  if (!link || Number(link.is_active) !== 1) return false;
  if (!link.expires_at) return true;
  const stamp = new Date(String(link.expires_at).replace(' ', 'T') + (String(link.expires_at).endsWith('Z') ? '' : 'Z'));
  if (Number.isNaN(stamp.getTime())) return false;
  return stamp.getTime() > now.getTime();
}

async function withTx(fn) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn((sql, params) => conn.query(sql, params));
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch (_e) { /* already failing */ }
    throw err;
  } finally {
    conn.release();
  }
}

async function syncPartnerTag(q, contactId, orgName) {
  const desired = orgName ? partnerTagName(orgName) : null;
  const [existing] = await q(
    `SELECT t.id, t.name
       FROM tags t
       JOIN contact_tags ct ON ct.tag_id = t.id
      WHERE ct.contact_id = :id AND t.name LIKE 'Partner: %'`,
    { id: contactId }
  );
  for (const tag of existing) {
    if (tag.name !== desired) {
      await q(
        'DELETE FROM contact_tags WHERE contact_id = :id AND tag_id = :tagId',
        { id: contactId, tagId: tag.id }
      );
    }
  }
  if (!desired) return null;
  if (existing.some((tag) => tag.name === desired)) {
    return existing.find((tag) => tag.name === desired).id;
  }
  let tagId;
  const [[found]] = await q('SELECT id FROM tags WHERE name = :name', { name: desired });
  if (found) {
    tagId = found.id;
  } else {
    try {
      const [ins] = await q(
        `INSERT INTO tags (name, color, description)
         VALUES (:name, '#2E6B4F', 'Members whose Home Org is this Kingdom Partner')`,
        { name: desired }
      );
      tagId = ins.insertId;
    } catch (err) {
      if (err.code !== 'ER_DUP_ENTRY') throw err;
      const [[again]] = await q('SELECT id FROM tags WHERE name = :name', { name: desired });
      tagId = again.id;
    }
  }
  await q(
    'INSERT IGNORE INTO contact_tags (contact_id, tag_id) VALUES (:id, :tagId)',
    { id: contactId, tagId }
  );
  return tagId;
}

async function assignHomeOrg({
  contactId,
  homeOrgId,
  source,
  reason = null,
  userId = null,
  scopeIds = null,
  mode = 'set',
  linkId = null,
  countUse = false,
}) {
  if (!SOURCES.includes(source)) throw httpError(400, 'Invalid Home Org source');
  const toId = homeOrgId == null || homeOrgId === '' ? null : Number(homeOrgId);
  if (toId != null && (!Number.isInteger(toId) || toId <= 0)) throw httpError(400, 'Invalid Home Org');

  const result = await withTx(async (q) => {
    const [[contact]] = await q(
      'SELECT id, organization_id, home_org_id, owner_id FROM contacts WHERE id = :id',
      { id: contactId }
    );
    if (!contact) throw httpError(404, 'Contact not found');
    if (scopeIds !== null && !scopeIds.includes(contact.owner_id)) throw httpError(403, 'Forbidden');

    const fromId = contact.home_org_id == null ? null : Number(contact.home_org_id);
    let toName = null;
    if (toId != null) {
      const [[partner]] = await q(
        `SELECT pp.organization_id, pp.status, o.name
           FROM partner_profiles pp
           JOIN organizations o ON o.id = pp.organization_id
          WHERE pp.organization_id = :id`,
        { id: toId }
      );
      if (!partner) throw httpError(400, 'That organization is not a Kingdom Partner');
      if (!ASSIGNABLE_STATUSES.has(partner.status)) {
        throw httpError(400, 'Home Org can be set only for an active or paused Kingdom Partner');
      }
      toName = partner.name;
    }

    if (mode === 'if_empty' && fromId != null && fromId !== toId) {
      return {
        changed: false,
        skipped: 'already_assigned',
        contactId: contact.id,
        organizationId: contact.organization_id,
        homeOrgId: fromId,
      };
    }

    if (sameId(fromId, toId)) {
      if (countUse && linkId) {
        await q(
          'UPDATE partner_signup_links SET use_count = use_count + 1 WHERE id = :id',
          { id: linkId }
        );
      }
      return {
        changed: false,
        already: true,
        contactId: contact.id,
        organizationId: contact.organization_id,
        homeOrgId: fromId,
        toName,
      };
    }

    await q(
      `UPDATE contacts
          SET home_org_id = :homeOrgId,
              home_org_set_at = NOW(),
              home_org_source = :source
        WHERE id = :id`,
      { homeOrgId: toId, source, id: contact.id }
    );
    await q(
      `INSERT INTO home_org_history
         (contact_id, from_org_id, to_org_id, changed_by, source, reason)
       VALUES (:contactId, :fromOrgId, :toOrgId, :changedBy, :source, :reason)`,
      {
        contactId: contact.id,
        fromOrgId: fromId,
        toOrgId: toId,
        changedBy: userId || null,
        source,
        reason: reason ? String(reason).slice(0, 500) : null,
      }
    );
    await syncPartnerTag(q, contact.id, toName);
    if (countUse && linkId) {
      await q(
        'UPDATE partner_signup_links SET use_count = use_count + 1 WHERE id = :id',
        { id: linkId }
      );
    }
    return {
      changed: true,
      contactId: contact.id,
      organizationId: contact.organization_id,
      fromOrgId: fromId,
      toOrgId: toId,
      toName,
      source,
    };
  });

  if (result.changed) {
    const label = result.toName || KINGDOM_DIRECT;
    await logActivity({
      userId: userId || null,
      entityType: 'contact',
      entityId: result.contactId,
      action: 'home_org_changed',
      description: `Home Org set to ${label}`,
      meta: {
        from_org_id: result.fromOrgId,
        to_org_id: result.toOrgId,
        source,
        reason: reason || null,
      },
    });
    if (result.toOrgId) {
      await logActivity({
        userId: userId || null,
        entityType: 'organization',
        entityId: result.toOrgId,
        action: 'home_org_member_assigned',
        description: `Contact #${result.contactId} Home Org set to this Kingdom Partner`,
        meta: { contact_id: result.contactId, source },
      });
    }
    if (result.fromOrgId) {
      await logActivity({
        userId: userId || null,
        entityType: 'organization',
        entityId: result.fromOrgId,
        action: 'home_org_member_removed',
        description: `Contact #${result.contactId} Home Org moved away from this Kingdom Partner`,
        meta: { contact_id: result.contactId, source, to_org_id: result.toOrgId },
      });
    }
  }
  return result;
}

async function findProfileBySlug(slug) {
  const [[row]] = await db.query(
    `SELECT pp.organization_id, pp.status, pp.slug, pp.signup_code, o.name
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE pp.slug = :slug
      LIMIT 1`,
    { slug }
  );
  return row || null;
}

async function findLinkByCode(code) {
  const [[row]] = await db.query(
    `SELECT l.id, l.organization_id, l.code, l.is_active, l.expires_at, l.default_tier_id,
            pp.status, pp.slug, o.name, t.slug AS default_tier_slug
       FROM partner_signup_links l
       JOIN partner_profiles pp ON pp.organization_id = l.organization_id
       JOIN organizations o ON o.id = l.organization_id
       LEFT JOIN membership_tiers t ON t.id = l.default_tier_id
      WHERE l.code = :code
      LIMIT 1`,
    { code }
  );
  return row || null;
}

async function findProfileBySignupCode(code) {
  const [[row]] = await db.query(
    `SELECT pp.organization_id, pp.status, pp.slug, pp.signup_code, o.name
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE pp.signup_code = :code
      LIMIT 1`,
    { code }
  );
  return row || null;
}

async function defaultLinkForOrg(organizationId, signupCode) {
  const [[byCode]] = await db.query(
    `SELECT l.id, l.is_active, l.expires_at, l.default_tier_id, t.slug AS default_tier_slug
       FROM partner_signup_links l
       LEFT JOIN membership_tiers t ON t.id = l.default_tier_id
      WHERE l.organization_id = :organizationId AND l.code = :code
      LIMIT 1`,
    { organizationId, code: signupCode }
  );
  if (byCode) return byCode;
  const [[oldest]] = await db.query(
    `SELECT l.id, l.is_active, l.expires_at, l.default_tier_id, t.slug AS default_tier_slug
       FROM partner_signup_links l
       LEFT JOIN membership_tiers t ON t.id = l.default_tier_id
      WHERE l.organization_id = :organizationId
      ORDER BY l.id ASC
      LIMIT 1`,
    { organizationId }
  );
  return oldest || null;
}

function inactiveReason(status, link) {
  if (status !== 'active') return 'inactive';
  if (!link) return 'inactive';
  if (Number(link.is_active) !== 1) return 'inactive';
  if (!linkIsOpen(link)) return 'expired';
  return null;
}

async function resolveSignupRef({ partner, code }) {
  const partnerRef = partner != null ? String(partner).trim() : '';
  const codeRef = code != null ? String(code).trim() : '';
  if (partnerRef) {
    const profile = await findProfileBySlug(partnerRef);
    if (profile) {
      const link = await defaultLinkForOrg(profile.organization_id, profile.signup_code);
      const reason = inactiveReason(profile.status, link);
      if (reason) return { ok: false, reason };
      return {
        ok: true,
        organizationId: profile.organization_id,
        name: profile.name,
        slug: profile.slug,
        source: 'signup_link',
        linkId: link.id,
        defaultTierSlug: link.default_tier_slug || null,
      };
    }
  }
  const codeValue = codeRef || partnerRef;
  if (!codeValue) return { ok: false, reason: 'absent' };
  const link = await findLinkByCode(codeValue);
  if (link) {
    const reason = inactiveReason(link.status, link);
    if (reason) return { ok: false, reason };
    return {
      ok: true,
      organizationId: link.organization_id,
      name: link.name,
      slug: link.slug,
      source: 'code',
      linkId: link.id,
      defaultTierSlug: link.default_tier_slug || null,
    };
  }
  const profile = await findProfileBySignupCode(codeValue);
  if (!profile) return { ok: false, reason: 'not_found' };
  const fallback = await defaultLinkForOrg(profile.organization_id, profile.signup_code);
  const reason = inactiveReason(profile.status, fallback);
  if (reason) return { ok: false, reason };
  return {
    ok: true,
    organizationId: profile.organization_id,
    name: profile.name,
    slug: profile.slug,
    source: 'code',
    linkId: fallback.id,
    defaultTierSlug: fallback.default_tier_slug || null,
  };
}

function signupResult(assigned, source) {
  return {
    applied: !!assigned.changed,
    reason: assigned.skipped || (assigned.changed ? 'set' : 'already_set'),
    organizationId: assigned.organizationId,
    homeOrgId: assigned.changed ? assigned.toOrgId : assigned.homeOrgId,
    source,
  };
}

async function applyResolvedSignup({ contactId, resolved, userId }) {
  const assigned = await assignHomeOrg({
    contactId,
    homeOrgId: resolved.organizationId,
    source: resolved.source,
    reason: resolved.source === 'code' ? 'Signed up with partner code' : 'Signed up with partner link',
    userId,
    mode: 'if_empty',
    linkId: resolved.linkId,
    countUse: true,
  });
  return signupResult(assigned, resolved.source);
}

async function findDefaultHomeOrg() {
  const [rows] = await db.query(
    `SELECT /* default-home-org */ pp.organization_id, pp.status, pp.slug, o.name
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE pp.is_default_home_org = 1
      ORDER BY pp.organization_id ASC
      LIMIT 5`,
    {}
  );
  return (rows || []).find((row) => row.status === 'active') || null;
}

async function applyDefaultHomeOrg({ contactId, userId }) {
  const org = await findDefaultHomeOrg();
  if (!org) return { applied: false, reason: 'no_default' };
  const assigned = await assignHomeOrg({
    contactId,
    homeOrgId: org.organization_id,
    source: 'default_org',
    reason: 'Signed up without choosing a sponsor',
    userId,
    mode: 'if_empty',
  });
  return signupResult(assigned, 'default_org');
}

async function applyChosenSponsor({ contactId, slug, partner, code, userId }) {
  const profile = await findProfileBySlug(slug);
  if (!profile) return { applied: false, reason: 'not_found' };
  if (profile.status !== 'active') return { applied: false, reason: 'inactive' };
  const partnerRef = partner != null ? String(partner).trim() : '';
  const codeRef = code != null ? String(code).trim() : '';
  if (partnerRef || codeRef) {
    const linked = await resolveSignupRef({ partner: partnerRef, code: codeRef });
    if (linked.ok && Number(linked.organizationId) === Number(profile.organization_id)) {
      return applyResolvedSignup({ contactId, resolved: linked, userId });
    }
  }
  const assigned = await assignHomeOrg({
    contactId,
    homeOrgId: profile.organization_id,
    source: 'self_select',
    reason: 'Chose this sponsor on the join form',
    userId,
    mode: 'if_empty',
  });
  return signupResult(assigned, 'self_select');
}

// Portal register and the Give widget share this. A missing sponsor key keeps
// the Phase 1 link/code path. An empty string is the picker left blank.
function buildRegistrationAttribution(body) {
  if (!body || typeof body !== 'object') return null;
  const sponsorSent = Object.prototype.hasOwnProperty.call(body, 'sponsor');
  const partner = body.partner == null || String(body.partner).trim() === '' ? null : String(body.partner).trim();
  const code = body.code == null || String(body.code).trim() === '' ? null : String(body.code).trim();
  if (!sponsorSent && !partner && !code) return null;
  const input = { partner, code };
  if (sponsorSent) input.sponsor = body.sponsor;
  return input;
}

// sponsor === undefined keeps the Phase 1 link/code path.
// sponsor === '' is an explicit empty picker: use the configured default Home Org.
// sponsor === '<slug>' is the member's choice and wins over the link.
async function attributeSignup({ contactId, partner, code, sponsor, userId = null }) {
  const partnerRef = partner != null ? String(partner).trim() : '';
  const codeRef = code != null ? String(code).trim() : '';
  const sponsorSent = sponsor !== undefined;
  if (!partnerRef && !codeRef && !sponsorSent) return { applied: false, reason: 'absent' };
  if (!(await homeOrgReady())) return { applied: false, reason: 'disabled' };
  if (sponsorSent) {
    const sponsorRef = sponsor == null || typeof sponsor === 'object'
      ? ''
      : String(sponsor).trim().slice(0, 80);
    if (!sponsorRef) return applyDefaultHomeOrg({ contactId, userId });
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(sponsorRef)) {
      return { applied: false, reason: 'not_found' };
    }
    return applyChosenSponsor({ contactId, slug: sponsorRef, partner: partnerRef, code: codeRef, userId });
  }
  const resolved = await resolveSignupRef({ partner: partnerRef, code: codeRef });
  if (!resolved.ok) return { applied: false, reason: resolved.reason };
  return applyResolvedSignup({ contactId, resolved, userId });
}

function likeContains(raw) {
  const text = String(raw || '').trim().slice(0, 80);
  if (!text) return null;
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

async function listPublicSponsorOptions({ q } = {}) {
  const params = {};
  let search = '';
  const like = likeContains(q);
  if (like) {
    search = " AND (o.name LIKE :q OR o.city LIKE :q OR pp.slug LIKE :q) ESCAPE '\\\\'";
    params.q = like;
  }
  const [rows] = await db.query(
    `SELECT /* public-sponsor-options */ o.name, o.city, pp.slug
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE pp.status = 'active'${search}
      ORDER BY o.name ASC
      LIMIT 500`,
    params
  );
  return (rows || []).map((row) => ({
    name: row.name,
    slug: row.slug,
    city: row.city || null,
  }));
}

async function listPublicSponsors({ q } = {}) {
  const params = {};
  let search = '';
  const like = likeContains(q);
  if (like) {
    search = " AND (o.name LIKE :q OR o.city LIKE :q OR pp.public_description LIKE :q) ESCAPE '\\\\'";
    params.q = like;
  }
  const [rows] = await db.query(
    `SELECT /* public-sponsor-directory */ o.name, o.city, pp.public_description, pp.logo_url, pp.slug
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE pp.status = 'active' AND pp.is_public = 1${search}
      ORDER BY o.name ASC
      LIMIT 500`,
    params
  );
  return (rows || []).map((row) => ({
    name: row.name,
    city: row.city || null,
    description: row.public_description || null,
    logo_url: row.logo_url || null,
    signup_path: `/join?partner=${encodeURIComponent(row.slug)}`,
  }));
}

const DIRECT_LABELS = new Set(['', 'kingdom direct', 'direct', 'none', 'null', '-']);

async function resolveImportHomeOrg(raw) {
  const text = String(raw ?? '').trim();
  if (DIRECT_LABELS.has(text.toLowerCase())) {
    return { ok: true, empty: true, organizationId: null, name: KINGDOM_DIRECT };
  }
  const link = await findLinkByCode(text);
  if (link && ASSIGNABLE_STATUSES.has(link.status)) {
    return { ok: true, empty: false, organizationId: link.organization_id, name: link.name };
  }
  const byCode = await findProfileBySignupCode(text);
  if (byCode && ASSIGNABLE_STATUSES.has(byCode.status)) {
    return { ok: true, empty: false, organizationId: byCode.organization_id, name: byCode.name };
  }
  const bySlug = await findProfileBySlug(text);
  if (bySlug && ASSIGNABLE_STATUSES.has(bySlug.status)) {
    return { ok: true, empty: false, organizationId: bySlug.organization_id, name: bySlug.name };
  }
  const [byName] = await db.query(
    `SELECT pp.organization_id, pp.status, o.name
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE LOWER(o.name) = LOWER(:text) AND pp.status IN ('active', 'paused')`,
    { text }
  );
  if (byName.length > 1) return { ok: false, error: `More than one Kingdom Partner is named "${text}"` };
  if (byName.length === 1) {
    return { ok: true, empty: false, organizationId: byName[0].organization_id, name: byName[0].name };
  }
  return { ok: false, error: `No Kingdom Partner matches "${text}"` };
}

async function listHistory(contactId) {
  const [rows] = await db.query(
    `SELECT h.id, h.contact_id, h.from_org_id, h.to_org_id, h.changed_by, h.source, h.reason, h.changed_at,
            fo.name AS from_org_name, too.name AS to_org_name,
            CONCAT_WS(' ', u.first_name, u.last_name) AS changed_by_name
       FROM home_org_history h
       LEFT JOIN organizations fo ON fo.id = h.from_org_id
       LEFT JOIN organizations too ON too.id = h.to_org_id
       LEFT JOIN users u ON u.id = h.changed_by
      WHERE h.contact_id = :id
      ORDER BY h.changed_at DESC, h.id DESC
      LIMIT 100`,
    { id: contactId }
  );
  return rows;
}

async function uniqueSlug(base, exceptOrgId = null) {
  let candidate = slugify(base);
  for (let n = 0; n < 50; n++) {
    const trySlug = n === 0 ? candidate : `${candidate}-${n + 1}`.slice(0, 80);
    const [[row]] = await db.query(
      'SELECT organization_id FROM partner_profiles WHERE slug = :slug',
      { slug: trySlug }
    );
    if (!row || sameId(row.organization_id, exceptOrgId)) return trySlug;
  }
  throw httpError(409, 'Could not allocate a unique partner slug');
}

async function uniqueCode(exceptOrgId = null) {
  for (let n = 0; n < 8; n++) {
    const code = generateCode(8);
    const [[profile]] = await db.query(
      'SELECT organization_id FROM partner_profiles WHERE signup_code = :code',
      { code }
    );
    const [[link]] = await db.query(
      'SELECT organization_id FROM partner_signup_links WHERE code = :code',
      { code }
    );
    const profileClash = profile && !sameId(profile.organization_id, exceptOrgId);
    const linkClash = link && !sameId(link.organization_id, exceptOrgId);
    if (!profileClash && !linkClash) return code;
  }
  throw httpError(409, 'Could not allocate a unique signup code');
}

function cleanDate(value) {
  if (value == null || value === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) throw httpError(400, 'Dates must be YYYY-MM-DD');
  return String(value);
}

function cleanPublicDescription(value) {
  if (value == null || String(value).trim() === '') return null;
  const text = String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 500);
  return text || null;
}

function cleanLogoUrl(value) {
  if (value == null || String(value).trim() === '') return null;
  const raw = String(value).trim().slice(0, 500);
  if (/^\/(?!\/)/.test(raw)) return raw;
  let parsed;
  try { parsed = new URL(raw); } catch {
    throw httpError(400, 'Logo must be an https URL or a path on this site.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw httpError(400, 'Logo must be an https URL or a path on this site.');
  }
  return raw;
}

async function clearOtherDefaultHomeOrgs(organizationId) {
  await db.query(
    `UPDATE partner_profiles
        SET is_default_home_org = 0
      WHERE is_default_home_org = 1 AND organization_id <> :id`,
    { id: organizationId }
  );
}

async function resolveCardEditor(value) {
  if (value === undefined) return undefined;
  if (value == null || value === '') return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Card editor contact was not found');
  const [[row]] = await db.query('SELECT id FROM contacts WHERE id = :id', { id });
  if (!row) throw httpError(400, 'Card editor contact was not found');
  return id;
}

async function savePartnerProfile({ organizationId, body, userId }) {
  assertNoBankFields(body || {});
  const [[org]] = await db.query(
    'SELECT id, name, owner_id FROM organizations WHERE id = :id',
    { id: organizationId }
  );
  if (!org) throw httpError(404, 'Organization not found');

  const [[existing]] = await db.query(
    'SELECT * FROM partner_profiles WHERE organization_id = :id',
    { id: organizationId }
  );

  if (!existing) {
    const slug = body.slug ? String(body.slug).trim() : await uniqueSlug(org.name);
    const signupCode = body.signup_code ? String(body.signup_code).trim() : await uniqueCode();
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw httpError(400, 'Slug must be lowercase letters, numbers, and hyphens');
    if (!/^[A-Za-z0-9-]{4,32}$/.test(signupCode)) throw httpError(400, 'Signup code must be 4-32 letters, numbers, or hyphens');
    const status = body.status || 'invited';
    const isDefault = body.is_default_home_org ? 1 : 0;
    await db.query(
      `INSERT INTO partner_profiles
         (organization_id, status, slug, signup_code, program_start_date, requires_review,
          primary_contact_id, primary_contact_name, primary_contact_title,
          agreement_signed_at, w9_received_at, payment_method_note,
          is_public, public_description, logo_url, is_default_home_org, card_editor_contact_id)
       VALUES
         (:organizationId, :status, :slug, :signupCode, :programStart, :requiresReview,
          :primaryContactId, :primaryContactName, :primaryContactTitle,
          :agreementSignedAt, :w9ReceivedAt, :paymentMethodNote,
          :isPublic, :publicDescription, :logoUrl, :isDefault, :cardEditorId)`,
      {
        organizationId,
        status,
        slug,
        signupCode,
        programStart: cleanDate(body.program_start_date),
        requiresReview: body.requires_review === false ? 0 : 1,
        primaryContactId: body.primary_contact_id || null,
        primaryContactName: body.primary_contact_name || null,
        primaryContactTitle: body.primary_contact_title || null,
        agreementSignedAt: cleanDate(body.agreement_signed_at),
        w9ReceivedAt: cleanDate(body.w9_received_at),
        paymentMethodNote: body.payment_method_note || null,
        isPublic: body.is_public ? 1 : 0,
        publicDescription: cleanPublicDescription(body.public_description),
        logoUrl: cleanLogoUrl(body.logo_url),
        isDefault,
        cardEditorId: (await resolveCardEditor(body.card_editor_contact_id)) ?? null,
      }
    );
    if (isDefault) await clearOtherDefaultHomeOrgs(organizationId);
    await db.query(
      `INSERT INTO partner_signup_links (organization_id, code, label, is_active)
       VALUES (:organizationId, :code, 'Default', 1)`,
      { organizationId, code: signupCode }
    );
    await logActivity({
      userId: userId || null,
      entityType: 'organization',
      entityId: organizationId,
      action: 'partner_profile_created',
      description: `Kingdom Partner profile created for ${org.name}`,
      meta: { slug, status },
    });
    return getPartner(organizationId);
  }

  const cardEditorId = body.card_editor_contact_id !== undefined
    ? await resolveCardEditor(body.card_editor_contact_id)
    : (existing.card_editor_contact_id ?? null);
  const next = {
    status: body.status || existing.status,
    slug: body.slug != null ? String(body.slug).trim() : existing.slug,
    signup_code: body.signup_code != null ? String(body.signup_code).trim() : existing.signup_code,
    program_start_date: body.program_start_date !== undefined ? cleanDate(body.program_start_date) : existing.program_start_date,
    requires_review: body.requires_review === undefined ? existing.requires_review : (body.requires_review ? 1 : 0),
    primary_contact_id: body.primary_contact_id !== undefined ? (body.primary_contact_id || null) : existing.primary_contact_id,
    primary_contact_name: body.primary_contact_name !== undefined ? (body.primary_contact_name || null) : existing.primary_contact_name,
    primary_contact_title: body.primary_contact_title !== undefined ? (body.primary_contact_title || null) : existing.primary_contact_title,
    agreement_signed_at: body.agreement_signed_at !== undefined ? cleanDate(body.agreement_signed_at) : existing.agreement_signed_at,
    w9_received_at: body.w9_received_at !== undefined ? cleanDate(body.w9_received_at) : existing.w9_received_at,
    payment_method_note: body.payment_method_note !== undefined ? (body.payment_method_note || null) : existing.payment_method_note,
    is_public: body.is_public === undefined ? existing.is_public : (body.is_public ? 1 : 0),
    public_description: body.public_description !== undefined ? cleanPublicDescription(body.public_description) : existing.public_description,
    logo_url: body.logo_url !== undefined ? cleanLogoUrl(body.logo_url) : existing.logo_url,
    is_default_home_org: body.is_default_home_org === undefined ? existing.is_default_home_org : (body.is_default_home_org ? 1 : 0),
    card_editor_contact_id: cardEditorId,
  };
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(next.slug)) throw httpError(400, 'Slug must be lowercase letters, numbers, and hyphens');
  if (!/^[A-Za-z0-9-]{4,32}$/.test(next.signup_code)) throw httpError(400, 'Signup code must be 4-32 letters, numbers, or hyphens');
  const [[slugOwner]] = await db.query(
    'SELECT organization_id FROM partner_profiles WHERE slug = :slug AND organization_id <> :id',
    { slug: next.slug, id: organizationId }
  );
  if (slugOwner) throw httpError(409, 'That slug is already used by another Kingdom Partner');
  const [[codeOwner]] = await db.query(
    'SELECT organization_id FROM partner_profiles WHERE signup_code = :code AND organization_id <> :id',
    { code: next.signup_code, id: organizationId }
  );
  if (codeOwner) throw httpError(409, 'That signup code is already used by another Kingdom Partner');

  await db.query(
    `UPDATE partner_profiles
        SET status = :status, slug = :slug, signup_code = :signupCode,
            program_start_date = :programStart, requires_review = :requiresReview,
            primary_contact_id = :primaryContactId, primary_contact_name = :primaryContactName,
            primary_contact_title = :primaryContactTitle, agreement_signed_at = :agreementSignedAt,
            w9_received_at = :w9ReceivedAt, payment_method_note = :paymentMethodNote,
            is_public = :isPublic, public_description = :publicDescription,
            logo_url = :logoUrl, is_default_home_org = :isDefault,
            card_editor_contact_id = :cardEditorId
      WHERE organization_id = :id`,
    {
      id: organizationId,
      status: next.status,
      slug: next.slug,
      signupCode: next.signup_code,
      programStart: next.program_start_date,
      requiresReview: next.requires_review,
      primaryContactId: next.primary_contact_id,
      primaryContactName: next.primary_contact_name,
      primaryContactTitle: next.primary_contact_title,
      agreementSignedAt: next.agreement_signed_at,
      w9ReceivedAt: next.w9_received_at,
      paymentMethodNote: next.payment_method_note,
      isPublic: next.is_public ? 1 : 0,
      publicDescription: next.public_description || null,
      logoUrl: next.logo_url || null,
      isDefault: next.is_default_home_org ? 1 : 0,
      cardEditorId: next.card_editor_contact_id,
    }
  );
  if (next.is_default_home_org) await clearOtherDefaultHomeOrgs(organizationId);
  await logActivity({
    userId: userId || null,
    entityType: 'organization',
    entityId: organizationId,
    action: 'partner_profile_updated',
    description: `Kingdom Partner profile updated for ${org.name}`,
    meta: { slug: next.slug, status: next.status },
  });
  return getPartner(organizationId);
}

async function getPartner(organizationId) {
  const [[profile]] = await db.query(
    `SELECT pp.*, o.name AS organization_name,
            CONCAT_WS(' ', ec.first_name, ec.last_name) AS effective_card_editor_name,
            ec.email AS effective_card_editor_email
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
       LEFT JOIN contacts ec ON ec.id = COALESCE(pp.card_editor_contact_id, pp.primary_contact_id)
      WHERE pp.organization_id = :id`,
    { id: organizationId }
  );
  if (!profile) return null;
  profile.effective_card_editor_contact_id = profile.card_editor_contact_id || profile.primary_contact_id || null;
  const [links] = await db.query(
    `SELECT l.*, t.name AS default_tier_name, t.slug AS default_tier_slug
       FROM partner_signup_links l
       LEFT JOIN membership_tiers t ON t.id = l.default_tier_id
      WHERE l.organization_id = :id
      ORDER BY l.id ASC`,
    { id: organizationId }
  );
  return {
    profile,
    links,
    join_path: `/join?partner=${encodeURIComponent(profile.slug)}`,
  };
}

async function createSignupLink({ organizationId, body, userId }) {
  const [[profile]] = await db.query(
    'SELECT organization_id, slug FROM partner_profiles WHERE organization_id = :id',
    { id: organizationId }
  );
  if (!profile) throw httpError(404, 'This organization is not a Kingdom Partner yet');
  const label = String(body.label || '').trim();
  if (!label) throw httpError(400, 'Label is required');
  const code = body.code ? String(body.code).trim() : await uniqueCode();
  if (!/^[A-Za-z0-9-]{4,32}$/.test(code)) throw httpError(400, 'Code must be 4-32 letters, numbers, or hyphens');
  const [[taken]] = await db.query(
    'SELECT id FROM partner_signup_links WHERE code = :code',
    { code }
  );
  if (taken) throw httpError(409, 'That code is already in use');
  let defaultTierId = body.default_tier_id || null;
  if (defaultTierId) {
    const [[tier]] = await db.query(
      'SELECT id FROM membership_tiers WHERE id = :id',
      { id: defaultTierId }
    );
    if (!tier) throw httpError(400, 'Default tier was not found');
  }
  const [ins] = await db.query(
    `INSERT INTO partner_signup_links
       (organization_id, code, label, is_active, expires_at, default_tier_id)
     VALUES (:organizationId, :code, :label, :isActive, :expiresAt, :defaultTierId)`,
    {
      organizationId,
      code,
      label: label.slice(0, 120),
      isActive: body.is_active === false ? 0 : 1,
      expiresAt: body.expires_at || null,
      defaultTierId,
    }
  );
  await logActivity({
    userId: userId || null,
    entityType: 'organization',
    entityId: organizationId,
    action: 'partner_signup_link_created',
    description: `Signup link "${label}" created`,
    meta: { link_id: ins.insertId, code },
  });
  return getPartner(organizationId);
}

async function updateSignupLink({ organizationId, linkId, body, userId }) {
  const [[link]] = await db.query(
    'SELECT * FROM partner_signup_links WHERE id = :id AND organization_id = :organizationId',
    { id: linkId, organizationId }
  );
  if (!link) throw httpError(404, 'Signup link not found');
  const isActive = body.is_active === undefined ? link.is_active : (body.is_active ? 1 : 0);
  const label = body.label != null ? String(body.label).trim().slice(0, 120) : link.label;
  const expiresAt = body.expires_at !== undefined ? (body.expires_at || null) : link.expires_at;
  let defaultTierId = body.default_tier_id !== undefined ? (body.default_tier_id || null) : link.default_tier_id;
  if (defaultTierId) {
    const [[tier]] = await db.query('SELECT id FROM membership_tiers WHERE id = :id', { id: defaultTierId });
    if (!tier) throw httpError(400, 'Default tier was not found');
  }
  await db.query(
    `UPDATE partner_signup_links
        SET label = :label, is_active = :isActive, expires_at = :expiresAt, default_tier_id = :defaultTierId
      WHERE id = :id`,
    { id: linkId, label, isActive, expiresAt, defaultTierId }
  );
  await logActivity({
    userId: userId || null,
    entityType: 'organization',
    entityId: Number(organizationId),
    action: 'partner_signup_link_updated',
    description: isActive ? `Signup link "${label}" updated` : `Signup link "${label}" disabled`,
    meta: { link_id: Number(linkId), is_active: !!isActive },
  });
  return getPartner(organizationId);
}

module.exports = {
  FLAG_KEY,
  KINGDOM_DIRECT,
  PARTNER_TAG_PREFIX,
  SOURCES,
  resetHomeOrgCache,
  isHomeOrgEnabled,
  homeOrgReady,
  looksLikeBankValue,
  assertNoBankFields,
  partnerTagName,
  envOverride,
  environmentIsStaging,
  assignHomeOrg,
  attributeSignup,
  buildRegistrationAttribution,
  resolveSignupRef,
  findDefaultHomeOrg,
  listPublicSponsorOptions,
  listPublicSponsors,
  resolveImportHomeOrg,
  listHistory,
  savePartnerProfile,
  getPartner,
  createSignupLink,
  updateSignupLink,
  linkIsOpen,
  cleanLogoUrl,
};
