// =============================================================================
// /api/membership — membership tiers admin CRUD + public signup
//
// A membership is a subscriptions row with membership_tier_id set — same
// "reuse the existing engine, tag with an FK" pattern as recurring donations
// (subscriptions.fund_id, donations.js's POST /public/recurring). Signup
// vaults the card (mirrors vault.js's /save-card) and charges the first
// cycle immediately, then billing-cron.js's attemptAutoCharge() carries
// every renewal forward using that same stored token — no new gateway code.
// Whether there are renewals at all (monthly) or just one paid year
// (one-time) comes from services/membershipTerms.js.
// =============================================================================
const express = require('express');
const crypto = require('crypto');
const { db } = require('../db');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { requirePortal } = require('./portal');
const { ensureConstituentTag, notifyMembershipEvent } = require('../services/constituents');
const moduleSettings = require('../services/moduleSettings');
const { membershipTerms } = require('../services/membershipTerms');
const homeOrg = require('../services/homeOrg');

async function attributeSignupIfPresent(contactId, body) {
  const hasSponsor = !!body && Object.prototype.hasOwnProperty.call(body, 'sponsor');
  if (!body?.partner && !body?.code && !hasSponsor) return;
  try {
    await homeOrg.attributeSignup({
      contactId,
      partner: body.partner,
      code: body.code,
      ...(hasSponsor ? { sponsor: body.sponsor } : {}),
    });
  } catch (_err) { /* attribution must not fail a captured signup */ }
}

const router = express.Router();

function toSlug(str) {
  return String(str || '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/[\s]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .substring(0, 140);
}

async function upsertDonorContact({ first_name, last_name, email, phone }) {
  if (!email) return null;
  const [[existing]] = await db.query('SELECT id FROM contacts WHERE email = :email LIMIT 1', { email });
  if (existing) return existing.id;
  const [r] = await db.query(
    `INSERT INTO contacts (first_name, last_name, email, phone, lead_source)
     VALUES (:first_name, :last_name, :email, :phone, 'membership_signup')`,
    { first_name: first_name || '', last_name: last_name || '', email, phone: phone || null }
  );
  return r.insertId;
}

// =============================================================================
// Public — no auth
// =============================================================================

router.get('/public/tiers', async (req, res, next) => {
  try {
    const [rows] = await db.query(
      `SELECT id, name, slug, description, price, interval_unit, interval_count, benefits_json
         FROM membership_tiers WHERE is_active = 1 ORDER BY sort_order, price`
    );
    res.json(rows);
  } catch (err) { next(err); }
});

router.get('/public/tiers/:slug', async (req, res, next) => {
  try {
    const [[tier]] = await db.query(
      `SELECT id, name, slug, description, price, interval_unit, interval_count, benefits_json
         FROM membership_tiers WHERE slug = :slug AND is_active = 1`,
      { slug: req.params.slug }
    );
    if (!tier) return res.status(404).json({ error: 'Tier not found' });
    res.json(tier);
  } catch (err) { next(err); }
});

// POST /api/membership/public/signup-intent — creates a payment_intents row
// right when the shopper reaches the payment step, before the iframe loads.
// Only needed for ACH: card signup still goes straight through POST
// /public/signup below with the token in one JSON call. Passage.js's ACH
// sub-form does a real, uncontrollable browser form POST carrying only its
// own bank fields, so the tier/donor info has to already exist server-side
// for POST /api/payments/public/vault-ach/:intentId to complete against.
router.post('/public/signup-intent', async (req, res, next) => {
  try {
    const body = req.body || {};
    const donor = body.donor || {};
    if (!donor.email) return res.status(400).json({ error: 'Donor email is required' });
    const [[tier]] = await db.query(
      'SELECT id FROM membership_tiers WHERE slug = :slug AND is_active = 1', { slug: body.tier_slug }
    );
    if (!tier) return res.status(400).json({ error: 'Unknown or inactive membership tier' });

    const intentPayload = { tier_slug: body.tier_slug, donor, frequency: membershipTerms(body.frequency).frequency };
    if (body.partner) intentPayload.partner = String(body.partner).slice(0, 80);
    if (body.code) intentPayload.code = String(body.code).slice(0, 32);
    if (Object.prototype.hasOwnProperty.call(body, 'sponsor')) {
      intentPayload.sponsor = body.sponsor == null || typeof body.sponsor === 'object'
        ? ''
        : String(body.sponsor).slice(0, 80);
    }
    const [ins] = await db.query(
      `INSERT INTO payment_intents (kind, surface, payload, expires_at)
       VALUES ('vault', 'membership', CAST(:payload AS JSON), DATE_ADD(NOW(), INTERVAL 30 MINUTE))`,
      { payload: JSON.stringify(intentPayload) }
    );
    res.json({ intentId: ins.insertId });
  } catch (err) { next(err); }
});

// POST /api/membership/public/signup — vault the card, charge the first
// cycle, create the subscription. Mirrors donations.js's POST /public/recurring.
router.post('/public/signup', async (req, res, next) => {
  try {
    const {
      getGateway, valorVaultAddCustomer, valorVaultAddPaymentProfile,
      valorVaultCharge, mapValorVaultChargeResponse, resolveCardholderName,
      computeProcessingFee,
    } = require('../services/gateways');
    const { refreshInvoiceTotalsById } = require('../routes/invoices');

    const body = req.body || {};
    if (!body.card_token) return res.status(400).json({ error: 'card_token is required' });
    const donor = body.donor || {};
    if (!donor.email) return res.status(400).json({ error: 'Donor email is required' });

    const [[tier]] = await db.query(
      'SELECT * FROM membership_tiers WHERE slug = :slug AND is_active = 1',
      { slug: body.tier_slug }
    );
    if (!tier) return res.status(400).json({ error: 'Unknown or inactive membership tier' });
    const amount = Number(tier.price);

    const contactId = await upsertDonorContact(donor);

    const cfg = await getGateway('valor', null);
    if (!cfg) return res.status(400).json({ error: 'No active Valor gateway configured' });

    // Member signups are always individuals (never org-billed), same gate
    // donations.js's /public/recurring uses: only charge the convenience fee
    // if the gateway allows consumer (non-B2B) surcharging. This route had
    // no fee handling at all before — every other Valor charge call site
    // did, which meant a membership signup silently never charged it.
    const fee = !cfg.b2b_only ? computeProcessingFee({ cfg, baseAmount: amount }) : null;
    const chargeAmount = Math.round((amount + (fee?.amount || 0)) * 100) / 100;

    // Passage.js's cardholder-name field isn't always populated (donor left it
    // blank, or Passage didn't render it) — Valor's vault/charge endpoints
    // reject a missing/blank name outright (error E08: "INVALID CARD HOLDER
    // NAME"), so always fall back to the donor's name from the signup form
    // rather than send undefined. (Mirrors donations.js's /public/recurring.)
    const donorFullName = `${donor.first_name || ''} ${donor.last_name || ''}`.trim();
    const cardholderName = resolveCardholderName(body.cardholder_name, donorFullName);

    // ---- Vault the card (identical sequence to donations.js /public/recurring) ----
    const [[existing]] = await db.query(
      `SELECT valor_vault_id FROM vault_profiles
        WHERE gateway = 'valor' AND valor_vault_id IS NOT NULL AND contact_id = :cid LIMIT 1`,
      { cid: contactId }
    );
    let vaultId = existing?.valor_vault_id || null;
    if (!vaultId) {
      vaultId = await valorVaultAddCustomer(cfg, {
        customer_name: donorFullName || 'Member',
        customer_email: donor.email,
        customer_phone: donor.phone || undefined,
      });
    }
    const paymentProfileId = await valorVaultAddPaymentProfile(cfg, {
      vault_id: vaultId, card_token: body.card_token, cardholder_name: cardholderName,
    });

    const [vp] = await db.query(
      `INSERT INTO vault_profiles
         (contact_id, gateway, valor_vault_id, valor_payment_profile_id, card_token,
          last4, card_brand, cardholder_name, expiry, payment_method, is_default, created_by)
       VALUES
         (:contact_id, 'valor', :valor_vault_id, :valor_payment_profile_id, :card_token,
          :last4, :card_brand, :cardholder_name, :expiry, 'card', 0, NULL)`,
      {
        contact_id: contactId, valor_vault_id: vaultId, valor_payment_profile_id: paymentProfileId,
        card_token: body.card_token, last4: body.last4 || null, card_brand: body.card_brand || null,
        cardholder_name: cardholderName || null, expiry: body.expiry || null,
      }
    );
    const vaultProfileId = vp.insertId;

    // ---- Charge the first cycle right now ----
    const today = new Date().toISOString().slice(0, 10);
    const terms = membershipTerms(body.frequency, today);
    const memo = `Membership — ${tier.name} (${terms.label})`;
    const paymentToken = crypto.randomBytes(32).toString('hex');
    const invCfg = await moduleSettings.get('invoices');
    const pfx = (invCfg.invoice_prefix || 'INV').trim().toUpperCase();
    const year = new Date().getUTCFullYear();
    const [numRows] = await db.query(
      `SELECT invoice_number FROM invoices WHERE invoice_number LIKE :p ORDER BY id DESC LIMIT 1`,
      { p: `${pfx}-${year}-%` }
    );
    const lastNum = numRows[0]?.invoice_number;
    const seq = lastNum ? Number(lastNum.split('-').pop()) + 1 : 1;
    const number = `${pfx}-${year}-${String(seq).padStart(6, '0')}`;

    const [inv] = await db.query(
      `INSERT INTO invoices
         (payment_token, invoice_number, contact_id, issue_date, due_date, currency,
          subtotal, tax_rate, tax_amount, discount_rate, discount_amount, total,
          amount_paid, balance_due, status, memo)
       VALUES
         (:payment_token, :invoice_number, :contact_id, :issue_date, :due_date, 'USD',
          :subtotal, 0, 0, 0, 0, :total, 0, :total, 'sent', :memo)`,
      { payment_token: paymentToken, invoice_number: number, contact_id: contactId, issue_date: today, due_date: today, subtotal: amount, total: chargeAmount, memo }
    );
    const invoiceId = inv.insertId;
    await db.query(
      `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price, amount, sort_order)
       VALUES (:invoice_id, :desc, 1, :amount, :amount, 0)`,
      { invoice_id: invoiceId, desc: memo, amount }
    );
    if (fee?.amount > 0) {
      await db.query(
        `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price, amount, sort_order)
         VALUES (:invoice_id, :desc, 1, :amount, :amount, 1)`,
        { invoice_id: invoiceId, desc: fee.label, amount: fee.amount }
      );
    }

    let chargeJson;
    try {
      chargeJson = await valorVaultCharge(cfg, {
        card_token: body.card_token, amount: chargeAmount, invoicenumber: number,
        cardholdername: cardholderName, email: donor.email,
        surcharge_amount: fee?.amount || 0,
      });
    } catch (chargeErr) {
      return res.status(402).json({ error: chargeErr.message || 'Card could not be charged' });
    }
    const mapped = mapValorVaultChargeResponse(chargeJson);
    const captured = mapped?.status === 'captured';
    const receiptToken = crypto.randomBytes(32).toString('hex');
    const [pay] = await db.query(
      `INSERT INTO payments
         (invoice_id, gateway, method, amount, currency, status,
          fee_amount, fee_label,
          external_txn_id, external_auth_code, card_last4, card_brand, card_expiry, card_holder_name,
          processor_message, processor_code, processor_response, received_at, receipt_token, vault_profile_id)
       VALUES
         (:iid, 'valor', 'card', :amount, 'USD', :status, :fee, :flab, :txnId, :auth, :last4, :brand, :exp, :holder,
          :pmsg, :pcode, CAST(:raw AS JSON), NOW(), :rtok, :vaultProfileId)`,
      {
        iid: invoiceId, amount: chargeAmount, status: mapped?.status || 'failed',
        fee: fee?.amount || null, flab: fee?.label || null,
        txnId: mapped?.txnId || null, auth: mapped?.auth || null,
        last4: mapped?.last4 || body.last4 || null, brand: mapped?.brand || body.card_brand || null,
        exp: mapped?.exp || body.expiry || null, holder: mapped?.holder || body.cardholder_name || null,
        pmsg: mapped?.pmsg || null, pcode: mapped?.pcode || null, raw: JSON.stringify(chargeJson),
        rtok: receiptToken, vaultProfileId: vaultProfileId,
      }
    );
    if (!captured) {
      return res.status(402).json({ error: mapped?.pmsg || 'Your card could not be charged. Please try a different card.' });
    }
    await refreshInvoiceTotalsById(invoiceId);

    // ---- Create the subscription: monthly renewals, or the one-time year
    // that billing-cron closes out at next_run_date (services/membershipTerms.js) ----
    const nextRun = await require('../jobs/billing-cron').addInterval(today, terms.intervalUnit, terms.intervalCount);
    const [sub] = await db.query(
      `INSERT INTO subscriptions
         (name, contact_id, currency, interval_unit, interval_count, start_date, next_run_date, end_date,
          status, auto_charge, gateway, gateway_profile_id, vault_profile_id, membership_tier_id, owner_id)
       VALUES
         (:name, :contact_id, 'USD', :interval_unit, :interval_count, :start_date, :next_run_date, :end_date,
          'active', :auto_charge, 'valor', :gateway_profile_id, :vault_profile_id, :membership_tier_id, NULL)`,
      {
        name: memo, contact_id: contactId, interval_unit: terms.intervalUnit, interval_count: terms.intervalCount,
        start_date: today, next_run_date: nextRun, end_date: terms.endDate, auto_charge: terms.autoCharge,
        gateway_profile_id: String(vaultProfileId), vault_profile_id: vaultProfileId, membership_tier_id: tier.id,
      }
    );
    await db.query(
      `INSERT INTO subscription_items (subscription_id, description, quantity, unit_price, sort_order)
       VALUES (:sid, :desc, 1, :amount, 0)`,
      { sid: sub.insertId, desc: memo, amount }
    );

    await ensureConstituentTag(contactId, 'Member');
    await notifyMembershipEvent('membership.started', contactId, { tierName: tier.name, amount });
    await attributeSignupIfPresent(contactId, body);
    await db.query(
      'UPDATE invoices SET subscription_id = :sid WHERE id = :id AND subscription_id IS NULL',
      { sid: sub.insertId, id: invoiceId }
    );
    await require('../services/commissionHooks').afterPaymentStatus(pay.insertId, 'captured');

    res.status(201).json({ ok: true, subscriptionId: sub.insertId, receipt_token: receiptToken });
  } catch (err) { next(err); }
});

// POST /api/membership/public/signup-saved — same pipeline as /public/signup
// above, but for a logged-in portal user paying with a card they've already
// saved instead of tokenizing a new one. Portal auth required specifically
// on this route (everything else here stays public) since a saved card
// belongs to one contact and must only be charged by that same contact.
router.post('/public/signup-saved', requireAuth, requirePortal, async (req, res, next) => {
  try {
    const {
      getGateway, valorVaultCharge, mapValorVaultChargeResponse,
      resolveCardholderName, computeProcessingFee,
    } = require('../services/gateways');
    const { refreshInvoiceTotalsById } = require('../routes/invoices');

    if (!req.user.contact_id) return res.status(409).json({ error: 'Your account has no linked member record.' });
    const contactId = req.user.contact_id;

    const body = req.body || {};
    const vaultProfileId = Number(body.vault_profile_id);
    if (!vaultProfileId) return res.status(400).json({ error: 'vault_profile_id is required' });

    const [[profile]] = await db.query(
      `SELECT * FROM vault_profiles WHERE id = :id AND contact_id = :cid AND deleted_at IS NULL`,
      { id: vaultProfileId, cid: contactId }
    );
    if (!profile) return res.status(404).json({ error: 'Payment method not found' });
    if (profile.gateway !== 'valor' || !profile.card_token) {
      return res.status(400).json({ error: 'This payment method cannot be used for membership checkout.' });
    }

    const [[contact]] = await db.query('SELECT first_name, last_name, email FROM contacts WHERE id = :id', { id: contactId });
    const donorEmail = contact?.email;
    if (!donorEmail) return res.status(409).json({ error: 'Your account has no email on file.' });

    const [[tier]] = await db.query(
      'SELECT * FROM membership_tiers WHERE slug = :slug AND is_active = 1',
      { slug: body.tier_slug }
    );
    if (!tier) return res.status(400).json({ error: 'Unknown or inactive membership tier' });
    const amount = Number(tier.price);

    const cfg = await getGateway('valor', null);
    if (!cfg) return res.status(400).json({ error: 'No active Valor gateway configured' });

    const fee = !cfg.b2b_only ? computeProcessingFee({ cfg, baseAmount: amount }) : null;
    const chargeAmount = Math.round((amount + (fee?.amount || 0)) * 100) / 100;

    const donorFullName = `${contact.first_name || ''} ${contact.last_name || ''}`.trim();
    const cardholderName = resolveCardholderName(profile.cardholder_name, donorFullName);

    const today = new Date().toISOString().slice(0, 10);
    const terms = membershipTerms(body.frequency, today);
    const memo = `Membership — ${tier.name} (${terms.label})`;
    const paymentToken = crypto.randomBytes(32).toString('hex');
    const invCfg = await moduleSettings.get('invoices');
    const pfx = (invCfg.invoice_prefix || 'INV').trim().toUpperCase();
    const year = new Date().getUTCFullYear();
    const [numRows] = await db.query(
      `SELECT invoice_number FROM invoices WHERE invoice_number LIKE :p ORDER BY id DESC LIMIT 1`,
      { p: `${pfx}-${year}-%` }
    );
    const lastNum = numRows[0]?.invoice_number;
    const seq = lastNum ? Number(lastNum.split('-').pop()) + 1 : 1;
    const number = `${pfx}-${year}-${String(seq).padStart(6, '0')}`;

    const [inv] = await db.query(
      `INSERT INTO invoices
         (payment_token, invoice_number, contact_id, issue_date, due_date, currency,
          subtotal, tax_rate, tax_amount, discount_rate, discount_amount, total,
          amount_paid, balance_due, status, memo)
       VALUES
         (:payment_token, :invoice_number, :contact_id, :issue_date, :due_date, 'USD',
          :subtotal, 0, 0, 0, 0, :total, 0, :total, 'sent', :memo)`,
      { payment_token: paymentToken, invoice_number: number, contact_id: contactId, issue_date: today, due_date: today, subtotal: amount, total: chargeAmount, memo }
    );
    const invoiceId = inv.insertId;
    await db.query(
      `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price, amount, sort_order)
       VALUES (:invoice_id, :desc, 1, :amount, :amount, 0)`,
      { invoice_id: invoiceId, desc: memo, amount }
    );
    if (fee?.amount > 0) {
      await db.query(
        `INSERT INTO invoice_line_items (invoice_id, description, quantity, unit_price, amount, sort_order)
         VALUES (:invoice_id, :desc, 1, :amount, :amount, 1)`,
        { invoice_id: invoiceId, desc: fee.label, amount: fee.amount }
      );
    }

    let chargeJson;
    try {
      chargeJson = await valorVaultCharge(cfg, {
        card_token: profile.card_token, amount: chargeAmount, invoicenumber: number,
        cardholdername: cardholderName, email: donorEmail, surcharge_amount: fee?.amount || 0,
      });
    } catch (chargeErr) {
      return res.status(402).json({ error: chargeErr.message || 'Card could not be charged' });
    }
    const mapped = mapValorVaultChargeResponse(chargeJson);
    const captured = mapped?.status === 'captured';
    const receiptToken = crypto.randomBytes(32).toString('hex');
    const [pay] = await db.query(
      `INSERT INTO payments
         (invoice_id, gateway, method, amount, currency, status,
          fee_amount, fee_label,
          external_txn_id, external_auth_code, card_last4, card_brand, card_expiry, card_holder_name,
          processor_message, processor_code, processor_response, received_at, receipt_token, vault_profile_id)
       VALUES
         (:iid, 'valor', 'card', :amount, 'USD', :status, :fee, :flab, :txnId, :auth, :last4, :brand, :exp, :holder,
          :pmsg, :pcode, CAST(:raw AS JSON), NOW(), :rtok, :vaultProfileId)`,
      {
        iid: invoiceId, amount: chargeAmount, status: mapped?.status || 'failed',
        fee: fee?.amount || null, flab: fee?.label || null,
        txnId: mapped?.txnId || null, auth: mapped?.auth || null,
        last4: mapped?.last4 || profile.last4 || null, brand: mapped?.brand || profile.card_brand || null,
        exp: mapped?.exp || profile.expiry || null, holder: mapped?.holder || cardholderName || null,
        pmsg: mapped?.pmsg || null, pcode: mapped?.pcode || null, raw: JSON.stringify(chargeJson),
        rtok: receiptToken, vaultProfileId: vaultProfileId,
      }
    );
    if (!captured) {
      return res.status(402).json({ error: mapped?.pmsg || 'Your card could not be charged. Please try a different card.' });
    }
    await refreshInvoiceTotalsById(invoiceId);

    const nextRun = await require('../jobs/billing-cron').addInterval(today, terms.intervalUnit, terms.intervalCount);
    const [sub] = await db.query(
      `INSERT INTO subscriptions
         (name, contact_id, currency, interval_unit, interval_count, start_date, next_run_date, end_date,
          status, auto_charge, gateway, gateway_profile_id, vault_profile_id, membership_tier_id, owner_id)
       VALUES
         (:name, :contact_id, 'USD', :interval_unit, :interval_count, :start_date, :next_run_date, :end_date,
          'active', :auto_charge, 'valor', :gateway_profile_id, :vault_profile_id, :membership_tier_id, NULL)`,
      {
        name: memo, contact_id: contactId, interval_unit: terms.intervalUnit, interval_count: terms.intervalCount,
        start_date: today, next_run_date: nextRun, end_date: terms.endDate, auto_charge: terms.autoCharge,
        gateway_profile_id: String(vaultProfileId), vault_profile_id: vaultProfileId, membership_tier_id: tier.id,
      }
    );
    await db.query(
      `INSERT INTO subscription_items (subscription_id, description, quantity, unit_price, sort_order)
       VALUES (:sid, :desc, 1, :amount, 0)`,
      { sid: sub.insertId, desc: memo, amount }
    );

    await ensureConstituentTag(contactId, 'Member');
    await notifyMembershipEvent('membership.started', contactId, { tierName: tier.name, amount });
    await attributeSignupIfPresent(contactId, body);
    await db.query(
      'UPDATE invoices SET subscription_id = :sid WHERE id = :id AND subscription_id IS NULL',
      { sid: sub.insertId, id: invoiceId }
    );
    await require('../services/commissionHooks').afterPaymentStatus(pay.insertId, 'captured');

    res.status(201).json({ ok: true, subscriptionId: sub.insertId, receipt_token: receiptToken });
  } catch (err) { next(err); }
});

// =============================================================================
// Admin — members + tiers
// =============================================================================
const MEMBER_SELECT = `
  SELECT s.id AS subscription_id, s.name, s.status, s.next_run_date, s.start_date, s.end_date,
         t.id AS tier_id, t.name AS tier_name, t.price, s.interval_unit, s.interval_count, s.auto_charge,
         c.id AS contact_id, CONCAT_WS(' ', c.first_name, c.last_name) AS contact_name, c.email AS contact_email,
         o.id AS organization_id, o.name AS organization_name
    FROM subscriptions s
    JOIN membership_tiers t ON t.id = s.membership_tier_id
    LEFT JOIN contacts c ON c.id = s.contact_id
    LEFT JOIN organizations o ON o.id = s.organization_id
`;

const MEMBER_SELECT_WITH_SPONSOR = `
  SELECT s.id AS subscription_id, s.name, s.status, s.next_run_date, s.start_date, s.end_date,
         t.id AS tier_id, t.name AS tier_name, t.price, s.interval_unit, s.interval_count, s.auto_charge,
         c.id AS contact_id, CONCAT_WS(' ', c.first_name, c.last_name) AS contact_name, c.email AS contact_email,
         o.id AS organization_id, o.name AS organization_name,
         c.home_org_id AS sponsor_org_id,
         COALESCE(ho.name, 'Kingdom Direct') AS sponsor_name
    FROM subscriptions s
    JOIN membership_tiers t ON t.id = s.membership_tier_id
    LEFT JOIN contacts c ON c.id = s.contact_id
    LEFT JOIN organizations o ON o.id = s.organization_id
    LEFT JOIN organizations ho ON ho.id = c.home_org_id
`;

router.get('/admin', requireAuth, requirePermission('membership.read'), async (req, res, next) => {
  try {
    const { tier_id, status } = req.query;
    const where = ['s.membership_tier_id IS NOT NULL'];
    const params = {};
    if (tier_id) { where.push('s.membership_tier_id = :tier_id'); params.tier_id = tier_id; }
    if (status)  { where.push('s.status = :status'); params.status = status; }
    const homeOrgOn = await homeOrg.homeOrgReady();
    if (homeOrgOn && req.query.sponsor) {
      const raw = String(req.query.sponsor);
      if (raw === 'direct') where.push('c.home_org_id IS NULL');
      else if (/^\d+$/.test(raw)) {
        where.push('c.home_org_id = :sponsor_org_id');
        params.sponsor_org_id = Number(raw);
      }
    }
    const select = homeOrgOn ? MEMBER_SELECT_WITH_SPONSOR : MEMBER_SELECT;
    const [rows] = await db.query(
      `${select} WHERE ${where.join(' AND ')} ORDER BY s.created_at DESC`, params
    );
    res.json({ rows });
  } catch (err) { next(err); }
});

router.get('/admin/summary', requireAuth, requirePermission('membership.read'), async (req, res, next) => {
  try {
    const [[totals]] = await db.query(
      `SELECT COUNT(*) AS active_count FROM subscriptions WHERE membership_tier_id IS NOT NULL AND status = 'active'`
    );
    // Normalize every member's billing to an annual figure from their own
    // subscription's interval, so monthly members (12x the tier price) and
    // yearly or one-time members (1x) can be summed together.
    const [byTier] = await db.query(
      `SELECT t.name AS tier_name, t.price, COUNT(s.id) AS member_count,
              COALESCE(SUM(t.price * CASE s.interval_unit
                WHEN 'day'   THEN 365 / s.interval_count
                WHEN 'week'  THEN 52 / s.interval_count
                WHEN 'month' THEN 12 / s.interval_count
                WHEN 'year'  THEN 1 / s.interval_count
                ELSE 0 END), 0) AS annual_revenue
         FROM membership_tiers t
         LEFT JOIN subscriptions s ON s.membership_tier_id = t.id AND s.status = 'active'
        GROUP BY t.id, t.name, t.price
        ORDER BY t.sort_order, t.price`
    );
    const annualRevenue = byTier.reduce((acc, t) => acc + Number(t.annual_revenue || 0), 0);
    const payload = { totals, byTier, annualRevenue };
    if (await homeOrg.homeOrgReady()) {
      const [bySponsor] = await db.query(
        `SELECT COALESCE(ho.name, 'Kingdom Direct') AS sponsor_name,
                c.home_org_id AS sponsor_org_id,
                COUNT(*) AS member_count
           FROM subscriptions s
           LEFT JOIN contacts c ON c.id = s.contact_id
           LEFT JOIN organizations ho ON ho.id = c.home_org_id
          WHERE s.membership_tier_id IS NOT NULL AND s.status = 'active'
          GROUP BY c.home_org_id, ho.name
          ORDER BY member_count DESC, sponsor_name ASC`
      );
      payload.by_sponsor = bySponsor;
    }
    res.json(payload);
  } catch (err) { next(err); }
});

router.get('/admin/tiers', requireAuth, requirePermission('membership.read'), async (req, res, next) => {
  try {
    const [rows] = await db.query('SELECT * FROM membership_tiers ORDER BY sort_order, price');
    res.json(rows);
  } catch (err) { next(err); }
});

router.post('/admin/tiers', requireAuth, requirePermission('membership.write'), async (req, res, next) => {
  try {
    const b = req.body || {};
    if (!b.name || b.price == null) return res.status(400).json({ error: 'name and price are required' });
    const slug = toSlug(b.slug || b.name);
    const [ins] = await db.query(
      `INSERT INTO membership_tiers (name, slug, description, price, interval_unit, interval_count, benefits_json, is_active, sort_order)
       VALUES (:name, :slug, :description, :price, :interval_unit, :interval_count, CAST(:benefits AS JSON), :is_active, :sort_order)`,
      {
        name: b.name, slug, description: b.description || null, price: Number(b.price),
        interval_unit: b.interval_unit === 'month' ? 'month' : 'year',
        interval_count: b.interval_count || 1,
        benefits: JSON.stringify(b.benefits || []),
        is_active: b.is_active === false ? 0 : 1,
        sort_order: b.sort_order || 0,
      }
    );
    const [[tier]] = await db.query('SELECT * FROM membership_tiers WHERE id = :id', { id: ins.insertId });
    res.status(201).json(tier);
  } catch (err) { next(err); }
});

router.put('/admin/tiers/:id', requireAuth, requirePermission('membership.write'), async (req, res, next) => {
  try {
    const b = req.body || {};
    const [[existing]] = await db.query('SELECT id FROM membership_tiers WHERE id = :id', { id: req.params.id });
    if (!existing) return res.status(404).json({ error: 'Tier not found' });
    await db.query(
      `UPDATE membership_tiers SET
         name = :name, slug = :slug, description = :description, price = :price,
         interval_unit = :interval_unit, interval_count = :interval_count,
         benefits_json = CAST(:benefits AS JSON), is_active = :is_active, sort_order = :sort_order
       WHERE id = :id`,
      {
        id: req.params.id, name: b.name, slug: toSlug(b.slug || b.name), description: b.description || null,
        price: Number(b.price), interval_unit: b.interval_unit === 'month' ? 'month' : 'year',
        interval_count: b.interval_count || 1, benefits: JSON.stringify(b.benefits || []),
        is_active: b.is_active === false ? 0 : 1, sort_order: b.sort_order || 0,
      }
    );
    const [[tier]] = await db.query('SELECT * FROM membership_tiers WHERE id = :id', { id: req.params.id });
    res.json(tier);
  } catch (err) { next(err); }
});

router.delete('/admin/tiers/:id', requireAuth, requirePermission('membership.write'), async (req, res, next) => {
  try {
    await db.query('DELETE FROM membership_tiers WHERE id = :id', { id: req.params.id });
    res.status(204).end();
  } catch (err) { next(err); }
});

module.exports = router;
