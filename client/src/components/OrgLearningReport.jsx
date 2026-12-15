import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { formatCentralTime } from '../utils/date.js';

export default function OrgLearningReport() {
  const [page, setPage] = useState(1);
  const [report, setReport] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.get('/portal/org/learning', { params: { page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setReport(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load learning')); });
    return () => { cancelled = true; };
  }, [page]);

  const pages = Math.max(1, Math.ceil(Number(report?.total || 0) / Number(report?.pageSize || 25)));

  return (
    <div className="mt-4">
      <h6 className="small text-uppercase text-muted">Learning</h6>
      <p className="small text-muted">
        Counts are Home Org members only. Followers who mark a class are not included. Times are Central.
      </p>
      {err && <div className="alert alert-danger py-2">{err}</div>}
      <div className="table-responsive mb-3">
        <table className="table table-sm align-middle mb-0">
          <thead><tr><th>Class</th><th className="text-end">Started</th><th className="text-end">Completed</th></tr></thead>
          <tbody>
            {(report?.classes || []).map((row) => (
              <tr key={row.id}>
                <td>{row.title}</td>
                <td className="text-end">{row.started_count}</td>
                <td className="text-end">{row.completed_count}</td>
              </tr>
            ))}
            {report && (report.classes || []).length === 0 && (
              <tr><td colSpan="3"><div className="empty-state">No class posts yet.</div></td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="table-responsive">
        <table className="table table-sm align-middle mb-0">
          <thead><tr><th>Member</th><th>Class</th><th>Status</th><th>Date</th></tr></thead>
          <tbody>
            {(report?.rows || []).map((row, index) => (
              <tr key={`${row.post_id}-${row.member_name}-${index}`}>
                <td>{row.member_name}</td>
                <td>{row.class_title}</td>
                <td className="text-capitalize">{row.status}</td>
                <td className="small text-muted">{formatCentralTime(row.status === 'completed' ? row.completed_at : row.started_at)}</td>
              </tr>
            ))}
            {report && (report.rows || []).length === 0 && (
              <tr><td colSpan="4"><div className="empty-state">No member progress yet.</div></td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="d-flex justify-content-between align-items-center mt-2">
        <span className="small text-muted">{report?.total || 0} progress rows</span>
        <div className="btn-group">
          <button type="button" className="btn btn-sm btn-light" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button>
          <button type="button" className="btn btn-sm btn-light" disabled={page >= pages} onClick={() => setPage((n) => n + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}
