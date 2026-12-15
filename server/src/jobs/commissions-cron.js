// =============================================================================
// Draft the previous Central month's commission close at 06:00 on the 1st.
// Off unless COMMISSIONS_CRON_ENABLED=1. Staging leaves that unset.
// Does not pay anyone and does not call a gateway.
// =============================================================================
const { Cron } = require('croner');

let started = false;

async function runDraft() {
  const rules = require('../services/commissionRules');
  const commissions = require('../services/commissions');
  const period = rules.previousPeriod(new Date());
  try {
    const detail = await commissions.createDraftClose({ period, userId: null });
    console.log(`[commissions-cron] draft ${period} close #${detail.id}`);
  } catch (err) {
    if (err && err.status === 409) {
      console.log(`[commissions-cron] ${period} is already approved`);
      return;
    }
    console.error('[commissions-cron]', err.message);
  }
}

function start() {
  if (process.env.COMMISSIONS_CRON_ENABLED !== '1') {
    console.log('[commissions-cron] off (COMMISSIONS_CRON_ENABLED is not 1)');
    return;
  }
  if (started) return;
  started = true;
  // 06:00 America/Chicago on the 1st. Croner uses the timezone option.
  const job = new Cron('0 6 1 * *', { timezone: 'America/Chicago' }, () => {
    runDraft();
  });
  console.log(`[commissions-cron] next ${job.nextRun()}`);
}

module.exports = start;
module.exports.runDraft = runDraft;
