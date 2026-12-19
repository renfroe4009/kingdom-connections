// =============================================================================
// Staff commission closes and reports. Flag off (feature.home_org) is 404.
// Read: commissions.manage or commissions.approve (admin role passes both).
// Nothing here charges a card or calls a payout provider.
// =============================================================================
const router = require('express').Router();
const { requireAuth, requirePermission, requireAnyPermission } = require('../middleware/auth');
const homeOrg = require('../services/homeOrg');
const { paging } = require('../services/orgAccess');
const commissions = require('../services/commissions');
const rules = require('../services/commissionRules');

async function requireReady(_req, res, next) {
  try {
    if (!(await homeOrg.homeOrgReady())) return res.status(404).json({ error: 'Not found' });
    next();
  } catch (err) { next(err); }
}

const read = [requireAuth, requireAnyPermission('commissions.manage', 'commissions.approve'), requireReady];
const manage = [requireAuth, requirePermission('commissions.manage'), requireReady];
const approve = [requireAuth, requirePermission('commissions.approve'), requireReady];

function wantsCsv(req) {
  return String(req.query.format || '') === 'csv' || String(req.path || '').endsWith('.csv');
}

function sendCsv(res, filename, body) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(body);
}

function pageQuery(req) {
  return paging(req.query);
}

router.get('/closes', ...read, async (req, res, next) => {
  try {
    const page = pageQuery(req);
    res.json(await commissions.listCloses(page));
  } catch (err) { next(err); }
});

router.post('/closes', ...manage, async (req, res, next) => {
  try {
    const detail = await commissions.createDraftClose({
      period: req.body?.period,
      userId: req.user.id,
    });
    res.status(201).json(detail);
  } catch (err) { next(err); }
});

router.get('/closes/:id/export.csv', ...manage, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    let detail = await commissions.closeDetail(id);
    if (!detail) return res.status(404).json({ error: 'Close not found' });
    if (detail.status === 'approved') detail = await commissions.markExported(id, req.user.id);
    sendCsv(res, `commissions-${detail.period}.csv`, commissions.csvForLines(detail.lines));
  } catch (err) { next(err); }
});

router.get('/closes/:id', ...read, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const detail = await commissions.closeDetail(id);
    if (!detail) return res.status(404).json({ error: 'Close not found' });
    if (wantsCsv(req)) {
      return sendCsv(res, `commissions-${detail.period}.csv`, commissions.csvForLines(detail.lines));
    }
    res.json(detail);
  } catch (err) { next(err); }
});

router.post('/closes/:id/refresh', ...manage, async (req, res, next) => {
  try {
    res.json(await commissions.refreshDraftClose(Number(req.params.id), req.user.id));
  } catch (err) { next(err); }
});

router.post('/closes/:id/approve', ...approve, async (req, res, next) => {
  try {
    res.json(await commissions.approveClose({ id: Number(req.params.id), userId: req.user.id }));
  } catch (err) { next(err); }
});

router.post('/closes/:id/payments', ...manage, async (req, res, next) => {
  try {
    const amount = req.body?.amount_cents;
    res.status(201).json(await commissions.markPaid({
      id: Number(req.params.id),
      userId: req.user.id,
      sponsorOrgId: req.body?.sponsor_org_id,
      amountCents: amount == null || amount === '' ? null : Number(amount),
      paidOn: req.body?.paid_on,
      method: req.body?.method,
      reference: req.body?.reference,
    }));
  } catch (err) { next(err); }
});

router.post('/closes/:id/preview-payout', ...manage, async (req, res, next) => {
  try {
    res.json(await commissions.previewPayout(Number(req.params.id), req.user.id));
  } catch (err) { next(err); }
});

router.get('/reports/new', ...read, async (req, res, next) => {
  try {
    const page = pageQuery(req);
    const data = await commissions.reportNewRenewals({ kind: 'new', period: req.query.period || null, ...page });
    if (wantsCsv(req)) {
      return sendCsv(res, 'commissions-new.csv', rules.toCsv(data.rows, [
        { label: 'Period', key: 'period' },
        { label: 'Sponsor', key: 'sponsor_name' },
        { label: 'Sponsor id', key: 'sponsor_org_id' },
        { label: 'New memberships', key: 'member_count' },
      ]));
    }
    res.json(data);
  } catch (err) { next(err); }
});

router.get('/reports/renewals', ...read, async (req, res, next) => {
  try {
    const page = pageQuery(req);
    const data = await commissions.reportNewRenewals({ kind: 'renewal', period: req.query.period || null, ...page });
    if (wantsCsv(req)) {
      return sendCsv(res, 'commissions-renewals.csv', rules.toCsv(data.rows, [
        { label: 'Period', key: 'period' },
        { label: 'Sponsor', key: 'sponsor_name' },
        { label: 'Sponsor id', key: 'sponsor_org_id' },
        { label: 'Renewals', key: 'member_count' },
      ]));
    }
    res.json(data);
  } catch (err) { next(err); }
});

router.get('/reports/members', ...read, async (req, res, next) => {
  try {
    const page = pageQuery(req);
    const kind = req.query.kind === 'renewal' ? 'renewal' : 'new';
    const data = await commissions.reportMembers({
      kind,
      period: req.query.period,
      sponsor: req.query.sponsor || null,
      ...page,
    });
    if (wantsCsv(req)) {
      return sendCsv(res, `commissions-${kind}-members.csv`, rules.toCsv(data.rows, [
        { label: 'Member', key: 'member_name' },
        { label: 'Email', key: 'email' },
        { label: 'Sponsor', key: 'sponsor_name' },
        { label: 'Sponsor id', key: 'sponsor_org_id' },
        { label: 'Kind', key: 'kind' },
        { label: 'Year start', key: 'year_start' },
        { label: 'Year end', key: 'year_end' },
      ]));
    }
    res.json(data);
  } catch (err) { next(err); }
});

router.get('/reports/active', ...read, async (req, res, next) => {
  try {
    const data = await commissions.savedOrLiveActive(req.query.period);
    if (wantsCsv(req)) {
      return sendCsv(res, `commissions-active-${data.period}.csv`, rules.toCsv(data.rows, [
        { label: 'Scope', key: 'scope' },
        { label: 'Sponsor', key: 'sponsor_name' },
        { label: 'Sponsor id', key: 'sponsor_org_id' },
        { label: 'Tier', key: 'tier_name' },
        { label: 'Active members', key: 'active_count' },
      ]));
    }
    res.json(data);
  } catch (err) { next(err); }
});

router.get('/reports/totals', ...read, async (req, res, next) => {
  try {
    const data = await commissions.savedOrLiveActive(req.query.period);
    const rows = (data.rows || []).filter((row) => row.scope === 'total' || row.scope === 'kingdom_direct' || row.scope === 'sponsor');
    const total = rows.find((row) => row.scope === 'total');
    const direct = rows.find((row) => row.scope === 'kingdom_direct');
    const payload = {
      period: data.period,
      source: data.source,
      locked: data.locked,
      total_active: Number(total?.active_count || 0),
      kingdom_direct: Number(direct?.active_count || 0),
      by_sponsor: rows.filter((row) => row.scope === 'sponsor'),
    };
    if (wantsCsv(req)) {
      return sendCsv(res, `commissions-totals-${data.period}.csv`, rules.toCsv([
        { scope: 'total', sponsor_name: 'All members', sponsor_org_id: '', active_count: payload.total_active },
        { scope: 'kingdom_direct', sponsor_name: 'Kingdom Direct', sponsor_org_id: '', active_count: payload.kingdom_direct },
        ...payload.by_sponsor,
      ], [
        { label: 'Scope', key: 'scope' },
        { label: 'Sponsor', key: 'sponsor_name' },
        { label: 'Sponsor id', key: 'sponsor_org_id' },
        { label: 'Active members', key: 'active_count' },
      ]));
    }
    res.json(payload);
  } catch (err) { next(err); }
});

router.get('/reports/statement', ...read, async (req, res, next) => {
  try {
    const data = await commissions.statementForPeriod(req.query.period);
    const lines = data.close ? data.close.lines : data.lines;
    if (wantsCsv(req)) {
      return sendCsv(res, `commissions-statement-${data.period}.csv`, commissions.csvForLines(lines || []));
    }
    res.json(data);
  } catch (err) { next(err); }
});

router.post('/backfill', ...manage, async (req, res, next) => {
  try {
    const dryRun = req.body?.dry_run !== false && req.body?.dryRun !== false;
    const lines = [];
    const result = await commissions.backfillMembershipPayments({
      dryRun,
      log: (line) => lines.push(line),
    });
    res.json({ ...result, log: lines });
  } catch (err) { next(err); }
});

router.get('/gaps', ...manage, async (req, res, next) => {
  try {
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 50));
    res.json(await commissions.findUnrecordedMembershipPayments(limit));
  } catch (err) { next(err); }
});

module.exports = router;
