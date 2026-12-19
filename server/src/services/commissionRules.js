// =============================================================================
// Sponsor commission rules. Pure functions: no database, no gateway, no I/O.
//
// The $2 is what Kingdom Connections owes a Kingdom Partner. It is not a
// charge to the member or the org. $2 once per membership year (200 cents).
// No proration. Kingdom Direct (no Home Org, or the Kingdom Connections org)
// earns nothing.
// =============================================================================

const ZONE = 'America/Chicago';
const EARN_CENTS = 200;
const GAP_DAYS = 60;
const CLAWBACK_DAYS = 30;

// One object so the exclusion defaults stay in a single place (Q6).
const EXCLUSIONS = {
  excludeComped: true,
  excludeZeroAmount: true,
  excludeSelfSponsored: true,
  compedPriceCents: 0,
};

const KINGDOM_DIRECT_NAMES = new Set(['kingdom connections', 'kingdom connection']);

function zonedParts(input) {
  const date = parseInstant(input);
  if (Number.isNaN(date.getTime())) return null;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const bag = {};
  for (const part of fmt.formatToParts(date)) bag[part.type] = part.value;
  return {
    year: bag.year,
    month: bag.month,
    day: bag.day,
    period: `${bag.year}-${bag.month}`,
    date: `${bag.year}-${bag.month}-${bag.day}`,
  };
}

function parseInstant(value) {
  if (value instanceof Date) return value;
  if (value == null || value === '') return new Date(NaN);
  const text = String(value).trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) return new Date(text);
  // Pool timezone is UTC. Bare datetimes from MySQL are UTC instants.
  return new Date(`${text.replace(' ', 'T')}Z`);
}

function centralDate(input) {
  return zonedParts(input)?.date || null;
}

function periodOf(input) {
  return zonedParts(input)?.period || null;
}

function addDays(isoDate, days) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + Number(days));
  return dt.toISOString().slice(0, 10);
}

function yearEndFromStart(isoDate) {
  const [y, m, d] = String(isoDate).slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y + 1, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().slice(0, 10);
}

function monthBounds(period) {
  if (!/^\d{4}-\d{2}$/.test(String(period || ''))) return null;
  const [y, m] = period.split('-').map(Number);
  if (m < 1 || m > 12) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return {
    period,
    start: `${period}-01`,
    end: `${period}-${String(last).padStart(2, '0')}`,
  };
}

function previousPeriod(input) {
  const parts = zonedParts(input || new Date());
  if (!parts) return null;
  let year = Number(parts.year);
  let month = Number(parts.month) - 1;
  if (month < 1) {
    month = 12;
    year -= 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

function isKingdomDirectOrg(org) {
  if (!org || org.id == null) return true;
  if (Number(org.is_default_home_org) === 1) return true;
  const name = String(org.name || '').trim().toLowerCase();
  return KINGDOM_DIRECT_NAMES.has(name);
}

function dollarsToCents(value) {
  return Math.round((Number(value) || 0) * 100);
}

function netAmountCents(payment) {
  return dollarsToCents(payment?.amount) - dollarsToCents(payment?.fee_amount);
}

function exclusionReason({ payment, tier, selfSponsored }) {
  const net = netAmountCents(payment);
  const price = dollarsToCents(tier?.price);
  const label = `${tier?.name || ''} ${tier?.slug || ''}`;
  if (EXCLUSIONS.excludeZeroAmount && net <= 0) return 'zero';
  if (EXCLUSIONS.excludeComped && (price <= EXCLUSIONS.compedPriceCents || /\bcomp(ed|limentary)?\b/i.test(label))) {
    return 'comped';
  }
  if (EXCLUSIONS.excludeSelfSponsored && selfSponsored) return 'self_sponsored';
  return null;
}

function coveringYear(years, day) {
  return (years || []).find((year) => year.year_start <= day && year.year_end >= day) || null;
}

function yearKind(years, day) {
  const prior = (years || [])
    .filter((year) => year.year_end < day)
    .sort((a, b) => (a.year_end < b.year_end ? 1 : a.year_end > b.year_end ? -1 : b.id - a.id))[0];
  if (!prior) return 'new';
  const limit = addDays(prior.year_end, GAP_DAYS);
  // Gap over 60 days after the year ends = new. Day 60 is still a renewal.
  return day > limit ? 'new' : 'renewal';
}

function isFullRefund(payment) {
  const status = String(payment?.status || '').toLowerCase();
  const amount = Number(payment?.amount || 0);
  const raw = payment?.refund_amount;
  let refund = 0;
  if (raw == null || raw === '') {
    refund = (status === 'refunded' || status === 'voided') ? amount : 0;
  } else {
    refund = Number(raw) || 0;
  }
  if (refund <= 0) return { full: false, partial: false, refund: 0 };
  const partial = refund + 0.009 < amount;
  const full = !partial && refund + 0.009 >= amount;
  return { full, partial, refund };
}

function reversalInstant(payment) {
  if (!payment) return null;
  if (payment.refunded_at) return payment.refunded_at;
  if (payment.voided_at) return payment.voided_at;
  // Voids are same-day reversals. Older rows have no voided_at column value.
  if (String(payment.status || '').toLowerCase() === 'voided') {
    return payment.received_at || payment.created_at || null;
  }
  return null;
}

function withinClawback(payment) {
  const payDay = centralDate(payment?.received_at || payment?.created_at);
  const refundAt = reversalInstant(payment);
  if (!payDay || !refundAt) return false;
  const refundDay = centralDate(refundAt);
  if (!refundDay) return false;
  return refundDay <= addDays(payDay, CLAWBACK_DAYS);
}

function paidStatus(payment) {
  return String(payment?.status || '').toLowerCase();
}

function decidePayment(ctx) {
  const payment = ctx?.payment;
  if (!payment) return { action: 'skip', reason: 'not_found' };
  const status = paidStatus(payment);
  if (!['captured', 'refunded', 'voided'].includes(status)) {
    return { action: 'skip', reason: 'not_paid' };
  }
  if (!ctx.subscription?.id || !ctx.subscription.membership_tier_id) {
    return { action: 'skip', reason: 'not_membership' };
  }
  if ((ctx.events || []).some((event) => event.event_type === 'payment' && Number(event.payment_id) === Number(payment.id))) {
    return { action: 'skip', reason: 'already_recorded' };
  }

  const when = payment.received_at || payment.created_at;
  const day = centralDate(when);
  const period = periodOf(when);
  if (!day || !period) return { action: 'skip', reason: 'bad_timestamp' };

  // Caller passes the Home Org at this payment. An already open year keeps
  // the sponsor stored on that year. A clawback uses the earned entry.
  const sponsorOrgId = ctx.sponsorOrgId == null ? null : Number(ctx.sponsorOrgId);
  const reason = exclusionReason({
    payment,
    tier: ctx.tier,
    selfSponsored: !!ctx.selfSponsored && sponsorOrgId != null,
  });
  const blocksYear = reason === 'zero' || reason === 'comped';
  const eventBase = {
    event_type: 'payment',
    payment_id: payment.id,
    subscription_id: ctx.subscription.id,
    contact_id: ctx.contact.id,
    tier_id: ctx.tier?.id || ctx.subscription.membership_tier_id,
    sponsor_org_id: sponsorOrgId,
    gross_cents: dollarsToCents(payment.amount),
    occurred_at: when,
    backfilled: ctx.backfill ? 1 : 0,
  };

  const stamp = ctx.needsStamp ? {
    subscription_id: ctx.subscription.id,
    sponsor_org_id: sponsorOrgId,
    sponsor_source: ctx.sponsorSource,
    sponsor_locked_at: when,
  } : null;

  if (blocksYear) {
    return {
      action: 'event_only',
      reason,
      stamp,
      event: { ...eventBase, membership_year_id: null, skip_reason: reason },
      year: null,
      entry: null,
    };
  }

  const open = coveringYear(ctx.years, day);
  if (open) {
    const openSponsor = open.sponsor_org_id == null || open.sponsor_org_id === ''
      ? null
      : Number(open.sponsor_org_id);
    return {
      action: 'attach',
      reason: null,
      stamp,
      event: { ...eventBase, membership_year_id: open.id, skip_reason: null, sponsor_org_id: openSponsor },
      year: null,
      entry: null,
      yearId: open.id,
    };
  }

  const kind = yearKind(ctx.years, day);
  const yearNumber = (ctx.years || []).reduce((max, year) => Math.max(max, Number(year.year_number) || 0), 0) + 1;
  const earns = sponsorOrgId != null && !reason;
  const year = {
    contact_id: ctx.contact.id,
    subscription_id: ctx.subscription.id,
    sponsor_org_id: sponsorOrgId,
    year_number: yearNumber,
    year_start: day,
    year_end: yearEndFromStart(day),
    kind,
    earned_at: earns ? when : null,
    first_payment_id: payment.id,
    excluded_reason: reason,
  };
  return {
    action: 'open',
    reason: reason || (earns ? null : 'kingdom_direct'),
    stamp,
    year,
    event: { ...eventBase, skip_reason: reason },
    entry: earns ? {
      sponsor_org_id: sponsorOrgId,
      kind: 'earned',
      amount_cents: EARN_CENTS,
      period,
      payment_id: payment.id,
    } : null,
  };
}

function decideRefund(ctx) {
  const payment = ctx?.payment;
  if (!payment) return { action: 'skip', reason: 'not_found' };
  if (!ctx.subscription?.id || !ctx.subscription.membership_tier_id) {
    return { action: 'skip', reason: 'not_membership' };
  }
  const check = isFullRefund(payment);
  const status = paidStatus(payment);
  if (!check.full && !check.partial && status !== 'refunded' && status !== 'voided') {
    return { action: 'skip', reason: 'not_a_refund' };
  }
  if ((ctx.events || []).some((event) => event.event_type === 'refund' && Number(event.payment_id) === Number(payment.id))) {
    return { action: 'skip', reason: 'already_recorded' };
  }

  const when = reversalInstant(payment) || payment.received_at;
  const year = (ctx.years || []).find((item) => Number(item.first_payment_id) === Number(payment.id)) || null;
  const earned = year
    ? (ctx.entries || []).find((entry) => entry.kind === 'earned' && Number(entry.membership_year_id) === Number(year.id))
    : null;
  const already = year
    ? (ctx.entries || []).some((entry) => entry.kind === 'clawback' && Number(entry.membership_year_id) === Number(year.id))
    : false;

  let note = null;
  let entry = null;
  if (check.partial) note = 'partial_refund_no_clawback';
  else if (!check.full) note = 'not_full';
  else if (!earned) note = 'no_earned_entry';
  else if (already) note = 'already_clawed_back';
  else if (!withinClawback(payment)) note = 'outside_window';
  else {
    entry = {
      membership_year_id: year.id,
      sponsor_org_id: earned.sponsor_org_id,
      kind: 'clawback',
      amount_cents: -EARN_CENTS,
      period: periodOf(when),
      payment_id: payment.id,
    };
  }

  return {
    action: 'refund',
    note,
    event: {
      event_type: 'refund',
      payment_id: payment.id,
      subscription_id: ctx.subscription.id,
      membership_year_id: year?.id || null,
      contact_id: ctx.contact?.id || ctx.subscription.contact_id,
      tier_id: ctx.tier?.id || ctx.subscription.membership_tier_id,
      sponsor_org_id: earned?.sponsor_org_id || year?.sponsor_org_id || ctx.sponsorOrgId || null,
      gross_cents: -dollarsToCents(check.refund || payment.amount),
      occurred_at: when,
      backfilled: ctx.backfill ? 1 : 0,
      skip_reason: note,
    },
    entry,
  };
}

function sumEntries(entries, sponsorId, predicate) {
  return (entries || []).reduce((sum, entry) => {
    if (Number(entry.sponsor_org_id) !== Number(sponsorId)) return sum;
    if (entry.close_id != null && Number(entry.close_id) !== 0) return sum;
    if (!predicate(entry)) return sum;
    return sum + Number(entry.amount_cents || 0);
  }, 0);
}

function remainingAfterCloses(approvedCloses, payments) {
  const ordered = (approvedCloses || [])
    .filter((close) => close.status === 'approved' || close.status === 'exported')
    .sort((a, b) => String(a.period).localeCompare(String(b.period)) || Number(a.id) - Number(b.id));
  const remain = new Map();
  for (const close of ordered) {
    const ids = new Set((close.lines || []).map((line) => Number(line.sponsor_org_id)));
    for (const id of remain.keys()) ids.add(id);
    for (const sponsorId of ids) {
      const line = (close.lines || []).find((item) => Number(item.sponsor_org_id) === Number(sponsorId));
      const paid = (payments || [])
        .filter((item) => Number(item.close_id) === Number(close.id) && Number(item.sponsor_org_id) === Number(sponsorId))
        .reduce((sum, item) => sum + Number(item.amount_cents || 0), 0);
      if (line) remain.set(sponsorId, Number(line.net_cents) - paid);
      else remain.set(sponsorId, (remain.get(sponsorId) || 0) - paid);
    }
  }
  return remain;
}

function buildCloseLines({ period, entries, approvedCloses, payments, sponsorNames }) {
  const bounds = monthBounds(period);
  if (!bounds) {
    const err = new Error('Period must be YYYY-MM.');
    err.status = 400;
    throw err;
  }
  const openEntries = (entries || []).filter((entry) => entry.close_id == null);
  const carried = remainingAfterCloses(
    (approvedCloses || []).filter((close) => String(close.period) < period),
    payments
  );
  const sponsorIds = new Set();
  for (const entry of openEntries) {
    if (entry.sponsor_org_id != null) sponsorIds.add(Number(entry.sponsor_org_id));
  }
  for (const [sponsorId, amount] of carried.entries()) {
    if (amount !== 0) sponsorIds.add(Number(sponsorId));
  }

  const lines = [];
  const entryIds = [];
  for (const sponsorId of [...sponsorIds].sort((a, b) => a - b)) {
    const earned = sumEntries(openEntries, sponsorId, (entry) => entry.kind === 'earned' && entry.period === period);
    const clawback = sumEntries(openEntries, sponsorId, (entry) => entry.kind === 'clawback' && entry.period === period);
    const prior = sumEntries(openEntries, sponsorId, (entry) => entry.period < period);
    const carry = carried.get(sponsorId) || 0;
    for (const entry of openEntries) {
      if (Number(entry.sponsor_org_id) !== sponsorId) continue;
      if (entry.period === period || entry.period < period) entryIds.push(entry.id);
    }
    const net = earned + clawback + prior + carry;
    if (earned === 0 && clawback === 0 && prior === 0 && carry === 0) continue;
    lines.push({
      sponsor_org_id: sponsorId,
      sponsor_name: (sponsorNames && sponsorNames.get(sponsorId)) || `Sponsor ${sponsorId}`,
      earned_cents: earned,
      clawback_cents: clawback,
      prior_unclosed_cents: prior,
      carried_forward_cents: carry,
      net_cents: net,
    });
  }
  const totals = lines.reduce((bag, line) => {
    bag.earned_cents += line.earned_cents;
    bag.clawback_cents += line.clawback_cents;
    bag.prior_unclosed_cents += line.prior_unclosed_cents;
    bag.carried_forward_cents += line.carried_forward_cents;
    bag.net_cents += line.net_cents;
    return bag;
  }, { earned_cents: 0, clawback_cents: 0, prior_unclosed_cents: 0, carried_forward_cents: 0, net_cents: 0, sponsors: lines.length });
  return { lines, entryIds, totals };
}

function paidAgainst(payments, closeId, sponsorId) {
  return (payments || [])
    .filter((item) => Number(item.close_id) === Number(closeId) && Number(item.sponsor_org_id) === Number(sponsorId))
    .reduce((sum, item) => sum + Number(item.amount_cents || 0), 0);
}

function withPaid(lines, payments, closeId) {
  return (lines || []).map((line) => {
    const paid = paidAgainst(payments, closeId, line.sponsor_org_id);
    const netOwed = Number(line.net_cents) - paid;
    let paid_status = 'unpaid';
    if (paid > 0 && netOwed > 0) paid_status = 'partial';
    else if (netOwed <= 0 && (paid > 0 || Number(line.net_cents) <= 0)) paid_status = Number(line.net_cents) <= 0 && paid === 0 ? 'nothing_owed' : 'paid';
    if (Number(line.net_cents) > 0 && netOwed <= 0) paid_status = 'paid';
    return { ...line, paid_cents: paid, net_owed_cents: netOwed, paid_status };
  });
}

function canApprove({ creatorId, approverId, otherApproverCount }) {
  if (!approverId) {
    const err = new Error('An approver is required.');
    err.status = 400;
    throw err;
  }
  if (Number(creatorId) === Number(approverId)) {
    if (Number(otherApproverCount) > 0) {
      return { ok: false, error: 'A different person must approve this close.' };
    }
    return {
      ok: true,
      warning: 'Only one commission approver exists, so the same person created and approved this close.',
    };
  }
  return { ok: true, warning: null };
}

function assertSafeReference(reference) {
  if (reference == null || String(reference).trim() === '') return null;
  const text = String(reference).trim().slice(0, 120);
  if (/routing|account\s*number|\baba\b|iban|swift/i.test(text)) {
    const err = new Error('Do not store a bank account or routing number. Use a check number or other reference that is not a bank number.');
    err.status = 400;
    throw err;
  }
  return text;
}

function payoutPreview(lines) {
  return (lines || [])
    .filter((line) => Number(line.net_owed_cents) > 0)
    .map((line) => ({
      sponsor_org_id: line.sponsor_org_id,
      sponsor_name: line.sponsor_name,
      amount_cents: Number(line.net_owed_cents),
      amount: (Number(line.net_owed_cents) / 100).toFixed(2),
    }));
}

function flagOn(value) {
  if (value == null) return false;
  if (value === true || value === 1) return true;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^(1|true|on|yes)$/i.test(trimmed)) return true;
    try { return flagOn(JSON.parse(trimmed)); } catch (_err) { return false; }
  }
  if (typeof value === 'object') {
    if (value.enabled === true || value.enabled === 1) return true;
    if (typeof value.enabled === 'string' && /^(1|true|on|yes)$/i.test(value.enabled)) return true;
  }
  return false;
}

function isActiveMembership(sub, monthEnd) {
  if (!sub || !sub.membership_tier_id) return false;
  if (!sub.start_date || String(sub.start_date).slice(0, 10) > monthEnd) return false;
  if (sub.end_date && String(sub.end_date).slice(0, 10) < monthEnd) return false;
  if (String(sub.status || '') === 'canceled') return false;
  return true;
}

function sponsorKeyForActive(row) {
  if (row.sponsor_locked_at) {
    return {
      sponsor_org_id: row.sponsor_org_id == null ? null : Number(row.sponsor_org_id),
      sponsor_name: row.sponsor_org_id == null ? 'Kingdom Direct' : (row.locked_sponsor_name || 'Sponsor'),
    };
  }
  const homeId = row.home_org_id == null ? null : Number(row.home_org_id);
  const direct = homeId == null || Number(row.home_is_default) === 1
    || KINGDOM_DIRECT_NAMES.has(String(row.home_org_name || '').trim().toLowerCase());
  if (direct) return { sponsor_org_id: null, sponsor_name: 'Kingdom Direct' };
  return { sponsor_org_id: homeId, sponsor_name: row.home_org_name || 'Sponsor' };
}

function bucketActive(rows, monthEnd) {
  const sponsors = new Map();
  const tiers = new Map();
  let total = 0;
  let direct = 0;
  for (const row of rows || []) {
    if (!isActiveMembership(row, monthEnd)) continue;
    total += 1;
    const who = sponsorKeyForActive(row);
    if (who.sponsor_org_id == null) direct += 1;
    const key = who.sponsor_org_id == null ? 'direct' : String(who.sponsor_org_id);
    if (!sponsors.has(key)) sponsors.set(key, { ...who, active_count: 0 });
    sponsors.get(key).active_count += 1;
    const tierId = Number(row.membership_tier_id);
    if (!tiers.has(tierId)) tiers.set(tierId, { tier_id: tierId, tier_name: row.tier_name || 'Tier', active_count: 0 });
    tiers.get(tierId).active_count += 1;
  }
  return {
    total,
    kingdom_direct: direct,
    sponsors: [...sponsors.values()].sort((a, b) => (b.active_count - a.active_count) || String(a.sponsor_name).localeCompare(String(b.sponsor_name))),
    tiers: [...tiers.values()].sort((a, b) => String(a.tier_name).localeCompare(String(b.tier_name))),
  };
}

// User-facing words. Database columns and JSON fields stay prior_unclosed_cents.
const EARLIER_MONTHS_LABEL = 'Earlier months, not yet closed';

function shapeOrgStatement(row) {
  const paid = Number(row.paid_cents || 0);
  const net = Number(row.net_cents || 0) - paid;
  let paid_status = 'unpaid';
  if (net <= 0 && Number(row.net_cents || 0) > 0) paid_status = 'paid';
  else if (paid > 0 && net > 0) paid_status = 'partial';
  else if (Number(row.net_cents || 0) <= 0) paid_status = 'nothing_owed';
  return {
    period: row.period,
    close_status: row.close_status,
    earned_cents: Number(row.earned_cents || 0),
    clawback_cents: Number(row.clawback_cents || 0),
    prior_unclosed_cents: Number(row.prior_unclosed_cents || 0),
    carried_forward_cents: Number(row.carried_forward_cents || 0),
    net_cents: Number(row.net_cents || 0),
    paid_cents: paid,
    net_owed_cents: net,
    paid_status,
    paid_on: row.paid_on || null,
  };
}

function statementCsvColumns() {
  return [
    { label: 'Sponsor', key: 'sponsor_name' },
    { label: 'Sponsor id', key: 'sponsor_org_id' },
    { label: 'Earned', value: (row) => dollars(row.earned_cents) },
    { label: 'Clawbacks', value: (row) => dollars(row.clawback_cents) },
    { label: EARLIER_MONTHS_LABEL, value: (row) => dollars(row.prior_unclosed_cents) },
    { label: 'Carried forward', value: (row) => dollars(row.carried_forward_cents) },
    { label: 'Paid', value: (row) => dollars(row.paid_cents) },
    { label: 'Net owed', value: (row) => dollars(row.net_owed_cents) },
    { label: 'Paid status', key: 'paid_status' },
  ];
}

function csvEscape(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function toCsv(rows, columns) {
  const header = columns.map((column) => csvEscape(column.label)).join(',');
  const body = (rows || []).map((row) => columns.map((column) => {
    const value = typeof column.value === 'function' ? column.value(row) : row[column.key];
    return csvEscape(value);
  }).join(','));
  return `${[header, ...body].join('\n')}\n`;
}

function dollars(cents) {
  return (Number(cents || 0) / 100).toFixed(2);
}

module.exports = {
  ZONE,
  EARN_CENTS,
  GAP_DAYS,
  CLAWBACK_DAYS,
  EXCLUSIONS,
  zonedParts,
  parseInstant,
  centralDate,
  periodOf,
  addDays,
  yearEndFromStart,
  monthBounds,
  previousPeriod,
  isKingdomDirectOrg,
  dollarsToCents,
  netAmountCents,
  exclusionReason,
  coveringYear,
  yearKind,
  isFullRefund,
  withinClawback,
  decidePayment,
  decideRefund,
  buildCloseLines,
  withPaid,
  paidAgainst,
  canApprove,
  assertSafeReference,
  payoutPreview,
  flagOn,
  isActiveMembership,
  sponsorKeyForActive,
  bucketActive,
  EARLIER_MONTHS_LABEL,
  shapeOrgStatement,
  statementCsvColumns,
  toCsv,
  dollars,
};
