// =============================================================================
// Host-side org-only check for vendored LMS courses.
// A course with one or more lms_org_course_access rows is limited to Home Org
// members of those orgs, and to KC staff. The vendor package is not modified.
// Flag off, or the table missing: every existing path stays open.
// =============================================================================

const { db } = require('../db');
const { round9Ready } = require('./orgRound9');

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const LMS_UNAVAILABLE = "The Learning module isn't set up on this site yet";

function missingTable(err) {
  return err?.code === 'ER_NO_SUCH_TABLE' || err?.errno === 1146;
}

// A missing LMS table means there is nothing to restrict and nothing to list.
// Other database errors still throw.
async function readRows(sql, params) {
  try {
    const [rows] = await db.query(sql, params);
    return rows || [];
  } catch (err) {
    if (missingTable(err)) return null;
    throw err;
  }
}

async function writeRows(sql, params) {
  try {
    return await db.query(sql, params);
  } catch (err) {
    if (missingTable(err)) throw httpError(404, LMS_UNAVAILABLE);
    throw err;
  }
}

function messageFor(rows) {
  const names = [...new Set((rows || []).map((row) => row.name).filter(Boolean))];
  const label = names.length ? names.join(', ') : 'that organization';
  return `This course is only for Home Org members of ${label}.`;
}

function decisionFromRows(rows, { homeOrgId = null, staff = false } = {}) {
  if (!rows || !rows.length || staff) return { allowed: true };
  const home = homeOrgId == null ? null : Number(homeOrgId);
  if (home && rows.some((row) => Number(row.organization_id) === home)) return { allowed: true };
  return { allowed: false, error: messageFor(rows) };
}

function isStaffUser(user) {
  if (!user || user.portal_view_as) return false;
  const roles = user.roles || [];
  if (roles.includes('admin') || roles.includes('manager')) return true;
  const perms = user.permissions || [];
  return ['lms.read', 'lms.write', 'partners.read', 'partners.write'].some((key) => perms.includes(key));
}

async function rowsForCourses(courseIds) {
  const ids = [...new Set((courseIds || []).map((id) => String(id)).filter(Boolean))];
  if (!ids.length || !(await round9Ready())) return [];
  const params = {};
  const marks = ids.map((id, index) => {
    params[`course${index}`] = id;
    return `:course${index}`;
  });
  const rows = await readRows(
    `SELECT /* lms-org-access */ a.course_id, a.organization_id, o.name
       FROM lms_org_course_access a
       JOIN organizations o ON o.id = a.organization_id
      WHERE a.course_id IN (${marks.join(', ')})`,
    params
  );
  return rows || [];
}

async function homeOrgIdOf(contactId) {
  if (!contactId) return null;
  const [[row]] = await db.query(
    `SELECT /* lms-home-org */ home_org_id FROM contacts WHERE id = :id`,
    { id: Number(contactId) }
  );
  return row?.home_org_id == null ? null : Number(row.home_org_id);
}

async function contactIsStaff(contactId) {
  if (!contactId) return false;
  const [[row]] = await db.query(
    `SELECT /* lms-contact-staff */ u.id
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles ro ON ro.id = ur.role_id
       LEFT JOIN role_permissions rp ON rp.role_id = ro.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE u.contact_id = :contactId
        AND u.is_active = 1
        AND (ro.name IN ('admin', 'manager') OR p.\`key\` IN ('lms.read', 'lms.write', 'partners.read', 'partners.write'))
      LIMIT 1`,
    { contactId: Number(contactId) }
  );
  return !!row;
}

async function assertEnrollment({ contactId, courseId, staff = false }) {
  if (!courseId || !(await round9Ready())) return;
  const rows = (await rowsForCourses([courseId])).filter((row) => String(row.course_id) === String(courseId));
  if (!rows.length) return;
  const allowedStaff = staff || await contactIsStaff(contactId);
  const home = allowedStaff ? null : await homeOrgIdOf(contactId);
  const decision = decisionFromRows(rows, { homeOrgId: home, staff: allowedStaff });
  if (!decision.allowed) throw httpError(403, decision.error);
}

async function assertPublicCourse(courseId) {
  if (!courseId || !(await round9Ready())) return;
  const rows = await rowsForCourses([courseId]);
  if (rows.length) throw httpError(403, messageFor(rows));
}

async function restrictedCourseIds() {
  if (!(await round9Ready())) return new Set();
  const rows = await readRows(
    `SELECT /* lms-org-only-ids */ DISTINCT course_id FROM lms_org_course_access`
  );
  return new Set((rows || []).map((row) => String(row.course_id)));
}

async function filterCourseIds(contactId, courseIds, { staff = false } = {}) {
  const ids = (courseIds || []).map((id) => String(id)).filter(Boolean);
  if (!ids.length) return new Set();
  if (staff || !(await round9Ready())) return new Set(ids);
  const rows = await rowsForCourses(ids);
  const byCourse = new Map();
  for (const row of rows) {
    const key = String(row.course_id);
    const list = byCourse.get(key) || [];
    list.push(row);
    byCourse.set(key, list);
  }
  const home = await homeOrgIdOf(contactId);
  const allowed = new Set();
  for (const id of ids) {
    const decision = decisionFromRows(byCourse.get(id) || [], { homeOrgId: home, staff: false });
    if (decision.allowed) allowed.add(id);
  }
  return allowed;
}

async function courseIdBySlug(slug) {
  if (!slug || !(await round9Ready())) return null;
  const rows = await readRows(
    `SELECT /* lms-course-slug */ id FROM lms_courses WHERE slug = :slug LIMIT 1`,
    { slug }
  );
  if (!rows || !rows.length) return null;
  return rows[0]?.id || null;
}

async function assertSlug({ slug, contactId, staff = false }) {
  const courseId = await courseIdBySlug(slug);
  if (!courseId) return;
  await assertEnrollment({ contactId, courseId, staff });
}

async function assertLesson({ lessonId, contactId, staff = false }) {
  if (!lessonId || !(await round9Ready())) return;
  const rows = await readRows(
    `SELECT /* lms-lesson-course */ m.course_id AS course_id
       FROM lms_lessons l
       JOIN lms_modules m ON m.id = l.module_id
      WHERE l.id = :id
      LIMIT 1`,
    { id: lessonId }
  );
  if (!rows || !rows.length || !rows[0]?.course_id) return;
  await assertEnrollment({ contactId, courseId: rows[0].course_id, staff });
}

async function assertQuiz({ quizId, contactId, staff = false }) {
  if (!quizId || !(await round9Ready())) return;
  const quizRows = await readRows(
    `SELECT /* lms-quiz-course */ m.course_id AS course_id
       FROM lms_quizzes q
       JOIN lms_lessons l ON l.id = q.lesson_id
       JOIN lms_modules m ON m.id = l.module_id
      WHERE q.id = :id
      LIMIT 1`,
    { id: quizId }
  );
  if (!quizRows || !quizRows.length || !quizRows[0]?.course_id) return;
  await assertEnrollment({ contactId, courseId: quizRows[0].course_id, staff });
}

async function assertCohortEnrollment({ cohortId, contactId }) {
  if (!cohortId || !(await round9Ready())) return;
  if (await contactIsStaff(contactId)) return;
  const courses = await readRows(
    `SELECT /* lms-cohort-courses */ course_id FROM lms_cohort_courses WHERE cohort_id = :id`,
    { id: cohortId }
  );
  if (courses == null) return;
  for (const course of courses) {
    await assertEnrollment({ contactId, courseId: course.course_id, staff: false });
  }
}

async function listForOrg(organizationId) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  const rows = await readRows(
    `SELECT /* lms-access-list */ a.course_id, a.created_at, c.title, c.slug
       FROM lms_org_course_access a
       LEFT JOIN lms_courses c ON c.id = a.course_id
      WHERE a.organization_id = :orgId
      ORDER BY c.title, a.course_id`,
    { orgId: Number(organizationId) }
  );
  const courses = await readRows(
    `SELECT /* lms-course-picker */ id, title, slug
       FROM lms_courses
      WHERE status = 'published'
      ORDER BY title
      LIMIT 500`
  );
  if (rows == null || courses == null) {
    return { rows: [], courses: [], lms_available: false };
  }
  return {
    lms_available: true,
    rows: rows.map((row) => ({
      course_id: row.course_id,
      title: row.title || null,
      slug: row.slug || null,
      created_at: row.created_at,
    })),
    courses: courses.map((row) => ({ id: row.id, title: row.title, slug: row.slug })),
  };
}

async function grant({ organizationId, courseId, userId }) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  const id = String(courseId || '').trim();
  if (!id || id.length > 36) throw httpError(400, 'Choose a course.');
  const found = await readRows(
    `SELECT /* lms-course-one */ id, title FROM lms_courses WHERE id = :id`,
    { id }
  );
  if (found == null) throw httpError(404, LMS_UNAVAILABLE);
  const course = found[0];
  if (!course) throw httpError(404, 'No such course.');
  await writeRows(
    `INSERT /* lms-access-grant */ INTO lms_org_course_access (organization_id, course_id, created_by)
     VALUES (:orgId, :courseId, :userId)
     ON DUPLICATE KEY UPDATE created_by = created_by`,
    { orgId: Number(organizationId), courseId: id, userId: userId || null }
  );
  return {
    ok: true,
    course_id: id,
    log: {
      entityType: 'organization',
      entityId: Number(organizationId),
      action: 'lms_org_access_granted',
      description: `Marked ${course.title || 'a course'} as org-only`,
      meta: { organization_id: Number(organizationId), course_id: id },
    },
  };
}

async function revoke({ organizationId, courseId }) {
  if (!(await round9Ready())) throw httpError(404, 'Not found');
  const id = String(courseId || '').trim();
  await writeRows(
    `DELETE /* lms-access-revoke */ FROM lms_org_course_access
      WHERE organization_id = :orgId AND course_id = :courseId`,
    { orgId: Number(organizationId), courseId: id }
  );
  return {
    ok: true,
    log: {
      entityType: 'organization',
      entityId: Number(organizationId),
      action: 'lms_org_access_revoked',
      description: 'Removed an org-only course mark',
      meta: { organization_id: Number(organizationId), course_id: id },
    },
  };
}

module.exports = {
  decisionFromRows,
  isStaffUser,
  assertEnrollment,
  assertPublicCourse,
  restrictedCourseIds,
  filterCourseIds,
  assertSlug,
  assertLesson,
  assertQuiz,
  assertCohortEnrollment,
  listForOrg,
  grant,
  revoke,
};
