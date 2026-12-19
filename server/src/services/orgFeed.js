// =============================================================================
// Phase A feed and follow.
//
// A member has one Home Org (contacts.home_org_id) and may follow other
// public Kingdom Partners. A follow does not change Home Org, does not write
// home_org_history, and does not expose that org's members. The member feed
// is published posts from the Home Org, from followed public orgs, and from
// Kingdom Connections (scope global). KC hide wins over the org's published
// flag. Nothing here is one row per member.
// =============================================================================

const { db } = require('../db');

const POST_TYPES = ['prayer', 'class', 'announcement', 'event'];
const CENTRAL_TIME_ZONE = 'America/Chicago';
const LOCATION_MAX = 255;
const ORG_STATUSES = ['published', 'unpublished'];
const IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
const TITLE_MAX = 200;
const BODY_MAX = 8000;
const LINK_MAX = 500;
const FEED_DEFAULT = 20;
const FEED_MAX = 50;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const GLOBAL_SOURCE = 'Kingdom Connections';

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function canAuthorPosts(access) {
  return !!(access && access.ok && access.role === 'admin');
}

function canCreatePosts(access) {
  return !!(access && access.ok && (access.role === 'admin' || access.role === 'viewer'));
}

function feedLimit(raw) {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return FEED_DEFAULT;
  return Math.min(FEED_MAX, n);
}

function stamp(value) {
  let text = String(value == null ? '' : value).trim();
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) text = `${text.slice(0, 10)} ${text.slice(11, 19)}`;
  return text.slice(0, 19);
}

// MySQL DATETIME is UTC (the pool uses timezone Z) and comes back without a zone.
function toIsoUtc(value) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(text)) {
    const dated = new Date(text);
    return Number.isNaN(dated.getTime()) ? text : dated.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const dated = new Date(text.endsWith('Z') ? text : `${text.replace(/Z$/i, '')}Z`);
    return Number.isNaN(dated.getTime()) ? text : dated.toISOString();
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)) {
    const dated = new Date(`${text.slice(0, 19).replace(' ', 'T')}Z`);
    return Number.isNaN(dated.getTime()) ? text : dated.toISOString();
  }
  const dated = new Date(text);
  return Number.isNaN(dated.getTime()) ? text : dated.toISOString();
}

function timeZoneOffsetMs(timeZone, date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  let hour = Number(map.hour);
  if (hour === 24) hour = 0;
  const asUtc = Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day), hour, Number(map.minute), Number(map.second));
  return asUtc - date.getTime();
}

// A wall clock with no zone is America/Chicago. ISO strings that already
// carry Z or an offset are instants and are returned unchanged.
function centralWallToUtc(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value == null ? '' : value).trim();
  if (!text) return null;
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(text)) {
    const dated = new Date(text);
    return Number.isNaN(dated.getTime()) ? null : dated;
  }
  const match = text.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return null;
  const utcGuess = new Date(`${match[1]}T${match[2]}:${match[3]}:${match[4] || '00'}Z`);
  if (Number.isNaN(utcGuess.getTime())) return null;
  const offset = timeZoneOffsetMs(CENTRAL_TIME_ZONE, utcGuess);
  let utc = new Date(utcGuess.getTime() - offset);
  const offset2 = timeZoneOffsetMs(CENTRAL_TIME_ZONE, utc);
  if (offset2 !== offset) utc = new Date(utcGuess.getTime() - offset2);
  return Number.isNaN(utc.getTime()) ? null : utc;
}

function mysqlUtc(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return value.toISOString().slice(0, 19).replace('T', ' ');
  }
  const iso = toIsoUtc(value);
  const dated = new Date(iso);
  if (Number.isNaN(dated.getTime())) return null;
  return dated.toISOString().slice(0, 19).replace('T', ' ');
}

function readCentralDateTime(value, label, { required = false } = {}) {
  if (value == null || String(value).trim() === '') {
    if (required) throw httpError(400, `${label} is required.`);
    return null;
  }
  const dated = centralWallToUtc(value);
  if (!dated) throw httpError(400, `${label} must be a Central Time date and time.`);
  return dated;
}

function eventEndInstant(row) {
  const raw = row?.event_ends_at || row?.event_starts_at;
  if (!raw) return null;
  const dated = new Date(toIsoUtc(raw));
  return Number.isNaN(dated.getTime()) ? null : dated;
}

function isEventPast(row, now = new Date()) {
  const end = eventEndInstant(row);
  if (!end) return false;
  return end.getTime() <= now.getTime();
}

function sanitizeLocation(value) {
  if (value == null || String(value).trim() === '') return null;
  const text = String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (text.length > LOCATION_MAX) throw httpError(400, `Location must be ${LOCATION_MAX} characters or fewer.`);
  return text;
}

function itemKind(row) {
  if (!row) return 'post';
  if (row.item_kind === 'prayer_request' || row.post_type === 'prayer_request') return 'prayer_request';
  return 'post';
}

function kindRank(row) {
  return itemKind(row) === 'prayer_request' ? 0 : 1;
}

function encodeCursor(row) {
  const base = `${stamp(row.published_at)}|${Number(row.id)}`;
  const body = itemKind(row) === 'prayer_request' ? `${base}|r` : base;
  return Buffer.from(body, 'utf8').toString('base64url');
}

function decodeCursor(raw) {
  if (raw == null || raw === '') return null;
  let text = '';
  try {
    text = Buffer.from(String(raw), 'base64url').toString('utf8');
  } catch (_err) {
    return null;
  }
  const match = text.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\|(\d+)(?:\|([pr]))?$/);
  if (!match) return null;
  return { t: match[1], id: Number(match[2]), kind: match[3] === 'r' ? 'prayer_request' : 'post' };
}

function readCursor(raw) {
  if (raw == null || raw === '') return null;
  const decoded = decodeCursor(raw);
  if (!decoded) throw httpError(400, 'Invalid cursor');
  return decoded;
}

function readPostType(raw) {
  if (raw == null || raw === '') return null;
  const type = String(raw);
  if (!POST_TYPES.includes(type)) throw httpError(400, 'Type must be prayer, class, announcement, or event.');
  return type;
}

function readFeedType(raw) {
  if (raw == null || raw === '') return null;
  if (String(raw) === 'prayer_request') return 'prayer_request';
  return readPostType(raw);
}

function assertSlug(raw) {
  const slug = String(raw || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug) || slug.length > 80) throw httpError(400, 'Unknown sponsor.');
  return slug;
}

function sanitizeTitle(value) {
  const text = String(value == null ? '' : value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (!text) throw httpError(400, 'Title is required');
  if (text.length > TITLE_MAX) throw httpError(400, `Title must be ${TITLE_MAX} characters or fewer.`);
  return text;
}

function sanitizeBody(value) {
  const text = String(value == null ? '' : value)
    .replace(/\r\n/g, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) throw httpError(400, 'Body is required');
  if (text.length > BODY_MAX) throw httpError(400, `Body must be ${BODY_MAX} characters or fewer.`);
  return text;
}

function cleanPostLink(value) {
  if (value == null || String(value).trim() === '') return null;
  const raw = String(value).trim();
  if (raw.length > LINK_MAX) throw httpError(400, `Link must be ${LINK_MAX} characters or fewer.`);
  if (/^\/(?!\/)/.test(raw)) return raw;
  let parsed;
  try { parsed = new URL(raw); } catch (_err) {
    throw httpError(400, 'Link must be an http(s) URL or a path on this site.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw httpError(400, 'Link must be an http(s) URL or a path on this site.');
  }
  return raw;
}

function assertPostImage({ size, detectedMime }) {
  const bytes = Number(size || 0);
  if (!bytes) throw httpError(400, 'Empty upload');
  if (bytes > IMAGE_MAX_BYTES) throw httpError(400, 'Image must be 8 MB or smaller.');
  if (!IMAGE_MIMES.includes(detectedMime)) {
    throw httpError(400, 'Image must be a JPEG, PNG, WEBP, or GIF.');
  }
}

function audienceForMember({ homeOrgId, followOrgIds }) {
  const home = homeOrgId == null || homeOrgId === '' ? null : Number(homeOrgId);
  const follows = [];
  const seen = new Set();
  for (const id of followOrgIds || []) {
    const n = Number(id);
    if (!n || (home && n === home) || seen.has(n)) continue;
    seen.add(n);
    follows.push(n);
  }
  return { homeOrgId: home || null, followOrgIds: follows };
}

function isHidden(row) {
  return Number(row.kc_hidden) === 1 || row.kc_hidden === true;
}

function isPublished(row) {
  return row.org_status === 'published';
}

function rowVisible(row, audience) {
  if (!row) return false;
  if (itemKind(row) === 'prayer_request') {
    if (isHidden(row)) return false;
    if (row.status && row.status !== 'published') return false;
    if (row.visibility && row.visibility !== 'org_feed') return false;
    if (row.org_status && !isPublished(row)) return false;
    return !!(audience.homeOrgId && Number(row.organization_id) === Number(audience.homeOrgId));
  }
  if (row.moderation_status === 'pending' || row.moderation_status === 'rejected') return false;
  if (!isPublished(row) || isHidden(row)) return false;
  if (row.scope === 'global' || row.organization_id == null) return row.scope === 'global';
  const orgId = Number(row.organization_id);
  const home = !!(audience.homeOrgId && orgId === audience.homeOrgId);
  if (row.post_type === 'class' && Number(row.members_only) === 1) return home;
  if (home) return true;
  if (!audience.followOrgIds.includes(orgId)) return false;
  if (row.is_public != null && Number(row.is_public) !== 1) return false;
  if (row.partner_status && row.partner_status !== 'active') return false;
  return true;
}

function compareNewest(a, b) {
  const ta = stamp(a.published_at);
  const tb = stamp(b.published_at);
  if (ta !== tb) return ta < tb ? 1 : -1;
  const rank = kindRank(b) - kindRank(a);
  if (rank !== 0) return rank;
  return Number(b.id) - Number(a.id);
}

function isStrictlyOlder(row, cursor) {
  const t = stamp(row.published_at);
  if (t < cursor.t) return true;
  if (t > cursor.t) return false;
  const rowRank = kindRank(row);
  const cursorRank = cursor.kind === 'prayer_request' ? 0 : 1;
  if (rowRank !== cursorRank) return rowRank < cursorRank;
  return Number(row.id) < Number(cursor.id);
}

function shapeFeedItem(row) {
  const prayer = itemKind(row) === 'prayer_request';
  const global = !prayer && row.scope === 'global';
  const item = {
    id: Number(row.id),
    item_kind: prayer ? 'prayer_request' : 'post',
    type: row.post_type,
    title: row.title,
    body: row.body,
    image_url: row.image_url || null,
    link_url: row.link_url || null,
    published_at: toIsoUtc(row.published_at),
    source: {
      kind: global ? 'kingdom_connections' : 'organization',
      name: global ? GLOBAL_SOURCE : (row.organization_name || 'Organization'),
      logo_url: global ? null : (row.logo_url || null),
    },
  };
  if (global && row.credit_org_name) item.source.credit = `From ${row.credit_org_name}`;
  if (prayer) {
    item.author_name = row.author_name || 'Member';
    return item;
  }
  item.amen_count = Number(row.amen_count || 0);
  item.amened = !!row.amened;
  item.comment_count = Number(row.comment_count || 0);
  if (row.post_type === 'class') {
    item.members_only = Number(row.members_only) === 1;
    item.progress = row.progress_status || null;
    item.progress_completed_at = toIsoUtc(row.progress_completed_at);
  }
  if (row.post_type === 'event') {
    item.event_starts_at = toIsoUtc(row.event_starts_at);
    item.event_ends_at = toIsoUtc(row.event_ends_at);
    item.event_location = row.event_location || null;
    item.event_past = isEventPast(row);
    item.rsvp = row.rsvp_response || null;
    item.rsvp_counts = {
      yes: Number(row.rsvp_yes || 0),
      maybe: Number(row.rsvp_maybe || 0),
      no: Number(row.rsvp_no || 0),
    };
  }
  return item;
}

function shapeManagedPost(row) {
  const shaped = {
    ...shapeFeedItem(row),
    org_status: row.org_status,
    kc_hidden: isHidden(row),
    scope: row.scope,
    organization_id: row.organization_id == null ? null : Number(row.organization_id),
    created_by: row.created_by == null ? null : Number(row.created_by),
    moderation_status: row.moderation_status || null,
    moderation_note: row.moderation_note || null,
  };
  if (row.post_type === 'class') {
    shaped.started_count = Number(row.started_count || 0);
    shaped.completed_count = Number(row.completed_count || 0);
  }
  return shaped;
}

function composeFeed(rows, audience, { type = null, cursor = null, limit = FEED_DEFAULT } = {}) {
  const seen = new Set();
  const list = [];
  for (const row of rows || []) {
    const id = Number(row.id);
    const key = `${itemKind(row)}:${id}`;
    if (!id || seen.has(key)) continue;
    if (type && row.post_type !== type) continue;
    if (!rowVisible(row, audience)) continue;
    seen.add(key);
    list.push(row);
  }
  list.sort(compareNewest);
  const pageSource = cursor ? list.filter((row) => isStrictlyOlder(row, cursor)) : list;
  const size = feedLimit(limit);
  const page = pageSource.slice(0, size);
  const next = pageSource.length > size ? encodeCursor(page[page.length - 1]) : null;
  return { rows: page.map(shapeFeedItem), next_cursor: next };
}

function followDecision({ partner, homeOrgId, contactId }) {
  if (!contactId) {
    return { ok: false, status: 403, error: 'A contact is required to follow an organization.' };
  }
  if (!partner || Number(partner.is_public) !== 1 || partner.status !== 'active') {
    return { ok: false, status: 400, error: 'You can follow a public Kingdom Partner only.' };
  }
  if (homeOrgId && Number(homeOrgId) === Number(partner.organization_id)) {
    return { ok: false, status: 400, error: 'Your Home Org is already your sponsor. Follow is for other organizations.' };
  }
  return { ok: true };
}

function publicFollowRow(row) {
  return {
    name: row.name,
    slug: row.slug,
    city: row.city || null,
    logo_url: row.logo_url || null,
  };
}

const POST_COLUMNS = `p.id, p.organization_id, p.scope, p.post_type, p.title, p.body,
  p.image_url, p.link_url, p.event_starts_at, p.event_ends_at, p.event_location, p.members_only,
  p.org_status, p.kc_hidden, p.moderation_status, p.moderation_note,
  p.published_at, p.created_by, p.created_at,
  o.name AS organization_name, pp.logo_url, pp.is_public, pp.status AS partner_status`;

function cursorPredicate() {
  return `(:cursorAt IS NULL OR p.published_at < :cursorAt OR (p.published_at = :cursorAt AND :cursorIsPost = 1 AND p.id < :cursorId))`;
}

function typePredicate() {
  return `(:postType IS NULL OR p.post_type = :postType)`;
}

function selectColumns(credit) {
  if (!credit) return POST_COLUMNS;
  return POST_COLUMNS.replace(
    'o.name AS organization_name',
    'p.credit_organization_id, credit_org.name AS credit_org_name, o.name AS organization_name'
  );
}

function creditJoin(credit) {
  return credit ? 'LEFT JOIN organizations credit_org ON credit_org.id = p.credit_organization_id' : '';
}

function branchSql(where, credit) {
  return `SELECT /* member-feed */ ${selectColumns(credit)}
    FROM org_posts p
    LEFT JOIN organizations o ON o.id = p.organization_id
    ${creditJoin(credit)}
    LEFT JOIN partner_profiles pp ON pp.organization_id = p.organization_id
   WHERE p.org_status = 'published' AND p.kc_hidden = 0 AND p.moderation_status IS NULL
     AND ${typePredicate()}
     AND ${cursorPredicate()}
     AND ${where}`;
}

function buildFeedBranches({ homeOrgId, followOrgIds, type, cursor, limit, credit = false }) {
  const size = feedLimit(limit);
  const params = {
    postType: type || null,
    cursorAt: cursor ? cursor.t : null,
    cursorId: cursor ? cursor.id : null,
    cursorIsPost: !cursor || cursor.kind !== 'prayer_request' ? 1 : 0,
  };
  const branches = [{
    sql: `${branchSql("p.scope = 'global'", credit)} ORDER BY p.published_at DESC, p.id DESC LIMIT ${size + 1}`,
    params: { ...params },
  }];
  if (homeOrgId) {
    branches.push({
      sql: `${branchSql('p.scope = \'org\' AND p.organization_id = :homeOrgId', credit)} ORDER BY p.published_at DESC, p.id DESC LIMIT ${size + 1}`,
      params: { ...params, homeOrgId: Number(homeOrgId) },
    });
  }
  const follows = (followOrgIds || []).map(Number).filter((id) => id && id !== Number(homeOrgId));
  if (follows.length) {
    const names = [];
    const followParams = { ...params };
    follows.forEach((id, index) => {
      const key = `follow${index}`;
      names.push(`:${key}`);
      followParams[key] = id;
    });
    branches.push({
      sql: `${branchSql(`p.scope = 'org' AND p.organization_id IN (${names.join(', ')}) AND pp.is_public = 1 AND pp.status = 'active'`, credit)} ORDER BY p.published_at DESC, p.id DESC LIMIT ${size + 1}`,
      params: followParams,
    });
  }
  return { branches, limit: size };
}

async function loadActor(userId) {
  const [[row]] = await db.query(
    `SELECT /* feed-actor */ u.contact_id, c.home_org_id,
            pp.slug AS home_slug, o.name AS home_name
       FROM users u
       LEFT JOIN contacts c ON c.id = u.contact_id
       LEFT JOIN organizations o ON o.id = c.home_org_id
       LEFT JOIN partner_profiles pp ON pp.organization_id = c.home_org_id
      WHERE u.id = :id`,
    { id: userId }
  );
  return {
    contactId: row?.contact_id ? Number(row.contact_id) : null,
    homeOrgId: row?.home_org_id ? Number(row.home_org_id) : null,
    homeSlug: row?.home_slug || null,
    homeName: row?.home_name || null,
  };
}

async function loadFollowIds(contactId) {
  if (!contactId) return [];
  const [rows] = await db.query(
    `SELECT /* member-follow-ids */ f.organization_id
       FROM org_follows f
       JOIN partner_profiles pp ON pp.organization_id = f.organization_id
      WHERE f.contact_id = :contactId
        AND pp.is_public = 1
        AND pp.status = 'active'`,
    { contactId }
  );
  return (rows || []).map((row) => Number(row.organization_id));
}

async function listMemberFeed({ userId, type, cursor, limit }) {
  const kind = readFeedType(type);
  const decoded = readCursor(cursor);
  const actor = await loadActor(userId);
  const followOrgIds = await loadFollowIds(actor.contactId);
  const audience = audienceForMember({ homeOrgId: actor.homeOrgId, followOrgIds });
  const { round9Ready } = require('./orgRound9');
  const { branches, limit: size } = buildFeedBranches({
    homeOrgId: audience.homeOrgId,
    followOrgIds: audience.followOrgIds,
    type: kind,
    cursor: decoded,
    limit,
    credit: await round9Ready(),
  });
  const groups = await Promise.all(branches.map(async (branch) => {
    const [rows] = await db.query(branch.sql, branch.params);
    return rows || [];
  }));
  let prayerRows = [];
  if (audience.homeOrgId && (kind == null || kind === 'prayer_request')) {
    const interactions = require('./orgInteractions');
    prayerRows = await interactions.listFeedPrayers({
      homeOrgId: audience.homeOrgId,
      cursor: decoded,
      limit: size,
    });
  }
  const page = composeFeed(groups.flat().concat(prayerRows), audience, { type: kind, cursor: decoded, limit: size });
  const interactions = require('./orgInteractions');
  await interactions.attachFeedCounts(page.rows, userId);
  const learning = require('./orgLearning');
  await learning.attachMemberFeed(page.rows, userId);
  return {
    rows: page.rows,
    next_cursor: page.next_cursor,
    home_org: actor.homeOrgId ? { name: actor.homeName || null } : null,
  };
}

async function assertStoredImage(url) {
  const cleaned = cleanPostLink(url);
  if (!cleaned) return null;
  const [[row]] = await db.query(
    'SELECT /* feed-image */ id FROM media_files WHERE file_url = :url LIMIT 1',
    { url: cleaned }
  );
  if (!row) throw httpError(400, 'Upload the image before attaching it.');
  return cleaned;
}

function normalizePostInput(body, { partial = false } = {}) {
  const next = {};
  if (!partial || Object.prototype.hasOwnProperty.call(body, 'type')) {
    next.post_type = readPostType(body.type);
    if (!next.post_type) throw httpError(400, 'Type is required');
  }
  if (!partial || Object.prototype.hasOwnProperty.call(body, 'title')) next.title = sanitizeTitle(body.title);
  if (!partial || Object.prototype.hasOwnProperty.call(body, 'body')) next.body = sanitizeBody(body.body);
  if (!partial || Object.prototype.hasOwnProperty.call(body, 'link_url')) next.link_url = cleanPostLink(body.link_url);
  const hasEvent = ['event_starts_at', 'event_ends_at', 'event_location'].some((key) => Object.prototype.hasOwnProperty.call(body, key));
  if (hasEvent || next.post_type === 'event') {
    const starts = readCentralDateTime(body.event_starts_at, 'Event start', { required: next.post_type === 'event' });
    const ends = readCentralDateTime(body.event_ends_at, 'Event end');
    if (starts && ends && ends.getTime() <= starts.getTime()) {
      throw httpError(400, 'Event end must be after the start.');
    }
    next.event_starts_at = starts;
    next.event_ends_at = ends;
    next.event_location = sanitizeLocation(body.event_location);
  }
  if (next.post_type && next.post_type !== 'class') next.members_only = false;
  else if (Object.prototype.hasOwnProperty.call(body, 'members_only')) next.members_only = !!body.members_only;
  if (Object.prototype.hasOwnProperty.call(body, 'org_status')) {
    if (!ORG_STATUSES.includes(body.org_status)) throw httpError(400, 'Status must be published or unpublished.');
    next.org_status = body.org_status;
  }
  return next;
}

function eventColumns(postType, input, scope) {
  const isEvent = postType === 'event';
  return {
    eventStartsAt: isEvent ? mysqlUtc(input.event_starts_at) : null,
    eventEndsAt: isEvent ? mysqlUtc(input.event_ends_at) : null,
    eventLocation: isEvent ? (input.event_location || null) : null,
    membersOnly: postType === 'class' && scope === 'org' && input.members_only ? 1 : 0,
  };
}

async function insertPost({ scope, organizationId, input, imageUrl, userId, moderationStatus = null }) {
  const event = eventColumns(input.post_type, input, scope);
  const [result] = await db.query(
    `INSERT /* org-post-insert */ INTO org_posts
       (organization_id, scope, post_type, title, body, image_url, link_url,
        event_starts_at, event_ends_at, event_location, members_only,
        org_status, kc_hidden, moderation_status, published_at, created_by)
     VALUES
       (:organizationId, :scope, :postType, :title, :body, :imageUrl, :linkUrl,
        :eventStartsAt, :eventEndsAt, :eventLocation, :membersOnly,
        'published', 0, :moderationStatus, NOW(), :userId)`,
    {
      organizationId: organizationId || null,
      scope,
      postType: input.post_type,
      title: input.title,
      body: input.body,
      imageUrl: imageUrl || null,
      linkUrl: input.link_url || null,
      eventStartsAt: event.eventStartsAt,
      eventEndsAt: event.eventEndsAt,
      eventLocation: event.eventLocation,
      membersOnly: event.membersOnly,
      moderationStatus: moderationStatus || null,
      userId,
    }
  );
  return loadPost(result.insertId);
}

async function postQueryParts() {
  const { round9Ready } = require('./orgRound9');
  const credit = await round9Ready();
  return { columns: selectColumns(credit), join: creditJoin(credit) };
}

async function loadPost(id) {
  const parts = await postQueryParts();
  const [[row]] = await db.query(
    `SELECT ${parts.columns}
       FROM org_posts p
       LEFT JOIN organizations o ON o.id = p.organization_id
       ${parts.join}
       LEFT JOIN partner_profiles pp ON pp.organization_id = p.organization_id
      WHERE p.id = :id`,
    { id }
  );
  return row || null;
}

async function listOrgPosts(organizationId, query) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const type = readPostType(query.type);
  const params = { orgId: Number(organizationId), postType: type };
  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM org_posts
      WHERE organization_id = :orgId AND scope = 'org'
        AND (:postType IS NULL OR post_type = :postType)`,
    params
  );
  const parts = await postQueryParts();
  const [rows] = await db.query(
    `SELECT /* org-post-list */ ${parts.columns}
       FROM org_posts p
       LEFT JOIN organizations o ON o.id = p.organization_id
       ${parts.join}
       LEFT JOIN partner_profiles pp ON pp.organization_id = p.organization_id
      WHERE p.organization_id = :orgId AND p.scope = 'org'
        AND (:postType IS NULL OR p.post_type = :postType)
      ORDER BY p.published_at DESC, p.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  const own = (rows || []).filter((row) => Number(row.organization_id) === Number(organizationId));
  const shaped = own.map(shapeManagedPost);
  const learning = require('./orgLearning');
  await learning.attachManagedCounts(shaped, { homeOrgId: Number(organizationId) });
  const library = require('./orgLibrary');
  await library.attachLatest(shaped);
  return {
    rows: shaped,
    page,
    pageSize,
    total: Number(total || 0),
  };
}

async function updateOrgPost(organizationId, postId, input, imageUrl, imageProvided, actor = null) {
  const existing = await loadPost(postId);
  if (!existing || Number(existing.organization_id) !== Number(organizationId) || existing.scope !== 'org') {
    throw httpError(404, 'Post not found');
  }
  if (actor && actor.role === 'viewer' && Number(existing.created_by) !== Number(actor.userId)) {
    throw httpError(403, 'You can edit only your own posts.');
  }
  const orgStatus = input.org_status || existing.org_status;
  const postType = input.post_type || existing.post_type;
  const stored = storedEventFields(postType, input, existing, 'org');
  let moderationStatus = existing.moderation_status || null;
  const wasLive = existing.org_status === 'published' && !existing.moderation_status;
  if (actor && actor.role === 'viewer' && !wasLive && orgStatus === 'published') {
    const interactions = require('./orgInteractions');
    const settings = await interactions.getModerationSettings(organizationId);
    moderationStatus = settings.viewer_post_mode === 'approval' ? 'pending' : null;
  }
  const willBeLive = orgStatus === 'published' && !moderationStatus;
  const republish = willBeLive && !wasLive ? 1 : 0;
  const becamePending = moderationStatus === 'pending' && existing.moderation_status !== 'pending';
  await db.query(
    `UPDATE /* org-post-update */ org_posts
        SET post_type = :postType,
            title = :title,
            body = :body,
            link_url = :linkUrl,
            image_url = :imageUrl,
            event_starts_at = :eventStartsAt,
            event_ends_at = :eventEndsAt,
            event_location = :eventLocation,
            members_only = :membersOnly,
            org_status = :orgStatus,
            moderation_status = :moderationStatus,
            published_at = CASE WHEN :republish = 1 THEN NOW() ELSE published_at END
      WHERE id = :id AND organization_id = :orgId AND scope = 'org'`,
    {
      postType,
      title: input.title || existing.title,
      body: input.body || existing.body,
      linkUrl: Object.prototype.hasOwnProperty.call(input, 'link_url') ? input.link_url : existing.link_url,
      imageUrl: imageProvided ? imageUrl : existing.image_url,
      eventStartsAt: stored.eventStartsAt,
      eventEndsAt: stored.eventEndsAt,
      eventLocation: stored.eventLocation,
      membersOnly: stored.membersOnly,
      orgStatus,
      moderationStatus,
      republish,
      id: Number(postId),
      orgId: Number(organizationId),
    }
  );
  if (becamePending) {
    const notifications = require('./orgNotifications');
    await notifications.onQueueItem({
      organizationId,
      title: 'A post is waiting in your queue',
      excludeUserId: actor && actor.userId,
      entityType: 'org_post',
      entityId: Number(postId),
    });
  }
  return loadPost(postId);
}

async function listStaffPosts(query) {
  const { paging } = require('./orgAccess');
  const { page, pageSize, offset } = paging(query);
  const type = readPostType(query.type);
  const params = { postType: type };
  const where = ['(:postType IS NULL OR p.post_type = :postType)'];
  if (query.organization_id) {
    const orgId = Number(query.organization_id);
    if (Number.isFinite(orgId) && orgId > 0) {
      where.push('p.organization_id = :orgId');
      params.orgId = orgId;
    }
  }
  if (query.scope === 'global' || query.scope === 'org') {
    where.push('p.scope = :scope');
    params.scope = query.scope;
  }
  const whereSql = where.join(' AND ');
  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total
       FROM org_posts p
      WHERE ${whereSql}`,
    params
  );
  const parts = await postQueryParts();
  const [rows] = await db.query(
    `SELECT /* staff-posts */ ${parts.columns}
       FROM org_posts p
       LEFT JOIN organizations o ON o.id = p.organization_id
       ${parts.join}
       LEFT JOIN partner_profiles pp ON pp.organization_id = p.organization_id
      WHERE ${whereSql}
      ORDER BY p.published_at DESC, p.id DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  const shaped = (rows || []).map(shapeManagedPost);
  const learning = require('./orgLearning');
  await learning.attachManagedCounts(shaped);
  return { rows: shaped, page, pageSize, total: Number(total || 0) };
}

function storedEventFields(postType, input, existing, scope) {
  let eventStartsAt = existing.event_starts_at || null;
  let eventEndsAt = existing.event_ends_at || null;
  let eventLocation = existing.event_location || null;
  if (postType !== 'event') {
    eventStartsAt = null;
    eventEndsAt = null;
    eventLocation = null;
  } else if (Object.prototype.hasOwnProperty.call(input, 'event_starts_at')) {
    eventStartsAt = mysqlUtc(input.event_starts_at);
    eventEndsAt = mysqlUtc(input.event_ends_at);
    eventLocation = input.event_location || null;
  }
  let membersOnly = Number(existing.members_only) === 1 ? 1 : 0;
  if (postType !== 'class' || scope !== 'org') membersOnly = 0;
  else if (Object.prototype.hasOwnProperty.call(input, 'members_only')) membersOnly = input.members_only ? 1 : 0;
  return { eventStartsAt, eventEndsAt, eventLocation, membersOnly };
}

async function updateGlobalPost(postId, input, imageUrl, imageProvided) {
  const existing = await loadPost(postId);
  if (!existing || existing.scope !== 'global') throw httpError(404, 'Global post not found');
  const orgStatus = input.org_status || existing.org_status;
  const postType = input.post_type || existing.post_type;
  const stored = storedEventFields(postType, input, existing, 'global');
  const republish = existing.org_status !== 'published' && orgStatus === 'published';
  await db.query(
    `UPDATE /* org-post-global-update */ org_posts
        SET post_type = :postType,
            title = :title,
            body = :body,
            link_url = :linkUrl,
            image_url = :imageUrl,
            event_starts_at = :eventStartsAt,
            event_ends_at = :eventEndsAt,
            event_location = :eventLocation,
            members_only = :membersOnly,
            org_status = :orgStatus,
            published_at = CASE WHEN :republish = 1 THEN NOW() ELSE published_at END
      WHERE id = :id AND scope = 'global'`,
    {
      postType,
      title: input.title || existing.title,
      body: input.body || existing.body,
      linkUrl: Object.prototype.hasOwnProperty.call(input, 'link_url') ? input.link_url : existing.link_url,
      imageUrl: imageProvided ? imageUrl : existing.image_url,
      eventStartsAt: stored.eventStartsAt,
      eventEndsAt: stored.eventEndsAt,
      eventLocation: stored.eventLocation,
      membersOnly: stored.membersOnly,
      orgStatus,
      republish: republish ? 1 : 0,
      id: Number(postId),
    }
  );
  return loadPost(postId);
}

async function setPostHidden(postId, hidden, userId) {
  const existing = await loadPost(postId);
  if (!existing) throw httpError(404, 'Post not found');
  await db.query(
    `UPDATE /* org-post-hide */ org_posts
        SET kc_hidden = :hidden,
            hidden_by = :userId,
            hidden_at = CASE WHEN :hidden = 1 THEN NOW() ELSE NULL END
      WHERE id = :id`,
    { hidden: hidden ? 1 : 0, userId, id: Number(postId) }
  );
  const post = await loadPost(postId);
  return post;
}

async function findPublicPartner(slug) {
  const [[row]] = await db.query(
    `SELECT /* follow-partner */ pp.organization_id, pp.status, pp.is_public, pp.slug,
            pp.logo_url, o.name, o.city
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE pp.slug = :slug`,
    { slug }
  );
  return row || null;
}

async function followOrg({ userId, slug }) {
  const clean = assertSlug(slug);
  const actor = await loadActor(userId);
  const partner = await findPublicPartner(clean);
  const decision = followDecision({ partner, homeOrgId: actor.homeOrgId, contactId: actor.contactId });
  if (!decision.ok) throw httpError(decision.status, decision.error);
  await db.query(
    `INSERT /* follow-insert */ INTO org_follows (contact_id, organization_id)
     VALUES (:contactId, :organizationId)
     ON DUPLICATE KEY UPDATE contact_id = contact_id`,
    { contactId: actor.contactId, organizationId: partner.organization_id }
  );
  return { following: true, slug: partner.slug, name: partner.name };
}

async function unfollowOrg({ userId, slug }) {
  const clean = assertSlug(slug);
  const actor = await loadActor(userId);
  if (!actor.contactId) throw httpError(403, 'A contact is required to follow an organization.');
  const partner = await findPublicPartner(clean);
  if (!partner) throw httpError(404, 'Unknown sponsor.');
  await db.query(
    `DELETE /* follow-delete */ FROM org_follows
      WHERE contact_id = :contactId AND organization_id = :organizationId`,
    { contactId: actor.contactId, organizationId: partner.organization_id }
  );
  return { following: false, slug: partner.slug };
}

async function listFollows(userId, query) {
  const { paging } = require('./orgAccess');
  const actor = await loadActor(userId);
  if (!actor.contactId) {
    return {
      home_org: null,
      rows: [],
      page: 1,
      pageSize: 25,
      total: 0,
    };
  }
  const { page, pageSize, offset } = paging(query, { defaultSize: 50, max: 500 });
  const [[{ total }]] = await db.query(
    `SELECT COUNT(*) AS total FROM org_follows WHERE contact_id = :contactId`,
    { contactId: actor.contactId }
  );
  const [rows] = await db.query(
    `SELECT /* follow-list */ o.name, pp.slug, o.city, pp.logo_url
       FROM org_follows f
       JOIN partner_profiles pp ON pp.organization_id = f.organization_id
       JOIN organizations o ON o.id = f.organization_id
      WHERE f.contact_id = :contactId
      ORDER BY o.name ASC, f.id ASC
      LIMIT ${pageSize} OFFSET ${offset}`,
    { contactId: actor.contactId }
  );
  return {
    home_org: actor.homeOrgId ? { name: actor.homeName, slug: actor.homeSlug } : null,
    rows: (rows || []).map(publicFollowRow),
    page,
    pageSize,
    total: Number(total || 0),
  };
}

async function followerCount(organizationId) {
  const [[row]] = await db.query(
    'SELECT /* org-follower-count */ COUNT(*) AS n FROM org_follows WHERE organization_id = :id',
    { id: organizationId }
  );
  return Number(row?.n || 0);
}

module.exports = {
  POST_TYPES,
  IMAGE_MIMES,
  IMAGE_MAX_BYTES,
  TITLE_MAX,
  BODY_MAX,
  GLOBAL_SOURCE,
  canAuthorPosts,
  canCreatePosts,
  feedLimit,
  toIsoUtc,
  mysqlUtc,
  centralWallToUtc,
  isEventPast,
  stamp,
  encodeCursor,
  decodeCursor,
  readCursor,
  readPostType,
  sanitizeTitle,
  sanitizeBody,
  cleanPostLink,
  assertPostImage,
  assertSlug,
  audienceForMember,
  rowVisible,
  composeFeed,
  followDecision,
  publicFollowRow,
  shapeFeedItem,
  shapeManagedPost,
  buildFeedBranches,
  listMemberFeed,
  normalizePostInput,
  assertStoredImage,
  insertPost,
  loadPost,
  listOrgPosts,
  updateOrgPost,
  listStaffPosts,
  updateGlobalPost,
  setPostHidden,
  followOrg,
  unfollowOrg,
  listFollows,
  followerCount,
  loadActor,
  loadFollowIds,
};
