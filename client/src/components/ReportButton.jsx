import { useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { toast } from './Toast.jsx';

const REASONS = [
  { value: 'spam', label: 'Spam' },
  { value: 'inappropriate', label: 'Inappropriate' },
  { value: 'other', label: 'Other' },
];

export default function ReportButton({ itemType, itemId, readOnly }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('spam');
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  if (readOnly) return null;
  if (sent) return <span className="small text-muted">Reported</span>;

  async function submit(event) {
    event.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api.post('/portal/reports', {
        item_type: itemType,
        item_id: Number(itemId),
        reason,
        note: note.trim() || null,
      });
      setSent(true);
      setOpen(false);
      toast('Report sent', 'success');
    } catch (error) {
      setErr(parseApiError(error, 'Could not send that report'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="d-inline-block">
      <button type="button" className="btn btn-sm btn-link px-0" onClick={() => setOpen((value) => !value)}>
        Report
      </button>
      {open && (
        <form className="border rounded p-2 mt-1 bg-light" onSubmit={submit}>
          {err && <div className="alert alert-danger py-1 small">{err}</div>}
          <select className="form-select form-select-sm mb-2" value={reason} onChange={(e) => setReason(e.target.value)}>
            {REASONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
          <input
            className="form-control form-control-sm mb-2"
            placeholder={reason === 'other' ? 'Note (required)' : 'Note (optional)'}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button className="btn btn-sm btn-dark" type="submit" disabled={busy || (reason === 'other' && !note.trim())}>
            {busy ? 'Sending…' : 'Send report'}
          </button>
        </form>
      )}
    </span>
  );
}
