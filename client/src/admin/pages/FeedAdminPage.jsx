import { useEffect, useState } from 'react';
import api from '../../api/client.js';
import PageHeader from '../../components/PageHeader.jsx';
import { parseApiError } from '../../utils/apiError.js';
import { fetchHomeOrgEnabled } from '../../utils/homeOrgFlag.js';
import { toast } from '../../components/Toast.jsx';
import { useAuth } from '../../auth/AuthContext.jsx';
import PostComposer, { POST_TYPE_OPTIONS, postTypeLabel } from '../../components/PostComposer.jsx';

export default function FeedAdminPage() {
  const { can } = useAuth();
  const canWrite = can('partners.write');
  const [enabled, setEnabled] = useState(null);
  const [type, setType] = useState('');
  const [scope, setScope] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [editing, setEditing] = useState(null);
  const [showCreate, setShowCreate] = useState(false);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetchHomeOrgEnabled().then((row) => setEnabled(!!row.enabled));
  }, []);

  function load(nextPage = page) {
    setLoading(true);
    return api.get('/partners/posts', {
      params: { page: nextPage, pageSize: 25, type: type || undefined, scope: scope || undefined },
    })
      .then(({ data }) => setList(data))
      .catch((error) => setErr(parseApiError(error, 'Could not load posts')))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setLoading(true);
    api.get('/partners/posts', { params: { page, pageSize: 25, type: type || undefined, scope: scope || undefined } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load posts')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [enabled, page, type, scope]);

  if (enabled === null) return <div className="empty-state">Loading…</div>;
  if (!enabled) {
    return (
      <div>
        <PageHeader title="Posts" subtitle="Home Org is off, so this list stays hidden." />
      </div>
    );
  }

  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  async function createPost(payload) {
    await api.post('/partners/posts', payload);
    setShowCreate(false);
    toast('Kingdom Connections post is live for every member', 'success');
    setPage(1);
    if (page === 1) await load(1);
  }

  async function savePost(payload) {
    await api.patch(`/partners/posts/${editing.id}`, payload);
    setEditing(null);
    toast('Post saved', 'success');
    await load();
  }

  async function setHidden(row, hidden) {
    setErr('');
    try {
      await api.post(`/partners/posts/${row.id}/hide`, { hidden });
      toast(hidden ? 'Post hidden from member feeds' : 'Post restored', 'success');
      await load();
    } catch (error) {
      setErr(parseApiError(error, 'Could not update that post'));
    }
  }

  return (
    <div>
      <PageHeader
        title="Posts"
        subtitle="Kingdom Connections posts are visible to every member. Hiding a post removes it from every member feed and is written to the activity log. An organization post is edited by that organization."
      />
      {err && <div className="alert alert-danger py-2">{err}</div>}
      {canWrite && !showCreate && !editing && (
        <button type="button" className="btn btn-primary mb-3" onClick={() => setShowCreate(true)}>New Kingdom Connections post</button>
      )}
      {canWrite && showCreate && (
        <div className="card mb-3"><div className="card-body">
          <PostComposer imageUploadPath="/partners/posts/image" submitLabel="Publish to all members" onSubmit={createPost} onCancel={() => setShowCreate(false)} />
        </div></div>
      )}
      {canWrite && editing && (
        <div className="card mb-3"><div className="card-body">
          <PostComposer
            key={editing.id}
            initial={editing}
            imageUploadPath="/partners/posts/image"
            submitLabel="Save"
            onSubmit={savePost}
            onCancel={() => setEditing(null)}
          />
        </div></div>
      )}
      <div className="card">
        <div className="card-body">
          <div className="d-flex flex-wrap gap-2 mb-3">
            <select className="form-select" style={{ maxWidth: 200 }} value={type} onChange={(e) => { setPage(1); setType(e.target.value); }}>
              <option value="">All types</option>
              {POST_TYPE_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
            </select>
            <select className="form-select" style={{ maxWidth: 220 }} value={scope} onChange={(e) => { setPage(1); setScope(e.target.value); }}>
              <option value="">Every organization</option>
              <option value="global">Kingdom Connections</option>
              <option value="org">Organizations</option>
            </select>
          </div>
          <div className="table-responsive">
            <table className="table align-middle mb-0">
              <thead>
                <tr><th>Title</th><th>Source</th><th>Type</th><th>Status</th><th></th></tr>
              </thead>
              <tbody>
                {(list.rows || []).map((row) => (
                  <tr key={row.id}>
                    <td className="fw-semibold">{row.title}</td>
                    <td>{row.source?.name || '—'}</td>
                    <td>{postTypeLabel(row.type)}</td>
                    <td>
                      {row.org_status === 'published' ? 'Published' : 'Unpublished'}
                      {row.kc_hidden ? ' · Hidden' : ''}
                    </td>
                    <td className="text-end">
                      {canWrite && (
                        <div className="btn-group">
                          {row.scope === 'global' && (
                            <button type="button" className="btn btn-sm btn-light" onClick={() => { setShowCreate(false); setEditing(row); }}>Edit</button>
                          )}
                          <button type="button" className="btn btn-sm btn-light" onClick={() => setHidden(row, !row.kc_hidden)}>
                            {row.kc_hidden ? 'Unhide' : 'Hide'}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {!loading && (list.rows || []).length === 0 && (
                  <tr><td colSpan="5"><div className="empty-state">No posts match.</div></td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="d-flex justify-content-between align-items-center mt-3">
            <span className="small text-muted">{list.total || 0} posts</span>
            <div className="btn-group">
              <button type="button" className="btn btn-sm btn-light" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button>
              <button type="button" className="btn btn-sm btn-light" disabled={page >= pages} onClick={() => setPage((n) => n + 1)}>Next</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
