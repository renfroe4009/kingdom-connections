// =============================================================================
// /api/partners — Kingdom Partner profiles, signup links, and the feature flag.
// Phase 1 only. No commissions, grants, or partner dashboard.
// =============================================================================
const router = require('express').Router();
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const { z } = require('zod');
const { db } = require('../db');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { resolveOwnerScope, ownerClause } = require('../services/scope');
const homeOrg = require('../services/homeOrg');

const resolveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many lookups. Please wait and try again.' },
  keyGenerator: (req, res) => ipKeyGenerator(req, res),
});

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();

const profileSchema = z.object({
  status: z.enum(['invited', 'active', 'paused', 'ended']).optional(),
  slug: z.string().max(80).optional(),
  signup_code: z.string().max(32).optional(),
  program_start_date: dateOnly,
  requires_review: z.boolean().optional(),
  primary_contact_id: z.number().int().positive().nullable().optional(),
  primary_contact_name: z.string().max(150).nullable().optional(),
  primary_contact_title: z.string().max(150).nullable().optional(),
  agreement_signed_at: dateOnly,
  w9_received_at: dateOnly,
  payment_method_note: z.string().max(255).nullable().optional(),
  is_public: z.boolean().optional(),
  public_description: z.string().max(500).nullable().optional(),
  logo_url: z.string().max(500).nullable().optional(),
  is_default_home_org: z.boolean().optional(),
  card_editor_contact_id: z.number().int().positive().nullable().optional(),
});

const linkSchema = z.object({
  label: z.string().min(1).max(120),
  code: z.string().max(32).optional(),
  is_active: z.boolean().optional(),
  expires_at: z.string().max(40).nullable().optional(),
  default_tier_id: z.number().int().positive().nullable().optional(),
});

const linkPatchSchema = linkSchema.partial();

function requireAny(...needed) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthenticated' });
    if (req.user.roles?.includes('admin')) return next();
    const have = new Set(req.user.permissions || []);
    if (needed.some((perm) => have.has(perm))) return next();
    return res.status(403).json({ error: 'Forbidden', required: needed });
  };
}

async function requireReady(_req, res, next) {
  try {
    if (!(await homeOrg.homeOrgReady())) return res.status(404).json({ error: 'Not found' });
    next();
  } catch (err) { next(err); }
}

async function orgInScope(req, organizationId) {
  const [[org]] = await db.query(
    'SELECT id, owner_id, name FROM organizations WHERE id = :id',
    { id: organizationId }
  );
  if (!org) {
    const err = new Error('Organization not found');
    err.status = 404;
    throw err;
  }
  const scopeIds = await resolveOwnerScope(req.user);
  if (scopeIds !== null && !scopeIds.includes(org.owner_id)) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }
  return org;
}

router.get('/feature', requireAuth, async (_req, res, next) => {
  try {
    res.json({ enabled: await homeOrg.homeOrgReady(), key: homeOrg.FLAG_KEY });
  } catch (err) { next(err); }
});

router.get('/public/resolve', resolveLimiter, async (req, res, next) => {
  try {
    const partner = req.query.partner ? String(req.query.partner).slice(0, 80) : '';
    const code = req.query.code ? String(req.query.code).slice(0, 32) : '';
    if (!(await homeOrg.homeOrgReady()) || (!partner && !code)) {
      return res.json({ enabled: false, found: false });
    }
    const resolved = await homeOrg.resolveSignupRef({ partner, code });
    if (!resolved.ok) return res.json({ enabled: true, found: false, reason: resolved.reason });
    res.json({
      enabled: true,
      found: true,
      name: resolved.name,
      slug: resolved.slug || null,
      default_tier_slug: resolved.defaultTierSlug || null,
    });
  } catch (err) { next(err); }
});

router.get('/public/options', resolveLimiter, async (req, res, next) => {
  try {
    if (!(await homeOrg.homeOrgReady())) {
      return res.json({ enabled: false, default_name: null, rows: [] });
    }
    const q = req.query.q ? String(req.query.q) : '';
    const [rows, defaultOrg] = await Promise.all([
      homeOrg.listPublicSponsorOptions({ q }),
      homeOrg.findDefaultHomeOrg(),
    ]);
    res.json({ enabled: true, default_name: defaultOrg?.name || null, rows });
  } catch (err) { next(err); }
});

router.get('/public/directory', resolveLimiter, async (req, res, next) => {
  try {
    if (!(await homeOrg.homeOrgReady())) return res.json({ enabled: false, rows: [] });
    const q = req.query.q ? String(req.query.q) : '';
    const rows = await homeOrg.listPublicSponsors({ q });
    res.json({ enabled: true, rows });
  } catch (err) { next(err); }
});

router.get('/options', requireAuth, requireAny('partners.read', 'contacts.read', 'membership.read'), requireReady, async (req, res, next) => {
  try {
    const where = ["pp.status IN ('active', 'paused')"];
    const scopeIds = await resolveOwnerScope(req.user);
    const clause = ownerClause(scopeIds, 'o.owner_id');
    if (clause) where.push(clause);
    const [rows] = await db.query(
      `SELECT pp.organization_id AS id, o.name, pp.slug, pp.signup_code, pp.status
         FROM partner_profiles pp
         JOIN organizations o ON o.id = pp.organization_id
        WHERE ${where.join(' AND ')}
        ORDER BY o.name ASC
        LIMIT 500`,
      {}
    );
    res.json({ rows });
  } catch (err) { next(err); }
});

router.get('/', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    const where = ['1=1'];
    const params = {};
    if (req.query.status) {
      where.push('pp.status = :status');
      params.status = String(req.query.status);
    }
    const scopeIds = await resolveOwnerScope(req.user);
    const clause = ownerClause(scopeIds, 'o.owner_id');
    if (clause) where.push(clause);
    const [rows] = await db.query(
      `SELECT pp.*, o.name AS organization_name
         FROM partner_profiles pp
         JOIN organizations o ON o.id = pp.organization_id
        WHERE ${where.join(' AND ')}
        ORDER BY o.name ASC
        LIMIT 500`,
      params
    );
    res.json({ rows });
  } catch (err) { next(err); }
});

router.get('/:organizationId', requireAuth, requirePermission('partners.read'), requireReady, async (req, res, next) => {
  try {
    await orgInScope(req, Number(req.params.organizationId));
    const partner = await homeOrg.getPartner(Number(req.params.organizationId));
    if (!partner) return res.json({ profile: null, links: [], join_path: null });
    res.json(partner);
  } catch (err) { next(err); }
});

router.put('/:organizationId', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const organizationId = Number(req.params.organizationId);
    await orgInScope(req, organizationId);
    const body = profileSchema.parse(req.body || {});
    const partner = await homeOrg.savePartnerProfile({ organizationId, body, userId: req.user.id });
    res.json(partner);
  } catch (err) { next(err); }
});

router.post('/:organizationId/links', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const organizationId = Number(req.params.organizationId);
    await orgInScope(req, organizationId);
    const body = linkSchema.parse(req.body || {});
    const partner = await homeOrg.createSignupLink({ organizationId, body, userId: req.user.id });
    res.status(201).json(partner);
  } catch (err) { next(err); }
});

router.patch('/:organizationId/links/:linkId', requireAuth, requirePermission('partners.write'), requireReady, async (req, res, next) => {
  try {
    const organizationId = Number(req.params.organizationId);
    await orgInScope(req, organizationId);
    const body = linkPatchSchema.parse(req.body || {});
    const partner = await homeOrg.updateSignupLink({
      organizationId,
      linkId: Number(req.params.linkId),
      body,
      userId: req.user.id,
    });
    res.json(partner);
  } catch (err) { next(err); }
});

module.exports = router;
