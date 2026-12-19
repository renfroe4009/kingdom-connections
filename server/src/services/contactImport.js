// =============================================================================
// CSV import for contacts and organizations.
// Home Org is a virtual contact column (name, slug, or code). It never writes
// contacts.organization_id. Dry run previews rows and writes nothing.
// =============================================================================
const { db } = require('../db');
const { homeOrgReady, resolveImportHomeOrg, assignHomeOrg } = require('./homeOrg');

const ALLOWED_CONTACT_FIELDS = new Set([
  'first_name', 'last_name', 'email', 'phone', 'mobile', 'title', 'department',
  'address_line1', 'address_line2', 'city', 'state', 'postal_code', 'country',
  'linkedin_url', 'lifecycle_stage', 'lead_source', 'notes',
]);

const ALLOWED_ORG_FIELDS = new Set([
  'name', 'website', 'phone', 'industry', 'employee_count', 'annual_revenue',
  'address_line1', 'address_line2', 'city', 'state', 'postal_code', 'country', 'notes',
]);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function runImport({
  records,
  mapping,
  entityType,
  dryRun = false,
  userId = null,
  filename = null,
  organizationMatchField = null,
  rowSource = null,
  canAssignHomeOrg = false,
}) {
  if (!['contact', 'organization'].includes(entityType)) throw httpError(400, 'Invalid entity_type');
  const allowed = entityType === 'contact' ? ALLOWED_CONTACT_FIELDS : ALLOWED_ORG_FIELDS;
  const mapsHomeOrg = entityType === 'contact' && Object.values(mapping || {}).includes('home_org');
  const enabled = mapsHomeOrg ? await homeOrgReady() : false;
  if (mapsHomeOrg && enabled && !canAssignHomeOrg) {
    throw httpError(403, 'Home Org import requires partners.write');
  }
  const useHomeOrg = mapsHomeOrg && enabled && canAssignHomeOrg;
  const sourceRows = rowSource || records;

  let jobId = null;
  if (!dryRun) {
    const [jobIns] = await db.query(
      `INSERT INTO csv_import_jobs (user_id, entity_type, filename, mapping_json, total_rows, status)
       VALUES (:uid, :et, :fn, CAST(:map AS JSON), :total, 'running')`,
      {
        uid: userId,
        et: entityType,
        fn: filename || 'upload.csv',
        map: JSON.stringify(mapping || {}),
        total: records.length,
      }
    );
    jobId = jobIns.insertId;
  }

  let success = 0;
  let failed = 0;
  let homeOrgAssigned = 0;
  const errors = [];
  const preview = [];

  for (let i = 0; i < records.length; i++) {
    const row = records[i];
    const original = sourceRows[i] || row;
    const data = {};
    let homeOrgRaw;
    for (const [csvCol, dbCol] of Object.entries(mapping || {})) {
      if (dbCol === 'home_org') {
        if (useHomeOrg) homeOrgRaw = original[csvCol];
        continue;
      }
      if (!allowed.has(dbCol)) continue;
      const value = original[csvCol];
      if (value !== undefined && value !== '') data[dbCol] = value;
    }
    if (!Object.keys(data).length) {
      failed++;
      continue;
    }

    try {
      if (entityType === 'contact' && organizationMatchField && original[organizationMatchField]) {
        const orgName = original[organizationMatchField];
        const [orgRows] = await db.query(
          'SELECT id FROM organizations WHERE name = :name LIMIT 1',
          { name: orgName }
        );
        if (orgRows[0]) data.organization_id = orgRows[0].id;
      }

      let home = null;
      if (useHomeOrg) {
        home = await resolveImportHomeOrg(homeOrgRaw);
        if (!home.ok) {
          failed++;
          const message = home.error;
          errors.push({ row: i + 1, message });
          preview.push({ row: i + 1, status: 'error', message, organization_id: data.organization_id || null });
          continue;
        }
      }

      if (dryRun) {
        success++;
        preview.push({
          row: i + 1,
          status: 'ok',
          organization_id: data.organization_id || null,
          home_org_id: home ? home.organizationId : null,
          home_org_name: home ? home.name : null,
          fields: Object.keys(data),
        });
        continue;
      }

      const cols = Object.keys(data);
      const placeholders = cols.map((col) => `:${col}`).join(', ');
      const table = entityType === 'contact' ? 'contacts' : 'organizations';
      const [ins] = await db.query(
        `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`,
        data
      );
      if (useHomeOrg && home && !home.empty) {
        await assignHomeOrg({
          contactId: ins.insertId,
          homeOrgId: home.organizationId,
          source: 'import',
          reason: filename ? `CSV import ${filename}` : 'CSV import',
          userId,
        });
        homeOrgAssigned++;
      }
      success++;
    } catch (err) {
      failed++;
      errors.push({ row: i + 1, message: err.message });
    }
  }

  if (!dryRun) {
    await db.query(
      `UPDATE csv_import_jobs
          SET success_rows = :success, failed_rows = :failed, status = 'completed',
              completed_at = NOW(), error_log = :errorLog
        WHERE id = :id`,
      {
        success,
        failed,
        id: jobId,
        errorLog: errors.length ? JSON.stringify(errors.slice(0, 200)) : null,
      }
    );
    return {
      ok: true,
      job_id: jobId,
      total: records.length,
      success,
      failed,
      errors: errors.slice(0, 50),
      home_org_assigned: homeOrgAssigned,
    };
  }

  return {
    dry_run: true,
    total: records.length,
    would_succeed: success,
    would_fail: failed,
    errors: errors.slice(0, 50),
    rows: preview,
  };
}

module.exports = {
  ALLOWED_CONTACT_FIELDS,
  ALLOWED_ORG_FIELDS,
  runImport,
};
