// =============================================================================
// Call recordMembershipPayment / recordRefund from payment paths.
// A commission error is logged and swallowed so a captured payment still
// succeeds. These functions do not charge a card or call a gateway.
// =============================================================================

async function afterPaymentStatus(paymentId, status) {
  const id = Number(paymentId);
  if (!id) return null;
  const normalized = String(status || '').toLowerCase();
  try {
    const commissions = require('./commissions');
    if (normalized === 'refunded' || normalized === 'voided') {
      return await commissions.recordRefund(id);
    }
    if (normalized === 'captured') {
      return await commissions.recordMembershipPayment(id);
    }
    return null;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[commissions] payment ${id} (${normalized})`, err.message);
    return null;
  }
}

module.exports = { afterPaymentStatus };
