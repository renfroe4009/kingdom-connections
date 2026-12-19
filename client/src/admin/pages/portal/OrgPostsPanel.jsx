import { Fragment, useEffect, useState } from 'react';
import api from '../../../api/client.js';
import { parseApiError } from '../../../utils/apiError.js';
import { formatCentralTime } from '../../../utils/date.js';
import { toast } from '../../../components/Toast.jsx';
import PostComposer, { POST_TYPE_OPTIONS, postTypeLabel, PostLink } from '../../../components/PostComposer.jsx';
import EventAttendees from '../../../components/EventAttendees.jsx';

function statusLabel(row) {
  const parts = [];
  if (row.moderation_status === 'pending') parts.push('Waiting for approval');
  else if (row.moderation_status === 'rejected') parts.push('Not approved');
  else parts.push(row.org_status === 'published' ? 'Live' : 'Unpublished');
  if (row.kc_hidden) parts.push('Hidden by Kingdom Connections');
  return parts.join(' · ');
}

function libraryLabel(row) {
  const sub = row.library_submission;
  if (!sub) return '';
  if (sub.status === 'pending') return 'Submitted to Kingdom Connections · waiting';
  if (sub.status === 'approved') return 'In the Kingdom Connections library';
  if (sub.status === 'rejected') return `Not added to Kingdom Connections${sub.review_note ? ` · ${sub.review_note}` : ''}`;
  return '';
}

export default function OrgPostsPanel({ readOnly }) {
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25, can_post: false });
  const [editing, setEditing] = useState(null);
  const [attendeesFor, setAttendeesFor] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);

  function load(nextPage = page, nextType = type) {
    setLoading(true);
    return api.get('/portal/org/posts', { params: { page: nextPage, pageSize: 25, type: nextType || undefined } })
      .then(({ data }) => setList(data))
      .catch((error) => setErr(parseApiError(error, 'Could not load posts')))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get('/portal/org/posts', { params: { page, pageSize: 25, type: type || undefined } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load posts')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, type]);

  const canPost = !!list.can_post && !readOnly;
  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  async function createPost(payload) {
    const { data } = await api.post('/portal/org/posts', payload);
    setEditing(null);
    toast(data?.post?.moderation_status === 'pending'
      ? 'Submitted for an organization admin to approve'
      : 'Post is live for your members', 'success');
    setPage(1);
    if (page === 1) await load(1, type);
  }

  async function savePost(payload) {
    await api.patch(`/portal/org/posts/${editing.id}`, payload);
    setEditing(null);
    toast('Post saved', 'success');
    await load();
  }

  async function submitLibrary(row) {
    setErr('');
    try {
      await api.post(`/portal/org/posts/${row.id}/library`);
      toast('Submitted to Kingdom Connections. It stays here until staff approve it.', 'success');
      await load();
    } catch (error) {
      setErr(parseApiError(error, 'Could not submit that post'));
    }
  }

  async function setStatus(row, orgStatus) {
    setErr('');
    try {
      const { data } = await api.patch(`/portal/org/posts/${row.id}`, { org_status: orgStatus });
      const pending = data?.post?.moderation_status === 'pending';
      toast(pending
        ? 'Submitted for an organization admin to approve'
        : (orgStatus === 'published' ? 'Post published' : 'Post unpublished'), 'success');
      await load();
    } catch (error) {
      setErr(parseApiError(error, 'Could not update that post'));
    }
  }

  return (
    <div className="card">
      <div className="card-body">
        <p className="small text-muted">
          Posts go live to members whose Home Org is this organization, and to members who follow you. Kingdom Connections can hide a post. Followers are a count only. Times are Central.
        </p>
        {err && <div className="alert alert-danger py-2">{err}</div>}
        {readOnly && <div className="alert alert-warning py-2">This view-as session is read-only.</div>}
        {!readOnly && !list.can_post && <div className="alert alert-light py-2">You can read posts here. Publishing needs an organization role on this partner.</div>}
        {canPost && !list.can_moderate && list.viewer_post_mode === 'approval' && (
          <div className="alert alert-light py-2">Posts you submit wait for an organization admin to approve them.</div>
        )}
        {canPost && !editing && (
          <PostComposer allowMembersOnly imageUploadPath="/portal/org/posts/image" submitLabel="Publish" onSubmit={createPost} />
        )}
        {canPost && editing && (
          <PostComposer
            key={editing.id}
            initial={editing}
            allowMembersOnly
            imageUploadPath="/portal/org/posts/image"
            submitLabel="Save"
            onSubmit={savePost}
            onCancel={() => setEditing(null)}
          />
        )}
        <div className="d-flex flex-wrap gap-2 mb-3">
          <select className="form-select" style={{ maxWidth: 220 }} value={type} onChange={(e) => { setPage(1); setType(e.target.value); }}>
            <option value="">All types</option>
            {POST_TYPE_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </div>
        <div className="table-responsive">
          <table className="table align-middle mb-0">
            <thead>
              <tr><th>Title</th><th>Type</th><th>Status</th><th>Activity</th><th></th></tr>
            </thead>
            <tbody>
              {(list.rows || []).map((row) => {
                const canEdit = !!row.can_edit && !readOnly;
                const pending = row.moderation_status === 'pending';
                return (
                  <Fragment key={row.id}>
                  <tr>
                    <td>
                      <div className="fw-semibold">{row.title}</div>
                      <div className="small text-muted">{formatCentralTime(row.published_at)}</div>
                      {row.type === 'class' && row.members_only && <div className="small text-muted">Home Org members only</div>}
                      <PostLink url={row.link_url} />
                    </td>
                    <td>{postTypeLabel(row.type)}</td>
                    <td>
                      {statusLabel(row)}
                      {libraryLabel(row) && <div className="small text-muted">{libraryLabel(row)}</div>}
                    </td>
                    <td className="small text-muted">
                      {row.type === 'class' && `Started ${row.started_count || 0} · Completed ${row.completed_count || 0}`}
                      {row.type === 'event' && `Yes ${row.rsvp_counts?.yes || 0} · Maybe ${row.rsvp_counts?.maybe || 0} · No ${row.rsvp_counts?.no || 0}`}
                    </td>
                    <td className="text-end">
                      <div className="btn-group">
                        {row.type === 'event' && (
                          <button type="button" className="btn btn-sm btn-light" onClick={() => setAttendeesFor(attendeesFor === row.id ? null : row.id)}>
                            Attendees
                          </button>
                        )}
                        {list.can_moderate && !readOnly && row.org_status === 'published' && !row.moderation_status && !row.kc_hidden
                          && row.library_submission?.status !== 'pending' && row.library_submission?.status !== 'approved' && (
                          <button type="button" className="btn btn-sm btn-light" onClick={() => submitLibrary(row)}>Submit to Kingdom Connections</button>
                        )}
                        {canEdit && (
                          <>
                            <button type="button" className="btn btn-sm btn-light" onClick={() => setEditing(row)}>Edit</button>
                            {!pending && (row.org_status === 'published' && row.moderation_status !== 'rejected'
                              ? <button type="button" className="btn btn-sm btn-light" onClick={() => setStatus(row, 'unpublished')}>Unpublish</button>
                              : <button type="button" className="btn btn-sm btn-light" onClick={() => setStatus(row, 'published')}>Publish</button>)}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                  {row.type === 'event' && attendeesFor === row.id && (
                    <tr>
                      <td colSpan="5">
                        <EventAttendees path={`/portal/org/posts/${row.id}/rsvps`} showContact />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
              {!loading && (list.rows || []).length === 0 && (
                <tr><td colSpan="5"><div className="empty-state">No posts yet.</div></td></tr>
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
  );
}
