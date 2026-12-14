import { useEffect, useState } from 'react';
import api from '../../api/client.js';
import { toast } from '../../components/Toast.jsx';
import { parseApiError } from '../../utils/apiError.js';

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
  });
  const [linkForm, setLinkForm] = useState({ label: '', code: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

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
      });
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
            <div className="col-12">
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
      </div>
    </div>
  );
}
