// =============================================================================
// Staff Sponsors tab — list and read-only reports. partners.read.
// No commission, share, or payout. Flag off returns 404.
// =============================================================================
const router = require('express').Router();
const { z } = require('zod');
const { db } = require('../db');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { logActivity } = require('../services/activity');
const { resolveOwnerScope, ownerClause } = require('../services/scope');
const homeOrg = require('../services/homeOrg');
const access = require('../services/orgAccess');
const { paging } = access;
const reports = require('../services/sponsorReports');

async function requireReady(_req, res, next) {
  try {
    if (!(await homeOrg.homeOrgReady())) return res.status(404).json({ error: 'Not found' });
    next();
  } catch (err) { next(err); }
}

function likeContains(raw) {
  const text = String(raw || '').trim().slice(0, 80);
  if (!text) return null;
  return `%${text.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

async function scopedPartners(user, status) {
  const where = ['1=1'];
  const params = {};
  const scopeIds = await resolveOwnerScope(user);
  const clause = ownerClause(scopeIds, 'o.owner_id');
  if (clause) where.push(clause);
  const statusSql = reports.sponsorStatusSql(status);
  where.push(statusSql.sql);
  Object.assign(params, statusSql.params);
  const [rows] = await db.query(
    `SELECT /* sponsor-scope */ pp.organization_id, o.name, pp.status, pp.is_public, pp.is_default_home_org
       FROM partner_profiles pp
       JOIN organizations o ON o.id = pp.organization_id
      WHERE ${where.join(' AND ')}
      ORDER BY o.name ASC`,
    params
  );
  return { rows: reports.filterSponsorRows(rows, status), unrestricted: scopeIds === null };
}

function keepScoped(rows, partners, unrestricted) {
  if (unrestricted) return rows;
  const ids = new Set(partners.map((row) => Number(row.organization_id)));
  return rows.filter((row) => row.organization_id != null && ids.has(Number(row.organization_id)));
}

router.get('/sponsors', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    const { page, pageSize, offset } = paging(req.query);
    const where = ['1=1'];
    const params = {};
    const scopeIds = await resolveOwnerScope(req.user);
    const clause = ownerClause(scopeIds, 'o.owner_id');
    if (clause) where.push(clause);
    const statusSql = reports.sponsorStatusSql(req.query.status);
    where.push(statusSql.sql);
    Object.assign(params, statusSql.params);
    if (req.query.is_public === '1' || req.query.is_public === '0') {
      where.push('pp.is_public = :isPublic');
      params.isPublic = Number(req.query.is_public);
    }
    const like = likeContains(req.query.q);
    if (like) {
      where.push("o.name LIKE :q ESCAPE '\\\\'");
      params.q = like;
    }
    const whereSql = where.join(' AND ');
    const [[{ total }]] = await db.query(
      `SELECT COUNT(*) AS total
         FROM partner_profiles pp
         JOIN organizations o ON o.id = pp.organization_id
        WHERE ${whereSql}`,
      params
    );
    const [rows] = await db.query(
      `SELECT /* sponsor-admin-list */ pp.organization_id, o.name, pp.status,
              pp.is_public, pp.is_default_home_org, pp.slug,
              (SELECT COUNT(*) FROM contacts c WHERE c.home_org_id = pp.organization_id) AS member_count
         FROM partner_profiles pp
         JOIN organizations o ON o.id = pp.organization_id
        WHERE ${whereSql}
        ORDER BY o.name ASC
        LIMIT ${pageSize} OFFSET ${offset}`,
      params
    );
    const shaped = reports.filterSponsorRows(rows, req.query.status).map((row) => ({
      organization_id: row.organization_id,
      name: row.name,
      status: row.status,
      is_public: Number(row.is_public) === 1,
      is_default: Number(row.is_default_home_org) === 1,
      member_count: Number(row.member_count || 0),
      edit_path: `/admin/organizations/${row.organization_id}`,
    }));
    res.json({ rows: shaped, page, pageSize, total: Number(total || 0) });
  } catch (err) { next(err); }
});

router.get('/reports/members', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    const scope = await scopedPartners(req.user, req.query.status);
    const [counts] = await db.query(reports.MEMBER_COUNT_SQL);
    const totals = new Map((counts || []).map((row) => [
      row.organization_id == null ? 'direct' : String(row.organization_id),
      { ...row, members: Number(row.members || 0) },
    ]));
    let rows = scope.rows.map((partner) => ({
      organization_id: partner.organization_id,
      sponsor_name: partner.name,
      members: Number(totals.get(String(partner.organization_id))?.members || 0),
    }));
    if (scope.unrestricted && reports.sponsorStatusFilter(req.query.status).mode === 'open') {
      const direct = totals.get('direct');
      rows.push({
        organization_id: null,
        sponsor_name: 'Kingdom Direct',
        members: Number(direct?.members || 0),
      });
    }
    rows.sort((a, b) => b.members - a.members || a.sponsor_name.localeCompare(b.sponsor_name));
    if (reports.wantsCsv(req)) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="members-by-sponsor.csv"');
      return res.send(reports.toCsv(rows, [
        { key: 'sponsor_name', label: 'Sponsor' },
        { key: 'members', label: 'Members' },
      ]));
    }
    res.json({
      rows,
      note: 'Member counts use each contact’s current Home Org.',
    });
  } catch (err) { next(err); }
});

router.get('/reports/signups', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    const range = reports.parseDateRange(req.query.from, req.query.to);
    const scope = await scopedPartners(req.user, req.query.status);
    const [counts] = await db.query(reports.SIGNUP_SQL, range);
    const totals = new Map((counts || []).map((row) => [String(row.organization_id), {
      organization_id: Number(row.organization_id),
      sponsor_name: row.sponsor_name,
      signups: Number(row.signups || 0),
    }]));
    let rows = scope.rows.map((partner) => totals.get(String(partner.organization_id)) || {
      organization_id: partner.organization_id,
      sponsor_name: partner.name,
      signups: 0,
    });
    rows = keepScoped(rows, scope.rows, scope.unrestricted);
    rows.sort((a, b) => b.signups - a.signups || a.sponsor_name.localeCompare(b.sponsor_name));
    if (reports.wantsCsv(req)) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="signups-by-sponsor.csv"');
      return res.send(reports.toCsv(rows, [
        { key: 'sponsor_name', label: 'Sponsor' },
        { key: 'signups', label: 'Home Org assignments' },
      ]));
    }
    res.json({
      rows,
      from: req.query.from,
      to: req.query.to,
      note: 'Counts Home Org assignments in this date range (history rows that set a sponsor). It is not a commission report.',
    });
  } catch (err) { next(err); }
});

router.get('/reports/revenue', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    const range = reports.parseDateRange(req.query.from, req.query.to);
    const scope = await scopedPartners(req.user, req.query.status);
    const [raw] = await db.query(reports.REVENUE_SQL, { from: range.from, to: range.to });
    const shaped = reports.shapeRevenueRows(raw);
    const totals = new Map(shaped.map((row) => [row.organization_id == null ? 'direct' : String(row.organization_id), row]));
    let rows = scope.rows.map((partner) => totals.get(String(partner.organization_id)) || reports.shapeRevenueRow({
      organization_id: partner.organization_id,
      sponsor_name: partner.name,
      gross: 0,
      refunds: 0,
    }));
    if (scope.unrestricted && reports.sponsorStatusFilter(req.query.status).mode === 'open') {
      rows.push(totals.get('direct') || reports.shapeRevenueRow({
        organization_id: null,
        sponsor_name: 'Kingdom Direct',
        gross: 0,
        refunds: 0,
      }));
    }
    rows.sort((a, b) => b.net - a.net || a.sponsor_name.localeCompare(b.sponsor_name));
    if (reports.wantsCsv(req)) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="membership-revenue-by-sponsor.csv"');
      return res.send(reports.toCsv(rows, [
        { key: 'sponsor_name', label: 'Sponsor' },
        { key: 'gross', label: 'Gross membership revenue' },
        { key: 'refunds', label: 'Refunds' },
        { key: 'net', label: 'Net after refunds' },
      ]));
    }
    res.json({
      rows,
      from: req.query.from,
      to: req.query.to,
      attribution: 'current_home_org',
      note: 'Gross, refunds, and net are membership payments in this date range, attributed by each member’s current Home Org. Staff work out any sponsor share themselves. This screen does not calculate a share or a payout.',
    });
  } catch (err) { next(err); }
});

async function partnerInScope(req, organizationId) {
  const [[org]] = await db.query(
    `SELECT /* sponsor-portal-users */ o.id, o.owner_id, o.name, pp.primary_contact_id, pp.card_editor_contact_id
       FROM organizations o
       JOIN partner_profiles pp ON pp.organization_id = o.id
      WHERE o.id = :id`,
    { id: organizationId }
  );
  if (!org) {
    const err = new Error('Kingdom Partner not found');
    err.status = 404;
    throw err;
  }
  const scopeIds = await resolveOwnerScope(req.user);
  if (scopeIds !== null && !scopeIds.map(Number).includes(Number(org.owner_id))) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }
  return org;
}

const staffRoleSchema = z.object({ role: z.enum(['admin', 'viewer']) }).strict();

router.get('/:organizationId/portal-users', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    const organizationId = Number(req.params.organizationId);
    const org = await partnerInScope(req, organizationId);
    const { page, pageSize, offset } = paging(req.query);
    const [[{ total }]] = await db.query(
      `SELECT COUNT(*) AS total
         FROM users u
         JOIN contacts c ON c.id = u.contact_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.name = 'portal'
        WHERE c.organization_id = :orgId`,
      { orgId: organizationId }
    );
    const [rows] = await db.query(
      `SELECT /* sponsor-portal-user-list */ u.id, u.email, u.first_name, u.last_name, u.contact_id,
              opr.role AS explicit_role
         FROM users u
         JOIN contacts c ON c.id = u.contact_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.name = 'portal'
         LEFT JOIN org_portal_roles opr ON opr.user_id = u.id AND opr.organization_id = :orgId
        WHERE c.organization_id = :orgId
        ORDER BY u.last_name ASC, u.first_name ASC, u.id ASC
        LIMIT ${pageSize} OFFSET ${offset}`,
      { orgId: organizationId }
    );
    res.json({
      rows: rows.map((row) => {
        const decided = access.decideOrgAccess({
          contact_id: row.contact_id,
          partner_organization_id: organizationId,
          primary_contact_id: org.primary_contact_id,
          card_editor_contact_id: org.card_editor_contact_id,
          org_role: row.explicit_role,
        });
        return {
          id: row.id,
          email: row.email,
          name: [row.first_name, row.last_name].filter(Boolean).join(' '),
          contact_id: row.contact_id,
          role: decided.role,
          explicit_role: row.explicit_role || null,
          is_designated: decided.isDesignated,
        };
      }),
      page,
      pageSize,
      total: Number(total || 0),
      card_editor_contact_id: org.card_editor_contact_id || null,
      primary_contact_id: org.primary_contact_id || null,
    });
  } catch (err) { next(err); }
});

router.put('/:organizationId/portal-users/:userId', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const organizationId = Number(req.params.organizationId);
    await partnerInScope(req, organizationId);
    const body = staffRoleSchema.parse(req.body || {});
    const targetId = Number(req.params.userId);
    const [[target]] = await db.query(
      `SELECT /* sponsor-portal-user-target */ u.id
         FROM users u
         JOIN contacts c ON c.id = u.contact_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.name = 'portal'
        WHERE u.id = :id AND c.organization_id = :orgId`,
      { id: targetId, orgId: organizationId }
    );
    if (!target) return res.status(404).json({ error: 'That portal user is not linked to this organization.' });
    await db.query(
      `INSERT INTO org_portal_roles (organization_id, user_id, role, updated_by)
       VALUES (:orgId, :userId, :role, :actor)
       ON DUPLICATE KEY UPDATE role = VALUES(role), updated_by = VALUES(updated_by)`,
      { orgId: organizationId, userId: targetId, role: body.role, actor: req.user.id }
    );
    await logActivity({
      userId: req.user.id,
      entityType: 'organization',
      entityId: organizationId,
      action: 'org_portal_role_updated',
      description: `Staff set organization portal role to ${body.role}`,
      meta: { portal_user_id: targetId, role: body.role },
      required: true,
    });
    res.json({ ok: true, id: targetId, role: body.role });
  } catch (err) { next(err); }
});

module.exports = router;
