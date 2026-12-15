// =============================================================================
// Payout preview. There is no gateway, no HTTP client, and no bank transfer
// in this file. commissions.payouts_enabled stays false unless a person
// changes that settings row. Preview logs commission_payout_dry_runs and
// returns what would be paid. It never moves money.
// =============================================================================

const commissions = require('./commissions');

async function previewPayout(closeId, userId) {
  return commissions.previewPayout(closeId, userId);
}

module.exports = { previewPayout };
