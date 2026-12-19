// =============================================================================
// Kingdom Partner tools inside the existing customer portal.
// The organization is taken from the logged-in user (contact.organization_id).
// A request cannot choose a different org. Card edits accept only logo and
// the short description. View-as is read-only and admin-only.
// =============================================================================
const router = require('express').Router();
const multer = require('multer');
const path = require('path');
const { z } = require('zod');
const { db } = require('../db');
const { requireAuth, requirePermission, signToken } = require('../middleware/auth');
const { logActivity } = require('../services/activity');
const homeOrg = require('../services/homeOrg');
const access = require('../services/orgAccess');
const reports = require('../services/sponsorReports');
const storage = require('../services/storage');
const { validateUploadedFile } = require('../services/uploadValidation');
const { assertCanStartPortalViewAs, VIEW_AS_TTL } = require('../services/viewAs');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: access.LOGO_MAX_BYTES },
});

function requirePortalUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Unauthenticated' });
  if (req.user.portal_view_as && req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS') {
    const pathName = String(req.originalUrl || '').split('?')[0];
    if (!(req.method === 'POST' && pathName.endsWith('/portal/view-as/stop'))) {
      return res.status(403).json({ error: 'View-as is read-only' });
    }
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
            pp.organization_id AS partner_organization_id, pp.status AS partner_status,
            pp.primary_contact_id, pp.card_editor_contact_id, pp.slug, pp.public_description,
            pp.logo_url, pp.is_public, o.name AS organization_name, o.city,
            r.role AS org_role
       FROM users u
       LEFT JOIN contacts c ON c.id = u.contact_id
       LEFT JOIN organizations o ON o.id = c.organization_id
       LEFT JOIN partner_profiles pp ON pp.organization_id = c.organization_id
       LEFT JOIN org_portal_roles r ON r.organization_id = c.organization_id AND r.user_id = u.id
      WHERE u.id = :id`,
    { id: userId }
  );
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

function monthStartSql() {
  return "DATE_FORMAT(NOW(), '%Y-%m-01')";
}

async function loadCounts(organizationId) {
  const [[members]] = await db.query(
    'SELECT COUNT(*) AS n FROM contacts WHERE home_org_id = :id',
    { id: organizationId }
  );
  const [[fresh]] = await db.query(
    `SELECT COUNT(*) AS n FROM home_org_history
      WHERE to_org_id = :id AND changed_at >= ${monthStartSql()}`,
    { id: organizationId }
  );
  return { members: Number(members?.n || 0), new_this_month: Number(fresh?.n || 0) };
}

async function loadLinks(organizationId, slug) {
  const [links] = await db.query(
    `SELECT id, label, code, is_active, use_count
       FROM partner_signup_links
      WHERE organization_id = :id
      ORDER BY id ASC`,
    { id: organizationId }
  );
  return (links || []).map((link) => ({
    id: link.id,
    label: link.label,
    code: link.code,
    is_active: Number(link.is_active) === 1,
    use_count: Number(link.use_count || 0),
    join_path: `/join?code=${encodeURIComponent(link.code)}`,
    register_path: `/portal/register?code=${encodeURIComponent(link.code)}`,
  })).concat(slug ? [] : []);
}

router.get('/org', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    const orgId = req.orgAccess.organizationId;
    const [[profile]] = await db.query(
      `SELECT pp.public_description, pp.logo_url, pp.slug, pp.is_public, pp.status, o.name, o.city
         FROM partner_profiles pp
         JOIN organizations o ON o.id = pp.organization_id
        WHERE pp.organization_id = :id`,
      { id: orgId }
    );
    const counts = await loadCounts(orgId);
    const feed = require('../services/orgFeed');
    const interactions = require('../services/orgInteractions');
    counts.follower_count = await feed.followerCount(orgId);
    counts.queue_count = req.orgAccess.role === 'admin' ? await interactions.queueCount(orgId) : 0;
    const links = profile ? await loadLinks(orgId, profile.slug) : [];
    res.json({
      visible: access.sponsorSectionVisible(req.orgAccess),
      organization: {
        id: orgId,
        name: profile?.name || null,
        city: profile?.city || null,
      },
      role: req.orgAccess.role,
      can_edit_card: req.orgAccess.canEditCard && !req.user.portal_view_as,
      can_manage_roles: req.orgAccess.canManageRoles && !req.user.portal_view_as,
      can_post: req.orgAccess.role === 'admin' && !req.user.portal_view_as,
      can_moderate: req.orgAccess.role === 'admin' && !req.user.portal_view_as,
      read_only: !!req.user.portal_view_as,
      profile: profile ? {
        public_description: profile.public_description || '',
        logo_url: profile.logo_url || null,
        slug: profile.slug,
        is_public: Number(profile.is_public) === 1,
        status: profile.status,
      } : null,
      links,
      signup_path: profile?.slug ? `/join?partner=${encodeURIComponent(profile.slug)}` : null,
      register_path: profile?.slug ? `/portal/register?partner=${encodeURIComponent(profile.slug)}` : null,
      counts,
    });
  } catch (err) { next(err); }
});

router.get('/org/members', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    const orgId = req.orgAccess.organizationId;
    const { page, pageSize, offset } = access.paging(req.query);
    const where = ['c.home_org_id = :orgId'];
    const params = { orgId };
    const q = String(req.query.q || '').trim().slice(0, 80);
    if (q) {
      where.push("(c.first_name LIKE :q OR c.last_name LIKE :q OR c.email LIKE :q OR c.phone LIKE :q OR c.mobile LIKE :q)");
      params.q = `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    }
    if (req.query.status) {
      where.push('s.status = :status');
      params.status = String(req.query.status).slice(0, 20);
    }
    if (req.query.tier_id) {
      where.push('s.membership_tier_id = :tierId');
      params.tierId = Number(req.query.tier_id);
    }
    const whereSql = where.join(' AND ');
    const fromSql = `
      FROM contacts c
      LEFT JOIN subscriptions s ON s.contact_id = c.id AND s.membership_tier_id IS NOT NULL
        AND s.id = (
          SELECT MAX(s2.id) FROM subscriptions s2
           WHERE s2.contact_id = c.id AND s2.membership_tier_id IS NOT NULL
        )
      LEFT JOIN membership_tiers t ON t.id = s.membership_tier_id
    `;
    if (reports.wantsCsv(req)) {
      const [rows] = await db.query(
        `SELECT /* org-portal-members */ c.id, c.first_name, c.last_name, c.email,
                COALESCE(c.phone, c.mobile) AS phone,
                t.name AS tier_name, s.status AS membership_status,
                s.start_date AS join_date, s.next_run_date AS renewal_date
           ${fromSql}
          WHERE ${whereSql}
          ORDER BY c.last_name ASC, c.first_name ASC, c.id ASC
          LIMIT 5000`,
        params
      );
      const safe = rows.map(access.publicMember);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="sponsor-members.csv"');
      return res.send(reports.toCsv(safe, [
        { key: 'name', label: 'Name' },
        { key: 'email', label: 'Email' },
        { key: 'phone', label: 'Phone' },
        { key: 'tier', label: 'Tier' },
        { key: 'status', label: 'Status' },
        { key: 'join_date', label: 'Join date' },
        { key: 'renewal_date', label: 'Renewal date' },
      ]));
    }
    const [[{ total }]] = await db.query(
      `SELECT COUNT(*) AS total ${fromSql} WHERE ${whereSql}`,
      params
    );
    const [rows] = await db.query(
      `SELECT /* org-portal-members */ c.id, c.first_name, c.last_name, c.email,
              COALESCE(c.phone, c.mobile) AS phone,
              t.name AS tier_name, s.status AS membership_status,
              s.start_date AS join_date, s.next_run_date AS renewal_date
         ${fromSql}
        WHERE ${whereSql}
        ORDER BY c.last_name ASC, c.first_name ASC, c.id ASC
        LIMIT ${pageSize} OFFSET ${offset}`,
      params
    );
    res.json({
      rows: rows.map(access.publicMember),
      page,
      pageSize,
      total: Number(total || 0),
      organization_id: orgId,
    });
  } catch (err) { next(err); }
});

router.get('/org/reports', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    const orgId = req.orgAccess.organizationId;
    const range = req.query.from && req.query.to
      ? reports.parseDateRange(req.query.from, req.query.to)
      : null;
    const [byStatus] = await db.query(
      `SELECT /* org-report-status */ COALESCE(s.status, 'none') AS status,
              COALESCE(t.name, 'No membership') AS tier, COUNT(*) AS members
         FROM contacts c
         LEFT JOIN subscriptions s ON s.contact_id = c.id AND s.membership_tier_id IS NOT NULL
           AND s.id = (
             SELECT MAX(s2.id) FROM subscriptions s2
              WHERE s2.contact_id = c.id AND s2.membership_tier_id IS NOT NULL
           )
         LEFT JOIN membership_tiers t ON t.id = s.membership_tier_id
        WHERE c.home_org_id = :orgId
        GROUP BY status, tier
        ORDER BY members DESC`,
      { orgId }
    );
    const [newByMonth] = await db.query(
      `SELECT DATE_FORMAT(h.changed_at, '%Y-%m') AS month, COUNT(*) AS new_members
         FROM home_org_history h
        WHERE h.to_org_id = :orgId
          ${range ? 'AND h.changed_at >= :from AND h.changed_at <= :to' : ''}
        GROUP BY month
        ORDER BY month ASC`,
      range ? { orgId, from: range.from, to: range.to } : { orgId }
    );
    const [lapsedByMonth] = await db.query(
      `SELECT DATE_FORMAT(COALESCE(s.end_date, DATE(s.updated_at)), '%Y-%m') AS month, COUNT(*) AS lapsed
         FROM subscriptions s
         JOIN contacts c ON c.id = s.contact_id
        WHERE c.home_org_id = :orgId
          AND s.membership_tier_id IS NOT NULL
          AND (s.end_date IS NOT NULL OR s.status IN ('canceled', 'completed'))
          ${range ? 'AND COALESCE(s.end_date, DATE(s.updated_at)) >= :fromDate AND COALESCE(s.end_date, DATE(s.updated_at)) <= :toDate' : ''}
        GROUP BY month
        ORDER BY month ASC`,
      range ? { orgId, fromDate: range.fromDate, toDate: range.toDate } : { orgId }
    );
    const [linkRows] = await db.query(
      `SELECT id, label, code, use_count, is_active
         FROM partner_signup_links WHERE organization_id = :orgId ORDER BY id ASC`,
      { orgId }
    );
    const [linkSignups] = range ? await db.query(
      `SELECT COUNT(*) AS signups
         FROM home_org_history
        WHERE to_org_id = :orgId
          AND source IN ('signup_link', 'code', 'self_select')
          AND changed_at >= :from AND changed_at <= :to`,
      { orgId, from: range.from, to: range.to }
    ) : [[{ signups: null }]];
    const [revenueRaw] = range ? await db.query(
      `${reports.REVENUE_SQL} HAVING organization_id = :orgId OR (organization_id IS NULL AND :orgId IS NULL)`,
      { from: range.from, to: range.to, orgId }
    ) : [[]];
    const revenue = range
      ? (reports.shapeRevenueRows(revenueRaw).find((row) => Number(row.organization_id) === Number(orgId))
        || reports.shapeRevenueRow({ organization_id: orgId, sponsor_name: 'This sponsor', gross: 0, refunds: 0 }))
      : null;
    const payload = {
      organization_id: orgId,
      by_status: (byStatus || []).map((row) => ({
        status: row.status,
        tier: row.tier,
        members: Number(row.members || 0),
      })),
      new_by_month: (newByMonth || []).map((row) => ({ month: row.month, new_members: Number(row.new_members || 0) })),
      lapsed_by_month: (lapsedByMonth || []).map((row) => ({ month: row.month, lapsed: Number(row.lapsed || 0) })),
      links: (linkRows || []).map((row) => ({
        id: row.id,
        label: row.label,
        is_active: Number(row.is_active) === 1,
        use_count: Number(row.use_count || 0),
      })),
      signups_via_links: range ? Number(linkSignups?.[0]?.signups || 0) : null,
      revenue,
      from: range ? req.query.from : null,
      to: range ? req.query.to : null,
      attribution: 'current_home_org',
      coming_soon: reports.COMING_SOON,
      note: 'Membership revenue is attributed by each member’s current Home Org. The 10% sponsor share is handled outside this app. The $2 commission statements are on Organization → Reporting → Commissions.',
    };
    if (reports.wantsCsv(req)) {
      const lines = [
        reports.toCsv(payload.by_status, [
          { key: 'tier', label: 'Tier' },
          { key: 'status', label: 'Status' },
          { key: 'members', label: 'Members' },
        ]),
      ];
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="sponsor-report.csv"');
      const chunks = [lines[0]];
      chunks.push('');
      chunks.push(reports.toCsv(payload.new_by_month, [
        { key: 'month', label: 'Month' },
        { key: 'new_members', label: 'New Home Org assignments' },
      ]));
      chunks.push('');
      chunks.push(reports.toCsv(payload.lapsed_by_month, [
        { key: 'month', label: 'Month' },
        { key: 'lapsed', label: 'Lapsed memberships' },
      ]));
      if (revenue) {
        chunks.push('');
        chunks.push(reports.toCsv([revenue], [
          { key: 'gross', label: 'Gross' },
          { key: 'refunds', label: 'Refunds' },
          { key: 'net', label: 'Net' },
        ]));
      }
      return res.send(chunks.join('\n'));
    }
    res.json(payload);
  } catch (err) { next(err); }
});

router.get('/org/commissions', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    const commissions = require('../services/commissions');
    const rules = require('../services/commissionRules');
    const { page, pageSize, offset } = access.paging(req.query);
    const data = await commissions.orgStatements(req.orgAccess.organizationId, { page, pageSize, offset });
    if (reports.wantsCsv(req)) {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="sponsor-commissions.csv"');
      return res.send(rules.toCsv(data.rows, [
        { label: 'Period', key: 'period' },
        { label: 'Earned', value: (row) => rules.dollars(row.earned_cents) },
        { label: 'Clawbacks', value: (row) => rules.dollars(row.clawback_cents) },
        { label: rules.EARLIER_MONTHS_LABEL, value: (row) => rules.dollars(row.prior_unclosed_cents) },
        { label: 'Carried forward', value: (row) => rules.dollars(row.carried_forward_cents) },
        { label: 'Net', value: (row) => rules.dollars(row.net_cents) },
        { label: 'Paid', value: (row) => rules.dollars(row.paid_cents) },
        { label: 'Net owed', value: (row) => rules.dollars(row.net_owed_cents) },
        { label: 'Paid status', key: 'paid_status' },
        { label: 'Paid on', key: 'paid_on' },
      ]));
    }
    res.json(data);
  } catch (err) { next(err); }
});

router.get('/org/activity', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 25));
    const cursor = req.query.cursor ? Number(req.query.cursor) : null;
    const params = { orgId: req.orgAccess.organizationId, limit };
    let cursorSql = '';
    if (cursor) {
      cursorSql = 'AND a.id < :cursor';
      params.cursor = cursor;
    }
    const [rows] = await db.query(
      `SELECT /* org-activity-feed */ a.id, a.action, a.description, a.created_at,
              CONCAT_WS(' ', u.first_name, u.last_name) AS actor_name
         FROM activities a
         LEFT JOIN users u ON u.id = a.user_id
        WHERE a.entity_type = 'organization' AND a.entity_id = :orgId
          ${cursorSql}
        ORDER BY a.id DESC
        LIMIT ${limit + 1}`,
      params
    );
    const page = rows.slice(0, limit);
    const nextCursor = rows.length > limit ? page[page.length - 1].id : null;
    res.json({
      rows: page.map((row) => ({
        id: row.id,
        action: row.action,
        description: row.description,
        created_at: row.created_at,
        actor_name: row.actor_name || null,
      })),
      next_cursor: nextCursor,
    });
  } catch (err) { next(err); }
});

const cardSchema = z.object({
  public_description: z.string().max(2000).nullable().optional(),
  logo_url: z.string().max(500).nullable().optional(),
}).strict();

router.patch('/org/card', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    if (req.user.portal_view_as) return res.status(403).json({ error: 'View-as is read-only' });
    if (!req.orgAccess.canEditCard) return res.status(403).json({ error: 'You cannot edit this sponsor card.' });
    const body = cardSchema.parse(req.body || {});
    access.pickCardEdit(body);
    const sets = [];
    const params = { id: req.orgAccess.organizationId };
    if (Object.prototype.hasOwnProperty.call(body, 'public_description')) {
      sets.push('public_description = :description');
      params.description = access.sanitizePlainText(body.public_description, 500);
    }
    if (Object.prototype.hasOwnProperty.call(body, 'logo_url')) {
      sets.push('logo_url = :logoUrl');
      params.logoUrl = homeOrg.cleanLogoUrl(body.logo_url);
    }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });
    await db.query(
      `UPDATE partner_profiles SET ${sets.join(', ')} WHERE organization_id = :id`,
      params
    );
    await logActivity({
      userId: req.user.id,
      entityType: 'organization',
      entityId: req.orgAccess.organizationId,
      action: 'partner_card_updated',
      description: 'Sponsor card updated from the organization portal',
      meta: { fields: Object.keys(body) },
      required: true,
    });
    const [[profile]] = await db.query(
      `SELECT public_description, logo_url, slug, is_public, status
         FROM partner_profiles WHERE organization_id = :id`,
      { id: req.orgAccess.organizationId }
    );
    res.json({
      profile: {
        public_description: profile?.public_description || '',
        logo_url: profile?.logo_url || null,
        slug: profile?.slug || null,
        is_public: Number(profile?.is_public) === 1,
        status: profile?.status || null,
      },
    });
  } catch (err) { next(err); }
});

router.post('/org/card/logo', requireAuth, requirePortalUser, requireReady, requireOrg, (req, res, next) => {
  upload.single('logo')(req, res, (err) => {
    if (err) {
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      return res.status(400).json({ error: tooBig ? 'Logo must be 2 MB or smaller.' : (err.message || 'Upload failed') });
    }
    next();
  });
}, async (req, res, next) => {
  try {
    if (req.user.portal_view_as) return res.status(403).json({ error: 'View-as is read-only' });
    if (!req.orgAccess.canEditCard) return res.status(403).json({ error: 'You cannot edit this sponsor card.' });
    const extra = Object.keys(req.body || {}).filter((key) => key !== 'logo');
    if (extra.length) return res.status(400).json({ error: 'Only the logo and short description can be changed here.' });
    if (!req.file) return res.status(400).json({ error: 'Choose an image file.' });
    const validation = await validateUploadedFile(req.file, access.LOGO_MIMES);
    if (!validation.ok) return res.status(400).json({ error: validation.error });
    access.assertLogoUpload({ size: req.file.size, detectedMime: validation.detectedMime });
    const { key } = await storage.put({
      entity_type: 'organization',
      entity_id: String(req.orgAccess.organizationId),
      originalName: req.file.originalname || 'logo',
      contentType: validation.detectedMime,
      buffer: req.file.buffer,
    });
    const fileUrl = storage.getPublicUrl(key) || `/api/website/media/file/${key}`;
    await db.query(
      `INSERT INTO media_files (filename, original_name, file_url, mime_type, file_size, folder_id, uploaded_by)
       VALUES (:filename, :originalName, :fileUrl, :mime, :size, NULL, :userId)`,
      {
        filename: key,
        originalName: path.basename(req.file.originalname || 'logo').slice(0, 255),
        fileUrl,
        mime: validation.detectedMime,
        size: req.file.size,
        userId: req.user.id,
      }
    );
    await db.query(
      'UPDATE partner_profiles SET logo_url = :logoUrl WHERE organization_id = :id',
      { logoUrl: fileUrl, id: req.orgAccess.organizationId }
    );
    await logActivity({
      userId: req.user.id,
      entityType: 'organization',
      entityId: req.orgAccess.organizationId,
      action: 'partner_card_updated',
      description: 'Sponsor logo updated from the organization portal',
      meta: { logo_url: fileUrl },
      required: true,
    });
    res.json({ logo_url: fileUrl });
  } catch (err) { next(err); }
});

router.get('/org/users', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    const { page, pageSize, offset } = access.paging(req.query);
    const orgId = req.orgAccess.organizationId;
    const [[{ total }]] = await db.query(
      `SELECT COUNT(*) AS total
         FROM users u
         JOIN contacts c ON c.id = u.contact_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.name = 'portal'
        WHERE c.organization_id = :orgId`,
      { orgId }
    );
    const [rows] = await db.query(
      `SELECT u.id, u.email, u.first_name, u.last_name, u.contact_id, opr.role AS explicit_role,
              pp.primary_contact_id, pp.card_editor_contact_id
         FROM users u
         JOIN contacts c ON c.id = u.contact_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.name = 'portal'
         LEFT JOIN org_portal_roles opr ON opr.user_id = u.id AND opr.organization_id = :orgId
         LEFT JOIN partner_profiles pp ON pp.organization_id = :orgId
        WHERE c.organization_id = :orgId
        ORDER BY u.last_name ASC, u.first_name ASC, u.id ASC
        LIMIT ${pageSize} OFFSET ${offset}`,
      { orgId }
    );
    res.json({
      rows: rows.map((row) => {
        const decided = access.decideOrgAccess({
          contact_id: row.contact_id,
          partner_organization_id: orgId,
          primary_contact_id: row.primary_contact_id,
          card_editor_contact_id: row.card_editor_contact_id,
          org_role: row.explicit_role,
        });
        return {
          id: row.id,
          email: row.email,
          name: [row.first_name, row.last_name].filter(Boolean).join(' '),
          role: decided.role,
          explicit_role: row.explicit_role || null,
          is_designated: decided.isDesignated,
        };
      }),
      page,
      pageSize,
      total: Number(total || 0),
      can_manage_roles: req.orgAccess.canManageRoles && !req.user.portal_view_as,
    });
  } catch (err) { next(err); }
});

const roleSchema = z.object({ role: z.enum(['admin', 'viewer']) });

router.put('/org/users/:userId', requireAuth, requirePortalUser, requireReady, requireOrg, async (req, res, next) => {
  try {
    if (req.user.portal_view_as) return res.status(403).json({ error: 'View-as is read-only' });
    if (!req.orgAccess.canManageRoles) return res.status(403).json({ error: 'Only an organization admin can change roles.' });
    const body = roleSchema.parse(req.body || {});
    const targetId = Number(req.params.userId);
    const [[target]] = await db.query(
      `SELECT u.id
         FROM users u
         JOIN contacts c ON c.id = u.contact_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.name = 'portal'
        WHERE u.id = :id AND c.organization_id = :orgId`,
      { id: targetId, orgId: req.orgAccess.organizationId }
    );
    if (!target) return res.status(404).json({ error: 'That portal user is not linked to this organization.' });
    await db.query(
      `INSERT INTO org_portal_roles (organization_id, user_id, role, updated_by)
       VALUES (:orgId, :userId, :role, :actor)
       ON DUPLICATE KEY UPDATE role = VALUES(role), updated_by = VALUES(updated_by)`,
      { orgId: req.orgAccess.organizationId, userId: targetId, role: body.role, actor: req.user.id }
    );
    await logActivity({
      userId: req.user.id,
      entityType: 'organization',
      entityId: req.orgAccess.organizationId,
      action: 'org_portal_role_updated',
      description: `Organization portal role set to ${body.role}`,
      meta: { portal_user_id: targetId, role: body.role },
      required: true,
    });
    res.json({ ok: true, id: targetId, role: body.role });
  } catch (err) { next(err); }
});

router.post('/admin/view-as/:userId', requireAuth, requirePermission('portal.impersonate'), requireReady, async (req, res, next) => {
  try {
    assertCanStartPortalViewAs(req.user);
    const targetId = Number(req.params.userId);
    if (targetId === req.user.id) return res.status(400).json({ error: 'Cannot view as yourself' });
    const [[target]] = await db.query(
      `SELECT u.id, u.email, u.first_name, u.last_name, u.is_active, u.token_epoch
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.name = 'portal'
        WHERE u.id = :id`,
      { id: targetId }
    );
    if (!target || !target.is_active) return res.status(404).json({ error: 'Portal user not found or inactive' });
    const token = signToken(
      { id: req.user.id, email: req.user.email },
      { impersonating_as: targetId, portal_view_as: true, epoch: target.token_epoch, expiresIn: VIEW_AS_TTL }
    );
    await logActivity({
      userId: req.user.id,
      entityType: 'user',
      entityId: targetId,
      action: 'portal_view_as_start',
      description: `${req.user.email} started viewing the portal as ${target.email}`,
      meta: { actor_id: req.user.id, portal_user_id: targetId, at: new Date().toISOString() },
      required: true,
    });
    res.json({
      token,
      expires_in: VIEW_AS_TTL,
      read_only: true,
      impersonating: {
        id: target.id,
        email: target.email,
        first_name: target.first_name,
        last_name: target.last_name,
        portal_view_as: true,
      },
    });
  } catch (err) { next(err); }
});

router.post('/view-as/stop', requireAuth, requirePortalUser, async (req, res, next) => {
  try {
    if (!req.user.portal_view_as) return res.status(400).json({ error: 'Not a view-as session' });
    const actorId = Number(req.user.impersonated_by) || null;
    await logActivity({
      userId: actorId,
      entityType: 'user',
      entityId: req.user.id,
      action: 'portal_view_as_stop',
      description: `Staff user ${actorId} stopped viewing the portal as ${req.user.email}`,
      meta: { actor_id: actorId, portal_user_id: req.user.id, at: new Date().toISOString() },
      required: true,
    });
    res.json({ ok: true });
  } catch (err) { next(err); }
});

module.exports = router;
module.exports.loadAccess = loadAccess;
