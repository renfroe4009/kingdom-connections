/**
 * Sponsor $2 commission — rules, ledger, and schema.
 * No database and no dotenv. Run: node tests/commissions.test.js
 */
const fs = require('fs');
const path = require('path');

const rules = require('../src/services/commissionRules');

let passed = 0;
let failed = 0;
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assert failed'); }
function assertEq(actual, expected, msg) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${msg || 'assertEq'}: expected ${JSON.stringify(expected)} got ${JSON.stringify(actual)}`);
  }
}
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}

function pay(overrides) {
  return {
    id: 1,
    amount: 25,
    fee_amount: 0,
    status: 'captured',
    received_at: '2026-01-15 18:00:00',
    created_at: '2026-01-15 18:00:00',
    refund_amount: null,
    refunded_at: null,
    ...overrides,
  };
}

function ctx(overrides) {
  return {
    payment: pay(),
    subscription: { id: 7, membership_tier_id: 3, contact_id: 4 },
    contact: { id: 4 },
    tier: { id: 3, name: 'Friend', slug: 'friend', price: 25 },
    sponsorOrgId: 10,
    sponsorSource: 'home_org',
    needsStamp: true,
    selfSponsored: false,
    years: [],
    entries: [],
    events: [],
    ...overrides,
  };
}

function schemaColumns(schemaSql, table) {
  const match = schemaSql.match(new RegExp(`CREATE TABLE \`${table}\` \\(([\\s\\S]*?)\\n\\) ENGINE`));
  if (!match) throw new Error(`schema is missing ${table}`);
  const columns = new Set();
  for (const line of match[1].split('\n')) {
    const col = line.match(/^\s*`([a-zA-Z0-9_]+)`/);
    if (col) columns.add(col[1]);
  }
  if (!columns.size) throw new Error(`schema parsed no columns for ${table}`);
  return columns;
}

function assertSqlColumnsExist(sql, schemaSql) {
  const aliases = {};
  for (const found of sql.matchAll(/\b(?:FROM|JOIN)\s+`?([a-z0-9_]+)`?(?:\s+([a-z][a-z0-9_]*))?/gi)) {
    const table = found[1];
    const alias = found[2];
    if (!alias || alias.toUpperCase() === 'WHERE' || alias.toUpperCase() === 'ON' || alias.toUpperCase() === 'SET') continue;
    aliases[alias] = schemaColumns(schemaSql, table);
  }
  const refs = [...sql.matchAll(/\b([a-z][a-z0-9_]*)\.([a-z][a-z0-9_]*)\b/gi)];
  for (const [, alias, column] of refs) {
    if (!aliases[alias]) continue;
    assert(aliases[alias].has(column), `${alias}.${column} is not a column in db/schema.sql`);
  }
}

async function main() {
  await test('Central month: 11:30 PM CT Jan 31 is January', () => {
    assertEq(rules.periodOf('2026-02-01T05:30:00.000Z'), '2026-01');
    assertEq(rules.centralDate('2026-02-01T05:30:00.000Z'), '2026-01-31');
    assertEq(rules.periodOf('2026-02-01T06:30:00.000Z'), '2026-02');
  });

  await test('first paid year earns $2 once and does not prorate', () => {
    const first = rules.decidePayment(ctx());
    assertEq(first.action, 'open');
    assertEq(first.year.kind, 'new');
    assertEq(first.entry.amount_cents, 200);
    assertEq(first.entry.kind, 'earned');
    assertEq(first.entry.period, '2026-01');
    assertEq(first.year.year_start, '2026-01-15');
    assertEq(first.year.year_end, '2027-01-14');
    const later = rules.decidePayment(ctx({
      payment: pay({ id: 2, received_at: '2026-06-01 18:00:00' }),
      years: [{ id: 9, year_start: '2026-01-15', year_end: '2027-01-14', year_number: 1, first_payment_id: 1 }],
    }));
    assertEq(later.action, 'attach');
    assertEq(later.entry, null);
  });

  await test('monthly payer earns on the first payment only', () => {
    const opened = {
      id: 9, year_start: '2026-01-15', year_end: '2027-01-14', year_number: 1, first_payment_id: 1,
    };
    for (const received of ['2026-02-15 18:00:00', '2026-03-15 18:00:00']) {
      const decision = rules.decidePayment(ctx({
        payment: pay({ id: 50, received_at: received }),
        years: [opened],
      }));
      assertEq(decision.action, 'attach', received);
      assertEq(decision.entry, null, received);
    }
  });

  await test('renewal inside 60 days and a new year on day 61', () => {
    const prior = [{ id: 1, year_start: '2025-01-15', year_end: '2026-01-14', year_number: 1 }];
    const boundary = rules.yearKind(prior, '2026-03-15');
    const after = rules.yearKind(prior, '2026-03-16');
    assertEq(boundary, 'renewal');
    assertEq(after, 'new');
    const renewal = rules.decidePayment(ctx({
      payment: pay({ id: 3, received_at: '2026-02-01 18:00:00' }),
      years: prior,
    }));
    assertEq(renewal.year.kind, 'renewal');
    assertEq(renewal.entry.amount_cents, 200);
  });

  await test('exclusions: zero and comped do not open a year; self-sponsored opens without $2', () => {
    const zero = rules.decidePayment(ctx({ payment: pay({ amount: 0 }) }));
    assertEq(zero.action, 'event_only');
    assertEq(zero.year, null);
    assertEq(zero.entry, null);
    const comped = rules.decidePayment(ctx({
      payment: pay({ amount: 1 }),
      tier: { id: 8, name: 'Complimentary', slug: 'comp', price: 0 },
    }));
    assertEq(comped.action, 'event_only');
    assertEq(comped.reason, 'comped');
    const self = rules.decidePayment(ctx({ selfSponsored: true }));
    assertEq(self.action, 'open');
    assertEq(self.year.excluded_reason, 'self_sponsored');
    assertEq(self.entry, null);
    const direct = rules.decidePayment(ctx({ sponsorOrgId: null, sponsorSource: 'kingdom_direct' }));
    assertEq(direct.action, 'open');
    assertEq(direct.entry, null);
    assertEq(direct.year.sponsor_org_id, null);
  });

  await test('full refund inside 30 days claws back; outside and partial do not', () => {
    const base = {
      subscription: { id: 7, membership_tier_id: 3 },
      contact: { id: 4 },
      tier: { id: 3, name: 'Friend', price: 25 },
      sponsorOrgId: 10,
      years: [{ id: 9, first_payment_id: 1, sponsor_org_id: 10, year_start: '2026-01-15', year_end: '2027-01-14' }],
      entries: [{ id: 4, membership_year_id: 9, sponsor_org_id: 10, kind: 'earned', amount_cents: 200, period: '2026-01', close_id: null, payment_id: 1 }],
      events: [],
    };
    const inside = rules.decideRefund({
      ...base,
      payment: pay({
        status: 'refunded', amount: 25, refund_amount: 25,
        refunded_at: '2026-02-10 18:00:00', received_at: '2026-01-15 18:00:00',
      }),
    });
    assertEq(inside.entry.amount_cents, -200);
    assertEq(inside.entry.kind, 'clawback');
    assertEq(inside.entry.period, '2026-02');
    const outside = rules.decideRefund({
      ...base,
      payment: pay({
        status: 'refunded', amount: 25, refund_amount: 25,
        refunded_at: '2026-03-01 18:00:00', received_at: '2026-01-05 18:00:00',
      }),
    });
    assertEq(outside.entry, null);
    assertEq(outside.note, 'outside_window');
    const partial = rules.decideRefund({
      ...base,
      payment: pay({
        status: 'refunded', amount: 25, refund_amount: 10,
        refunded_at: '2026-01-20 18:00:00',
      }),
    });
    assertEq(partial.entry, null);
    assertEq(partial.note, 'partial_refund_no_clawback');
    const laterMonth = rules.decideRefund({
      ...base,
      payment: pay({ id: 99, status: 'refunded', amount: 10, refund_amount: 10, refunded_at: '2026-02-01 18:00:00' }),
    });
    assertEq(laterMonth.entry, null);
    assertEq(laterMonth.note, 'no_earned_entry');
  });

  await test('close math carries the latest unpaid balance and nets a clawback', () => {
    const built = rules.buildCloseLines({
      period: '2026-02',
      entries: [
        { id: 1, sponsor_org_id: 10, kind: 'earned', amount_cents: 200, period: '2026-02', close_id: null },
        { id: 2, sponsor_org_id: 10, kind: 'clawback', amount_cents: -200, period: '2026-02', close_id: null },
      ],
      approvedCloses: [{
        id: 4, period: '2026-01', status: 'approved',
        lines: [{ sponsor_org_id: 10, net_cents: 200 }],
      }],
      payments: [],
      sponsorNames: new Map([[10, 'Grace']]),
    });
    assertEq(built.lines[0].earned_cents, 200);
    assertEq(built.lines[0].clawback_cents, -200);
    assertEq(built.lines[0].carried_forward_cents, 200);
    assertEq(built.lines[0].net_cents, 200);
    const paid = rules.withPaid(built.lines, [{ close_id: 8, sponsor_org_id: 10, amount_cents: 200 }], 8);
    assertEq(paid[0].net_owed_cents, 0);
    assertEq(paid[0].paid_status, 'paid');
  });

  await test('approval lock, safe reference, and payout flag default off', () => {
    assertEq(rules.canApprove({ creatorId: 1, approverId: 1, otherApproverCount: 1 }).ok, false);
    const alone = rules.canApprove({ creatorId: 1, approverId: 1, otherApproverCount: 0 });
    assertEq(alone.ok, true);
    assert(alone.warning.includes('same person'));
    assertEq(rules.canApprove({ creatorId: 1, approverId: 2, otherApproverCount: 1 }).ok, true);
    let threw = false;
    try { rules.assertSafeReference('routing 123456789'); } catch (err) { threw = err.status === 400; }
    assert(threw);
    assertEq(rules.flagOn(null), false);
    assertEq(rules.flagOn(false), false);
    assertEq(rules.flagOn({ enabled: false }), false);
  });

  await test('active member counts include paused and Kingdom Direct', () => {
    const bucket = rules.bucketActive([
      { membership_tier_id: 3, start_date: '2026-01-01', end_date: null, status: 'paused', sponsor_locked_at: '2026-01-01', sponsor_org_id: null, tier_name: 'Friend' },
      { membership_tier_id: 3, start_date: '2026-01-01', end_date: null, status: 'active', sponsor_locked_at: '2026-01-01', sponsor_org_id: 10, locked_sponsor_name: 'Grace', tier_name: 'Friend' },
      { membership_tier_id: 3, start_date: '2026-01-01', end_date: null, status: 'canceled', sponsor_locked_at: null, home_org_id: 10, tier_name: 'Friend' },
    ], '2026-01-31');
    assertEq(bucket.total, 2);
    assertEq(bucket.kingdom_direct, 1);
    assertEq(bucket.sponsors.find((row) => row.sponsor_org_id === 10).active_count, 1);
  });

  await test('org statement shape has amounts and omits reference and bank fields', () => {
    const row = rules.shapeOrgStatement({
      period: '2026-01', close_status: 'approved', earned_cents: 200, clawback_cents: 0,
      prior_unclosed_cents: 400, carried_forward_cents: 0, net_cents: 200, paid_cents: 0, paid_on: null, reference: 'secret',
    });
    assertEq(row.earned_cents, 200);
    assertEq(row.prior_unclosed_cents, 400);
    assertEq(row.paid_status, 'unpaid');
    assertEq(Object.hasOwn(row, 'reference'), false);
    assertEq(Object.hasOwn(row, 'account'), false);
  });

  await test('CSV header uses the earlier-months label and the JSON field stays prior_unclosed_cents', () => {
    const row = {
      sponsor_name: 'Grace',
      sponsor_org_id: 10,
      earned_cents: 0,
      clawback_cents: 0,
      prior_unclosed_cents: 400,
      carried_forward_cents: 0,
      paid_cents: 0,
      net_owed_cents: 400,
      paid_status: 'unpaid',
    };
    const csv = rules.toCsv([row], rules.statementCsvColumns());
    const header = csv.split('\n')[0];
    assert(header.includes('Earlier months, not yet closed'), header);
    assert(!/Prior unclosed/i.test(header), header);
    assertEq(Object.hasOwn(row, 'prior_unclosed_cents'), true);
    assert(!Object.keys(row).some((key) => key.includes('earlier')));
    assert(csv.includes('4.00'), csv);
    const cleared = rules.toCsv([{ ...row, prior_unclosed_cents: 0 }], rules.statementCsvColumns());
    const amountCell = cleared.split('\n')[1].split(',')[4];
    assertEq(amountCell, '0.00');
    const service = fs.readFileSync(path.join(__dirname, '../src/services/commissions.js'), 'utf8');
    const portal = fs.readFileSync(path.join(__dirname, '../src/routes/orgPortal.js'), 'utf8');
    const adminPage = fs.readFileSync(path.join(__dirname, '../../client/src/admin/pages/CommissionsAdminPage.jsx'), 'utf8');
    const orgPage = fs.readFileSync(path.join(__dirname, '../../client/src/admin/pages/portal/PortalOrganization.jsx'), 'utf8');
    assert(service.includes('statementCsvColumns()'));
    assert(!service.includes('Prior unclosed'));
    assert(portal.includes('EARLIER_MONTHS_LABEL'));
    assert(!portal.includes('Prior unclosed'));
    assert(adminPage.includes('EarlierMonthsColumnTitle'));
    assert(adminPage.includes('Credits from months not yet approved roll into this close.'));
    assert(!adminPage.includes('Prior unclosed'));
    assert(orgPage.includes('EarlierMonthsColumnTitle'));
    assert(!orgPage.includes('Prior unclosed'));
  });

  const store = blankStore();
  installDb(store);

  await test('ledger opens one year and a second payment in that year earns nothing', async () => {
    const commissions = loadCommissions();
    seedMember(store, { paymentId: 1, receivedAt: '2026-01-15 18:00:00' });
    const first = await commissions.recordMembershipPayment(1);
    assertEq(first.action, 'open');
    assertEq(first.amount_cents, 200);
    seedMember(store, { paymentId: 2, receivedAt: '2026-02-15 18:00:00', sameContact: true });
    const second = await commissions.recordMembershipPayment(2);
    assertEq(second.action, 'attach');
    assertEq(second.amount_cents, 0);
    assertEq(store.entries.filter((entry) => entry.kind === 'earned').length, 1);
    const again = await commissions.recordMembershipPayment(1);
    assertEq(again.reason, 'already_recorded');
  });

  await test('close, approve lock, mark paid, and preview makes no external call', async () => {
    const commissions = loadCommissions();
    // The ledger test left an open January earning. Stamp it onto the prior close
    // so February does not treat it as prior_unclosed on top of carried forward.
    for (const entry of store.entries) entry.close_id = 4;
    store.entries.push({
      id: 50, membership_year_id: 1, sponsor_org_id: 10, kind: 'earned', amount_cents: 200,
      period: '2026-02', close_id: null, payment_id: 1,
    });
    store.entries.push({
      id: 51, membership_year_id: 1, sponsor_org_id: 10, kind: 'clawback', amount_cents: -200,
      period: '2026-02', close_id: null, payment_id: 9,
    });
    store.closes.push({
      id: 4, period: '2026-01', status: 'approved', totals_json: {}, created_by: 1,
      approved_by: 2, approved_at: '2026-02-01', exported_at: null, single_admin_warning: null,
    });
    store.lines.push({
      close_id: 4, sponsor_org_id: 10, earned_cents: 200, clawback_cents: 0,
      prior_unclosed_cents: 0, carried_forward_cents: 0, net_cents: 200,
    });
    store.approverCount = 1;
    const draft = await commissions.createDraftClose({ period: '2026-02', userId: 1 });
    assertEq(draft.lines[0].net_cents, 200);
    let blocked = false;
    try {
      await commissions.approveClose({ id: draft.id, userId: 1 });
    } catch (err) {
      blocked = err.status === 403;
    }
    assert(blocked, 'creator cannot approve when another approver exists');
    const approved = await commissions.approveClose({ id: draft.id, userId: 2 });
    assertEq(approved.status, 'approved');
    assert(store.entries.filter((entry) => entry.period === '2026-02').every((entry) => entry.close_id === draft.id));
    let locked = false;
    try {
      await commissions.refreshDraftClose(draft.id, 2);
    } catch (err) {
      locked = err.status === 409;
    }
    assert(locked, 'approved close cannot be refreshed');
    const calls = [];
    const previous = global.fetch;
    global.fetch = (...args) => { calls.push(args); throw new Error('external call'); };
    try {
      const preview = await commissions.previewPayout(draft.id, 2);
      assertEq(preview.external_call, false);
      assertEq(preview.payouts_enabled, false);
      assertEq(preview.rows[0].amount_cents, 200);
      assertEq(calls.length, 0);
      assertEq(store.dryRuns.length, 1);
    } finally {
      global.fetch = previous;
    }
    const paid = await commissions.markPaid({
      id: draft.id, userId: 2, sponsorOrgId: 10, amountCents: 200,
      paidOn: '2026-03-02', method: 'check', reference: '1044',
    });
    const line = paid.lines.find((item) => item.sponsor_org_id === 10);
    assertEq(line.net_owed_cents, 0);
    assertEq(line.paid_status, 'paid');
    const own = await commissions.orgStatements(10, { page: 1, pageSize: 25, offset: 0 });
    assertEq(own.rows.length, 2);
    assert(own.rows.every((row) => !Object.hasOwn(row, 'reference')));
    const other = await commissions.orgStatements(99, { page: 1, pageSize: 25, offset: 0 });
    assertEq(other.rows.length, 0);
  });

  await test('single-admin approval stores the warning', async () => {
    const commissions = loadCommissions();
    store.approverCount = 0;
    store.entries.push({
      id: 70, membership_year_id: 1, sponsor_org_id: 10, kind: 'earned', amount_cents: 200,
      period: '2026-03', close_id: null, payment_id: 70,
    });
    const draft = await commissions.createDraftClose({ period: '2026-03', userId: 1 });
    const approved = await commissions.approveClose({ id: draft.id, userId: 1 });
    assert(String(approved.single_admin_warning || '').includes('same person'));
  });

  await test('mid-year Home Org switch leaves the open year with the old org', async () => {
    const { local, commissions } = ledgerFixture();
    await openGraceYear(local, commissions);
    switchHome(local, 20, '2026-06-01 00:00:00');
    seedMember(local, { paymentId: 2, receivedAt: '2026-06-15 18:00:00', sameContact: true });
    const mid = await commissions.recordMembershipPayment(2);
    assertEq(mid.action, 'attach');
    assertEq(mid.amount_cents, 0);
    assertEq(local.years.length, 1);
    assertEq(local.years[0].sponsor_org_id, 10);
    assertEq(local.entries.filter((entry) => entry.kind === 'earned').map((entry) => entry.sponsor_org_id), [10]);
    assertEq(local.subscriptions[0].sponsor_org_id, 10);
    assert(local.subscriptions[0].sponsor_locked_at, 'original stamp stays');
    const attached = local.events.find((event) => event.payment_id === 2);
    assertEq(attached.sponsor_org_id, 10);
  });

  await test('next renewal payment credits the new Home Org $2', async () => {
    const { local, commissions } = ledgerFixture();
    await openGraceYear(local, commissions);
    const lockedAt = local.subscriptions[0].sponsor_locked_at;
    switchHome(local, 20, '2026-06-01 00:00:00');
    seedMember(local, { paymentId: 3, receivedAt: '2027-01-15 18:00:00', sameContact: true });
    const renewal = await commissions.recordMembershipPayment(3);
    assertEq(renewal.action, 'open');
    assertEq(renewal.kind, 'renewal');
    assertEq(renewal.amount_cents, 200);
    assertEq(renewal.sponsor_org_id, 20);
    assertEq(local.years[0].sponsor_org_id, 10);
    assertEq(local.years[1].sponsor_org_id, 20);
    assertEq(local.years[1].kind, 'renewal');
    assertEq(local.entries.find((entry) => entry.payment_id === 3).sponsor_org_id, 20);
    assertEq(local.subscriptions[0].sponsor_org_id, 10);
    assertEq(local.subscriptions[0].sponsor_locked_at, lockedAt);
    assertEq(local.subscriptions[0].sponsor_source, 'home_org');
  });

  await test('clawback of the open year after a switch hits the old org', async () => {
    const { local, commissions } = ledgerFixture();
    await openGraceYear(local, commissions);
    switchHome(local, 20, '2026-01-20 00:00:00');
    const payment = local.payments.find((row) => row.id === 1);
    payment.status = 'refunded';
    payment.refund_amount = 25;
    payment.refunded_at = '2026-02-01 18:00:00';
    const refund = await commissions.recordRefund(1);
    assertEq(refund.amount_cents, -200);
    assertEq(refund.sponsor_org_id, 10);
    const claw = local.entries.find((entry) => entry.kind === 'clawback');
    assertEq(claw.sponsor_org_id, 10);
    assertEq(claw.amount_cents, -200);
    assertEq(local.years[0].sponsor_org_id, 10);
    assertEq(local.entries.filter((entry) => entry.sponsor_org_id === 20).length, 0);
    assertEq(local.subscriptions[0].sponsor_org_id, 10);
  });

  await test('approved close totals stay unchanged after a Home Org switch', async () => {
    const { local, commissions } = ledgerFixture();
    await openGraceYear(local, commissions);
    local.approverCount = 1;
    const draft = await commissions.createDraftClose({ period: '2026-01', userId: 1 });
    const approved = await commissions.approveClose({ id: draft.id, userId: 2 });
    const close = local.closes.find((row) => row.id === approved.id);
    close.status = 'exported';
    const before = {
      status: 'exported',
      totals: approved.totals_json,
      lines: approved.lines.map((line) => ({
        sponsor_org_id: line.sponsor_org_id,
        earned_cents: line.earned_cents,
        clawback_cents: line.clawback_cents,
        net_cents: line.net_cents,
      })),
    };
    const earned = local.entries.find((entry) => entry.kind === 'earned');
    switchHome(local, 20, '2026-06-01 00:00:00');
    seedMember(local, { paymentId: 3, receivedAt: '2027-01-15 18:00:00', sameContact: true });
    const renewal = await commissions.recordMembershipPayment(3);
    assertEq(renewal.sponsor_org_id, 20);
    const again = await commissions.closeDetail(approved.id);
    assertEq(again.status, 'exported');
    assertEq(again.totals_json, before.totals);
    assertEq(again.lines.map((line) => ({
      sponsor_org_id: line.sponsor_org_id,
      earned_cents: line.earned_cents,
      clawback_cents: line.clawback_cents,
      net_cents: line.net_cents,
    })), before.lines);
    assertEq(earned.sponsor_org_id, 10);
    assertEq(earned.close_id, approved.id);
    assertEq(before.totals.net_cents, 200);
  });

  await test('switch to Kingdom Direct earns nothing on the next year', async () => {
    for (const next of [null, 30, 31]) {
      const { local, commissions } = ledgerFixture();
      await openGraceYear(local, commissions);
      switchHome(local, next, '2026-06-01 00:00:00');
      seedMember(local, { paymentId: 3, receivedAt: '2027-01-15 18:00:00', sameContact: true });
      const renewal = await commissions.recordMembershipPayment(3);
      assertEq(renewal.action, 'open', `home ${next}`);
      assertEq(renewal.amount_cents, 0, `home ${next}`);
      assertEq(renewal.sponsor_org_id, null, `home ${next}`);
      assertEq(local.years[0].sponsor_org_id, 10, `home ${next}`);
      assertEq(local.years[1].sponsor_org_id, null, `home ${next}`);
      assertEq(local.years[1].kind, 'renewal', `home ${next}`);
      assertEq(local.entries.filter((entry) => entry.kind === 'earned').length, 1, `home ${next}`);
      assertEq(local.subscriptions[0].sponsor_org_id, 10, `home ${next}`);
    }
  });

  await test('self-sponsored check uses the new Home Org', async () => {
    const movedToSelf = ledgerFixture();
    movedToSelf.local.selfSponsored = [{ contactId: 4, orgId: 20 }];
    await openGraceYear(movedToSelf.local, movedToSelf.commissions);
    assertEq(movedToSelf.local.entries[0].sponsor_org_id, 10);
    switchHome(movedToSelf.local, 20, '2026-06-01 00:00:00');
    seedMember(movedToSelf.local, { paymentId: 3, receivedAt: '2027-01-15 18:00:00', sameContact: true });
    const blocked = await movedToSelf.commissions.recordMembershipPayment(3);
    assertEq(blocked.action, 'open');
    assertEq(blocked.amount_cents, 0);
    assertEq(movedToSelf.local.years[1].sponsor_org_id, 20);
    assertEq(movedToSelf.local.years[1].excluded_reason, 'self_sponsored');
    assertEq(movedToSelf.local.entries.filter((entry) => entry.kind === 'earned').length, 1);

    const movedOffSelf = ledgerFixture();
    movedOffSelf.local.selfSponsored = [{ contactId: 4, orgId: 10 }];
    await openGraceYear(movedOffSelf.local, movedOffSelf.commissions);
    assertEq(movedOffSelf.local.years[0].excluded_reason, 'self_sponsored');
    assertEq(movedOffSelf.local.entries.length, 0);
    switchHome(movedOffSelf.local, 20, '2026-06-01 00:00:00');
    seedMember(movedOffSelf.local, { paymentId: 3, receivedAt: '2027-01-15 18:00:00', sameContact: true });
    const earned = await movedOffSelf.commissions.recordMembershipPayment(3);
    assertEq(earned.amount_cents, 200);
    assertEq(earned.sponsor_org_id, 20);
    assertEq(movedOffSelf.local.years[1].excluded_reason, null);
    assertEq(movedOffSelf.local.subscriptions[0].sponsor_org_id, 10);
  });

  await test('backfill uses Home Org history at each payment and does not rewrite a year', async () => {
    const { local, commissions } = ledgerFixture();
    seedMember(local, { paymentId: 1, receivedAt: '2026-01-15 18:00:00' });
    switchHome(local, 20, '2026-06-01 00:00:00');
    const first = await commissions.recordMembershipPayment(1, { backfill: true });
    assertEq(first.sponsor_org_id, 10);
    assertEq(first.amount_cents, 200);
    assertEq(local.subscriptions[0].sponsor_org_id, 10);
    assertEq(local.subscriptions[0].sponsor_source, 'backfill');
    seedMember(local, { paymentId: 2, receivedAt: '2027-01-15 18:00:00', sameContact: true });
    const next = await commissions.recordMembershipPayment(2, { backfill: true });
    assertEq(next.kind, 'renewal');
    assertEq(next.amount_cents, 200);
    assertEq(next.sponsor_org_id, 20);
    assertEq(local.years[0].sponsor_org_id, 10);
    assertEq(local.years[1].sponsor_org_id, 20);
    assertEq(local.subscriptions[0].sponsor_org_id, 10);
    assertEq(local.subscriptions[0].sponsor_source, 'backfill');
  });

  await test('dry-run backfill plans each year from Home Org history', async () => {
    const { local, commissions } = ledgerFixture();
    seedMember(local, { paymentId: 1, receivedAt: '2026-01-15 18:00:00' });
    switchHome(local, 20, '2026-06-01 00:00:00');
    seedMember(local, { paymentId: 2, receivedAt: '2027-01-15 18:00:00', sameContact: true });
    const result = await commissions.backfillMembershipPayments({ dryRun: true, log: () => {} });
    const opens = result.plan.filter((row) => row.action === 'open');
    assertEq(opens.map((row) => ({ sponsor: row.sponsor_org_id, cents: row.amount_cents })), [
      { sponsor: 10, cents: 200 },
      { sponsor: 20, cents: 200 },
    ]);
    assertEq(local.years.length, 0);
    assertEq(local.subscriptions[0].sponsor_locked_at, null);
  });

  await test('schema columns, payout source, hooks, cron, and version', () => {
    const schema = fs.readFileSync(path.join(__dirname, '../../db/schema.sql'), 'utf8');
    const service = fs.readFileSync(path.join(__dirname, '../src/services/commissions.js'), 'utf8');
    const queries = [...service.matchAll(/`([^`]*FROM[^`]*)`/g)].map((match) => match[1]);
    assert(queries.length > 10, 'expected commission SQL');
    for (const sql of queries) assertSqlColumnsExist(sql, schema);
    assert(schema.includes('idx_commission_entries_period_sponsor'));
    assert(schema.includes('uq_commission_entries_earned'));
    assert(schema.includes("'008_commissions'"));
    const payout = fs.readFileSync(path.join(__dirname, '../src/services/commissionPayout.js'), 'utf8');
    const preview = fs.readFileSync(path.join(__dirname, '../src/services/commissions.js'), 'utf8');
    for (const src of [payout, preview]) {
      assert(!/stripe|authorize\.net|authnet|valor|axios|https\.request|node-fetch/i.test(src));
    }
    const hooked = [
      'routes/membership.js', 'routes/payments.js', 'jobs/billing-cron.js', 'routes/invoices.js',
      'routes/portal.js', 'routes/checkout.js', 'routes/vault.js', 'routes/donations.js',
      'routes/lmsCheckout.js', 'services/batchReconciliation.js',
    ];
    for (const file of hooked) {
      const text = fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
      assert(text.includes('afterPaymentStatus'), `${file} records commissions`);
    }
    const payments = fs.readFileSync(path.join(__dirname, '../src/routes/payments.js'), 'utf8');
    const ach = payments.slice(payments.indexOf('async function chargeVaultAchAndCreateSubscription'), payments.indexOf('async function completeMembershipACH'));
    assert(!ach.includes('afterPaymentStatus'), 'ACH subscription create stamps Home Org before the hook');
    const cron = fs.readFileSync(path.join(__dirname, '../src/jobs/commissions-cron.js'), 'utf8');
    const index = fs.readFileSync(path.join(__dirname, '../src/index.js'), 'utf8');
    assert(cron.includes("!== '1'"));
    assert(index.includes("COMMISSIONS_CRON_ENABLED === '1'"));
    const portal = fs.readFileSync(path.join(__dirname, '../src/routes/orgPortal.js'), 'utf8');
    assert(portal.includes('orgStatements(req.orgAccess.organizationId'));
    assert(!portal.includes('req.query.organization'));
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../client/package.json'), 'utf8'));
    assertEq(pkg.version, '2.10.6');
    const runner = fs.readFileSync(path.join(__dirname, '../src/migrations/runner.js'), 'utf8');
    assert(runner.includes('008_commissions'));
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}

function blankStore() {
  return {
    payments: [], invoices: [], subscriptions: [], contacts: [], orgs: [{ id: 10, name: 'Grace' }],
    profiles: [], tiers: [{ id: 3, name: 'Friend', slug: 'friend', price: 25 }],
    history: [], years: [], events: [], entries: [], closes: [], lines: [], counts: [],
    marked: [], dryRuns: [], settings: {}, approverCount: 1, nextId: 100, selfSponsored: [],
  };
}

function ledgerFixture() {
  const local = blankStore();
  local.orgs.push(
    { id: 20, name: 'Hope' },
    { id: 30, name: 'Kingdom Connections' },
    { id: 31, name: 'Default Home', is_default_home_org: 1 },
  );
  installDb(local);
  return { local, commissions: loadCommissions() };
}

async function openGraceYear(store, commissions) {
  seedMember(store, { paymentId: 1, receivedAt: '2026-01-15 18:00:00' });
  return commissions.recordMembershipPayment(1);
}

function switchHome(store, toOrgId, at) {
  const contact = store.contacts.find((row) => row.id === 4);
  contact.home_org_id = toOrgId;
  store.history.push({
    id: store.history.length + 1,
    contact_id: 4,
    to_org_id: toOrgId,
    changed_at: at,
  });
}

function seedMember(store, { paymentId, receivedAt, sameContact }) {
  if (!sameContact) {
    store.contacts.push({ id: 4, home_org_id: 10 });
    store.subscriptions.push({
      id: 7, contact_id: 4, membership_tier_id: 3, sponsor_org_id: null, sponsor_locked_at: null,
      sponsor_source: null, start_date: '2026-01-15', name: 'Membership',
    });
    store.history.push({
      id: store.history.length + 1,
      contact_id: 4,
      to_org_id: 10,
      changed_at: '2025-01-01 00:00:00',
    });
  }
  store.invoices.push({
    id: paymentId, contact_id: 4, subscription_id: 7, memo: 'Membership — Friend', issue_date: receivedAt.slice(0, 10),
  });
  store.payments.push({
    id: paymentId, invoice_id: paymentId, amount: 25, fee_amount: 0, status: 'captured',
    received_at: receivedAt, created_at: receivedAt, refund_amount: null, refunded_at: null, voided_at: null,
  });
}

function installDb(store) {
  const dbPath = require.resolve('../src/db');
  const fake = {
    async query(sql, params) { return mockQuery(store, sql, params); },
    async getConnection() {
      return {
        async query(sql, params) { return mockQuery(store, sql, params); },
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        release() {},
      };
    },
    async end() {},
  };
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { db: fake, pingDb: async () => true } };
  for (const name of ['activity', 'commissions', 'commissionHooks', 'commissionPayout']) {
    const resolved = require.resolve(`../src/services/${name}`);
    delete require.cache[resolved];
  }
}

function loadCommissions() {
  return require('../src/services/commissions');
}

function norm(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

async function mockQuery(store, sql, params = {}) {
  const s = norm(sql);
  if (s.includes('commission-payment-context')) {
    const payment = store.payments.find((row) => row.id === Number(params.id));
    if (!payment) return [[]];
    const invoice = store.invoices.find((row) => row.id === payment.invoice_id);
    const sub = store.subscriptions.find((row) => row.id === invoice.subscription_id);
    const contact = store.contacts.find((row) => row.id === (sub?.contact_id || invoice.contact_id));
    const tier = store.tiers.find((row) => row.id === sub?.membership_tier_id);
    const org = store.orgs.find((row) => row.id === contact?.home_org_id);
    return [[{
      id: payment.id, amount: payment.amount, fee_amount: payment.fee_amount, status: payment.status,
      received_at: payment.received_at, created_at: payment.created_at,
      refund_amount: payment.refund_amount, refunded_at: payment.refunded_at, voided_at: payment.voided_at,
      invoice_id: invoice.id, contact_id: invoice.contact_id, subscription_id: invoice.subscription_id,
      memo: invoice.memo, issue_date: invoice.issue_date,
      sub_id: sub?.id, sub_contact_id: sub?.contact_id, membership_tier_id: sub?.membership_tier_id,
      sponsor_org_id: sub?.sponsor_org_id, sponsor_locked_at: sub?.sponsor_locked_at, sponsor_source: sub?.sponsor_source,
      sub_start_date: sub?.start_date, sub_name: sub?.name,
      home_org_id: contact?.home_org_id, home_org_name: org?.name, home_is_default: 0,
      tier_id: tier?.id, tier_name: tier?.name, tier_slug: tier?.slug, tier_price: tier?.price,
    }]];
  }
  if (s.includes('commission-fallback-sub')) return [[]];
  if (s.includes('/* commission-org */')) {
    const org = store.orgs.find((row) => row.id === Number(params.id));
    if (!org) return [[]];
    return [[{
      id: org.id,
      name: org.name,
      is_default_home_org: org.is_default_home_org ? 1 : 0,
    }]];
  }
  if (s.includes('commission-home-at')) {
    const rows = (store.history || [])
      .filter((row) => Number(row.contact_id) === Number(params.contactId) && String(row.changed_at) <= String(params.at))
      .sort((a, b) => String(b.changed_at).localeCompare(String(a.changed_at)) || Number(b.id) - Number(a.id));
    if (!rows.length) return [[]];
    return [[{ to_org_id: rows[0].to_org_id }]];
  }
  if (s.includes('commission-self-sponsored')) {
    const hit = (store.selfSponsored || []).some((pair) => (
      Number(pair.contactId) === Number(params.contactId) && Number(pair.orgId) === Number(params.orgId)
    ));
    return [hit ? [{ id: 1 }] : []];
  }
  if (s.includes('commission-years')) {
    return [store.years.filter((year) => year.contact_id === Number(params.contactId))];
  }
  if (s.includes('commission-entries-for-contact')) {
    const ids = new Set(store.years.filter((year) => year.contact_id === Number(params.contactId)).map((year) => year.id));
    return [store.entries.filter((entry) => ids.has(entry.membership_year_id))];
  }
  if (s.includes('commission-backfill-ids')) {
    const ids = store.payments
      .filter((payment) => ['captured', 'refunded', 'voided'].includes(String(payment.status)))
      .filter((payment) => !store.events.some((event) => event.payment_id === payment.id && event.event_type === 'payment'))
      .sort((a, b) => String(a.received_at).localeCompare(String(b.received_at)) || a.id - b.id)
      .map((payment) => ({ id: payment.id }));
    return [ids];
  }
  if (s.includes('commission-events-for-payment')) {
    return [store.events.filter((event) => event.payment_id === Number(params.paymentId))];
  }
  if (s.includes('commission-stamp')) {
    const sub = store.subscriptions.find((row) => row.id === Number(params.id));
    if (sub && !sub.sponsor_locked_at) {
      sub.sponsor_org_id = params.sponsorOrgId;
      sub.sponsor_locked_at = params.lockedAt;
      sub.sponsor_source = params.source;
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('UPDATE invoices SET subscription_id')) return [{ affectedRows: 1 }];
  if (s.includes('commission-insert-year')) {
    const id = store.nextId++;
    store.years.push({
      id, contact_id: params.contactId, subscription_id: params.subscriptionId, sponsor_org_id: params.sponsorOrgId,
      year_number: params.yearNumber, year_start: params.yearStart, year_end: params.yearEnd, kind: params.kind,
      earned_at: params.earnedAt, first_payment_id: params.firstPaymentId, excluded_reason: params.excludedReason,
    });
    return [{ insertId: id }];
  }
  if (s.includes('commission-insert-event')) {
    if (store.events.some((event) => event.payment_id === params.paymentId && event.event_type === params.eventType)) {
      const err = new Error('dup');
      err.code = 'ER_DUP_ENTRY';
      err.errno = 1062;
      throw err;
    }
    const id = store.nextId++;
    store.events.push({
      id, event_type: params.eventType, payment_id: params.paymentId, membership_year_id: params.yearId,
      skip_reason: params.skipReason, sponsor_org_id: params.sponsorOrgId,
    });
    return [{ insertId: id }];
  }
  if (s.includes('commission-insert-entry')) {
    if (params.kind === 'earned' && store.entries.some((entry) => entry.kind === 'earned' && entry.membership_year_id === params.yearId)) {
      const err = new Error('dup');
      err.code = 'ER_DUP_ENTRY';
      err.errno = 1062;
      throw err;
    }
    const id = store.nextId++;
    store.entries.push({
      id, membership_year_id: params.yearId, sponsor_org_id: params.sponsorOrgId, kind: params.kind,
      amount_cents: params.amountCents, period: params.period, close_id: null, payment_id: params.paymentId,
    });
    return [{ insertId: id }];
  }
  if (s.includes('commission-open-entries')) {
    return [store.entries.filter((entry) => entry.close_id == null).map((entry) => ({
      ...entry, sponsor_name: store.orgs.find((org) => org.id === entry.sponsor_org_id)?.name,
    }))];
  }
  if (s.includes('commission-approved-closes')) {
    return [store.closes.filter((close) => close.status === 'approved' || close.status === 'exported')];
  }
  if (s.includes('commission-approved-lines')) return [store.lines];
  if (s.includes('commission-all-payments')) return [store.marked];
  if (s.includes('commission-active-rows')) return [[]];
  if (s.startsWith('SELECT id, name FROM organizations')) {
    return [store.orgs.filter((org) => s.includes(String(org.id)))];
  }
  if (s.includes('commission-close-by-period')) {
    return [store.closes.filter((close) => close.period === params.period)];
  }
  if (s.includes('commission-close-by-id')) {
    return [store.closes.filter((close) => close.id === Number(params.id))];
  }
  if (s.includes('commission-lines')) {
    return [store.lines.filter((line) => line.close_id === Number(params.id)).map((line) => ({
      ...line, sponsor_name: store.orgs.find((org) => org.id === line.sponsor_org_id)?.name,
    }))];
  }
  if (s.includes('commission-close-payments')) {
    return [store.marked.filter((row) => row.close_id === Number(params.id))];
  }
  if (s.includes('commission-counts') || s.includes('commission-saved-counts')) {
    return [store.counts.filter((row) => row.close_id === Number(params.id))];
  }
  if (s.includes('DELETE FROM commission_close_lines')) {
    store.lines = store.lines.filter((line) => line.close_id !== Number(params.id));
    return [{ affectedRows: 1 }];
  }
  if (s.includes('DELETE FROM commission_active_counts')) {
    store.counts = store.counts.filter((row) => row.close_id !== Number(params.id));
    return [{ affectedRows: 1 }];
  }
  if (s.includes('commission-insert-line')) {
    store.lines.push({
      close_id: params.closeId, sponsor_org_id: params.sponsorOrgId, earned_cents: params.earned,
      clawback_cents: params.clawback, prior_unclosed_cents: params.prior,
      carried_forward_cents: params.carried, net_cents: params.net,
    });
    return [{ insertId: store.nextId++ }];
  }
  if (s.includes('commission-insert-count')) {
    store.counts.push({ close_id: params.closeId, ...params });
    return [{ insertId: store.nextId++ }];
  }
  if (s.includes('UPDATE commission_closes SET totals_json')) return [{ affectedRows: 1 }];
  if (s.includes('commission-insert-close')) {
    const id = store.nextId++;
    store.closes.push({
      id, period: params.period, status: 'draft', totals_json: params.totals, created_by: params.userId,
      approved_by: null, approved_at: null, exported_at: null, single_admin_warning: null,
    });
    return [{ insertId: id }];
  }
  if (s.includes('commission-approver-count')) return [[{ n: store.approverCount }]];
  if (s.includes('commission-set-close')) {
    const ids = (s.match(/id IN \(([^)]+)\)/) || [, ''])[1].split(',').map((id) => Number(id));
    for (const entry of store.entries) {
      if (entry.close_id == null && ids.includes(entry.id)) entry.close_id = Number(params.closeId);
    }
    return [{ affectedRows: ids.length }];
  }
  if (s.includes('commission-approve')) {
    const close = store.closes.find((row) => row.id === Number(params.id));
    if (close && close.status === 'draft') {
      close.status = 'approved';
      close.approved_by = params.userId;
      close.approved_at = '2026-03-01 12:00:00';
      close.single_admin_warning = params.warning;
      close.totals_json = params.totals;
    }
    return [{ affectedRows: 1 }];
  }
  if (s.includes('commission-insert-payment')) {
    store.marked.push({
      id: store.nextId++, close_id: params.closeId, sponsor_org_id: params.sponsorOrgId,
      amount_cents: params.amount, paid_on: params.paidOn, method: params.method,
      reference: params.reference, marked_by: params.userId,
    });
    return [{ insertId: store.nextId }];
  }
  if (s.includes('commission-payout-flag')) {
    const value = store.settings['commissions.payouts_enabled'];
    return [[value == null ? undefined : { value_json: value }].filter(Boolean)];
  }
  if (s.includes('commission-insert-dry-run')) {
    store.dryRuns.push(params.payload);
    return [{ insertId: store.nextId++ }];
  }
  if (s.includes('COUNT(*) AS n FROM commission_closes') || s.includes('commission-close-list')) {
    if (s.includes('COUNT')) return [[{ n: store.closes.length }]];
    return [store.closes];
  }
  if (s.includes('commission-org-statements') || (s.includes('COUNT(*) AS n') && s.includes('commission_close_lines'))) {
    const rows = store.lines
      .filter((line) => line.sponsor_org_id === Number(params.orgId))
      .map((line) => {
        const close = store.closes.find((item) => item.id === line.close_id);
        if (!close || (close.status !== 'approved' && close.status !== 'exported')) return null;
        const paid = store.marked.filter((item) => item.close_id === line.close_id && item.sponsor_org_id === line.sponsor_org_id);
        return {
          period: close.period,
          close_status: close.status,
          earned_cents: line.earned_cents,
          clawback_cents: line.clawback_cents,
          prior_unclosed_cents: line.prior_unclosed_cents,
          carried_forward_cents: line.carried_forward_cents,
          net_cents: line.net_cents,
          paid_cents: paid.reduce((sum, item) => sum + Number(item.amount_cents), 0),
          paid_on: paid[0]?.paid_on || null,
        };
      })
      .filter(Boolean);
    if (s.includes('COUNT')) return [[{ n: rows.length }]];
    return [rows];
  }
  if (s.includes('INSERT INTO activities')) return [{ insertId: 1 }];
  if (s.startsWith('SELECT')) return [[]];
  return [{ affectedRows: 1, insertId: store.nextId++ }];
}

main();
