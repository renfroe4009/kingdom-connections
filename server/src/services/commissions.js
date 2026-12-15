// =============================================================================
// Sponsor commission ledger.
//
// recordMembershipPayment(paymentId) and recordRefund(paymentId) are the only
// writers of membership years, events, and $2 entries. Callers wrap them so a
// ledger error never fails a captured payment. Nothing here charges a card,
// calls a gateway, or sends mail.
//
// membership_events and commission_entries are append-only in code. close_id
// may be set once, from NULL, when a close is approved. Triggers do the same
// when the MySQL user is allowed to create them (migration 008).
//
// subscriptions.sponsor_org_id is the original stamp, written once. Each
// membership year that opens takes its sponsor from the member's Home Org
// at that earning payment (Decided by Steve, Dec 15 2026). An open year,
// its earned entry, and a clawback of that year stay with the org that
// earned them.
// =============================================================================

const { db } = require('../db');
const { logActivity } = require('./activity');
const rules = require('./commissionRules');

const PAYOUT_FLAG = 'commissions.payouts_enabled';

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function q(conn, sql, params) {
  return (conn || db).query(sql, params);
}

function mapPaymentRow(row) {
  if (!row) return null;
  const subscription = row.sub_id ? {
    id: Number(row.sub_id),
    contact_id: Number(row.sub_contact_id || row.contact_id),
    membership_tier_id: row.membership_tier_id == null ? null : Number(row.membership_tier_id),
    sponsor_org_id: row.sponsor_org_id == null ? null : Number(row.sponsor_org_id),
    sponsor_locked_at: row.sponsor_locked_at || null,
    sponsor_source: row.sponsor_source || null,
    start_date: row.sub_start_date || null,
    name: row.sub_name || null,
  } : null;
  return {
    payment: {
      id: Number(row.id),
      amount: row.amount,
      fee_amount: row.fee_amount,
      status: row.status,
      received_at: row.received_at,
      created_at: row.created_at,
      refund_amount: row.refund_amount,
      refunded_at: row.refunded_at,
      voided_at: row.voided_at,
    },
    invoice: {
      id: Number(row.invoice_id),
      contact_id: row.contact_id == null ? null : Number(row.contact_id),
      subscription_id: row.subscription_id == null ? null : Number(row.subscription_id),
      memo: row.memo,
      issue_date: row.issue_date,
    },
    subscription,
    contact: {
      id: Number(row.sub_contact_id || row.contact_id),
      home_org_id: row.home_org_id == null ? null : Number(row.home_org_id),
    },
    homeOrg: row.home_org_id == null ? null : {
      id: Number(row.home_org_id),
      name: row.home_org_name,
      is_default_home_org: row.home_is_default,
    },
    tier: row.tier_id == null ? null : {
      id: Number(row.tier_id),
      name: row.tier_name,
      slug: row.tier_slug,
      price: row.tier_price,
    },
  };
}

async function loadPaymentRow(conn, paymentId) {
  const [[row]] = await q(conn,
    `SELECT /* commission-payment-context */
            p.id, p.amount, p.fee_amount, p.status, p.received_at, p.created_at,
            p.refund_amount, p.refunded_at, p.voided_at, p.invoice_id,
            i.contact_id, i.subscription_id, i.memo, i.issue_date,
            s.id AS sub_id, s.contact_id AS sub_contact_id, s.membership_tier_id,
            s.sponsor_org_id, s.sponsor_locked_at, s.sponsor_source,
            s.start_date AS sub_start_date, s.name AS sub_name,
            c.home_org_id, ho.name AS home_org_name, pp.is_default_home_org AS home_is_default,
            t.id AS tier_id, t.name AS tier_name, t.slug AS tier_slug, t.price AS tier_price
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       LEFT JOIN subscriptions s ON s.id = i.subscription_id
       LEFT JOIN contacts c ON c.id = COALESCE(s.contact_id, i.contact_id)
       LEFT JOIN organizations ho ON ho.id = c.home_org_id
       LEFT JOIN partner_profiles pp ON pp.organization_id = ho.id
       LEFT JOIN membership_tiers t ON t.id = s.membership_tier_id
      WHERE p.id = :id`,
    { id: paymentId }
  );
  return mapPaymentRow(row);
}

function looksLikeMembership(mapped) {
  if (!mapped) return false;
  if (mapped.subscription?.membership_tier_id) return true;
  const memo = String(mapped.invoice?.memo || '');
  return memo.startsWith('Membership —') || memo.includes('COMMISSION TEST');
}

async function attachFallbackSubscription(conn, mapped) {
  if (!mapped || mapped.subscription?.membership_tier_id || !mapped.contact?.id) return mapped;
  if (!looksLikeMembership(mapped)) return mapped;
  const [[row]] = await q(conn,
    `SELECT /* commission-fallback-sub */
            s.id AS sub_id, s.contact_id AS sub_contact_id, s.membership_tier_id,
            s.sponsor_org_id, s.sponsor_locked_at, s.sponsor_source,
            s.start_date AS sub_start_date, s.name AS sub_name,
            t.id AS tier_id, t.name AS tier_name, t.slug AS tier_slug, t.price AS tier_price
       FROM subscriptions s
       JOIN membership_tiers t ON t.id = s.membership_tier_id
      WHERE s.contact_id = :contactId
      ORDER BY (s.start_date = :issueDate) DESC, s.id DESC
      LIMIT 1`,
    { contactId: mapped.contact.id, issueDate: mapped.invoice.issue_date || null }
  );
  if (!row) return mapped;
  mapped.subscription = {
    id: Number(row.sub_id),
    contact_id: Number(row.sub_contact_id),
    membership_tier_id: Number(row.membership_tier_id),
    sponsor_org_id: row.sponsor_org_id == null ? null : Number(row.sponsor_org_id),
    sponsor_locked_at: row.sponsor_locked_at || null,
    sponsor_source: row.sponsor_source || null,
    start_date: row.sub_start_date,
    name: row.sub_name,
  };
  mapped.tier = {
    id: Number(row.tier_id),
    name: row.tier_name,
    slug: row.tier_slug,
    price: row.tier_price,
  };
  mapped.linkedFallback = true;
  return mapped;
}

async function loadOrg(conn, orgId) {
  if (!orgId) return null;
  const [[row]] = await q(conn,
    `SELECT /* commission-org */ o.id, o.name, pp.is_default_home_org
       FROM organizations o
       LEFT JOIN partner_profiles pp ON pp.organization_id = o.id
      WHERE o.id = :id`,
    { id: orgId }
  );
  return row || null;
}

async function homeOrgAt(conn, contactId, at, currentHomeOrgId) {
  const [[row]] = await q(conn,
    `SELECT /* commission-home-at */ to_org_id
       FROM home_org_history
      WHERE contact_id = :contactId AND changed_at <= :at
      ORDER BY changed_at DESC, id DESC
      LIMIT 1`,
    { contactId, at: at || '1970-01-01 00:00:00' }
  );
  if (row) return row.to_org_id == null ? null : Number(row.to_org_id);
  return currentHomeOrgId == null ? null : Number(currentHomeOrgId);
}

async function isSelfSponsored(conn, contactId, orgId) {
  if (!contactId || !orgId) return false;
  const [[row]] = await q(conn,
    `SELECT /* commission-self-sponsored */ u.id
       FROM users u
       LEFT JOIN org_portal_roles r ON r.user_id = u.id AND r.organization_id = :orgId
       LEFT JOIN partner_profiles pp ON pp.organization_id = :orgId
      WHERE u.contact_id = :contactId
        AND (
          r.role IN ('admin', 'viewer')
          OR pp.primary_contact_id = :contactId
          OR pp.card_editor_contact_id = :contactId
        )
      LIMIT 1`,
    { contactId, orgId }
  );
  return !!row;
}

async function loadYears(conn, contactId) {
  const [rows] = await q(conn,
    `SELECT /* commission-years */
            id, contact_id, subscription_id, sponsor_org_id, year_number, year_start, year_end,
            kind, earned_at, first_payment_id, excluded_reason
       FROM membership_years
      WHERE contact_id = :contactId
      ORDER BY year_start, id`,
    { contactId }
  );
  return rows || [];
}

async function loadEntries(conn, contactId) {
  const [rows] = await q(conn,
    `SELECT /* commission-entries-for-contact */
            e.id, e.membership_year_id, e.sponsor_org_id, e.kind, e.amount_cents, e.period, e.close_id, e.payment_id
       FROM commission_entries e
       JOIN membership_years y ON y.id = e.membership_year_id
      WHERE y.contact_id = :contactId`,
    { contactId }
  );
  return rows || [];
}

async function loadEvents(conn, paymentId) {
  const [rows] = await q(conn,
    `SELECT /* commission-events-for-payment */ id, event_type, payment_id, membership_year_id, skip_reason
       FROM membership_events
      WHERE payment_id = :paymentId`,
    { paymentId }
  );
  return rows || [];
}

async function resolveHomeSponsor(conn, contactId, when, currentHomeOrgId, backfill) {
  const homeId = await homeOrgAt(conn, contactId, when, currentHomeOrgId);
  const org = homeId ? await loadOrg(conn, homeId) : null;
  if (!org || rules.isKingdomDirectOrg(org)) {
    return {
      sponsorOrgId: null,
      sponsorSource: backfill ? 'backfill' : 'kingdom_direct',
    };
  }
  return {
    sponsorOrgId: Number(org.id),
    sponsorSource: backfill ? 'backfill' : 'home_org',
  };
}

async function buildDecisionContext(conn, paymentId, { backfill = false } = {}) {
  let mapped = await loadPaymentRow(conn, paymentId);
  if (!mapped) return { payment: null };
  mapped = await attachFallbackSubscription(conn, mapped);
  if (!mapped.subscription?.membership_tier_id) {
    return { ...mapped, membership: false };
  }
  const when = mapped.payment.received_at || mapped.payment.created_at;
  // Year sponsor is the Home Org at this payment, including a renewal.
  // The subscription stamp stays the original sponsor and is written only
  // while sponsor_locked_at is null. Self-sponsored uses this year's org.
  const resolved = await resolveHomeSponsor(
    conn,
    mapped.contact.id,
    when,
    mapped.contact.home_org_id,
    backfill
  );
  const sponsorOrgId = resolved.sponsorOrgId;
  const sponsorSource = resolved.sponsorSource;
  const needsStamp = !mapped.subscription.sponsor_locked_at;
  const selfSponsored = sponsorOrgId ? await isSelfSponsored(conn, mapped.contact.id, sponsorOrgId) : false;
  const years = await loadYears(conn, mapped.contact.id);
  const entries = await loadEntries(conn, mapped.contact.id);
  const events = await loadEvents(conn, paymentId);
  return {
    ...mapped,
    membership: true,
    sponsorOrgId,
    sponsorSource,
    needsStamp,
    selfSponsored,
    years,
    entries,
    events,
    backfill,
  };
}

async function persistPaymentDecision(conn, ctx, decision, { backfill }) {
  if (ctx.linkedFallback && ctx.subscription?.id && ctx.invoice?.id) {
    await q(conn,
      `UPDATE invoices SET subscription_id = :sid
        WHERE id = :id AND subscription_id IS NULL`,
      { sid: ctx.subscription.id, id: ctx.invoice.id }
    );
  }
  if (decision.stamp) {
    await q(conn,
      `UPDATE /* commission-stamp */ subscriptions
          SET sponsor_org_id = :sponsorOrgId,
              sponsor_locked_at = :lockedAt,
              sponsor_source = :source
        WHERE id = :id AND sponsor_locked_at IS NULL`,
      {
        id: decision.stamp.subscription_id,
        sponsorOrgId: decision.stamp.sponsor_org_id,
        lockedAt: decision.stamp.sponsor_locked_at,
        source: decision.stamp.sponsor_source,
      }
    );
  }
  let yearId = decision.yearId || decision.event.membership_year_id || null;
  if (decision.year) {
    const [ins] = await q(conn,
      `INSERT /* commission-insert-year */ INTO membership_years
         (contact_id, subscription_id, sponsor_org_id, year_number, year_start, year_end,
          kind, earned_at, first_payment_id, excluded_reason)
       VALUES
         (:contactId, :subscriptionId, :sponsorOrgId, :yearNumber, :yearStart, :yearEnd,
          :kind, :earnedAt, :firstPaymentId, :excludedReason)`,
      {
        contactId: decision.year.contact_id,
        subscriptionId: decision.year.subscription_id,
        sponsorOrgId: decision.year.sponsor_org_id,
        yearNumber: decision.year.year_number,
        yearStart: decision.year.year_start,
        yearEnd: decision.year.year_end,
        kind: decision.year.kind,
        earnedAt: decision.year.earned_at,
        firstPaymentId: decision.year.first_payment_id,
        excludedReason: decision.year.excluded_reason,
      }
    );
    yearId = ins.insertId;
  }
  const [eventIns] = await q(conn,
    `INSERT /* commission-insert-event */ INTO membership_events
       (event_type, payment_id, subscription_id, membership_year_id, contact_id, tier_id,
        sponsor_org_id, gross_cents, occurred_at, backfilled, skip_reason)
     VALUES
       (:eventType, :paymentId, :subscriptionId, :yearId, :contactId, :tierId,
        :sponsorOrgId, :grossCents, :occurredAt, :backfilled, :skipReason)`,
    {
      eventType: decision.event.event_type,
      paymentId: decision.event.payment_id,
      subscriptionId: decision.event.subscription_id,
      yearId,
      contactId: decision.event.contact_id,
      tierId: decision.event.tier_id,
      sponsorOrgId: decision.event.sponsor_org_id,
      grossCents: decision.event.gross_cents,
      occurredAt: decision.event.occurred_at,
      backfilled: backfill ? 1 : (decision.event.backfilled || 0),
      skipReason: decision.event.skip_reason || null,
    }
  );
  let entryId = null;
  if (decision.entry) {
    const [entryIns] = await q(conn,
      `INSERT /* commission-insert-entry */ INTO commission_entries
         (membership_year_id, sponsor_org_id, kind, amount_cents, period, payment_id)
       VALUES
         (:yearId, :sponsorOrgId, :kind, :amountCents, :period, :paymentId)`,
      {
        yearId: decision.entry.membership_year_id || yearId,
        sponsorOrgId: decision.entry.sponsor_org_id,
        kind: decision.entry.kind,
        amountCents: decision.entry.amount_cents,
        period: decision.entry.period,
        paymentId: decision.entry.payment_id,
      }
    );
    entryId = entryIns.insertId;
  }
  return {
    action: decision.action,
    reason: decision.reason || decision.note || null,
    yearId,
    eventId: eventIns.insertId,
    entryId,
    amount_cents: decision.entry ? decision.entry.amount_cents : 0,
    period: decision.entry?.period || null,
    kind: decision.year?.kind || null,
    sponsor_org_id: decision.entry?.sponsor_org_id ?? decision.year?.sponsor_org_id ?? decision.event?.sponsor_org_id ?? null,
  };
}

async function withTransaction(work) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await work(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try { await conn.rollback(); } catch (_rollback) { /* already failed */ }
    throw err;
  } finally {
    conn.release();
  }
}

async function recordMembershipPayment(paymentId, opts = {}) {
  const id = Number(paymentId);
  if (!id) return { ok: false, skipped: true, reason: 'not_found' };
  try {
    return await withTransaction(async (conn) => {
      const ctx = await buildDecisionContext(conn, id, { backfill: !!opts.backfill });
      if (!ctx.payment) return { ok: false, skipped: true, reason: 'not_found', paymentId: id };
      if (!ctx.membership) return { ok: true, skipped: true, reason: 'not_membership', paymentId: id };
      const decision = rules.decidePayment(ctx);
      if (decision.action === 'skip') {
        return { ok: true, skipped: true, reason: decision.reason, paymentId: id };
      }
      const saved = await persistPaymentDecision(conn, ctx, decision, { backfill: !!opts.backfill });
      return { ok: true, skipped: false, paymentId: id, ...saved };
    });
  } catch (err) {
    if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
      return { ok: true, skipped: true, reason: 'already_recorded', paymentId: id };
    }
    throw err;
  }
}

async function recordRefund(paymentId, opts = {}) {
  const id = Number(paymentId);
  if (!id) return { ok: false, skipped: true, reason: 'not_found' };
  await recordMembershipPayment(id, opts);
  try {
    return await withTransaction(async (conn) => {
      const ctx = await buildDecisionContext(conn, id, { backfill: !!opts.backfill });
      if (!ctx.payment) return { ok: false, skipped: true, reason: 'not_found', paymentId: id };
      if (!ctx.membership) return { ok: true, skipped: true, reason: 'not_membership', paymentId: id };
      const decision = rules.decideRefund(ctx);
      if (decision.action === 'skip') {
        return { ok: true, skipped: true, reason: decision.reason, paymentId: id };
      }
      const saved = await persistPaymentDecision(conn, ctx, decision, { backfill: !!opts.backfill });
      return { ok: true, skipped: false, paymentId: id, ...saved, note: decision.note };
    });
  } catch (err) {
    if (err && (err.code === 'ER_DUP_ENTRY' || err.errno === 1062)) {
      return { ok: true, skipped: true, reason: 'already_recorded', paymentId: id };
    }
    throw err;
  }
}

async function listCandidatePaymentIds(conn) {
  const [rows] = await q(conn,
    `SELECT /* commission-backfill-ids */ p.id
       FROM payments p
       JOIN invoices i ON i.id = p.invoice_id
       LEFT JOIN subscriptions s ON s.id = i.subscription_id
       LEFT JOIN membership_events e ON e.payment_id = p.id AND e.event_type = 'payment'
      WHERE p.status IN ('captured', 'refunded', 'voided')
        AND e.id IS NULL
        AND (
          s.membership_tier_id IS NOT NULL
          OR i.memo LIKE 'Membership —%'
          OR i.memo LIKE '%COMMISSION TEST%'
        )
      ORDER BY COALESCE(p.received_at, p.created_at), p.id`
  );
  return (rows || []).map((row) => Number(row.id));
}

function describePlan(result) {
  if (!result || result.skipped) return `payment ${result?.paymentId}: skip ${result?.reason || 'unknown'}`;
  const earned = result.amount_cents ? ` entry ${result.amount_cents} cents in ${result.period}` : ' no $2';
  return `payment ${result.paymentId}: ${result.action}${result.kind ? ` ${result.kind}` : ''}${earned}`;
}

function rememberDecision(overlay, ctx, decision) {
  const contactId = ctx.contact?.id;
  if (!contactId) return;
  if (decision.stamp && ctx.subscription?.id) {
    overlay.stamps.set(ctx.subscription.id, decision.stamp);
  }
  if (decision.year) {
    const list = overlay.years.get(contactId) || [];
    const year = { ...decision.year, id: overlay.nextYearId++ };
    list.push(year);
    overlay.years.set(contactId, list);
    if (decision.entry) {
      const entries = overlay.entries.get(contactId) || [];
      entries.push({ ...decision.entry, membership_year_id: year.id, id: overlay.nextEntryId++, close_id: null });
      overlay.entries.set(contactId, entries);
    }
  }
  if (decision.event) {
    const events = overlay.events.get(decision.event.payment_id) || [];
    events.push({ ...decision.event, id: overlay.nextEventId++ });
    overlay.events.set(decision.event.payment_id, events);
  }
  if (decision.entry && decision.action === 'refund') {
    const entries = overlay.entries.get(contactId) || [];
    entries.push({ ...decision.entry, id: overlay.nextEntryId++, close_id: null });
    overlay.entries.set(contactId, entries);
  }
}

function applyBackfillOverlay(ctx, overlay) {
  if (!ctx?.membership) return ctx;
  const extraYears = overlay.years.get(ctx.contact.id) || [];
  ctx.years = [...(ctx.years || []), ...extraYears];
  ctx.entries = [...(ctx.entries || []), ...(overlay.entries.get(ctx.contact.id) || [])];
  ctx.events = [...(ctx.events || []), ...(overlay.events.get(ctx.payment.id) || [])];
  const stamp = overlay.stamps.get(ctx.subscription.id);
  if (stamp && !ctx.subscription.sponsor_locked_at) {
    // Remember that the original stamp is already planned. This payment's
    // year sponsor stays the Home Org at this payment's time.
    ctx.needsStamp = false;
    ctx.subscription.sponsor_locked_at = stamp.sponsor_locked_at;
    ctx.subscription.sponsor_org_id = stamp.sponsor_org_id;
    ctx.subscription.sponsor_source = stamp.sponsor_source;
  }
  return ctx;
}

async function backfillMembershipPayments({ dryRun = true, log = () => {} } = {}) {
  const ids = await listCandidatePaymentIds(db);
  const plan = [];
  if (dryRun) {
    log(`dry-run: ${ids.length} membership payment(s) have no ledger event`);
    const overlay = {
      years: new Map(),
      entries: new Map(),
      events: new Map(),
      stamps: new Map(),
      nextYearId: 100000,
      nextEntryId: 100000,
      nextEventId: 100000,
    };
    for (const id of ids) {
      const ctx = applyBackfillOverlay(await buildDecisionContext(db, id, { backfill: true }), overlay);
      if (!ctx.membership) {
        const summary = { ok: true, skipped: true, reason: 'not_membership', paymentId: id };
        plan.push(summary);
        log(describePlan(summary));
        continue;
      }
      const decision = rules.decidePayment(ctx);
      const summary = decision.action === 'skip'
        ? { ok: true, skipped: true, reason: decision.reason, paymentId: id }
        : {
          ok: true,
          skipped: false,
          paymentId: id,
          action: decision.action,
          kind: decision.year?.kind || null,
          amount_cents: decision.entry?.amount_cents || 0,
          period: decision.entry?.period || null,
          sponsor_org_id: decision.entry?.sponsor_org_id || decision.year?.sponsor_org_id || null,
          reason: decision.reason || null,
        };
      if (decision.action !== 'skip') rememberDecision(overlay, ctx, decision);
      plan.push(summary);
      log(describePlan(summary));
      const status = String(ctx.payment.status || '').toLowerCase();
      if (status === 'refunded' || status === 'voided' || Number(ctx.payment.refund_amount) > 0) {
        const refundCtx = applyBackfillOverlay(ctx, overlay);
        const refundDecision = rules.decideRefund(refundCtx);
        if (refundDecision.action !== 'skip') rememberDecision(overlay, refundCtx, refundDecision);
        const refundSummary = refundDecision.action === 'skip'
          ? { ok: true, skipped: true, reason: refundDecision.reason, paymentId: id }
          : {
            ok: true,
            skipped: false,
            paymentId: id,
            action: 'refund',
            amount_cents: refundDecision.entry?.amount_cents || 0,
            period: refundDecision.entry?.period || null,
            note: refundDecision.note,
          };
        plan.push(refundSummary);
        log(describePlan(refundSummary));
      }
    }
    log('dry-run only. Pass { dryRun: false } to write.');
    return { dryRun: true, count: plan.length, plan };
  }

  for (const id of ids) {
    const summary = await recordMembershipPayment(id, { backfill: true });
    plan.push(summary);
    log(describePlan(summary));
    const [[pay]] = await db.query(
      'SELECT status, refund_amount FROM payments WHERE id = :id',
      { id }
    );
    const payStatus = String(pay?.status || '').toLowerCase();
    if (pay && (payStatus === 'refunded' || payStatus === 'voided' || Number(pay.refund_amount) > 0)) {
      const refund = await recordRefund(id, { backfill: true });
      plan.push(refund);
      log(describePlan(refund));
    }
  }
  return { dryRun: false, count: plan.length, plan };
}

async function findUnrecordedMembershipPayments(limit = 50) {
  const ids = await listCandidatePaymentIds(db);
  return { count: ids.length, payment_ids: ids.slice(0, limit) };
}

async function loadOpenEntries() {
  const [rows] = await db.query(
    `SELECT /* commission-open-entries */
            e.id, e.membership_year_id, e.sponsor_org_id, e.kind, e.amount_cents, e.period, e.close_id, e.payment_id,
            o.name AS sponsor_name
       FROM commission_entries e
       JOIN organizations o ON o.id = e.sponsor_org_id
      WHERE e.close_id IS NULL`
  );
  return rows || [];
}

async function loadApprovedCloses() {
  const [closes] = await db.query(
    `SELECT /* commission-approved-closes */ id, period, status
       FROM commission_closes
      WHERE status IN ('approved', 'exported')
      ORDER BY period, id`
  );
  if (!closes.length) return [];
  const [lines] = await db.query(
    `SELECT /* commission-approved-lines */ close_id, sponsor_org_id, net_cents
       FROM commission_close_lines
      WHERE close_id IN (${closes.map((close) => Number(close.id)).join(',')})`
  );
  const [payments] = await db.query(
    `SELECT /* commission-all-payments */ id, close_id, sponsor_org_id, amount_cents, paid_on, method, reference
       FROM commission_payments`
  );
  return closes.map((close) => ({
    ...close,
    lines: (lines || []).filter((line) => Number(line.close_id) === Number(close.id)),
    payments: (payments || []).filter((payment) => Number(payment.close_id) === Number(close.id)),
  }));
}

async function loadAllMarkedPayments() {
  const [rows] = await db.query(
    `SELECT /* commission-all-payments */ id, close_id, sponsor_org_id, amount_cents, paid_on, method, reference, marked_by
       FROM commission_payments`
  );
  return rows || [];
}

async function activeRows(monthEnd) {
  const [rows] = await db.query(
    `SELECT /* commission-active-rows */
            s.id, s.contact_id, s.membership_tier_id, s.sponsor_org_id, s.sponsor_locked_at,
            s.start_date, s.end_date, s.status,
            c.home_org_id, t.name AS tier_name,
            ho.name AS home_org_name, pp.is_default_home_org AS home_is_default,
            so.name AS locked_sponsor_name
       FROM subscriptions s
       JOIN membership_tiers t ON t.id = s.membership_tier_id
       LEFT JOIN contacts c ON c.id = s.contact_id
       LEFT JOIN organizations ho ON ho.id = c.home_org_id
       LEFT JOIN partner_profiles pp ON pp.organization_id = c.home_org_id
       LEFT JOIN organizations so ON so.id = s.sponsor_org_id
      WHERE s.membership_tier_id IS NOT NULL
        AND s.start_date <= :monthEnd
        AND (s.end_date IS NULL OR s.end_date >= :monthEnd)
        AND s.status <> 'canceled'`,
    { monthEnd }
  );
  return rows || [];
}

async function sponsorNameMap(ids) {
  const names = new Map();
  const unique = [...new Set([...ids].map((id) => Number(id)).filter((id) => id > 0))];
  if (!unique.length) return names;
  const [rows] = await db.query(
    `SELECT id, name FROM organizations WHERE id IN (${unique.join(',')})`
  );
  for (const row of rows || []) names.set(Number(row.id), row.name);
  return names;
}

async function computeClose(period) {
  const bounds = rules.monthBounds(period);
  if (!bounds) throw httpError(400, 'Period must be YYYY-MM.');
  const entries = await loadOpenEntries();
  const approved = await loadApprovedCloses();
  const payments = approved.flatMap((close) => close.payments || []);
  const ids = entries.map((entry) => entry.sponsor_org_id);
  for (const close of approved) {
    for (const line of close.lines || []) ids.push(line.sponsor_org_id);
  }
  const names = await sponsorNameMap(ids);
  for (const entry of entries) {
    if (!names.has(Number(entry.sponsor_org_id)) && entry.sponsor_name) {
      names.set(Number(entry.sponsor_org_id), entry.sponsor_name);
    }
  }
  const built = rules.buildCloseLines({
    period,
    entries,
    approvedCloses: approved,
    payments,
    sponsorNames: names,
  });
  const active = rules.bucketActive(await activeRows(bounds.end), bounds.end);
  return { ...built, active, bounds };
}

async function replaceDraftLines(conn, closeId, built) {
  await q(conn, 'DELETE FROM commission_close_lines WHERE close_id = :id', { id: closeId });
  await q(conn, 'DELETE FROM commission_active_counts WHERE close_id = :id', { id: closeId });
  for (const line of built.lines) {
    await q(conn,
      `INSERT /* commission-insert-line */ INTO commission_close_lines
         (close_id, sponsor_org_id, earned_cents, clawback_cents, prior_unclosed_cents, carried_forward_cents, net_cents)
       VALUES
         (:closeId, :sponsorOrgId, :earned, :clawback, :prior, :carried, :net)`,
      {
        closeId,
        sponsorOrgId: line.sponsor_org_id,
        earned: line.earned_cents,
        clawback: line.clawback_cents,
        prior: line.prior_unclosed_cents,
        carried: line.carried_forward_cents,
        net: line.net_cents,
      }
    );
  }
  await saveActiveCounts(conn, closeId, built.bounds.period, built.active);
  await q(conn,
    `UPDATE commission_closes SET totals_json = CAST(:totals AS JSON) WHERE id = :id AND status = 'draft'`,
    { id: closeId, totals: JSON.stringify(built.totals) }
  );
}

async function saveActiveCounts(conn, closeId, period, active) {
  const rows = [
    { scope: 'total', sponsor_org_id: null, sponsor_name: 'All members', tier_id: null, tier_name: null, active_count: active.total },
    { scope: 'kingdom_direct', sponsor_org_id: null, sponsor_name: 'Kingdom Direct', tier_id: null, tier_name: null, active_count: active.kingdom_direct },
  ];
  for (const sponsor of active.sponsors) {
    if (sponsor.sponsor_org_id == null) continue;
    rows.push({
      scope: 'sponsor',
      sponsor_org_id: sponsor.sponsor_org_id,
      sponsor_name: sponsor.sponsor_name,
      tier_id: null,
      tier_name: null,
      active_count: sponsor.active_count,
    });
  }
  for (const tier of active.tiers) {
    rows.push({
      scope: 'tier',
      sponsor_org_id: null,
      sponsor_name: null,
      tier_id: tier.tier_id,
      tier_name: tier.tier_name,
      active_count: tier.active_count,
    });
  }
  for (const row of rows) {
    await q(conn,
      `INSERT /* commission-insert-count */ INTO commission_active_counts
         (close_id, period, scope, sponsor_org_id, sponsor_name, tier_id, tier_name, active_count)
       VALUES
         (:closeId, :period, :scope, :sponsorOrgId, :sponsorName, :tierId, :tierName, :activeCount)`,
      {
        closeId,
        period,
        scope: row.scope,
        sponsorOrgId: row.sponsor_org_id,
        sponsorName: row.sponsor_name,
        tierId: row.tier_id,
        tierName: row.tier_name,
        activeCount: row.active_count,
      }
    );
  }
}

async function getCloseByPeriod(period) {
  const [[row]] = await db.query(
    `SELECT /* commission-close-by-period */ id, period, status, totals_json, created_by, approved_by,
            approved_at, exported_at, single_admin_warning, created_at
       FROM commission_closes WHERE period = :period`,
    { period }
  );
  return row || null;
}

async function getClose(id) {
  const [[row]] = await db.query(
    `SELECT /* commission-close-by-id */ id, period, status, totals_json, created_by, approved_by,
            approved_at, exported_at, single_admin_warning, created_at
       FROM commission_closes WHERE id = :id`,
    { id }
  );
  return row || null;
}

async function closeDetail(id) {
  const close = await getClose(id);
  if (!close) return null;
  const [lines] = await db.query(
    `SELECT /* commission-lines */ l.close_id, l.sponsor_org_id, l.earned_cents, l.clawback_cents,
            l.prior_unclosed_cents, l.carried_forward_cents, l.net_cents, o.name AS sponsor_name
       FROM commission_close_lines l
       JOIN organizations o ON o.id = l.sponsor_org_id
      WHERE l.close_id = :id
      ORDER BY o.name`,
    { id }
  );
  const [payments] = await db.query(
    `SELECT /* commission-close-payments */ id, close_id, sponsor_org_id, amount_cents, paid_on, method, reference, marked_by, created_at
       FROM commission_payments WHERE close_id = :id ORDER BY id`,
    { id }
  );
  const [counts] = await db.query(
    `SELECT /* commission-counts */ scope, sponsor_org_id, sponsor_name, tier_id, tier_name, active_count
       FROM commission_active_counts WHERE close_id = :id ORDER BY scope, sponsor_name, tier_name`,
    { id }
  );
  const shaped = rules.withPaid(lines || [], payments || [], close.id);
  return {
    ...close,
    totals_json: typeof close.totals_json === 'string' ? JSON.parse(close.totals_json) : close.totals_json,
    lines: shaped,
    payments: (payments || []).map((payment) => ({
      id: payment.id,
      sponsor_org_id: payment.sponsor_org_id,
      amount_cents: Number(payment.amount_cents),
      paid_on: payment.paid_on,
      method: payment.method,
      reference: payment.reference,
      marked_by: payment.marked_by,
    })),
    active_counts: counts || [],
    locked: close.status !== 'draft',
  };
}

async function createDraftClose({ period, userId }) {
  const bounds = rules.monthBounds(period);
  if (!bounds) throw httpError(400, 'Period must be YYYY-MM.');
  const existing = await getCloseByPeriod(period);
  if (existing) {
    if (existing.status !== 'draft') throw httpError(409, 'That month is already approved and locked.');
    return closeDetail(existing.id);
  }
  const built = await computeClose(period);
  const [ins] = await db.query(
    `INSERT /* commission-insert-close */ INTO commission_closes
       (period, status, totals_json, created_by)
     VALUES (:period, 'draft', CAST(:totals AS JSON), :userId)`,
    { period, totals: JSON.stringify(built.totals), userId: userId || null }
  );
  await replaceDraftLines(db, ins.insertId, built);
  await logActivity({
    userId, entityType: 'organization', entityId: ins.insertId,
    action: 'commission_close_drafted',
    description: `Draft commission close ${period}`,
  });
  return closeDetail(ins.insertId);
}

async function refreshDraftClose(id, userId) {
  const close = await getClose(id);
  if (!close) throw httpError(404, 'Close not found');
  if (close.status !== 'draft') throw httpError(409, 'This close is approved and locked.');
  const built = await computeClose(close.period);
  await replaceDraftLines(db, close.id, built);
  await logActivity({
    userId, entityType: 'organization', entityId: close.id,
    action: 'commission_close_refreshed',
    description: `Refreshed draft commission close ${close.period}`,
  });
  return closeDetail(close.id);
}

async function countOtherApprovers(creatorId) {
  const [[row]] = await db.query(
    `SELECT /* commission-approver-count */ COUNT(DISTINCT u.id) AS n
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id
      WHERE u.is_active = 1
        AND u.id <> :creatorId
        AND (
          r.name = 'admin'
          OR EXISTS (
            SELECT 1 FROM role_permissions rp
            JOIN permissions p ON p.id = rp.permission_id
            WHERE rp.role_id = r.id AND p.\`key\` = 'commissions.approve'
          )
        )`,
    { creatorId: creatorId || 0 }
  );
  return Number(row?.n || 0);
}

async function approveClose({ id, userId }) {
  const close = await getClose(id);
  if (!close) throw httpError(404, 'Close not found');
  if (close.status !== 'draft') throw httpError(409, 'This close is approved and locked.');
  const otherApproverCount = await countOtherApprovers(close.created_by);
  const gate = rules.canApprove({
    creatorId: close.created_by,
    approverId: userId,
    otherApproverCount,
  });
  if (!gate.ok) throw httpError(403, gate.error);
  const built = await computeClose(close.period);
  await withTransaction(async (conn) => {
    await replaceDraftLines(conn, close.id, built);
    if (built.entryIds.length) {
      const ids = built.entryIds.map((entryId) => Number(entryId)).filter((entryId) => entryId > 0);
      if (ids.length) {
        await q(conn,
          `UPDATE /* commission-set-close */ commission_entries
              SET close_id = :closeId
            WHERE close_id IS NULL AND id IN (${ids.join(',')})`,
          { closeId: close.id }
        );
      }
    }
    await q(conn,
      `UPDATE /* commission-approve */ commission_closes
          SET status = 'approved',
              approved_by = :userId,
              approved_at = NOW(),
              single_admin_warning = :warning,
              totals_json = CAST(:totals AS JSON)
        WHERE id = :id AND status = 'draft'`,
      { id: close.id, userId, warning: gate.warning, totals: JSON.stringify(built.totals) }
    );
  });
  await logActivity({
    userId, entityType: 'organization', entityId: close.id,
    action: 'commission_close_approved',
    description: `Approved commission close ${close.period}${gate.warning ? ` (${gate.warning})` : ''}`,
  });
  return closeDetail(close.id);
}

async function markPaid({ id, userId, sponsorOrgId, amountCents, paidOn, method, reference }) {
  const close = await getClose(id);
  if (!close) throw httpError(404, 'Close not found');
  if (close.status === 'draft') throw httpError(409, 'Approve the close before marking it paid.');
  const allowed = new Set(['check', 'ACH', 'other']);
  if (!allowed.has(method)) throw httpError(400, 'Method must be check, ACH, or other.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(paidOn || ''))) throw httpError(400, 'Paid date must be YYYY-MM-DD.');
  const safeReference = rules.assertSafeReference(reference);
  const detail = await closeDetail(id);
  const line = (detail.lines || []).find((item) => Number(item.sponsor_org_id) === Number(sponsorOrgId));
  if (!line) throw httpError(404, 'That sponsor is not on this close.');
  const remaining = Number(line.net_owed_cents);
  if (remaining <= 0) throw httpError(409, 'Nothing is owed to that sponsor on this close.');
  const amount = amountCents == null ? remaining : Number(amountCents);
  if (!Number.isInteger(amount) || amount <= 0) throw httpError(400, 'Amount must be a positive number of cents.');
  if (amount > remaining) throw httpError(400, 'Amount is more than the remaining balance.');
  await db.query(
    `INSERT /* commission-insert-payment */ INTO commission_payments
       (close_id, sponsor_org_id, amount_cents, paid_on, method, reference, marked_by)
     VALUES (:closeId, :sponsorOrgId, :amount, :paidOn, :method, :reference, :userId)`,
    {
      closeId: close.id,
      sponsorOrgId: Number(sponsorOrgId),
      amount,
      paidOn,
      method,
      reference: safeReference,
      userId: userId || null,
    }
  );
  await logActivity({
    userId, entityType: 'organization', entityId: Number(sponsorOrgId),
    action: 'commission_marked_paid',
    description: `Marked $${rules.dollars(amount)} paid to sponsor ${sponsorOrgId} for ${close.period} by ${method}`,
  });
  return closeDetail(close.id);
}

async function listCloses({ page, pageSize, offset }) {
  const [[count]] = await db.query('SELECT COUNT(*) AS n FROM commission_closes');
  const [rows] = await db.query(
    `SELECT /* commission-close-list */ id, period, status, totals_json, created_by, approved_by, approved_at, created_at
       FROM commission_closes
      ORDER BY period DESC, id DESC
      LIMIT ${pageSize} OFFSET ${offset}`
  );
  return { rows: rows || [], total: Number(count?.n || 0), page, pageSize };
}

async function payoutsEnabled() {
  const [[row]] = await db.query(
    `SELECT /* commission-payout-flag */ value_json FROM settings WHERE \`key\` = :k`,
    { k: PAYOUT_FLAG }
  );
  if (!row || row.value_json == null) return false;
  return rules.flagOn(row.value_json);
}

// Preview only. outboundPayout is the future hook. It is not called from
// here. With the flag off, this function does not reference it at all.
async function previewPayout(closeId, userId) {
  const detail = await closeDetail(closeId);
  if (!detail) throw httpError(404, 'Close not found');
  const rows = rules.payoutPreview(detail.lines);
  const enabled = await payoutsEnabled();
  const payload = {
    close_id: Number(closeId),
    period: detail.period,
    payouts_enabled: enabled,
    external_call: false,
    rows,
  };
  await db.query(
    `INSERT /* commission-insert-dry-run */ INTO commission_payout_dry_runs
       (close_id, actor_id, payload_json)
     VALUES (:closeId, :actorId, CAST(:payload AS JSON))`,
    { closeId: Number(closeId), actorId: userId || null, payload: JSON.stringify(payload) }
  );
  if (!enabled) {
    return { dry_run: true, payouts_enabled: false, external_call: false, rows };
  }
  return {
    dry_run: true,
    payouts_enabled: true,
    external_call: false,
    rows,
    note: 'No payout provider is configured. Nothing was sent.',
  };
}

function csvForLines(lines) {
  return rules.toCsv(lines, [
    { label: 'Sponsor', key: 'sponsor_name' },
    { label: 'Sponsor id', key: 'sponsor_org_id' },
    { label: 'Earned', value: (row) => rules.dollars(row.earned_cents) },
    { label: 'Clawbacks', value: (row) => rules.dollars(row.clawback_cents) },
    { label: 'Prior unclosed', value: (row) => rules.dollars(row.prior_unclosed_cents) },
    { label: 'Carried forward', value: (row) => rules.dollars(row.carried_forward_cents) },
    { label: 'Paid', value: (row) => rules.dollars(row.paid_cents) },
    { label: 'Net owed', value: (row) => rules.dollars(row.net_owed_cents) },
    { label: 'Paid status', key: 'paid_status' },
  ]);
}

async function markExported(id, userId) {
  const close = await getClose(id);
  if (!close) throw httpError(404, 'Close not found');
  if (close.status === 'approved') {
    await db.query(
      `UPDATE commission_closes SET status = 'exported', exported_at = NOW() WHERE id = :id AND status = 'approved'`,
      { id }
    );
    await logActivity({
      userId, entityType: 'organization', entityId: id,
      action: 'commission_close_exported',
      description: `Exported commission close ${close.period}`,
    });
  }
  return closeDetail(id);
}

async function reportNewRenewals({ kind, period, page, pageSize, offset }) {
  const where = ['y.kind = :kind', 'y.excluded_reason IS NULL'];
  const params = { kind };
  if (period) {
    const bounds = rules.monthBounds(period);
    if (!bounds) throw httpError(400, 'Period must be YYYY-MM.');
    where.push('y.year_start BETWEEN :start AND :end');
    params.start = bounds.start;
    params.end = bounds.end;
  }
  const sqlWhere = where.join(' AND ');
  const [[count]] = await db.query(
    `SELECT COUNT(*) AS n
       FROM (
         SELECT y.sponsor_org_id, DATE_FORMAT(y.year_start, '%Y-%m') AS period
           FROM membership_years y
          WHERE ${sqlWhere}
          GROUP BY y.sponsor_org_id, DATE_FORMAT(y.year_start, '%Y-%m')
       ) grouped`,
    params
  );
  const [rows] = await db.query(
    `SELECT /* commission-report-years */ y.sponsor_org_id,
            COALESCE(o.name, 'Kingdom Direct') AS sponsor_name,
            DATE_FORMAT(y.year_start, '%Y-%m') AS period,
            COUNT(*) AS member_count
       FROM membership_years y
       LEFT JOIN organizations o ON o.id = y.sponsor_org_id
      WHERE ${sqlWhere}
      GROUP BY y.sponsor_org_id, o.name, DATE_FORMAT(y.year_start, '%Y-%m')
      ORDER BY period DESC, sponsor_name
      LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return { rows: rows || [], total: Number(count?.n || 0), page, pageSize, kind };
}

async function reportMembers({ kind, period, sponsor, page, pageSize, offset }) {
  const bounds = rules.monthBounds(period);
  if (!bounds) throw httpError(400, 'Period must be YYYY-MM.');
  const where = ['y.kind = :kind', 'y.excluded_reason IS NULL', 'y.year_start BETWEEN :start AND :end'];
  const params = { kind, start: bounds.start, end: bounds.end };
  if (sponsor === 'direct') where.push('y.sponsor_org_id IS NULL');
  else if (sponsor) {
    where.push('y.sponsor_org_id = :sponsor');
    params.sponsor = Number(sponsor);
  }
  const sqlWhere = where.join(' AND ');
  const [[count]] = await db.query(
    `SELECT COUNT(*) AS n FROM membership_years y WHERE ${sqlWhere}`,
    params
  );
  const [rows] = await db.query(
    `SELECT /* commission-report-members */ y.id, y.contact_id,
            CONCAT_WS(' ', c.first_name, c.last_name) AS member_name,
            c.email, y.sponsor_org_id, COALESCE(o.name, 'Kingdom Direct') AS sponsor_name,
            y.kind, y.year_start, y.year_end
       FROM membership_years y
       JOIN contacts c ON c.id = y.contact_id
       LEFT JOIN organizations o ON o.id = y.sponsor_org_id
      WHERE ${sqlWhere}
      ORDER BY c.last_name, c.first_name, y.id
      LIMIT ${pageSize} OFFSET ${offset}`,
    params
  );
  return { rows: rows || [], total: Number(count?.n || 0), page, pageSize };
}

async function savedOrLiveActive(period) {
  const bounds = rules.monthBounds(period);
  if (!bounds) throw httpError(400, 'Period must be YYYY-MM.');
  const close = await getCloseByPeriod(period);
  if (close && close.status !== 'draft') {
    const [rows] = await db.query(
      `SELECT /* commission-saved-counts */ scope, sponsor_org_id, sponsor_name, tier_id, tier_name, active_count
         FROM commission_active_counts WHERE close_id = :id`,
      { id: close.id }
    );
    return { source: 'close', period, locked: true, rows: rows || [] };
  }
  const active = rules.bucketActive(await activeRows(bounds.end), bounds.end);
  const rows = [
    { scope: 'total', sponsor_org_id: null, sponsor_name: 'All members', tier_id: null, tier_name: null, active_count: active.total },
    { scope: 'kingdom_direct', sponsor_org_id: null, sponsor_name: 'Kingdom Direct', tier_id: null, tier_name: null, active_count: active.kingdom_direct },
    ...active.sponsors.filter((sponsor) => sponsor.sponsor_org_id != null).map((sponsor) => ({
      scope: 'sponsor', sponsor_org_id: sponsor.sponsor_org_id, sponsor_name: sponsor.sponsor_name,
      tier_id: null, tier_name: null, active_count: sponsor.active_count,
    })),
    ...active.tiers.map((tier) => ({
      scope: 'tier', sponsor_org_id: null, sponsor_name: null,
      tier_id: tier.tier_id, tier_name: tier.tier_name, active_count: tier.active_count,
    })),
  ];
  return { source: 'live', period, locked: false, rows };
}

async function statementForPeriod(period) {
  const close = await getCloseByPeriod(period);
  if (!close) {
    const built = await computeClose(period);
    return {
      period,
      close: null,
      lines: rules.withPaid(built.lines, [], 0),
      active: built.active,
    };
  }
  return { period, close: await closeDetail(close.id), lines: null };
}

async function orgStatements(organizationId, { page, pageSize, offset }) {
  const orgId = Number(organizationId);
  const [[count]] = await db.query(
    `SELECT COUNT(*) AS n
       FROM commission_close_lines l
       JOIN commission_closes c ON c.id = l.close_id
      WHERE l.sponsor_org_id = :orgId
        AND c.status IN ('approved', 'exported')`,
    { orgId }
  );
  const [rows] = await db.query(
    `SELECT /* commission-org-statements */ c.period, c.status AS close_status,
            l.earned_cents, l.clawback_cents, l.prior_unclosed_cents, l.carried_forward_cents, l.net_cents,
            COALESCE(SUM(p.amount_cents), 0) AS paid_cents,
            MAX(p.paid_on) AS paid_on
       FROM commission_close_lines l
       JOIN commission_closes c ON c.id = l.close_id
       LEFT JOIN commission_payments p ON p.close_id = l.close_id AND p.sponsor_org_id = l.sponsor_org_id
      WHERE l.sponsor_org_id = :orgId
        AND c.status IN ('approved', 'exported')
      GROUP BY c.id, c.period, c.status, l.earned_cents, l.clawback_cents, l.prior_unclosed_cents,
               l.carried_forward_cents, l.net_cents
      ORDER BY c.period DESC
      LIMIT ${pageSize} OFFSET ${offset}`,
    { orgId }
  );
  return {
    rows: (rows || []).map(rules.shapeOrgStatement),
    total: Number(count?.n || 0),
    page,
    pageSize,
    ten_percent: {
      title: '10% sponsor share',
      detail: 'Handled by Kingdom Connections outside this app. It is not calculated or paid here.',
    },
  };
}

module.exports = {
  PAYOUT_FLAG,
  recordMembershipPayment,
  recordRefund,
  backfillMembershipPayments,
  findUnrecordedMembershipPayments,
  createDraftClose,
  refreshDraftClose,
  approveClose,
  markPaid,
  listCloses,
  closeDetail,
  previewPayout,
  payoutsEnabled,
  csvForLines,
  markExported,
  reportNewRenewals,
  reportMembers,
  savedOrLiveActive,
  statementForPeriod,
  orgStatements,
  computeClose,
  buildDecisionContext,
};
