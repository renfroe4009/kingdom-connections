// =============================================================================
// /api/import — CSV import for contacts / organizations
// =============================================================================
const router = require('express').Router();
const multer = require('multer');
const { parse } = require('csv-parse/sync');
const { db } = require('../db');
const { requireAuth, requirePermission } = require('../middleware/auth');
const { runImport } = require('../services/contactImport');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

router.use(requireAuth);

/**
 * POST /api/import/csv
 *   multipart/form-data:
 *     file:        CSV
 *     entity_type: 'contact' | 'organization'
 *     mapping:     JSON string { csv_column: contact_column }
 *     organization_match_field: optional (e.g. 'name') to auto-link contacts to orgs
 *     dry_run:     '1' or 'true' previews rows and writes nothing
 *     home_org:    virtual contact mapping (partner name, slug, or code). Not a contacts column.
 */
router.post('/csv', requirePermission('import.csv'), upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Missing file' });
    const entityType = req.body.entity_type;
    let mapping = {};
    try {
      mapping = req.body.mapping ? JSON.parse(req.body.mapping) : {};
    } catch (_err) {
      return res.status(400).json({ error: 'Invalid mapping JSON' });
    }
    const records = parse(req.file.buffer, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
    });
    const canAssignHomeOrg = !!(
      req.user.roles?.includes('admin') || req.user.permissions?.includes('partners.write')
    );
    const dryRun = req.body.dry_run === '1' || req.body.dry_run === 'true';
    const result = await runImport({
      records,
      mapping,
      entityType,
      dryRun,
      userId: req.user.id,
      filename: req.file.originalname,
      organizationMatchField: req.body.organization_match_field || null,
      canAssignHomeOrg,
    });
    res.json(result);
  } catch (err) { next(err); }
});

router.get('/jobs', requirePermission('import.csv'), async (_req, res, next) => {
  try {
    const [rows] = await db.query('SELECT * FROM csv_import_jobs ORDER BY id DESC LIMIT 50');
    res.json(rows);
  } catch (err) { next(err); }
});

module.exports = router;
