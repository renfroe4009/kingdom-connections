import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/client.js';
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

export default function SponsorsAdminPage() {
  const [enabled, setEnabled] = useState(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [isPublic, setIsPublic] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState({ rows: [], total: 0, pageSize: 25 });
  const [report, setReport] = useState('members');
  const [range, setRange] = useState(defaultRange);
  const [reportRows, setReportRows] = useState([]);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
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
  }, [enabled, q, status, isPublic, page]);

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
  }, [enabled, report, range.from, range.to, status]);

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

  return (
    <div>
      <PageHeader
        title="Sponsors"
        subtitle="Kingdom Partner organizations, member counts, and read-only membership reports. Sponsor share is worked out by hand outside this app."
      />
      {err && <div className="alert alert-danger py-2">{err}</div>}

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
