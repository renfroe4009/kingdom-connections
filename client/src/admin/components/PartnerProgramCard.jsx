import { useEffect, useState } from 'react';
import api from '../../api/client.js';
import MediaPickerModal from '../../components/MediaPickerModal.jsx';
import { toast } from '../../components/Toast.jsx';
import { parseApiError } from '../../utils/apiError.js';
import ViewAsUserButton from './ViewAsUserButton.jsx';

function ContactLookup({ id, label, value, selectedLabel, onChange }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState([]);
  useEffect(() => {
    if (!open) return undefined;
    const handle = window.setTimeout(() => {
      api.get('/contacts', { params: { q: query, pageSize: 20 } })
        .then((r) => setRows(r.data.rows || []))
        .catch(() => setRows([]));
    }, 200);
    return () => window.clearTimeout(handle);
  }, [open, query]);
  return (
    <div className="kc-sponsor-picker">
      <label className="form-label small" htmlFor={id}>{label}</label>
      <div className="d-flex gap-2">
        <input
          id={id}
          className="form-control form-control-sm"
          placeholder="Type to search contacts"
          value={open ? query : (selectedLabel || '')}
          onFocus={() => { setOpen(true); setQuery(''); }}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
          onBlur={() => window.setTimeout(() => setOpen(false), 150)}
        />
        {value && <button type="button" className="btn btn-sm btn-light" onClick={() => onChange(null, '')}>Clear</button>}
      </div>
      {open && (
        <ul className="kc-sponsor-picker__list" role="listbox">
          {rows.map((row) => (
            <li key={row.id}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onChange(row.id, `${row.first_name || ''} ${row.last_name || ''}`.trim()); setOpen(false); }}>
                {row.first_name} {row.last_name}{row.email ? ` · ${row.email}` : ''}
              </button>
            </li>
          ))}
          {rows.length === 0 && <li className="text-muted px-2 py-1">No matching contacts</li>}
        </ul>
      )}
    </div>
  );
}

const API_ORIGIN = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
function resolveLogoUrl(url) {
  if (!url || /^https?:\/\//.test(url)) return url;
  return `${API_ORIGIN}${url}`;
}

const STATUSES = ['invited', 'active', 'paused', 'ended'];

function dateInput(value) {
  if (!value) return '';
  return String(value).slice(0, 10);
}

/**
 * Kingdom Partner profile and signup links for one organization.
 * Render only when the Home Org feature flag is on.
 */
export default function PartnerProgramCard({ organizationId, canWrite }) {
  const [loading, setLoading] = useState(true);
  const [profile, setProfile] = useState(null);
  const [links, setLinks] = useState([]);
  const [joinPath, setJoinPath] = useState(null);
  const [form, setForm] = useState({
    status: 'invited',
    requires_review: true,
    primary_contact_name: '',
    primary_contact_title: '',
    program_start_date: '',
    agreement_signed_at: '',
    w9_received_at: '',
    payment_method_note: '',
    slug: '',
    signup_code: '',
    is_public: false,
    public_description: '',
    logo_url: '',
    is_default_home_org: false,
    primary_contact_id: '',
    card_editor_contact_id: '',
  });
  const [primaryLabel, setPrimaryLabel] = useState('');
  const [editorLabel, setEditorLabel] = useState('');
  const [portalUsers, setPortalUsers] = useState([]);
  const [linkForm, setLinkForm] = useState({ label: '', code: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showLogo, setShowLogo] = useState(false);

  function apply(data) {
    setProfile(data.profile);
    setLinks(data.links || []);
    setJoinPath(data.join_path);
    if (data.profile) {
      const p = data.profile;
      setForm({
        status: p.status || 'invited',
        requires_review: p.requires_review !== 0 && p.requires_review !== false,
        primary_contact_name: p.primary_contact_name || '',
        primary_contact_title: p.primary_contact_title || '',
        program_start_date: dateInput(p.program_start_date),
        agreement_signed_at: dateInput(p.agreement_signed_at),
        w9_received_at: dateInput(p.w9_received_at),
        payment_method_note: p.payment_method_note || '',
        slug: p.slug || '',
        signup_code: p.signup_code || '',
        is_public: p.is_public === 1 || p.is_public === true,
        public_description: p.public_description || '',
        logo_url: p.logo_url || '',
        is_default_home_org: p.is_default_home_org === 1 || p.is_default_home_org === true,
        primary_contact_id: p.primary_contact_id || '',
        card_editor_contact_id: p.card_editor_contact_id || '',
      });
      setPrimaryLabel(p.primary_contact_name || (p.primary_contact_id ? `Contact #${p.primary_contact_id}` : ''));
      setEditorLabel(p.effective_card_editor_name || (p.card_editor_contact_id ? `Contact #${p.card_editor_contact_id}` : ''));
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get(`/partners/${organizationId}`)
      .then((r) => { if (!cancelled) apply(r.data); })
      .catch((e) => { if (!cancelled) setErr(parseApiError(e, 'Could not load the partner profile')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [organizationId]);

  useEffect(() => {
    if (!profile) return undefined;
    let cancelled = false;
    api.get(`/partners/${organizationId}/portal-users`, { params: { pageSize: 50 } })
      .then(({ data }) => { if (!cancelled) setPortalUsers(data.rows || []); })
      .catch(() => { if (!cancelled) setPortalUsers([]); });
    return () => { cancelled = true; };
  }, [organizationId, profile]);

  function body() {
    const payload = {
      status: form.status,
      requires_review: !!form.requires_review,
      primary_contact_name: form.primary_contact_name || null,
      primary_contact_title: form.primary_contact_title || null,
      program_start_date: form.program_start_date || null,
      agreement_signed_at: form.agreement_signed_at || null,
      w9_received_at: form.w9_received_at || null,
      payment_method_note: form.payment_method_note || null,
      is_public: !!form.is_public,
      public_description: form.public_description || null,
      logo_url: form.logo_url || null,
      is_default_home_org: !!form.is_default_home_org,
      primary_contact_id: form.primary_contact_id ? Number(form.primary_contact_id) : null,
      card_editor_contact_id: form.card_editor_contact_id ? Number(form.card_editor_contact_id) : null,
    };
    if (form.slug) payload.slug = form.slug;
    if (form.signup_code) payload.signup_code = form.signup_code;
    return payload;
  }

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const { data } = await api.put(`/partners/${organizationId}`, body());
      apply(data);
      toast(profile ? 'Kingdom Partner updated' : 'Kingdom Partner created', 'success');
    } catch (e2) {
      setErr(parseApiError(e2, 'Could not save the partner profile'));
    } finally {
      setBusy(false);
    }
  }

  async function addLink(e) {
    e.preventDefault();
    if (!linkForm.label.trim()) return;
    setBusy(true);
    setErr('');
    try {
      const payload = { label: linkForm.label.trim() };
      if (linkForm.code.trim()) payload.code = linkForm.code.trim();
      const { data } = await api.post(`/partners/${organizationId}/links`, payload);
      apply(data);
      setLinkForm({ label: '', code: '' });
      toast('Signup link created', 'success');
    } catch (e2) {
      setErr(parseApiError(e2, 'Could not create the signup link'));
    } finally {
      setBusy(false);
    }
  }

  async function setLinkActive(link, isActive) {
    setBusy(true);
    setErr('');
    try {
      const { data } = await api.patch(`/partners/${organizationId}/links/${link.id}`, { is_active: isActive });
      apply(data);
    } catch (e2) {
      setErr(parseApiError(e2, 'Could not update the signup link'));
    } finally {
      setBusy(false);
    }
  }

  if (loading) return null;

  return (
    <div className="card mb-3">
      <div className="card-body">
        <h6 className="fw-bold text-uppercase small text-muted">Kingdom Partner</h6>
        <p className="small text-muted">
          Partner profile, signup link, and short code. Agreement and W-9 are dates only. Do not enter bank account or routing numbers.
        </p>
        {!profile && !canWrite && <div className="text-muted small">This organization is not a Kingdom Partner.</div>}
        {canWrite && (
          <form onSubmit={save} className="row g-2">
            <div className="col-md-3">
              <label className="form-label small">Status</label>
              <select className="form-select form-select-sm" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="col-md-3">
              <label className="form-label small">Slug</label>
              <input className="form-control form-control-sm" value={form.slug} placeholder="auto from name" onChange={(e) => setForm({ ...form, slug: e.target.value })} />
            </div>
            <div className="col-md-3">
              <label className="form-label small">Signup code</label>
              <input className="form-control form-control-sm" value={form.signup_code} placeholder="auto" onChange={(e) => setForm({ ...form, signup_code: e.target.value })} />
            </div>
            <div className="col-md-3">
              <label className="form-label small">Program start</label>
              <input type="date" className="form-control form-control-sm" value={form.program_start_date} onChange={(e) => setForm({ ...form, program_start_date: e.target.value })} />
            </div>
            <div className="col-md-4">
              <label className="form-label small">Primary contact name</label>
              <input className="form-control form-control-sm" value={form.primary_contact_name} onChange={(e) => setForm({ ...form, primary_contact_name: e.target.value })} />
            </div>
            <div className="col-md-6">
              <ContactLookup
                id="primaryContactRecord"
                label="Primary contact record"
                value={form.primary_contact_id}
                selectedLabel={primaryLabel}
                onChange={(id, name) => {
                  setForm({ ...form, primary_contact_id: id || '' });
                  setPrimaryLabel(name || '');
                }}
              />
              <p className="form-text">Leave the card editor blank to use this person.</p>
            </div>
            <div className="col-md-6">
              <ContactLookup
                id="cardEditor"
                label="Who may edit the sponsor card"
                value={form.card_editor_contact_id}
                selectedLabel={editorLabel}
                onChange={(id, name) => {
                  setForm({ ...form, card_editor_contact_id: id || '' });
                  setEditorLabel(name || '');
                }}
              />
              <p className="form-text">Blank uses the primary contact. They need a portal login whose contact is linked to this organization.</p>
            </div>
            <div className="col-md-4">
              <label className="form-label small">Title</label>
              <input className="form-control form-control-sm" value={form.primary_contact_title} onChange={(e) => setForm({ ...form, primary_contact_title: e.target.value })} />
            </div>
            <div className="col-md-4 d-flex align-items-end">
              <div className="form-check mb-1">
                <input id="requiresReview" type="checkbox" className="form-check-input" checked={form.requires_review} onChange={(e) => setForm({ ...form, requires_review: e.target.checked })} />
                <label className="form-check-label small" htmlFor="requiresReview">Requires review</label>
              </div>
            </div>
            <div className="col-md-3">
              <label className="form-label small">Agreement received</label>
              <input type="date" className="form-control form-control-sm" value={form.agreement_signed_at} onChange={(e) => setForm({ ...form, agreement_signed_at: e.target.value })} />
            </div>
            <div className="col-md-3">
              <label className="form-label small">W-9 received</label>
              <input type="date" className="form-control form-control-sm" value={form.w9_received_at} onChange={(e) => setForm({ ...form, w9_received_at: e.target.value })} />
            </div>
            <div className="col-md-6">
              <label className="form-label small">Payment method note</label>
              <input className="form-control form-control-sm" value={form.payment_method_note} placeholder='Check or "Paid outside the app"' onChange={(e) => setForm({ ...form, payment_method_note: e.target.value })} />
            </div>
            <div className="col-12"><hr className="my-1" /></div>
            <div className="col-12">
              <div className="small text-muted text-uppercase fw-bold">Sponsors directory</div>
            </div>
            <div className="col-md-4 d-flex align-items-end">
              <div className="form-check mb-1">
                <input id="partnerPublic" type="checkbox" className="form-check-input" checked={form.is_public} onChange={(e) => setForm({ ...form, is_public: e.target.checked })} />
                <label className="form-check-label small" htmlFor="partnerPublic">Show on the public Sponsors page</label>
              </div>
            </div>
            <div className="col-md-8 d-flex align-items-end">
              <div className="form-check mb-1">
                <input id="defaultHomeOrg" type="checkbox" className="form-check-input" checked={form.is_default_home_org} onChange={(e) => setForm({ ...form, is_default_home_org: e.target.checked })} />
                <label className="form-check-label small" htmlFor="defaultHomeOrg">Default Home Org</label>
              </div>
            </div>
            <div className="col-12">
              <p className="small text-muted mb-0">
                Members who join and do not choose a sponsor get the default Home Org. Mark the Kingdom Connections partner here. Saving this does not create an organization. Only one partner can be the default, and public signup uses it only while its status is active.
                {form.is_default_home_org && form.status !== 'active' ? ' This partner is not active, so signup will not use it yet.' : ''}
              </p>
            </div>
            <div className="col-md-6">
              <label className="form-label small">Short description</label>
              <textarea className="form-control form-control-sm" rows={3} maxLength={500} value={form.public_description} onChange={(e) => setForm({ ...form, public_description: e.target.value })} />
            </div>
            <div className="col-md-6">
              <label className="form-label small">Logo</label>
              {form.logo_url && (
                <div className="mb-2 rounded border bg-white p-2" style={{ maxWidth: 180 }}>
                  <img src={resolveLogoUrl(form.logo_url)} alt="" style={{ display: 'block', width: '100%', height: 'auto' }} />
                </div>
              )}
              <div className="d-flex gap-2 mb-1">
                <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => setShowLogo(true)}>Choose from Library</button>
                {form.logo_url && (
                  <button type="button" className="btn btn-outline-danger btn-sm" onClick={() => setForm({ ...form, logo_url: '' })}>Remove</button>
                )}
              </div>
              <input className="form-control form-control-sm" value={form.logo_url} placeholder="Or paste an image URL" onChange={(e) => setForm({ ...form, logo_url: e.target.value })} />
              <MediaPickerModal show={showLogo} onClose={() => setShowLogo(false)} onSelect={(file) => setForm((prev) => ({ ...prev, logo_url: file.file_url || '' }))} />
            </div>
            <div className="col-12">
              <p className="small text-muted mb-1">City on the directory comes from this organization’s City field (Edit → City).</p>
              <button className="btn btn-sm btn-primary" disabled={busy} type="submit">
                {busy ? 'Saving…' : (profile ? 'Save partner profile' : 'Make Kingdom Partner')}
              </button>
            </div>
          </form>
        )}
        {!canWrite && profile && (
          <dl className="row small mb-0 mt-2">
            <dt className="col-4">Status</dt><dd className="col-8">{profile.status}</dd>
            <dt className="col-4">Slug</dt><dd className="col-8">{profile.slug}</dd>
            <dt className="col-4">Code</dt><dd className="col-8">{profile.signup_code}</dd>
            <dt className="col-4">Sponsors page</dt><dd className="col-8">{profile.is_public ? 'Public' : 'Hidden'}</dd>
            <dt className="col-4">Default Home Org</dt><dd className="col-8">{profile.is_default_home_org ? 'Yes' : 'No'}</dd>
            <dt className="col-4">Card editor</dt><dd className="col-8">{profile.effective_card_editor_name || 'Primary contact'}</dd>
            {profile.public_description ? <><dt className="col-4">Description</dt><dd className="col-8">{profile.public_description}</dd></> : null}
          </dl>
        )}
        {profile && joinPath && (
          <div className="small mt-3">
            Signup link <code>{joinPath}</code>
            {profile.signup_code ? <> · code <code>{profile.signup_code}</code></> : null}
          </div>
        )}
        {err && <div className="alert alert-danger py-2 small mt-2 mb-0">{err}</div>}
        {profile && (
          <div className="mt-3">
            <div className="small text-muted text-uppercase fw-bold mb-1">Signup links</div>
            <div className="table-responsive">
              <table className="table table-sm align-middle mb-2">
                <thead><tr><th>Label</th><th>Code</th><th>Active</th><th className="text-end">Uses</th>{canWrite && <th></th>}</tr></thead>
                <tbody>
                  {links.map((link) => (
                    <tr key={link.id}>
                      <td>{link.label}</td>
                      <td><code>{link.code}</code></td>
                      <td>{link.is_active ? 'Yes' : 'No'}</td>
                      <td className="text-end">{link.use_count}</td>
                      {canWrite && (
                        <td className="text-end">
                          <button type="button" className="btn btn-sm btn-light" disabled={busy} onClick={() => setLinkActive(link, !link.is_active)}>
                            {link.is_active ? 'Disable' : 'Enable'}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                  {links.length === 0 && <tr><td colSpan={canWrite ? 5 : 4} className="text-muted">No signup links yet.</td></tr>}
                </tbody>
              </table>
            </div>
            {canWrite && (
              <form className="row g-2" onSubmit={addLink}>
                <div className="col-md-4">
                  <input className="form-control form-control-sm" placeholder="Link label" value={linkForm.label} onChange={(e) => setLinkForm({ ...linkForm, label: e.target.value })} />
                </div>
                <div className="col-md-3">
                  <input className="form-control form-control-sm" placeholder="Code (optional)" value={linkForm.code} onChange={(e) => setLinkForm({ ...linkForm, code: e.target.value })} />
                </div>
                <div className="col-md-2">
                  <button className="btn btn-sm btn-light" disabled={busy || !linkForm.label.trim()} type="submit">Add link</button>
                </div>
              </form>
            )}
          </div>
        )}
        {profile && (
          <div className="mt-3">
            <div className="small text-muted text-uppercase fw-bold mb-1">Organization portal users</div>
            <p className="small text-muted">Org admins can edit the public card and these roles. Viewers can only view. Staff can set the role here.</p>
            <div className="table-responsive">
              <table className="table table-sm align-middle mb-0">
                <thead><tr><th>Person</th><th>Role</th><th></th></tr></thead>
                <tbody>
                  {portalUsers.map((user) => (
                    <tr key={user.id}>
                      <td>{user.name || user.email}<div className="small text-muted">{user.email}</div></td>
                      <td>
                        {canWrite ? (
                          <select
                            className="form-select form-select-sm"
                            value={user.explicit_role || user.role}
                            onChange={async (e) => {
                              try {
                                await api.put(`/partners/${organizationId}/portal-users/${user.id}`, { role: e.target.value });
                                const { data } = await api.get(`/partners/${organizationId}/portal-users`, { params: { pageSize: 50 } });
                                setPortalUsers(data.rows || []);
                              } catch (error) {
                                setErr(parseApiError(error, 'Could not update that role'));
                              }
                            }}
                          >
                            <option value="admin">Org admin</option>
                            <option value="viewer">Viewer</option>
                          </select>
                        ) : (user.role === 'admin' ? 'Org admin' : 'Viewer')}
                      </td>
                      <td className="text-end"><ViewAsUserButton userId={user.id} className="btn btn-sm btn-light" /></td>
                    </tr>
                  ))}
                  {portalUsers.length === 0 && <tr><td colSpan="3" className="text-muted">No portal users are linked to this organization yet. Link one from Settings → Portal Users.</td></tr>}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
