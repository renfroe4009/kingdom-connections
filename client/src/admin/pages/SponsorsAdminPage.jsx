import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/client.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import PageHeader from '../../components/PageHeader.jsx';
import { parseApiError } from '../../utils/apiError.js';
import { fetchHomeOrgEnabled } from '../../utils/homeOrgFlag.js';

function money(value) {
  return `$${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function defaultRange() {
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), 1);
  const iso = (date) => date.toISOString().slice(0, 10);
  return { from: iso(start), to: iso(today) };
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

function AddSponsorModal({ open, onClose, onSaved, existingSponsorIds, canCreateOrg }) {
  const [mode, setMode] = useState('existing');
  const [orgSearch, setOrgSearch] = useState('');
  const [orgResults, setOrgResults] = useState([]);
  const [loadingOrgs, setLoadingOrgs] = useState(false);
  const [selectedOrg, setSelectedOrg] = useState(null);

  const [newOrg, setNewOrg] = useState({ name: '', website: '', phone: '', city: '', state: '' });
  const [sponsor, setSponsor] = useState({
    status: 'active',
    is_public: true,
    public_description: '',
    signup_code: '',
  });
  const [saving, setSaving] = useState(false);
  const [modalErr, setModalErr] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    setModalErr('');
    const onKey = (e) => { if (e.key === 'Escape' && !saving) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, saving, onClose]);

  useEffect(() => {
    if (!open || mode !== 'existing') return undefined;
    let cancelled = false;
    setLoadingOrgs(true);
    api.get('/organizations', { params: { q: orgSearch.trim() || undefined, pageSize: 50 } })
      .then(({ data }) => {
        if (!cancelled) setOrgResults(Array.isArray(data?.rows) ? data.rows : []);
      })
      .catch((error) => {
        if (!cancelled) setModalErr(parseApiError(error, 'Could not load organizations'));
      })
      .finally(() => {
        if (!cancelled) setLoadingOrgs(false);
      });
    return () => { cancelled = true; };
  }, [open, mode, orgSearch]);

  if (!open) return null;

  async function handleSubmit(e) {
    e.preventDefault();
    setModalErr('');
    setSaving(true);
    try {
      let orgId = null;
      let orgName = '';

      if (mode === 'existing') {
        if (!selectedOrg) {
          setModalErr('Please select an organization first.');
          setSaving(false);
          return;
        }
        orgId = selectedOrg.id;
        orgName = selectedOrg.name;
      } else {
        const trimmedName = newOrg.name.trim();
        if (!trimmedName) {
          setModalErr('Organization Name is required.');
          setSaving(false);
          return;
        }
        const orgPayload = { name: trimmedName };
        if (newOrg.website.trim()) orgPayload.website = newOrg.website.trim();
        if (newOrg.phone.trim()) orgPayload.phone = newOrg.phone.trim();
        if (newOrg.city.trim()) orgPayload.city = newOrg.city.trim();
        if (newOrg.state.trim()) orgPayload.state = newOrg.state.trim();

        const { data: created } = await api.post('/organizations', orgPayload);
        const createdOrg = created?.organization || created;
        orgId = createdOrg?.id;
        orgName = createdOrg?.name || trimmedName;
        if (!orgId) throw new Error('Organization was created without an ID.');
      }

      const partnerPayload = {
        status: sponsor.status,
        is_public: !!sponsor.is_public,
        public_description: sponsor.public_description.trim() || null,
      };
      if (sponsor.signup_code.trim()) {
        partnerPayload.signup_code = sponsor.signup_code.trim().toUpperCase();
      }

      await api.put(`/partners/${orgId}`, partnerPayload);

      setSelectedOrg(null);
      setOrgSearch('');
      setNewOrg({ name: '', website: '', phone: '', city: '', state: '' });
      setSponsor({ status: 'active', is_public: true, public_description: '', signup_code: '' });
      onSaved({ id: orgId, name: orgName, editPath: `/admin/organizations/${orgId}` });
    } catch (error) {
      setModalErr(parseApiError(error, 'Could not save sponsor'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <div className="modal-backdrop fade show" onClick={() => !saving && onClose()} />
      <div className="modal fade show d-block" tabIndex="-1" role="dialog" aria-modal="true" aria-labelledby="add-sponsor-title">
        <div className="modal-dialog modal-lg modal-dialog-scrollable">
          <form className="modal-content" onSubmit={handleSubmit}>
            <div className="modal-header">
              <div>
                <h5 id="add-sponsor-title" className="modal-title fw-bold mb-0">Add Sponsor</h5>
                <div className="small text-muted">Enable an existing organization or create a new one as a Kingdom Partner sponsor.</div>
              </div>
              <button type="button" className="btn-close" aria-label="Close" disabled={saving} onClick={onClose} />
            </div>
            <div className="modal-body">
              {modalErr && <div className="alert alert-danger py-2">{modalErr}</div>}

              <div className="btn-group w-100 mb-4" role="group" aria-label="Add sponsor mode">
                <button
                  type="button"
                  className={`btn ${mode === 'existing' ? 'btn-primary' : 'btn-outline-primary'}`}
                  onClick={() => { setMode('existing'); setModalErr(''); }}
                >
                  Pick Existing Organization
                </button>
                <button
                  type="button"
                  className={`btn ${mode === 'new' ? 'btn-primary' : 'btn-outline-primary'}`}
                  disabled={!canCreateOrg}
                  title={!canCreateOrg ? 'You need organizations.write permission to create a new organization.' : ''}
                  onClick={() => { setMode('new'); setModalErr(''); }}
                >
                  Create New Organization
                </button>
              </div>

              {mode === 'existing' ? (
                <div className="mb-4">
                  <label htmlFor="sponsor-org-search" className="form-label fw-semibold">Search Organizations</label>
                  <input
                    id="sponsor-org-search"
                    type="text"
                    className="form-control mb-2"
                    placeholder="Type an organization name…"
                    value={orgSearch}
                    onChange={(e) => setOrgSearch(e.target.value)}
                  />
                  <div className="border rounded" style={{ maxHeight: '220px', overflowY: 'auto' }}>
                    {loadingOrgs && <div className="p-3 text-muted small">Loading organizations…</div>}
                    {!loadingOrgs && orgResults.length === 0 && (
                      <div className="p-3 text-muted small">No organizations match that search.</div>
                    )}
                    {!loadingOrgs && orgResults.map((org) => {
                      const alreadySponsor = existingSponsorIds.has(Number(org.id));
                      const isSelected = selectedOrg && Number(selectedOrg.id) === Number(org.id);
                      const loc = [org.city, org.state].filter(Boolean).join(', ');
                      return (
                        <button
                          key={org.id}
                          type="button"
                          className={`w-100 text-start border-0 border-bottom px-3 py-2 d-flex justify-content-between align-items-center ${isSelected ? 'bg-primary text-white' : 'bg-white text-dark'}`}
                          onClick={() => setSelectedOrg(org)}
                        >
                          <div>
                            <div className="fw-semibold">{org.name}</div>
                            {loc && <div className={`small ${isSelected ? 'text-white-50' : 'text-muted'}`}>{loc}</div>}
                          </div>
                          {alreadySponsor && (
                            <span className={`badge ${isSelected ? 'bg-light text-dark' : 'bg-secondary'}`}>Already a sponsor</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  {selectedOrg && (
                    <div className="small mt-2 fw-semibold text-primary">
                      Selected: {selectedOrg.name}
                    </div>
                  )}
                </div>
              ) : (
                <div className="mb-4">
                  <div className="row g-3">
                    <div className="col-12">
                      <label htmlFor="new-org-name" className="form-label fw-semibold">Organization Name <span className="text-danger">*</span></label>
                      <input
                        id="new-org-name"
                        type="text"
                        className="form-control"
                        required
                        placeholder="e.g. Grace Fellowship Gulf Coast"
                        value={newOrg.name}
                        onChange={(e) => setNewOrg({ ...newOrg, name: e.target.value })}
                      />
                    </div>
                    <div className="col-md-6">
                      <label htmlFor="new-org-website" className="form-label fw-semibold">Website</label>
                      <input
                        id="new-org-website"
                        type="text"
                        className="form-control"
                        placeholder="https://example.org"
                        value={newOrg.website}
                        onChange={(e) => setNewOrg({ ...newOrg, website: e.target.value })}
                      />
                    </div>
                    <div className="col-md-6">
                      <label htmlFor="new-org-phone" className="form-label fw-semibold">Phone</label>
                      <input
                        id="new-org-phone"
                        type="text"
                        className="form-control"
                        placeholder="(555) 123-4567"
                        value={newOrg.phone}
                        onChange={(e) => setNewOrg({ ...newOrg, phone: e.target.value })}
                      />
                    </div>
                    <div className="col-md-7">
                      <label htmlFor="new-org-city" className="form-label fw-semibold">City</label>
                      <input
                        id="new-org-city"
                        type="text"
                        className="form-control"
                        placeholder="Pensacola"
                        value={newOrg.city}
                        onChange={(e) => setNewOrg({ ...newOrg, city: e.target.value })}
                      />
                    </div>
                    <div className="col-md-5">
                      <label htmlFor="new-org-state" className="form-label fw-semibold">State</label>
                      <input
                        id="new-org-state"
                        type="text"
                        className="form-control"
                        placeholder="FL"
                        value={newOrg.state}
                        onChange={(e) => setNewOrg({ ...newOrg, state: e.target.value })}
                      />
                    </div>
                  </div>
                </div>
              )}

              <hr />
              <h6 className="fw-bold mb-3">Sponsor Settings</h6>
              <div className="row g-3">
                <div className="col-md-6">
                  <label htmlFor="sponsor-status" className="form-label fw-semibold">Status</label>
                  <select
                    id="sponsor-status"
                    className="form-select"
                    value={sponsor.status}
                    onChange={(e) => setSponsor({ ...sponsor, status: e.target.value })}
                  >
                    <option value="active">Active</option>
                    <option value="invited">Invited</option>
                    <option value="paused">Paused</option>
                  </select>
                </div>
                <div className="col-md-6">
                  <label htmlFor="sponsor-code" className="form-label fw-semibold">Signup Code (optional)</label>
                  <input
                    id="sponsor-code"
                    type="text"
                    className="form-control"
                    maxLength={32}
                    placeholder="Auto-generated if blank"
                    value={sponsor.signup_code}
                    onChange={(e) => setSponsor({ ...sponsor, signup_code: e.target.value })}
                  />
                </div>
                <div className="col-12">
                  <div className="form-check">
                    <input
                      id="sponsor-public"
                      type="checkbox"
                      className="form-check-input"
                      checked={sponsor.is_public}
                      onChange={(e) => setSponsor({ ...sponsor, is_public: e.target.checked })}
                    />
                    <label htmlFor="sponsor-public" className="form-check-label fw-semibold">
                      Show in public Sponsors directory (/sponsors)
                    </label>
                  </div>
                </div>
                <div className="col-12">
                  <label htmlFor="sponsor-desc" className="form-label fw-semibold">Short Public Description (optional)</label>
                  <textarea
                    id="sponsor-desc"
                    className="form-control"
                    rows={3}
                    maxLength={500}
                    placeholder="Brief description shown on this sponsor's public directory card…"
                    value={sponsor.public_description}
                    onChange={(e) => setSponsor({ ...sponsor, public_description: e.target.value })}
                  />
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button type="button" className="btn btn-light" disabled={saving} onClick={onClose}>Cancel</button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? 'Saving…' : 'Save Sponsor'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}

export default function SponsorsAdminPage() {
  const { can } = useAuth();
  const canWrite = can('partners.write');
  const canCreateOrg = can('organizations.write');

  const [enabled, setEnabled] = useState(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [isPublic, setIsPublic] = useState('');
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [report, setReport] = useState('members');
  const [range, setRange] = useState(defaultRange);
  const [reportRows, setReportRows] = useState([]);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [savedBanner, setSavedBanner] = useState(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchHomeOrgEnabled().then((row) => setEnabled(!!row.enabled));
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setBusy(true);
    api.get('/partners/sponsors', { params: { q, status: status || undefined, is_public: isPublic || undefined, page, pageSize: 25 } })
      .then(({ data }) => { if (!cancelled) setList(data); })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load sponsors')); })
      .finally(() => { if (!cancelled) setBusy(false); });
    return () => { cancelled = true; };
  }, [enabled, q, status, isPublic, page, reloadKey]);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const params = {
      ...(report === 'members' ? {} : { from: range.from, to: range.to }),
      ...(status ? { status } : {}),
    };
    const path = report === 'members'
      ? '/partners/reports/members'
      : (report === 'signups' ? '/partners/reports/signups' : '/partners/reports/revenue');
    api.get(path, { params })
      .then(({ data }) => {
        if (cancelled) return;
        setReportRows(data.rows || []);
        setNote(data.note || '');
      })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load the report')); });
    return () => { cancelled = true; };
  }, [enabled, report, range.from, range.to, status, reloadKey]);

  if (enabled === null) return <div className="empty-state">Loading…</div>;
  if (!enabled) {
    return (
      <div>
        <PageHeader title="Sponsors" subtitle="Home Org is off, so this list stays hidden." />
      </div>
    );
  }

  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));
  const reportPath = report === 'members'
    ? '/partners/reports/members'
    : (report === 'signups' ? '/partners/reports/signups' : '/partners/reports/revenue');
  const existingSponsorIds = new Set((list.rows || []).map((row) => Number(row.organization_id)));

  return (
    <div>
      <PageHeader
        title="Sponsors"
        subtitle="Kingdom Partner organizations, member counts, and read-only membership reports. Sponsor share is worked out by hand outside this app."
        actions={canWrite ? (
          <button type="button" className="btn btn-primary" onClick={() => setShowAddModal(true)}>
            + Add Sponsor
          </button>
        ) : null}
      />
      {err && <div className="alert alert-danger py-2">{err}</div>}
      {savedBanner && (
        <div className="alert alert-success py-2 d-flex justify-content-between align-items-center">
          <span>
            Saved <strong>{savedBanner.name}</strong> as a Kingdom Partner sponsor.{' '}
            <Link to={savedBanner.editPath} className="alert-link">Edit sponsor</Link>
          </span>
          <button type="button" className="btn-close" aria-label="Dismiss" onClick={() => setSavedBanner(null)} />
        </div>
      )}

      <AddSponsorModal
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        existingSponsorIds={existingSponsorIds}
        canCreateOrg={canCreateOrg}
        onSaved={(info) => {
          setShowAddModal(false);
          setSavedBanner(info);
          setPage(1);
          setReloadKey((n) => n + 1);
        }}
      />

      <div className="card mb-3">
        <div className="card-body">
          <div className="row g-2 mb-3">
            <div className="col-md-5">
              <input className="form-control" placeholder="Search by name" value={q} onChange={(e) => { setPage(1); setQ(e.target.value); }} />
            </div>
            <div className="col-md-3">
              <select className="form-select" value={status} onChange={(e) => { setPage(1); setStatus(e.target.value); }}>
                <option value="">Not ended</option>
                {['invited', 'active', 'paused', 'ended'].map((item) => <option key={item} value={item}>{item}</option>)}
              </select>
            </div>
            <div className="col-md-3">
              <select className="form-select" value={isPublic} onChange={(e) => { setPage(1); setIsPublic(e.target.value); }}>
                <option value="">Public or hidden</option>
                <option value="1">Public</option>
                <option value="0">Not public</option>
              </select>
            </div>
          </div>
          <p className="small text-muted mb-3">Ended partners stay off this list and these reports until the status filter is Ended. Nothing is deleted.</p>
          <div className="table-responsive">
            <table className="table table-hover align-middle mb-0">
              <thead>
                <tr>
                  <th>Name</th><th>Status</th><th>Public</th><th>Default</th><th className="text-end">Members</th><th></th>
                </tr>
              </thead>
              <tbody>
                {(list.rows || []).map((row) => (
                  <tr key={row.organization_id}>
                    <td className="fw-semibold">{row.name}</td>
                    <td>{row.status}</td>
                    <td>{row.is_public ? 'Yes' : 'No'}</td>
                    <td>{row.is_default ? 'Yes' : 'No'}</td>
                    <td className="text-end">{row.member_count}</td>
                    <td className="text-end">
                      <Link to={row.edit_path}>Edit sponsor</Link>
                    </td>
                  </tr>
                ))}
                {!busy && (list.rows || []).length === 0 && (
                  <tr><td colSpan="6"><div className="empty-state">No sponsors match.</div></td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="d-flex justify-content-between align-items-center mt-3">
            <span className="small text-muted">{list.total || 0} sponsors</span>
            <div className="btn-group">
              <button type="button" className="btn btn-sm btn-light" disabled={page <= 1} onClick={() => setPage((n) => n - 1)}>Previous</button>
              <button type="button" className="btn btn-sm btn-light" disabled={page >= pages} onClick={() => setPage((n) => n + 1)}>Next</button>
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-body">
          <div className="d-flex flex-wrap gap-2 align-items-end mb-3">
            <div>
              <label className="form-label small mb-1">Report</label>
              <select className="form-select" value={report} onChange={(e) => setReport(e.target.value)}>
                <option value="members">Members by sponsor</option>
                <option value="signups">New sign-ups by sponsor</option>
                <option value="revenue">Membership revenue by sponsor</option>
              </select>
            </div>
            {report !== 'members' && (
              <>
                <div>
                  <label className="form-label small mb-1">From</label>
                  <input type="date" className="form-control" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
                </div>
                <div>
                  <label className="form-label small mb-1">To</label>
                  <input type="date" className="form-control" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
                </div>
              </>
            )}
            <button
              type="button"
              className="btn btn-light"
              onClick={() => downloadCsv(
                reportPath,
                { ...(report === 'members' ? {} : range), ...(status ? { status } : {}) },
                `${report}-by-sponsor.csv`,
              ).catch((error) => setErr(parseApiError(error)))}
            >
              Export CSV
            </button>
          </div>
          {note && <p className="small text-muted">{note}</p>}
          <div className="table-responsive">
            <table className="table align-middle mb-0">
              <thead>
                <tr>
                  <th>Sponsor</th>
                  {report === 'members' && <th className="text-end">Members</th>}
                  {report === 'signups' && <th className="text-end">Home Org assignments</th>}
                  {report === 'revenue' && (
                    <>
                      <th className="text-end">Gross</th>
                      <th className="text-end">Refunds</th>
                      <th className="text-end">Net after refunds</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody>
                {reportRows.map((row) => (
                  <tr key={row.organization_id == null ? 'direct' : row.organization_id}>
                    <td>{row.sponsor_name}</td>
                    {report === 'members' && <td className="text-end">{row.members}</td>}
                    {report === 'signups' && <td className="text-end">{row.signups}</td>}
                    {report === 'revenue' && (
                      <>
                        <td className="text-end">{money(row.gross)}</td>
                        <td className="text-end">{money(row.refunds)}</td>
                        <td className="text-end">{money(row.net)}</td>
                      </>
                    )}
                  </tr>
                ))}
                {reportRows.length === 0 && <tr><td colSpan="4"><div className="empty-state">No rows.</div></td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
