// =============================================================================
// Who may use a Kingdom Partner's portal tools.
//
// The link is the existing one: users.contact_id → contacts.organization_id.
// That organization must be a Kingdom Partner. Home Org (contacts.home_org_id)
// is the member's sponsor and is not what grants this access.
// An explicit org_portal_roles row wins. With no row, the designated card
// editor (card_editor_contact_id, or the primary contact when that is null)
// is an org admin. Every other linked portal user is a viewer.
// =============================================================================

const CARD_FIELDS = new Set(['public_description', 'logo_url']);
const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function decideOrgAccess(row) {
  if (!row || !row.contact_id || !row.partner_organization_id) {
    return { ok: false, reason: 'not_linked' };
  }
  const designatedId = Number(row.card_editor_contact_id || row.primary_contact_id || 0);
  const isDesignated = designatedId > 0 && Number(row.contact_id) === designatedId;
  const explicit = row.org_role === 'admin' || row.org_role === 'viewer' ? row.org_role : null;
  const role = explicit || (isDesignated ? 'admin' : 'viewer');
  const canManageRoles = role === 'admin';
  const canEditCard = canManageRoles || isDesignated;
  return {
    ok: true,
    organizationId: Number(row.partner_organization_id),
    contactId: Number(row.contact_id),
    role,
    explicitRole: explicit,
    isDesignated,
    canEditCard,
    canManageRoles,
    canView: true,
  };
}

function sponsorSectionVisible(access) {
  return !!(access && access.ok);
}

function pickCardEdit(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw httpError(400, 'Invalid card edit');
  }
  const extra = Object.keys(body).filter((key) => !CARD_FIELDS.has(key));
  if (extra.length) {
    throw httpError(400, 'Only the logo and short description can be changed here.');
  }
  if (!Object.keys(body).length) throw httpError(400, 'Nothing to update');
  return body;
}

function sanitizePlainText(value, max) {
  if (value == null) return null;
  const text = String(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  if (text.length > max) {
    throw httpError(400, `Description must be ${max} characters or fewer.`);
  }
  return text;
}

function assertLogoUpload({ size, detectedMime }) {
  const bytes = Number(size || 0);
  if (!bytes) throw httpError(400, 'Empty upload');
  if (bytes > LOGO_MAX_BYTES) throw httpError(400, 'Logo must be 2 MB or smaller.');
  if (!LOGO_MIMES.includes(detectedMime)) {
    throw httpError(400, 'Logo must be a JPEG, PNG, WEBP, or GIF image.');
  }
}

function publicMember(row) {
  if (!row) return null;
  const name = row.name || [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
  return {
    id: row.id,
    name: name || null,
    email: row.email || null,
    phone: row.phone || null,
    tier: row.tier_name || row.tier || null,
    status: row.membership_status || row.status || null,
    join_date: row.join_date || row.start_date || null,
    renewal_date: row.renewal_date || row.next_run_date || null,
  };
}

function paging(query, { defaultSize = 25, max = 100 } = {}) {
  const page = Math.max(1, parseInt(query?.page, 10) || 1);
  const pageSize = Math.min(max, Math.max(1, parseInt(query?.pageSize, 10) || defaultSize));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

function sliceCursor(rows, cursor, limit) {
  const size = Math.min(100, Math.max(1, Number(limit) || 25));
  const sorted = [...(rows || [])].sort((a, b) => Number(b.id) - Number(a.id));
  const after = cursor ? sorted.filter((row) => Number(row.id) < Number(cursor)) : sorted;
  const page = after.slice(0, size);
  const next = after.length > size ? page[page.length - 1].id : null;
  return { rows: page, next_cursor: next };
}

module.exports = {
  CARD_FIELDS,
  LOGO_MAX_BYTES,
  LOGO_MIMES,
  decideOrgAccess,
  sponsorSectionVisible,
  pickCardEdit,
  sanitizePlainText,
  assertLogoUpload,
  publicMember,
  paging,
  sliceCursor,
};
