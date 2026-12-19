import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { toast } from './Toast.jsx';

export default function LmsOrgAccessCard({ path, organizationId, readOnly, orgs = null }) {
  const [orgId, setOrgId] = useState(organizationId || '');
  const [data, setData] = useState({ rows: [], courses: [] });
  const [courseId, setCourseId] = useState('');
  const [err, setErr] = useState('');
  const [hidden, setHidden] = useState(false);

  function load(nextOrg) {
    const params = nextOrg ? { organization_id: nextOrg } : undefined;
    return api.get(path, { params })
      .then(({ data: body }) => {
        setData(body || { rows: [], courses: [] });
        setHidden(false);
        setErr('');
      })
      .catch((error) => {
        if (error?.response?.status === 404) setHidden(true);
        else setErr(parseApiError(error, 'Could not load org-only courses'));
      });
  }

  useEffect(() => {
    if (orgs && !orgId) return undefined;
    let cancelled = false;
    load(orgId).catch(() => {});
    return () => { cancelled = true; };
    // load closes over path and orgId, which are the effect inputs.
  }, [path, orgId]);

  async function addCourse(event) {
    event.preventDefault();
    if (!courseId || readOnly) return;
    setErr('');
    try {
      const body = organizationId ? { course_id: courseId } : { organization_id: Number(orgId), course_id: courseId };
      await api.post(path, body);
      setCourseId('');
      toast('Course marked org-only', 'success');
      await load(orgId);
    } catch (error) {
      setErr(parseApiError(error, 'Could not mark that course'));
    }
  }

  async function remove(id) {
    if (readOnly) return;
    setErr('');
    try {
      const body = organizationId ? { course_id: id } : { organization_id: Number(orgId), course_id: id };
      await api.delete(path, { data: body });
      toast('Org-only mark removed', 'success');
      await load(orgId);
    } catch (error) {
      setErr(parseApiError(error, 'Could not remove that mark'));
    }
  }

  if (hidden) return null;

  const unavailable = data.lms_available === false;

  return (
    <div className="card mb-3">
      <div className="card-body">
        <h6 className="small text-uppercase text-muted">Org-only courses</h6>
        {orgs && (
          <select className="form-select mb-2" style={{ maxWidth: 320 }} value={orgId} onChange={(e) => setOrgId(e.target.value)}>
            <option value="">Choose an organization</option>
            {orgs.map((org) => <option key={org.id} value={org.id}>{org.name}</option>)}
          </select>
        )}
        {unavailable && <p className="mb-0">The Learning module isn't set up on this site yet</p>}
        {!unavailable && <p className="small text-muted">
          Home Org members of the selected organization, and Kingdom Connections staff, can open and enroll. Everyone else sees “This course is only for Home Org members of” that organization. This does not create a cohort or change the course itself.
        </p>}
        {!unavailable && err && <div className="alert alert-danger py-2">{err}</div>}
        {!unavailable && (
          <ul className="mb-3">
            {(data.rows || []).map((row) => (
              <li key={row.course_id} className="d-flex justify-content-between gap-2 mb-1">
                <span>{row.title || row.course_id}</span>
                {!readOnly && <button type="button" className="btn btn-sm btn-link" onClick={() => remove(row.course_id)}>Remove</button>}
              </li>
            ))}
            {(data.rows || []).length === 0 && <li className="text-muted">No org-only courses.</li>}
          </ul>
        )}
        {!unavailable && !readOnly && (organizationId || orgId) && (
          <form className="d-flex flex-wrap gap-2" onSubmit={addCourse}>
            <select className="form-select" style={{ maxWidth: 360 }} value={courseId} onChange={(e) => setCourseId(e.target.value)}>
              <option value="">Choose a published course</option>
              {(data.courses || []).map((course) => <option key={course.id} value={course.id}>{course.title}</option>)}
            </select>
            <button className="btn btn-dark" type="submit" disabled={!courseId}>Mark org-only</button>
          </form>
        )}
      </div>
    </div>
  );
}
