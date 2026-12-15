import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { formatCentralTime } from '../utils/date.js';
import { toast } from './Toast.jsx';

function kindLabel(kind) {
  if (kind === 'prayer_request') return 'Prayer request';
  if (kind === 'post') return 'Post';
  return 'Comment';
}

export default function ModerationQueue({ queuePath, readOnly, onChanged }) {
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [notes, setNotes] = useState({});
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);

  function load(nextPage = page) {
    setLoading(true);
    return api.get(queuePath, { params: { page: nextPage, pageSize: 25 } })
      .then(({ data }) => setList(data))
      .catch((error) => setErr(parseApiError(error, 'Could not load the queue')))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get(queuePath, { params: { page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load the queue')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [queuePath, page]);

  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  async function decide(row, decision) {
    setErr('');
    const key = `${row.kind}-${row.id}`;
    try {
      const body = decision === 'reject' ? { note: notes[key] || null } : {};
      await api.post(`${queuePath}/${row.kind}/${row.id}/${decision}`, body);
      toast(decision === 'approve' ? 'Approved' : 'Rejected', 'success');
      if (onChanged) await onChanged();
      if (page === 1) await load(1);
      else setPage(1);
    } catch (error) {
      setErr(parseApiError(error, 'Could not update that item'));
    }
  }

  return (
    <div className="card">
      <div className="card-body">
        <p className="small text-muted">Pending comments, prayer requests shared to the org feed, and posts waiting for approval. Org-only prayer requests are not queued.</p>
        {err && <div className="alert alert-danger py-2">{err}</div>}
        <div className="table-responsive">
          <table className="table align-middle mb-0">
            <thead>
              <tr><th>Item</th><th>From</th><th>Waiting</th><th></th></tr>
            </thead>
            <tbody>
              {(list.rows || []).map((row) => {
                const key = `${row.kind}-${row.id}`;
                return (
                  <tr key={key}>
                    <td>
                      <div className="small text-muted">{kindLabel(row.kind)}{row.organization_name ? ` · ${row.organization_name}` : ''}</div>
                      {row.title && <div className="fw-semibold">{row.title}</div>}
                      <div style={{ whiteSpace: 'pre-wrap' }}>{row.text}</div>
                    </td>
                    <td>{row.author_name || 'Member'}</td>
                    <td className="small text-muted">{formatCentralTime(row.created_at)}</td>
                    <td style={{ minWidth: 220 }}>
                      <input
                        className="form-control form-control-sm mb-2"
                        placeholder="Note (optional, for reject)"
                        maxLength={500}
                        value={notes[key] || ''}
                        disabled={readOnly}
                        onChange={(e) => setNotes({ ...notes, [key]: e.target.value })}
                      />
                      <div className="btn-group">
                        <button type="button" className="btn btn-sm btn-dark" disabled={readOnly} onClick={() => decide(row, 'approve')}>Approve</button>
                        <button type="button" className="btn btn-sm btn-light" disabled={readOnly} onClick={() => decide(row, 'reject')}>Reject</button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {!loading && (list.rows || []).length === 0 && (
                <tr><td colSpan="4"><div className="empty-state">Nothing is waiting.</div></td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="d-flex justify-content-between align-items-center mt-3">
          <span className="small text-muted">{list.total || 0} waiting</span>
          <div className="btn-group">
            <button type="button" className="btn btn-sm btn-light" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button>
            <button type="button" className="btn btn-sm btn-light" disabled={page >= pages} onClick={() => setPage((n) => n + 1)}>Next</button>
          </div>
        </div>
      </div>
    </div>
  );
}
