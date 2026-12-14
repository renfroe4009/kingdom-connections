import { useEffect, useState } from 'react';
import api from '../../api/client.js';
import { toast } from '../../components/Toast.jsx';
import { parseApiError } from '../../utils/apiError.js';

/**
 * Home Org assignment on a contact. This is not the billing organization.
 * Render only when the Home Org feature flag is on.
 */
export default function HomeOrgPanel({ contactId, canAssign }) {
  const [info, setInfo] = useState(null);
  const [options, setOptions] = useState([]);
  const [choice, setChoice] = useState('direct');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  async function load() {
    const { data } = await api.get(`/contacts/${contactId}/home-org`);
    setInfo(data);
    setChoice(data.home_org_id ? String(data.home_org_id) : 'direct');
  }

  useEffect(() => {
    let cancelled = false;
    load()
      .catch((e) => { if (!cancelled) setErr(parseApiError(e, 'Could not load Home Org')); });
    api.get('/partners/options')
      .then((r) => { if (!cancelled) setOptions(r.data?.rows || []); })
      .catch(() => {});
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contactId]);

  async function save(e) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await api.patch(`/contacts/${contactId}/home-org`, {
        home_org_id: choice === 'direct' ? null : Number(choice),
        reason: reason || null,
      });
      setReason('');
      await load();
      toast('Home Org updated', 'success');
    } catch (e2) {
      setErr(parseApiError(e2, 'Could not update Home Org'));
    } finally {
      setBusy(false);
    }
  }

  if (!info && !err) return null;

  return (
    <div className="card mt-3">
      <div className="card-body">
        <h6 className="fw-bold text-uppercase small text-muted">Home Org</h6>
        <p className="small text-muted mb-2">
          Kingdom Partner for this person. Kingdom Direct means no partner. This is separate from the billing organization.
        </p>
        {info && <div className="mb-2"><strong>{info.label || 'Kingdom Direct'}</strong>
          {info.home_org_source && <span className="text-muted small"> · {info.home_org_source}</span>}
        </div>}
        {canAssign && (
          <form onSubmit={save} className="mb-3">
            <select className="form-select form-select-sm mb-2" value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="direct">Kingdom Direct</option>
              {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
            <input className="form-control form-control-sm mb-2" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
            <button className="btn btn-sm btn-primary" disabled={busy} type="submit">
              {busy ? 'Saving…' : 'Set Home Org'}
            </button>
          </form>
        )}
        {err && <div className="alert alert-danger py-2 small">{err}</div>}
        {info?.history?.length > 0 && (
          <div>
            <div className="small text-muted text-uppercase fw-bold mb-1">History</div>
            <ul className="list-unstyled small mb-0">
              {info.history.map((h) => (
                <li key={h.id} className="mb-1">
                  <span className="text-muted">{String(h.changed_at || '').replace('T', ' ').slice(0, 16)}</span>
                  {' '}{h.from_org_name || 'Kingdom Direct'} → {h.to_org_name || 'Kingdom Direct'}
                  <span className="text-muted"> · {h.source}{h.changed_by_name ? ` · ${h.changed_by_name}` : ''}</span>
                  {h.reason ? <div className="text-muted">{h.reason}</div> : null}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
