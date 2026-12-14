// =============================================================================
// Sponsor reports. Read-only. No commission, share, or payout math.
// Membership money is attributed by the member's current Home Org
// (contacts.home_org_id), not by the org that was current when they paid.
// =============================================================================

const MONEY_STATUSES = new Set(['captured', 'refunded']);

function money(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function refundPortion(payment) {
  if (!payment || !MONEY_STATUSES.has(payment.status)) return 0;
  if (payment.status === 'refunded') {
    return payment.refund_amount == null ? Number(payment.amount) || 0 : Number(payment.refund_amount) || 0;
  }
  return Number(payment.refund_amount || 0);
}

function sponsorKey(id) {
  return id == null || id === '' ? 'direct' : String(id);
}

function summarizeMembershipRevenue(payments) {
  const by = new Map();
  for (const payment of payments || []) {
    if (!MONEY_STATUSES.has(payment.status)) continue;
    const key = sponsorKey(payment.home_org_id);
    if (!by.has(key)) {
      by.set(key, {
        organization_id: payment.home_org_id == null || payment.home_org_id === '' ? null : Number(payment.home_org_id),
        sponsor_name: payment.sponsor_name || (payment.home_org_id == null ? 'Kingdom Direct' : 'Sponsor'),
        gross: 0,
        refunds: 0,
      });
    }
    const row = by.get(key);
    row.gross += Number(payment.amount) || 0;
    row.refunds += refundPortion(payment);
    if (payment.sponsor_name) row.sponsor_name = payment.sponsor_name;
  }
  return [...by.values()]
    .map(shapeRevenueRow)
    .sort((a, b) => b.net - a.net || a.sponsor_name.localeCompare(b.sponsor_name));
}

function shapeRevenueRow(row) {
  const gross = money(row.gross);
  const refunds = money(row.refunds);
  return {
    organization_id: row.organization_id == null ? null : Number(row.organization_id),
    sponsor_name: row.sponsor_name || 'Kingdom Direct',
    gross,
    refunds,
    net: money(gross - refunds),
    attribution: 'current_home_org',
  };
}

function shapeRevenueRows(rows) {
  return (rows || []).map(shapeRevenueRow);
}

function inRange(stamp, from, to) {
  const text = String(stamp || '').replace('T', ' ').slice(0, 19);
  if (!text) return false;
  return text >= from && text <= to;
}

function signupsBySponsor(history, { from, to }) {
  const by = new Map();
  for (const row of history || []) {
    if (row.to_org_id == null) continue;
    if (!inRange(row.changed_at, from, to)) continue;
    const key = String(row.to_org_id);
    if (!by.has(key)) {
      by.set(key, {
        organization_id: Number(row.to_org_id),
        sponsor_name: row.sponsor_name || 'Sponsor',
        signups: 0,
      });
    }
    by.get(key).signups += 1;
  }
  return [...by.values()].sort((a, b) => b.signups - a.signups || a.sponsor_name.localeCompare(b.sponsor_name));
}

function membersBySponsor(contacts) {
  const by = new Map();
  for (const contact of contacts || []) {
    const key = sponsorKey(contact.home_org_id);
    if (!by.has(key)) {
      by.set(key, {
        organization_id: contact.home_org_id == null ? null : Number(contact.home_org_id),
        sponsor_name: contact.sponsor_name || (contact.home_org_id == null ? 'Kingdom Direct' : 'Sponsor'),
        members: 0,
      });
    }
    by.get(key).members += 1;
  }
  return [...by.values()].sort((a, b) => b.members - a.members || a.sponsor_name.localeCompare(b.sponsor_name));
}

function mergePartnerTotals(partners, totals, { direct = null, valueKey = 'members' } = {}) {
  const map = new Map((totals || []).map((row) => [sponsorKey(row.organization_id), row]));
  const rows = (partners || []).map((partner) => {
    const found = map.get(String(partner.organization_id));
    return found || {
      organization_id: partner.organization_id,
      sponsor_name: partner.name || partner.sponsor_name,
      [valueKey]: 0,
      ...(valueKey === 'gross' ? { gross: 0, refunds: 0, net: 0, attribution: 'current_home_org' } : {}),
      ...(valueKey === 'signups' ? { signups: 0 } : {}),
      ...(valueKey === 'members' ? { members: 0 } : {}),
    };
  });
  if (direct) rows.push(direct);
  return rows;
}

function csvCell(value) {
  const text = value == null ? '' : String(value);
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
  if (/[",\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

function toCsv(rows, columns) {
  const header = columns.map((col) => csvCell(col.label)).join(',');
  const lines = (rows || []).map((row) => columns.map((col) => csvCell(row[col.key])).join(','));
  return [header, ...lines].join('\n');
}

function parseDateRange(from, to) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to || ''))) {
    const err = new Error('Choose a start and end date (YYYY-MM-DD).');
    err.status = 400;
    throw err;
  }
  if (from > to) {
    const err = new Error('The start date must be on or before the end date.');
    err.status = 400;
    throw err;
  }
  return { from: `${from} 00:00:00`, to: `${to} 23:59:59`, fromDate: from, toDate: to };
}

function wantsCsv(req) {
  return String(req.query?.format || '') === 'csv' || String(req.headers?.accept || '').includes('text/csv');
}

// Aggregated membership payments. Gross is the original captured amount.
// Refunds are refund_amount (or the full amount when a refunded row has none).
// Net is gross minus refunds. Failed, voided, and pending rows are excluded.
// home_org_id is the member's current Home Org.
const REVENUE_SQL = `
  SELECT /* sponsor-report-revenue */
         c.home_org_id AS organization_id,
         COALESCE(o.name, 'Kingdom Direct') AS sponsor_name,
         COALESCE(SUM(CASE WHEN p.status IN ('captured','refunded') THEN p.amount ELSE 0 END), 0) AS gross,
         COALESCE(SUM(CASE
           WHEN p.status = 'refunded' THEN COALESCE(p.refund_amount, p.amount)
           WHEN p.status = 'captured' THEN COALESCE(p.refund_amount, 0)
           ELSE 0 END), 0) AS refunds
    FROM payments p
    JOIN invoices i ON i.id = p.invoice_id
    JOIN subscriptions s ON s.id = i.subscription_id AND s.membership_tier_id IS NOT NULL
    JOIN contacts c ON c.id = COALESCE(i.contact_id, s.contact_id)
    LEFT JOIN organizations o ON o.id = c.home_org_id
   WHERE COALESCE(p.received_at, p.created_at) >= :from
     AND COALESCE(p.received_at, p.created_at) <= :to
     AND p.status IN ('captured', 'refunded')
   GROUP BY c.home_org_id, o.name
`;

const SIGNUP_SQL = `
  SELECT /* sponsor-report-signups */
         h.to_org_id AS organization_id,
         o.name AS sponsor_name,
         COUNT(*) AS signups
    FROM home_org_history h
    JOIN organizations o ON o.id = h.to_org_id
   WHERE h.to_org_id IS NOT NULL
     AND h.changed_at >= :from
     AND h.changed_at <= :to
   GROUP BY h.to_org_id, o.name
`;

const MEMBER_COUNT_SQL = `
  SELECT /* sponsor-report-members */
         c.home_org_id AS organization_id,
         COALESCE(o.name, 'Kingdom Direct') AS sponsor_name,
         COUNT(*) AS members
    FROM contacts c
    LEFT JOIN organizations o ON o.id = c.home_org_id
   GROUP BY c.home_org_id, o.name
`;

const PARTNER_STATUSES = ['invited', 'active', 'paused', 'ended'];

// Default staff view hides ended partners. Ended rows appear only when the
// status filter selects them. Nothing is deleted.
function sponsorStatusFilter(status) {
  const value = String(status || '').trim();
  if (PARTNER_STATUSES.includes(value)) return { mode: 'exact', status: value };
  return { mode: 'open' };
}

function sponsorStatusSql(status) {
  const filter = sponsorStatusFilter(status);
  if (filter.mode === 'exact') return { sql: 'pp.status = :status', params: { status: filter.status } };
  return { sql: "pp.status <> 'ended'", params: {} };
}

function filterSponsorRows(rows, status) {
  const filter = sponsorStatusFilter(status);
  if (filter.mode === 'exact') return (rows || []).filter((row) => row.status === filter.status);
  return (rows || []).filter((row) => row.status !== 'ended');
}

const COMING_SOON = {
  key: 'member_year_credit',
  title: 'Automatic $2 per member per year',
  status: 'coming_soon',
  detail: 'This credit is a later phase. Kingdom Connections handles the sponsor share by hand. Nothing here is calculated or paid out.',
};

module.exports = {
  summarizeMembershipRevenue,
  shapeRevenueRow,
  shapeRevenueRows,
  signupsBySponsor,
  membersBySponsor,
  mergePartnerTotals,
  toCsv,
  parseDateRange,
  wantsCsv,
  money,
  REVENUE_SQL,
  SIGNUP_SQL,
  MEMBER_COUNT_SQL,
  COMING_SOON,
  PARTNER_STATUSES,
  sponsorStatusFilter,
  sponsorStatusSql,
  filterSponsorRows,
};
