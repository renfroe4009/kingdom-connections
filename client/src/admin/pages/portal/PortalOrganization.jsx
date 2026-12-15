import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../../api/client.js';
import SponsorCard from '../../../components/SponsorCard.jsx';
import { parseApiError } from '../../../utils/apiError.js';
import { toast } from '../../../components/Toast.jsx';
import { useAuth } from '../../../auth/AuthContext.jsx';
import OrgPostsPanel from './OrgPostsPanel.jsx';
import ModerationQueue from '../../../components/ModerationQueue.jsx';
import OrgLearningReport from '../../../components/OrgLearningReport.jsx';
import { formatCentralTime } from '../../../utils/date.js';
import ReportButton from '../../../components/ReportButton.jsx';
import LmsOrgAccessCard from '../../../components/LmsOrgAccessCard.jsx';
import { EarlierMonthsColumnTitle } from '../../../components/EarlierMonthsHelp.jsx';

function money(value) {
  return `$${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function defaultRange() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const iso = (date) => date.toISOString().slice(0, 10);
  return { from: iso(start), to: iso(today) };
}

async function copyText(value) {
  await navigator.clipboard.writeText(value);
  toast('Link copied', 'success');
}

async function downloadCsv(path, params, filename) {
  const { data } = await api.get(path, { params: { ...params, format: 'csv' }, responseType: 'blob' });
  const href = URL.createObjectURL(new Blob([data], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = href;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(href);
}

function OrgPrayerList({ readOnly }) {
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [page, setPage] = useState(1);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.get('/portal/org/prayer-requests', { params: { page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load prayer requests')); });
    return () => { cancelled = true; };
  }, [page]);

  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  return (
    <div className="card">
      <div className="card-body">
        <h6 className="small text-uppercase text-muted">Prayer requests</h6>
        <p className="small text-muted">Includes org-only requests, which members of the feed do not see. A name and the request text are shown. Email and phone are not.</p>
        {err && <div className="alert alert-danger py-2">{err}</div>}
        {(list.rows || []).map((row) => (
          <div key={row.id} className="border-top py-2">
            <div className="small text-muted">
              {row.author_name || 'Member'} · {formatCentralTime(row.created_at)} · {row.visibility === 'org_feed' ? 'Org feed' : 'Org only'} · {row.status}
              {row.kc_hidden ? ' · Hidden by Kingdom Connections' : ''}
            </div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{row.body}</div>
            {row.visibility === 'org_feed' && row.status === 'published' && (
              <ReportButton itemType="prayer_request" itemId={row.id} readOnly={readOnly} />
            )}
          </div>
        ))}
        {(list.rows || []).length === 0 && <div className="empty-state">No prayer requests.</div>}
        <div className="btn-group mt-2">
          <button type="button" className="btn btn-sm btn-light" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button>
          <button type="button" className="btn btn-sm btn-light" disabled={page >= pages} onClick={() => setPage((n) => n + 1)}>Next</button>
        </div>
      </div>
    </div>
  );
}

function ModerationSettings({ readOnly }) {
  const [settings, setSettings] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.get('/portal/org/moderation')
      .then(({ data }) => { if (!cancelled) setSettings(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load moderation settings')); });
    return () => { cancelled = true; };
  }, []);

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const { data } = await api.put('/portal/org/moderation', settings);
      setSettings(data);
      toast('Moderation settings saved', 'success');
    } catch (error) {
      setErr(parseApiError(error, 'Could not save moderation settings'));
    } finally {
      setBusy(false);
    }
  }

  if (!settings) return <div className="card mb-3"><div className="card-body">{err || 'Loading moderation settings…'}</div></div>;

  function field(key, label, help) {
    return (
      <label className="d-block mb-3">
        <span className="form-label mb-1">{label}</span>
        <select className="form-select" value={settings[key]} disabled={readOnly} onChange={(e) => setSettings({ ...settings, [key]: e.target.value })}>
          <option value="auto">Auto-publish</option>
          <option value="approval">Needs approval</option>
        </select>
        <span className="small text-muted">{help}</span>
      </label>
    );
  }

  return (
    <div className="card mb-3"><div className="card-body">
      <h6 className="small text-uppercase text-muted">Moderation</h6>
      <p className="small text-muted">Org-only prayer requests are visible to organization admins immediately and are not queued. Comments on Kingdom Connections posts are moderated by Kingdom Connections staff.</p>
      {err && <div className="alert alert-danger py-2">{err}</div>}
      <form onSubmit={save}>
        {field('comment_mode', 'Member comments', 'Default is auto-publish.')}
        {field('prayer_mode', 'Prayer requests shared to the feed', 'Default is needs approval. Org-only requests skip this.')}
        {field('viewer_post_mode', 'Posts by organization viewers', 'Default is auto-publish. Viewers cannot edit someone else’s post or these settings.')}
        <button className="btn btn-primary" type="submit" disabled={readOnly || busy}>{busy ? 'Saving…' : 'Save moderation'}</button>
      </form>
    </div></div>
  );
}

export default function PortalOrganization() {
  const { impersonating } = useAuth();
  const readOnly = !!impersonating?.portal_view_as;
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'members';
  const section = params.get('section') || 'waiting';
  function setTab(next) {
    const nextParams = new URLSearchParams(params);
    nextParams.set('tab', next);
    if (next !== 'queue') nextParams.delete('section');
    setParams(nextParams, { replace: true });
  }
  const [org, setOrg] = useState(null);
  const [err, setErr] = useState('');
  const [members, setMembers] = useState({ rows: [], total: 0, page: 1, pageSize: 25 });
  const [filters, setFilters] = useState({ q: '', status: '', page: 1 });
  const [range, setRange] = useState(defaultRange);
  const [report, setReport] = useState(null);
  const [commissions, setCommissions] = useState(null);
  const [description, setDescription] = useState('');
  const [users, setUsers] = useState([]);
  const [canManage, setCanManage] = useState(false);
  const [activity, setActivity] = useState({ rows: [], next_cursor: null });
  const [busy, setBusy] = useState(false);

  async function loadOrg() {
    const { data } = await api.get('/portal/org');
    setOrg(data);
    setDescription(data.profile?.public_description || '');
    setCanManage(!!data.can_manage_roles && !data.read_only);
  }

  useEffect(() => {
    loadOrg().catch((error) => setErr(parseApiError(error, 'This organization portal is not available.')));
  }, []);

  useEffect(() => {
    if (!org || tab !== 'members') return undefined;
    let cancelled = false;
    api.get('/portal/org/members', { params: { q: filters.q || undefined, status: filters.status || undefined, page: filters.page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setMembers(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error)); });
    return () => { cancelled = true; };
  }, [org, tab, filters]);

  useEffect(() => {
    if (!org || tab !== 'reports') return undefined;
    let cancelled = false;
    api.get('/portal/org/reports', { params: range })
      .then(({ data }) => { if (!cancelled) setReport(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error)); });
    api.get('/portal/org/commissions', { params: { page: 1, pageSize: 24 } })
      .then(({ data }) => { if (!cancelled) setCommissions(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load commission statements')); });
    return () => { cancelled = true; };
  }, [org, tab, range]);

  useEffect(() => {
    if (!org || tab !== 'settings') return undefined;
    let cancelled = false;
    api.get('/portal/org/users', { params: { pageSize: 50 } })
      .then(({ data }) => { if (!cancelled) { setUsers(data.rows || []); setCanManage(!!data.can_manage_roles); } })
      .catch(() => {});
    api.get('/portal/org/activity', { params: { limit: 20 } })
      .then(({ data }) => { if (!cancelled) setActivity(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [org, tab]);

  if (err && !org) return <div className="alert alert-warning">{err}</div>;
  if (!org) return <div className="empty-state">Loading…</div>;

  const canEdit = !!org.can_edit_card && !readOnly && !org.read_only;
  const invite = org.register_path ? `${window.location.origin}${org.register_path}` : '';
  const pages = Math.max(1, Math.ceil(Number(members.total || 0) / Number(members.pageSize || 25)));

  async function saveCard(event) {
    event.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api.patch('/portal/org/card', { public_description: description });
      await loadOrg();
      toast('Sponsor card saved. It is live on the public directory.', 'success');
    } catch (error) {
      setErr(parseApiError(error, 'Could not save the card'));
    } finally {
      setBusy(false);
    }
  }

  async function uploadLogo(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setErr('Logo must be 2 MB or smaller.');
      return;
    }
    const body = new FormData();
    body.append('logo', file);
    setBusy(true);
    try {
      await api.post('/portal/org/card/logo', body);
      await loadOrg();
      toast('Logo updated', 'success');
    } catch (error) {
      setErr(parseApiError(error, 'Could not upload the logo'));
    } finally {
      setBusy(false);
    }
  }

  async function setRole(userId, role) {
    try {
      await api.put(`/portal/org/users/${userId}`, { role });
      const { data } = await api.get('/portal/org/users', { params: { pageSize: 50 } });
      setUsers(data.rows || []);
    } catch (error) {
      setErr(parseApiError(error, 'Could not update that role'));
    }
  }

  return (
    <div>
      <h3 className="fw-bolder mb-1">{org.organization?.name || 'Organization'}</h3>
      <p className="text-muted">
        {org.counts?.members || 0} members with this Home Org
        {' · '}
        {org.counts?.new_this_month || 0} new this month
        {' · '}
        {org.counts?.follower_count || 0} followers (a count only)
        {org.role ? ` · you are an organization ${org.role}` : ''}
      </p>
      {readOnly && <div className="alert alert-warning py-2">This view-as session is read-only.</div>}
      {err && <div className="alert alert-danger py-2">{err}</div>}

      <ul className="nav nav-tabs mb-3">
        {[
          ['members', 'Members'],
          ['posts', 'Posts'],
          ...(org.role === 'admin' ? [['queue', 'Queue']] : []),
          ['reports', 'Reporting'],
          ['settings', 'Settings'],
        ].map(([key, label]) => (
          <li className="nav-item" key={key}>
            <button type="button" className={'nav-link' + (tab === key ? ' active' : '')} onClick={() => setTab(key)}>
              {label}
              {key === 'queue' && (
                <span className="badge bg-light text-dark ms-1">{org.counts?.queue_count || 0}</span>
              )}
            </button>
          </li>
        ))}
      </ul>

      {tab === 'posts' && <OrgPostsPanel readOnly={readOnly} />}
      {tab === 'queue' && org.role === 'admin' && (
        <div className="d-flex flex-column gap-3">
          <ModerationQueue queuePath="/portal/org/queue" readOnly={readOnly || !org.can_moderate} onChanged={loadOrg} initialSection={section} />
          <OrgPrayerList readOnly={readOnly} />
        </div>
      )}

      {tab === 'members' && (
        <div className="card">
          <div className="card-body">
            <div className="d-flex flex-wrap gap-2 mb-3">
              <input className="form-control" style={{ maxWidth: 280 }} placeholder="Search name, email, or phone" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value, page: 1 })} />
              <select className="form-select" style={{ maxWidth: 180 }} value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value, page: 1 })}>
                <option value="">Any status</option>
                {['active', 'paused', 'canceled', 'completed'].map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
              <button type="button" className="btn btn-light" disabled={!invite} onClick={() => copyText(invite)}>Copy invite / sign-up link</button>
              <button type="button" className="btn btn-light" onClick={() => downloadCsv('/portal/org/members', { q: filters.q, status: filters.status }, 'sponsor-members.csv')}>Export CSV</button>
            </div>
            <p className="small text-muted">Adding a member means sending them this sign-up link. This screen does not create a paid membership or take a payment.</p>
            <div className="table-responsive">
              <table className="table align-middle mb-0">
                <thead>
                  <tr><th>Name</th><th>Email</th><th>Phone</th><th>Tier</th><th>Status</th><th>Joined</th><th>Renews</th></tr>
                </thead>
                <tbody>
                  {(members.rows || []).map((row) => (
                    <tr key={row.id}>
                      <td>{row.name || '—'}</td>
                      <td>{row.email || '—'}</td>
                      <td>{row.phone || '—'}</td>
                      <td>{row.tier || '—'}</td>
                      <td>{row.status || '—'}</td>
                      <td>{row.join_date ? String(row.join_date).slice(0, 10) : '—'}</td>
                      <td>{row.renewal_date ? String(row.renewal_date).slice(0, 10) : '—'}</td>
                    </tr>
                  ))}
                  {(members.rows || []).length === 0 && <tr><td colSpan="7"><div className="empty-state">No members with this Home Org.</div></td></tr>}
                </tbody>
              </table>
            </div>
            <div className="d-flex justify-content-between mt-3">
              <span className="small text-muted">{members.total || 0} members</span>
              <div className="btn-group">
                <button type="button" className="btn btn-sm btn-light" disabled={filters.page <= 1} onClick={() => setFilters({ ...filters, page: filters.page - 1 })}>Previous</button>
                <button type="button" className="btn btn-sm btn-light" disabled={filters.page >= pages} onClick={() => setFilters({ ...filters, page: filters.page + 1 })}>Next</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'reports' && (
        <div>
          <div className="d-flex flex-wrap gap-2 align-items-end mb-3">
            <div>
              <label className="form-label small">From</label>
              <input type="date" className="form-control" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
            </div>
            <div>
              <label className="form-label small">To</label>
              <input type="date" className="form-control" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
            </div>
            <button type="button" className="btn btn-light" onClick={() => downloadCsv('/portal/org/reports', range, 'sponsor-report.csv')}>Export CSV</button>
          </div>
          {report?.note && <p className="small text-muted">{report.note}</p>}
          <div className="row g-3">
            <div className="col-lg-6">
              <div className="card h-100"><div className="card-body">
                <h6 className="small text-uppercase text-muted">Members by status and tier</h6>
                <table className="table table-sm mb-0">
                  <thead><tr><th>Tier</th><th>Status</th><th className="text-end">Members</th></tr></thead>
                  <tbody>
                    {(report?.by_status || []).map((row) => (
                      <tr key={`${row.tier}-${row.status}`}><td>{row.tier}</td><td>{row.status}</td><td className="text-end">{row.members}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div></div>
            </div>
            <div className="col-lg-6">
              <div className="card h-100"><div className="card-body">
                <h6 className="small text-uppercase text-muted">New and lapsed by month</h6>
                <p className="small mb-2">Sign-ups via your link(s) in this range: <strong>{report?.signups_via_links ?? '—'}</strong></p>
                <table className="table table-sm mb-0">
                  <thead><tr><th>Month</th><th className="text-end">New</th><th className="text-end">Lapsed</th></tr></thead>
                  <tbody>
                    {(report?.new_by_month || []).map((row) => {
                      const lapsed = (report?.lapsed_by_month || []).find((item) => item.month === row.month);
                      return <tr key={row.month}><td>{row.month}</td><td className="text-end">{row.new_members}</td><td className="text-end">{lapsed?.lapsed || 0}</td></tr>;
                    })}
                  </tbody>
                </table>
              </div></div>
            </div>
            <div className="col-lg-6">
              <div className="card h-100"><div className="card-body">
                <h6 className="small text-uppercase text-muted">Membership revenue</h6>
                {report?.revenue ? (
                  <p className="mb-0">Gross {money(report.revenue.gross)} · Refunds {money(report.revenue.refunds)} · Net {money(report.revenue.net)}</p>
                ) : <p className="mb-0 text-muted">Choose a date range.</p>}
              </div></div>
            </div>
            <div className="col-12">
              <div className="card"><div className="card-body">
                <div className="d-flex flex-wrap justify-content-between gap-2">
                  <h6 className="mb-1">Commissions</h6>
                  <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => downloadCsv('/portal/org/commissions', { page: 1, pageSize: 100 }, 'sponsor-commissions.csv')}>CSV</button>
                </div>
                <p className="small text-muted">$2 per member per membership year that Kingdom Connections owes this organization. Amounts and paid status only.</p>
                <table className="table table-sm mb-2">
                  <thead>
                    <tr>
                      <th>Month</th><th className="text-end">Earned</th><th className="text-end">Clawbacks</th>
                      <th className="text-end" style={{ verticalAlign: 'middle' }}><EarlierMonthsColumnTitle /></th>
                      <th className="text-end">Carried forward</th><th className="text-end">Net owed</th><th>Paid</th><th>Paid on</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(commissions?.rows || []).map((row) => (
                      <tr key={row.period}>
                        <td>{row.period}</td>
                        <td className="text-end">{money(row.earned_cents / 100)}</td>
                        <td className="text-end">{money(row.clawback_cents / 100)}</td>
                        <td className="text-end">{money(row.prior_unclosed_cents / 100)}</td>
                        <td className="text-end">{money(row.carried_forward_cents / 100)}</td>
                        <td className="text-end">{money(row.net_owed_cents / 100)}</td>
                        <td>{row.paid_status}</td>
                        <td>{row.paid_on || '—'}</td>
                      </tr>
                    ))}
                    {!commissions?.rows?.length && <tr><td colSpan="8" className="text-muted">No approved statement yet.</td></tr>}
                  </tbody>
                </table>
                <p className="small mb-0">{commissions?.ten_percent?.title}: {commissions?.ten_percent?.detail || 'Handled by Kingdom Connections outside this app.'}</p>
              </div></div>
            </div>
          </div>
          <OrgLearningReport />
        </div>
      )}

      {tab === 'settings' && (
        <div className="row g-3">
          {org.role === 'admin' && (
            <div className="col-12">
              <LmsOrgAccessCard path="/portal/org/lms-access" organizationId={org.organization?.id} readOnly={readOnly || !org.can_moderate} />
            </div>
          )}
          <div className="col-lg-6">
            <div className="card"><div className="card-body">
              <h6 className="small text-uppercase text-muted">Sponsor card</h6>
              <p className="small text-muted">You can change the logo and the short description. Status, the public flag, and sign-up links stay with Kingdom Connections staff.</p>
              <SponsorCard
                name={org.organization?.name}
                city={org.organization?.city}
                description={description}
                logoUrl={org.profile?.logo_url}
              />
              {canEdit ? (
                <form className="mt-3" onSubmit={saveCard}>
                  <label className="form-label">Short description</label>
                  <textarea className="form-control mb-2" rows={4} maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
                  <div className="small text-muted mb-2">{description.length}/500</div>
                  <label className="form-label">Logo</label>
                  <input className="form-control mb-3" type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={uploadLogo} />
                  <button className="btn btn-primary" disabled={busy} type="submit">{busy ? 'Saving…' : 'Save description'}</button>
                </form>
              ) : (
                <p className="small text-muted mt-3 mb-0">You can view this card. An organization admin edits the logo and description.</p>
              )}
            </div></div>
          </div>
          <div className="col-lg-6">
            {org.role === 'admin' && <ModerationSettings readOnly={readOnly || !org.can_moderate} />}
            <div className="card mb-3"><div className="card-body">
              <h6 className="small text-uppercase text-muted">Sign-up links</h6>
              <p className="small text-muted">Copy and share. Creating a new link stays with staff.</p>
              {invite && (
                <div className="d-flex justify-content-between align-items-center border-bottom py-2">
                  <code className="small">{org.register_path}</code>
                  <button type="button" className="btn btn-sm btn-light" onClick={() => copyText(invite)}>Copy</button>
                </div>
              )}
              {(org.links || []).map((link) => (
                <div key={link.id} className="d-flex justify-content-between align-items-center border-bottom py-2">
                  <div>
                    <div>{link.label} {link.is_active ? '' : '(inactive)'}</div>
                    <code className="small">{link.register_path}</code>
                    <div className="small text-muted">{link.use_count} uses</div>
                  </div>
                  <button type="button" className="btn btn-sm btn-light" onClick={() => copyText(`${window.location.origin}${link.register_path}`)}>Copy</button>
                </div>
              ))}
            </div></div>
            <div className="card mb-3"><div className="card-body">
              <h6 className="small text-uppercase text-muted">Who can manage this organization</h6>
              <table className="table table-sm align-middle mb-0">
                <thead><tr><th>Person</th><th>Role</th></tr></thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id}>
                      <td>{user.name || user.email}<div className="small text-muted">{user.email}</div></td>
                      <td>
                        {canManage && !readOnly ? (
                          <select className="form-select form-select-sm" value={user.role} onChange={(e) => setRole(user.id, e.target.value)}>
                            <option value="admin">Org admin</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        ) : (
                          <span>{user.role === 'admin' ? 'Org admin' : 'Viewer'}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                  {users.length === 0 && <tr><td colSpan="2" className="text-muted">No other portal users are linked to this organization.</td></tr>}
                </tbody>
              </table>
            </div></div>
            <div className="card"><div className="card-body">
              <h6 className="small text-uppercase text-muted">Recent changes</h6>
              <ul className="list-unstyled mb-2">
                {(activity.rows || []).map((row) => (
                  <li key={row.id} className="py-1 border-bottom small">
                    {row.description || row.action}
                    <span className="text-muted"> · {row.created_at ? new Date(row.created_at).toLocaleString() : ''}</span>
                  </li>
                ))}
              </ul>
              {activity.next_cursor && (
                <button
                  type="button"
                  className="btn btn-sm btn-light"
                  onClick={() => api.get('/portal/org/activity', { params: { cursor: activity.next_cursor, limit: 20 } }).then(({ data }) => {
                    setActivity({ rows: [...activity.rows, ...(data.rows || [])], next_cursor: data.next_cursor });
                  })}
                >
                  Load more
                </button>
              )}
            </div></div>
          </div>
        </div>
      )}
    </div>
  );
}
