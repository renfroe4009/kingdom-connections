#!/usr/bin/env node
// Staging-only COMMISSION TEST membership payments. No gateway, no email,
// no .env file. Inserts manual payments labeled COMMISSION TEST, then calls
// the same ledger functions the app uses. Refuses to run unless both
// --staging and STAGING_SIM=1 are set.
//
//   STAGING_SIM=1 node tools/commission-sim.js --staging
//   cd server && STAGING_SIM=1 node ../tools/commission-sim.js --staging
//
// Connection settings are the process environment. DB_HOST, DB_USER,
// DB_PASSWORD, DB_NAME, and DB_PORT are used as server/src/db.js reads them.
// When those are unset, DATABASE_URL, MYSQL_URL, or MYSQLHOST / MYSQL_HOST
// style variables fill them in. This script does not delete rows and does
// not print connection settings.

if (process.env.STAGING_SIM !== '1' || !process.argv.includes('--staging')) {
  console.error('Refusing to run. Set STAGING_SIM=1 and pass --staging. This script writes test rows.');
  process.exit(1);
}

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Module = require('module');

function serverRoot() {
  const candidates = [
    path.resolve(__dirname, '..', 'server'),
    process.cwd(),
    path.resolve(process.cwd(), 'server'),
  ];
  const found = candidates.filter((dir) => fs.existsSync(path.join(dir, 'src', 'db.js')));
  return found.find((dir) => fs.existsSync(path.join(dir, 'node_modules'))) || found[0] || candidates[0];
}

function decodePart(value) {
  if (!value) return '';
  try { return decodeURIComponent(value); } catch (_err) { return value; }
}

function mysqlUrlParts(raw) {
  if (!raw || !/^mysql2?:\/\//i.test(String(raw))) return null;
  try {
    const url = new URL(raw);
    const database = decodePart(url.pathname.replace(/^\//, '').split('/')[0]);
    return {
      host: url.hostname || '',
      port: url.port || '',
      user: decodePart(url.username),
      password: decodePart(url.password),
      database,
    };
  } catch (_err) {
    return null;
  }
}

function fillEnv(name, value) {
  if (process.env[name]) return;
  if (value == null || value === '') return;
  process.env[name] = String(value);
}

function applyServerDbEnv() {
  const fromUrl = mysqlUrlParts(process.env.DATABASE_URL)
    || mysqlUrlParts(process.env.MYSQL_URL)
    || mysqlUrlParts(process.env.MYSQL_PUBLIC_URL);
  const pick = (dbName, urlValue, ...aliases) => {
    if (process.env[dbName]) return;
    if (urlValue) return fillEnv(dbName, urlValue);
    for (const alias of aliases) {
      if (process.env[alias]) return fillEnv(dbName, process.env[alias]);
    }
    return undefined;
  };
  pick('DB_HOST', fromUrl && fromUrl.host, 'MYSQLHOST', 'MYSQL_HOST');
  pick('DB_PORT', fromUrl && fromUrl.port, 'MYSQLPORT', 'MYSQL_PORT');
  pick('DB_USER', fromUrl && fromUrl.user, 'MYSQLUSER', 'MYSQL_USER');
  pick('DB_PASSWORD', fromUrl && fromUrl.password, 'MYSQLPASSWORD', 'MYSQL_PASSWORD');
  pick('DB_NAME', fromUrl && fromUrl.database, 'MYSQLDATABASE', 'MYSQL_DATABASE');
}

const SERVER_ROOT = serverRoot();
const SERVER_MODULES = path.join(SERVER_ROOT, 'node_modules');
if (fs.existsSync(SERVER_MODULES) && !module.paths.includes(SERVER_MODULES)) {
  module.paths.unshift(SERVER_MODULES);
}
process.env.NODE_PATH = [SERVER_MODULES, process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
Module._initPaths();
applyServerDbEnv();

const { db } = require(path.join(SERVER_ROOT, 'src', 'db.js'));
const commissions = require(path.join(SERVER_ROOT, 'src', 'services', 'commissions.js'));

const LABEL = 'COMMISSION TEST';

function token() {
  return crypto.randomBytes(32).toString('hex');
}

async function one(sql, params) {
  const [[row]] = await db.query(sql, params);
  return row || null;
}

async function ensureOrg(name, slug) {
  const existing = await one('SELECT id FROM organizations WHERE name = :name ORDER BY id LIMIT 1', { name });
  if (existing) return existing.id;
  const [ins] = await db.query('INSERT INTO organizations (name) VALUES (:name)', { name });
  const code = slug.replace(/[^a-z0-9]/gi, '').slice(0, 24).toUpperCase();
  await db.query(
    `INSERT INTO partner_profiles (organization_id, status, slug, signup_code, is_public, is_default_home_org)
     VALUES (:id, 'active', :slug, :code, 0, 0)`,
    { id: ins.insertId, slug, code: `${code}TEST` }
  );
  return ins.insertId;
}

async function kingdomDirectOrgId() {
  const row = await one(
    `SELECT o.id
       FROM organizations o
       LEFT JOIN partner_profiles pp ON pp.organization_id = o.id
      WHERE pp.is_default_home_org = 1
         OR LOWER(o.name) IN ('kingdom connections', 'kingdom connection')
      ORDER BY pp.is_default_home_org DESC, o.id
      LIMIT 1`
  );
  if (row) return row.id;
  return ensureOrg('Kingdom Connections', 'commission-test-kc');
}

async function ensureTier({ slug, name, price }) {
  const existing = await one('SELECT id FROM membership_tiers WHERE slug = :slug', { slug });
  if (existing) return existing.id;
  const [ins] = await db.query(
    `INSERT INTO membership_tiers (name, slug, price, interval_unit, interval_count, is_active)
     VALUES (:name, :slug, :price, 'year', 1, 1)`,
    { name, slug, price }
  );
  return ins.insertId;
}

async function ensureContact({ email, first, last, homeOrgId }) {
  const existing = await one('SELECT id FROM contacts WHERE email = :email ORDER BY id LIMIT 1', { email });
  if (existing) {
    await db.query('UPDATE contacts SET home_org_id = :home WHERE id = :id', { home: homeOrgId, id: existing.id });
    return existing.id;
  }
  const [ins] = await db.query(
    `INSERT INTO contacts (first_name, last_name, email, home_org_id, lifecycle_stage)
     VALUES (:first, :last, :email, :home, 'customer')`,
    { first, last, email, home: homeOrgId }
  );
  return ins.insertId;
}

async function ensureStaff(contactId, orgId) {
  const email = 'commission-test-staff@example.invalid';
  let user = await one('SELECT id FROM users WHERE email = :email', { email });
  if (!user) {
    const [ins] = await db.query(
      `INSERT INTO users (email, password_hash, first_name, last_name, contact_id, is_active)
       VALUES (:email, :hash, 'COMMISSION', 'TEST', :contactId, 1)`,
      { email, hash: 'commission-test-not-a-login', contactId }
    );
    user = { id: ins.insertId };
  } else {
    await db.query('UPDATE users SET contact_id = :contactId WHERE id = :id', { contactId, id: user.id });
  }
  await db.query(
    `INSERT INTO org_portal_roles (organization_id, user_id, role)
     VALUES (:orgId, :userId, 'admin')
     ON DUPLICATE KEY UPDATE role = 'admin'`,
    { orgId, userId: user.id }
  );
}

async function ensureSubscription({ contactId, tierId, name, start, unit }) {
  const existing = await one(
    `SELECT id FROM subscriptions
      WHERE contact_id = :contactId AND name = :name
      ORDER BY id LIMIT 1`,
    { contactId, name }
  );
  if (existing) return existing.id;
  const [ins] = await db.query(
    `INSERT INTO subscriptions
       (name, contact_id, currency, interval_unit, interval_count, start_date, next_run_date,
        status, auto_charge, gateway, membership_tier_id)
     VALUES
       (:name, :contactId, 'USD', :unit, 1, :start, :start, 'active', 0, 'none', :tierId)`,
    { name, contactId, unit, start, tierId }
  );
  return ins.insertId;
}

async function ensurePayment({ key, contactId, subscriptionId, amount, receivedAt, invoiceDate, memo }) {
  const txn = `COMMISSION-TEST-${key}`;
  const existing = await one('SELECT id, status FROM payments WHERE external_txn_id = :txn', { txn });
  if (existing) return { id: existing.id, created: false };
  const [inv] = await db.query(
    `INSERT INTO invoices
       (payment_token, invoice_number, contact_id, subscription_id, issue_date, due_date, currency,
        subtotal, total, amount_paid, balance_due, status, memo)
     VALUES
       (:token, :number, :contactId, :subscriptionId, :issue, :issue, 'USD',
        :amount, :amount, :amount, 0, 'paid', :memo)`,
    {
      token: token(),
      number: `CT-${key}`.slice(0, 50),
      contactId,
      subscriptionId,
      issue: invoiceDate,
      amount,
      memo,
    }
  );
  const [pay] = await db.query(
    `INSERT INTO payments
       (invoice_id, gateway, method, amount, currency, status, external_txn_id,
        processor_message, received_at, receipt_token)
     VALUES
       (:invoiceId, 'manual', 'other', :amount, 'USD', 'captured', :txn,
        :message, :receivedAt, :token)`,
    {
      invoiceId: inv.insertId,
      amount,
      txn,
      message: LABEL,
      receivedAt,
      token: token(),
    }
  );
  return { id: pay.insertId, created: true };
}

async function markRefund(paymentId, { refundedAt, amount, partial }) {
  await db.query(
    `UPDATE payments
        SET status = 'refunded',
            refund_amount = :amount,
            refunded_at = :refundedAt
      WHERE id = :id`,
    { id: paymentId, amount, refundedAt }
  );
  if (partial) return;
}

const CASES = [
  {
    key: 'new-yearly',
    first: 'New',
    last: 'Yearly',
    sponsor: true,
    tier: 'paid',
    unit: 'year',
    payments: [{ key: 'new-yearly', amount: 25, at: '2026-01-15 18:00:00' }],
  },
  {
    key: 'monthly',
    first: 'Monthly',
    last: 'Payer',
    sponsor: true,
    tier: 'paid',
    unit: 'month',
    payments: [
      { key: 'monthly-1', amount: 10, at: '2026-01-15 18:00:00' },
      { key: 'monthly-2', amount: 10, at: '2026-02-15 18:00:00' },
      { key: 'monthly-3', amount: 10, at: '2026-03-15 18:00:00' },
    ],
  },
  {
    key: 'renewal',
    first: 'Renewal',
    last: 'Inside',
    sponsor: true,
    tier: 'paid',
    unit: 'year',
    payments: [
      { key: 'renewal-1', amount: 25, at: '2025-01-15 18:00:00' },
      { key: 'renewal-2', amount: 25, at: '2026-02-01 18:00:00' },
    ],
  },
  {
    key: 'gap-new',
    first: 'Gap',
    last: 'New',
    sponsor: true,
    tier: 'paid',
    unit: 'year',
    payments: [
      { key: 'gap-1', amount: 25, at: '2024-01-15 18:00:00' },
      { key: 'gap-2', amount: 25, at: '2025-04-01 18:00:00' },
    ],
  },
  {
    key: 'refund-in',
    first: 'Refund',
    last: 'Inside',
    sponsor: true,
    tier: 'paid',
    unit: 'year',
    payments: [{ key: 'refund-in', amount: 25, at: '2026-06-01 18:00:00', refundAt: '2026-06-20 18:00:00' }],
  },
  {
    key: 'refund-out',
    first: 'Refund',
    last: 'Outside',
    sponsor: true,
    tier: 'paid',
    unit: 'year',
    payments: [{ key: 'refund-out', amount: 25, at: '2026-01-05 18:00:00', refundAt: '2026-03-01 18:00:00' }],
  },
  {
    key: 'direct',
    first: 'Kingdom',
    last: 'Direct',
    sponsor: false,
    tier: 'paid',
    unit: 'year',
    payments: [{ key: 'direct', amount: 25, at: '2026-01-20 18:00:00' }],
  },
  {
    key: 'self',
    first: 'Self',
    last: 'Sponsored',
    sponsor: true,
    self: true,
    tier: 'paid',
    unit: 'year',
    payments: [{ key: 'self', amount: 25, at: '2026-01-21 18:00:00' }],
  },
  {
    key: 'comped',
    first: 'Comped',
    last: 'Member',
    sponsor: true,
    tier: 'comped',
    unit: 'year',
    payments: [{ key: 'comped', amount: 1, at: '2026-01-22 18:00:00' }],
  },
  {
    key: 'zero',
    first: 'Zero',
    last: 'Payment',
    sponsor: true,
    tier: 'paid',
    unit: 'year',
    payments: [{ key: 'zero', amount: 0, at: '2026-01-23 18:00:00' }],
  },
];

async function main() {
  const sponsorId = await ensureOrg(`${LABEL} Sponsor`, 'commission-test-sponsor');
  const directId = await kingdomDirectOrgId();
  const paidTier = await ensureTier({ slug: 'commission-test-friend', name: `${LABEL} Friend`, price: 25 });
  const compedTier = await ensureTier({ slug: 'commission-test-comp', name: 'Complimentary', price: 0 });
  let paymentsCreated = 0;
  let yearsOpened = 0;
  let earnedEntries = 0;
  let clawbackEntries = 0;

  for (const item of CASES) {
    const homeOrgId = item.sponsor ? sponsorId : directId;
    const contactId = await ensureContact({
      email: `commission-test-${item.key}@example.invalid`,
      first: `${LABEL} ${item.first}`,
      last: item.last,
      homeOrgId,
    });
    if (item.self) await ensureStaff(contactId, sponsorId);
    const tierId = item.tier === 'comped' ? compedTier : paidTier;
    const subscriptionId = await ensureSubscription({
      contactId,
      tierId,
      name: `${LABEL} ${item.key}`,
      start: item.payments[0].at.slice(0, 10),
      unit: item.unit,
    });
    for (const payment of item.payments) {
      const paymentRow = await ensurePayment({
        key: payment.key,
        contactId,
        subscriptionId,
        amount: payment.amount,
        receivedAt: payment.at,
        invoiceDate: payment.at.slice(0, 10),
        memo: `Membership — ${LABEL} (${item.key})`,
      });
      if (paymentRow.created) paymentsCreated += 1;
      const recorded = await commissions.recordMembershipPayment(paymentRow.id);
      if (!recorded.skipped && recorded.action === 'open') yearsOpened += 1;
      if (!recorded.skipped && Number(recorded.amount_cents) > 0) earnedEntries += 1;
      if (payment.refundAt) {
        await markRefund(paymentRow.id, { refundedAt: payment.refundAt, amount: payment.amount, partial: false });
        const refund = await commissions.recordRefund(paymentRow.id);
        if (!refund.skipped && Number(refund.amount_cents) < 0) clawbackEntries += 1;
      }
    }
  }

  console.log(LABEL);
  console.log(`payments created: ${paymentsCreated}`);
  console.log(`years opened: ${yearsOpened}`);
  console.log(`earned entries: ${earnedEntries}`);
  console.log(`clawback entries: ${clawbackEntries}`);
  await db.end();
}

main().catch(async (err) => {
  const code = err && err.code ? String(err.code) : '';
  const message = err && err.message ? String(err.message) : 'commission-sim failed';
  console.error(code ? `${code}: ${message}` : message);
  process.exitCode = 1;
  try { await db.end(); } catch (_end) { /* pool already closed */ }
});
