import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { formatCentralTime } from '../utils/date.js';

export default function EventAttendees({ path, showContact = false }) {
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.get(path, { params: { page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load attendees')); });
    return () => { cancelled = true; };
  }, [path, page]);

  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));
  const cols = showContact ? 5 : 3;

  return (
    <div className="border rounded p-2 mt-2 bg-light">
      {showContact && (
        <p className="small text-muted mb-2">
          Home Org members include the name, email, and phone from your member list. Followers who RSVP appear by name only.
        </p>
      )}
      {err && <div className="alert alert-danger py-2">{err}</div>}
      <div className="table-responsive">
        <table className="table table-sm align-middle mb-0 bg-white">
          <thead>
            <tr>
              <th>Name</th>
              {showContact && <th>Email</th>}
              {showContact && <th>Phone</th>}
              <th>RSVP</th>
              <th>Updated</th>
            </tr>
          </thead>
          <tbody>
            {(list.rows || []).map((row, index) => (
              <tr key={`${row.name}-${row.updated_at}-${index}`}>
                <td>
                  {row.name}
                  {row.relationship === 'follower' && <div className="small text-muted">Follower</div>}
                </td>
                {showContact && <td>{row.email || '—'}</td>}
                {showContact && <td>{row.phone || '—'}</td>}
                <td className="text-capitalize">{row.response}</td>
                <td className="small text-muted">{formatCentralTime(row.updated_at)}</td>
              </tr>
            ))}
            {(list.rows || []).length === 0 && (
              <tr><td colSpan={cols}><div className="empty-state">No RSVPs yet.</div></td></tr>
            )}
          </tbody>
        </table>
      </div>
      <div className="d-flex justify-content-between align-items-center mt-2">
        <span className="small text-muted">{list.total || 0} attendees</span>
        <div className="btn-group">
          <button type="button" className="btn btn-sm btn-light" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button>
          <button type="button" className="btn btn-sm btn-light" disabled={page >= pages} onClick={() => setPage((n) => n + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}
