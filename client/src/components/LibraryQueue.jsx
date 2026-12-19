import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { formatCentralTime } from '../utils/date.js';
import { toast } from './Toast.jsx';
import { postTypeLabel } from './PostComposer.jsx';

export default function LibraryQueue({ readOnly }) {
  const [status, setStatus] = useState('pending');
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [drafts, setDrafts] = useState({});
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);

  function load(nextPage = page, nextStatus = status) {
    setLoading(true);
    return api.get('/partners/library', { params: { page: nextPage, pageSize: 25, status: nextStatus } })
      .then(({ data }) => setList(data))
      .catch((error) => setErr(parseApiError(error, 'Could not load the library queue')))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get('/partners/library', { params: { page, pageSize: 25, status } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled && error?.response?.status !== 404) setErr(parseApiError(error, 'Could not load the library queue')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, status]);

  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  function draftFor(row) {
    return drafts[row.id] || { title: row.title || '', body: row.body || '', link_url: row.link_url || '', note: '' };
  }

  async function approve(row) {
    setErr('');
    const draft = draftFor(row);
    try {
      await api.post(`/partners/library/${row.id}/approve`, {
        title: draft.title,
        body: draft.body,
        link_url: draft.link_url || null,
      });
      toast('Added to the Kingdom Connections library', 'success');
      if (page === 1) await load(1);
      else setPage(1);
    } catch (error) {
      setErr(parseApiError(error, 'Could not approve that submission'));
    }
  }

  async function reject(row) {
    setErr('');
    const draft = draftFor(row);
    try {
      await api.post(`/partners/library/${row.id}/reject`, { note: draft.note });
      toast('Submission rejected', 'success');
      if (page === 1) await load(1);
      else setPage(1);
    } catch (error) {
      setErr(parseApiError(error, 'Could not reject that submission'));
    }
  }

  return (
    <div className="card">
      <div className="card-body">
        <p className="small text-muted">
          An organization admin submitted a published post. Approve it to publish a Kingdom Connections copy credited “From” that organization. The credit is a label only. Reject needs a note. Edit title, body, or link before you approve. The organization’s own post is unchanged.
        </p>
        {err && <div className="alert alert-danger py-2">{err}</div>}
        <select className="form-select mb-3" style={{ maxWidth: 220 }} value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
          <option value="pending">Waiting</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
        </select>
        {(list.rows || []).map((row) => {
          const draft = draftFor(row);
          const pending = row.status === 'pending';
          return (
            <div key={row.id} className="border rounded p-3 mb-3">
              <div className="small text-muted mb-1">
                From {row.organization_name || 'Organization'} · {postTypeLabel(row.post_type)} · {formatCentralTime(row.created_at)}
              </div>
              {pending && !readOnly ? (
                <>
                  <input className="form-control mb-2" value={draft.title} maxLength={200} onChange={(e) => setDrafts({ ...drafts, [row.id]: { ...draft, title: e.target.value } })} />
                  <textarea className="form-control mb-2" rows={4} value={draft.body} onChange={(e) => setDrafts({ ...drafts, [row.id]: { ...draft, body: e.target.value } })} />
                  <input className="form-control mb-2" placeholder="Link (optional)" value={draft.link_url} onChange={(e) => setDrafts({ ...drafts, [row.id]: { ...draft, link_url: e.target.value } })} />
                  <input className="form-control mb-2" placeholder="Note if you reject" maxLength={500} value={draft.note} onChange={(e) => setDrafts({ ...drafts, [row.id]: { ...draft, note: e.target.value } })} />
                  <div className="btn-group">
                    <button type="button" className="btn btn-sm btn-dark" onClick={() => approve(row)}>Approve</button>
                    <button type="button" className="btn btn-sm btn-light" disabled={!draft.note.trim()} onClick={() => reject(row)}>Reject</button>
                  </div>
                </>
              ) : (
                <>
                  <div className="fw-semibold">{row.title}</div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{row.body}</div>
                  {row.review_note && <div className="small text-muted mt-1">{row.review_note}</div>}
                </>
              )}
            </div>
          );
        })}
        {!loading && (list.rows || []).length === 0 && <div className="empty-state">Nothing in this list.</div>}
        <div className="d-flex justify-content-between align-items-center mt-3">
          <span className="small text-muted">{list.total || 0}</span>
          <div className="btn-group">
            <button type="button" className="btn btn-sm btn-light" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button>
            <button type="button" className="btn btn-sm btn-light" disabled={page >= pages} onClick={() => setPage((n) => n + 1)}>Next</button>
          </div>
        </div>
      </div>
    </div>
  );
}
