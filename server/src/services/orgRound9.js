// =============================================================================
// Round 9 tables are optional until migration 007 has run. Callers skip
// writes, and the new routes 404, when the tables are not there yet.
// =============================================================================

const { db } = require('../db');
const homeOrg = require('./homeOrg');

const TABLES = [
  'content_reports',
  'dashboard_notifications',
  'org_library_submissions',
  'lms_org_course_access',
];

let cache = null;

function resetRound9Cache() {
  cache = null;
}

async function round9Ready() {
  const now = Date.now();
  if (cache && now - cache.at < 15000) return cache.value;
  let value = false;
  try {
    if (await homeOrg.homeOrgReady()) {
      const [rows] = await db.query(
        `SELECT /* round9-tables */ TABLE_NAME AS name
           FROM information_schema.TABLES
          WHERE TABLE_SCHEMA = DATABASE()
            AND TABLE_NAME IN ('content_reports', 'dashboard_notifications', 'org_library_submissions', 'lms_org_course_access')`
      );
      const found = new Set((rows || []).map((row) => row.name));
      value = TABLES.every((name) => found.has(name));
    }
  } catch (_err) {
    value = false;
  }
  cache = { at: now, value };
  return value;
}

module.exports = { TABLES, resetRound9Cache, round9Ready };
