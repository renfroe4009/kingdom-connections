import { Fragment, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api/client.js';
import PageHeader from '../../components/PageHeader.jsx';
import { parseApiError } from '../../utils/apiError.js';
import { fetchHomeOrgEnabled } from '../../utils/homeOrgFlag.js';
import { formatCentralTime } from '../../utils/date.js';
import { toast } from '../../components/Toast.jsx';
import { useAuth } from '../../auth/AuthContext.jsx';
import PostComposer, { POST_TYPE_OPTIONS, postTypeLabel, PostLink } from '../../components/PostComposer.jsx';
import ModerationQueue from '../../components/ModerationQueue.jsx';
import EventAttendees from '../../components/EventAttendees.jsx';
import LibraryQueue from '../../components/LibraryQueue.jsx';
import LmsOrgAccessCard from '../../components/LmsOrgAccessCard.jsx';

const TABS = [
  ['posts', 'Posts'],
  ['learning', 'Learning'],
  ['comments', 'Comments'],
  ['prayers', 'Prayer requests'],
  ['queue', 'Queue'],
  ['library', 'Library'],
];

function Pager({ page, pages, total, label, onPage }) {
  return (
    <div className="d-flex justify-content-between align-items-center mt-3">
      <span className="small text-muted">{total || 0} {label}</span>
      <div className="btn-group">
        <button type="button" className="btn btn-sm btn-light" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
        <button type="button" className="btn btn-sm btn-light" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button>
      </div>
    </div>
  );
}

function KcCommentMode({ canWrite }) {
  const [mode, setMode] = useState('auto');
  const [err, setErr] = useState('');

  useEffect(() => {
    api.get('/partners/moderation')
      .then(({ data }) => setMode(data.comment_mode || 'auto'))
      .catch((error) => setErr(parseApiError(error, 'Could not load comment moderation')));
  }, []);

  async function save(next) {
    setErr('');
    setMode(next);
    try {
      await api.put('/partners/moderation', { comment_mode: next });
      toast('Kingdom Connections comment moderation saved', 'success');
    } catch (error) {
      setErr(parseApiError(error, 'Could not save comment moderation'));
    }
  }

  return (
    <div className="card mb-3"><div className="card-body">
      <h6 className="small text-uppercase text-muted">Kingdom Connections comments</h6>
      <p className="small text-muted mb-2">Comments on Kingdom Connections posts use this setting. They do not enter an organization queue. Default is auto-publish.</p>
      {err && <div className="alert alert-danger py-2">{err}</div>}
      <select className="form-select" style={{ maxWidth: 280 }} value={mode} disabled={!canWrite} onChange={(e) => save(e.target.value)}>
        <option value="auto">Auto-publish</option>
        <option value="approval">Needs approval</option>
      </select>
    </div></div>
  );
}

function activityText(row) {
  if (row.type === 'class') return `Started ${row.started_count || 0} · Completed ${row.completed_count || 0}`;
  if (row.type === 'event') {
    const counts = row.rsvp_counts || {};
    return `Yes ${counts.yes || 0} · Maybe ${counts.maybe || 0} · No ${counts.no || 0}`;
  }
  return '—';
}

function StaffOrgCourses({ canWrite }) {
  const [orgs, setOrgs] = useState([]);
  useEffect(() => {
    api.get('/partners/options')
      .then(({ data }) => setOrgs(data.rows || []))
      .catch(() => setOrgs([]));
  }, []);
  return <LmsOrgAccessCard path="/partners/lms-access" orgs={orgs} readOnly={!canWrite} />;
}

function StaffLearning() {
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get('/partners/learning', { params: { page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load learning')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page]);

  return (
    <div className="card"><div className="card-body">
      <p className="small text-muted">Completion counts across every organization and Kingdom Connections classes. Times stay on the member’s own learning page.</p>
      {err && <div className="alert alert-danger py-2">{err}</div>}
      <div className="table-responsive">
        <table className="table align-middle mb-0">
          <thead><tr><th>Class</th><th>Source</th><th className="text-end">Started</th><th className="text-end">Completed</th></tr></thead>
          <tbody>
            {(list.rows || []).map((row) => (
              <tr key={row.id}>
                <td>{row.title}</td>
                <td>{row.source_name || '—'}</td>
                <td className="text-end">{row.started_count}</td>
                <td className="text-end">{row.completed_count}</td>
              </tr>
            ))}
            {!loading && (list.rows || []).length === 0 && <tr><td colSpan="4"><div className="empty-state">No class posts.</div></td></tr>}
          </tbody>
        </table>
      </div>
      <Pager page={page} pages={pages} total={list.total} label="classes" onPage={setPage} />
    </div></div>
  );
}

function StaffComments({ canWrite }) {
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  function load(nextPage = page) {
    setLoading(true);
    return api.get('/partners/comments', { params: { page: nextPage, pageSize: 25 } })
      .then(({ data }) => setList(data))
      .catch((error) => setErr(parseApiError(error, 'Could not load comments')))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get('/partners/comments', { params: { page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load comments')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page]);

  async function setHidden(row, hidden) {
    setErr('');
    try {
      await api.post(`/partners/comments/${row.id}/hide`, { hidden });
      toast(hidden ? 'Comment hidden' : 'Comment restored', 'success');
      await load();
    } catch (error) {
      setErr(parseApiError(error, 'Could not update that comment'));
    }
  }

  return (
    <div className="card"><div className="card-body">
      {err && <div className="alert alert-danger py-2">{err}</div>}
      <div className="table-responsive">
        <table className="table align-middle mb-0">
          <thead><tr><th>Comment</th><th>Post</th><th>Status</th><th>When</th><th></th></tr></thead>
          <tbody>
            {(list.rows || []).map((row) => (
              <tr key={row.id}>
                <td>
                  <div className="small text-muted">{row.author_name} · {row.organization_name || 'Kingdom Connections'}</div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{row.body}</div>
                </td>
                <td>{row.post_title || '—'}</td>
                <td>{row.status}{row.kc_hidden ? ' · Hidden' : ''}</td>
                <td className="small text-muted">{formatCentralTime(row.created_at)}</td>
                <td className="text-end">
                  {canWrite && (
                    <button type="button" className="btn btn-sm btn-light" onClick={() => setHidden(row, !row.kc_hidden)}>
                      {row.kc_hidden ? 'Unhide' : 'Hide'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!loading && (list.rows || []).length === 0 && <tr><td colSpan="5"><div className="empty-state">No comments.</div></td></tr>}
          </tbody>
        </table>
      </div>
      <Pager page={page} pages={pages} total={list.total} label="comments" onPage={setPage} />
    </div></div>
  );
}

function StaffPrayers({ canWrite }) {
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  function load(nextPage = page) {
    setLoading(true);
    return api.get('/partners/prayer-requests', { params: { page: nextPage, pageSize: 25 } })
      .then(({ data }) => setList(data))
      .catch((error) => setErr(parseApiError(error, 'Could not load prayer requests')))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get('/partners/prayer-requests', { params: { page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load prayer requests')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page]);

  async function setHidden(row, hidden) {
    setErr('');
    try {
      await api.post(`/partners/prayer-requests/${row.id}/hide`, { hidden });
      toast(hidden ? 'Prayer request hidden' : 'Prayer request restored', 'success');
      await load();
    } catch (error) {
      setErr(parseApiError(error, 'Could not update that prayer request'));
    }
  }

  return (
    <div className="card"><div className="card-body">
      {err && <div className="alert alert-danger py-2">{err}</div>}
      <div className="table-responsive">
        <table className="table align-middle mb-0">
          <thead><tr><th>Request</th><th>Visibility</th><th>Status</th><th>When</th><th></th></tr></thead>
          <tbody>
            {(list.rows || []).map((row) => (
              <tr key={row.id}>
                <td>
                  <div className="small text-muted">{row.author_name} · {row.organization_name || '—'}</div>
                  <div style={{ whiteSpace: 'pre-wrap' }}>{row.body}</div>
                </td>
                <td>{row.visibility === 'org_feed' ? 'Org feed' : 'Org only'}</td>
                <td>{row.status}{row.kc_hidden ? ' · Hidden' : ''}</td>
                <td className="small text-muted">{formatCentralTime(row.created_at)}</td>
                <td className="text-end">
                  {canWrite && (
                    <button type="button" className="btn btn-sm btn-light" onClick={() => setHidden(row, !row.kc_hidden)}>
                      {row.kc_hidden ? 'Unhide' : 'Hide'}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {!loading && (list.rows || []).length === 0 && <tr><td colSpan="5"><div className="empty-state">No prayer requests.</div></td></tr>}
          </tbody>
        </table>
      </div>
      <Pager page={page} pages={pages} total={list.total} label="prayer requests" onPage={setPage} />
    </div></div>
  );
}

export default function FeedAdminPage() {
  const { can } = useAuth();
  const canWrite = can('partners.write');
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'posts';
  const section = params.get('section') || 'waiting';
  function setTab(next) {
    const nextParams = new URLSearchParams(params);
    nextParams.set('tab', next);
    if (next !== 'queue') nextParams.delete('section');
    setParams(nextParams, { replace: true });
  }
  const [enabled, setEnabled] = useState(null);
  const [type, setType] = useState('');
  const [scope, setScope] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [editing, setEditing] = useState(null);
  const [showCreate, setShowCreate] = useState(false);
  const [attendeesFor, setAttendeesFor] = useState(null);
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
    if (!enabled || tab !== 'posts') return undefined;
    let cancelled = false;
    setLoading(true);
    api.get('/partners/posts', { params: { page, pageSize: 25, type: type || undefined, scope: scope || undefined } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load posts')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [enabled, tab, page, type, scope]);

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
        subtitle="Kingdom Connections posts are visible to every member. Hiding a post, comment, or prayer request removes it from member feeds and is written to the activity log. Times are Central."
      />
      <KcCommentMode canWrite={canWrite} />
      <ul className="nav nav-tabs mb-3">
        {TABS.map(([key, label]) => (
          <li className="nav-item" key={key}>
            <button type="button" className={'nav-link' + (tab === key ? ' active' : '')} onClick={() => setTab(key)}>{label}</button>
          </li>
        ))}
      </ul>
      {tab === 'posts' && (
        <div>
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
                    <tr><th>Title</th><th>Source</th><th>Type</th><th>When</th><th>Status</th><th>Activity</th><th></th></tr>
                  </thead>
                  <tbody>
                    {(list.rows || []).map((row) => (
                      <Fragment key={row.id}>
                      <tr>
                        <td>
                          <div className="fw-semibold">{row.title}</div>
                          <PostLink url={row.link_url} />
                        </td>
                        <td>
                          {row.source?.name || '—'}
                          {row.source?.credit && <div className="small text-muted">{row.source.credit}</div>}
                        </td>
                        <td>{postTypeLabel(row.type)}</td>
                        <td className="small text-muted">{formatCentralTime(row.published_at)}</td>
                        <td>
                          {row.org_status === 'published' ? 'Published' : 'Unpublished'}
                          {row.kc_hidden ? ' · Hidden' : ''}
                        </td>
                        <td className="small text-muted">{activityText(row)}</td>
                        <td className="text-end">
                          <div className="btn-group">
                            {row.type === 'event' && (
                              <button type="button" className="btn btn-sm btn-light" onClick={() => setAttendeesFor(attendeesFor === row.id ? null : row.id)}>
                                Attendees
                              </button>
                            )}
                            {canWrite && row.scope === 'global' && (
                              <button type="button" className="btn btn-sm btn-light" onClick={() => { setShowCreate(false); setEditing(row); }}>Edit</button>
                            )}
                            {canWrite && (
                              <button type="button" className="btn btn-sm btn-light" onClick={() => setHidden(row, !row.kc_hidden)}>
                                {row.kc_hidden ? 'Unhide' : 'Hide'}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {row.type === 'event' && attendeesFor === row.id && (
                        <tr>
                          <td colSpan="7">
                            <EventAttendees path={`/partners/posts/${row.id}/rsvps`} />
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    ))}
                    {!loading && (list.rows || []).length === 0 && (
                      <tr><td colSpan="7"><div className="empty-state">No posts match.</div></td></tr>
                    )}
                  </tbody>
                </table>
              </div>
              <Pager page={page} pages={pages} total={list.total} label="posts" onPage={setPage} />
            </div>
          </div>
        </div>
      )}
      {tab === 'learning' && (
        <>
          <StaffOrgCourses canWrite={canWrite} />
          <StaffLearning />
        </>
      )}
      {tab === 'comments' && <StaffComments canWrite={canWrite} />}
      {tab === 'prayers' && <StaffPrayers canWrite={canWrite} />}
      {tab === 'queue' && <ModerationQueue queuePath="/partners/queue" readOnly={!canWrite} initialSection={section} />}
      {tab === 'library' && <LibraryQueue readOnly={!canWrite} />}
    </div>
  );
}
