#!/usr/bin/env node
// Dry-run by default. Prints the membership payments that would open a year
// or earn $2. Pass --apply to write. Does not read .env and does not call
// a gateway. Connection settings come from the process environment.
//
//   node scripts/backfill-commissions.js
//   node scripts/backfill-commissions.js --apply

const { db } = require('../src/db');
const { backfillMembershipPayments } = require('../src/services/commissions');

const apply = process.argv.includes('--apply');

backfillMembershipPayments({
  dryRun: !apply,
  log: (line) => console.log(line),
}).then((result) => {
  console.log(JSON.stringify({ dryRun: result.dryRun, count: result.count }));
  return db.end();
}).catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
  return db.end();
});
