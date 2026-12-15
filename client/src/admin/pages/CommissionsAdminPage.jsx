import { useEffect, useState } from 'react';
import api from '../../api/client.js';
import PageHeader from '../../components/PageHeader.jsx';
import { parseApiError } from '../../utils/apiError.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { fetchHomeOrgEnabled } from '../../utils/homeOrgFlag.js';
import { EarlierMonthsColumnTitle } from '../../components/EarlierMonthsHelp.jsx';

function money(cents) {
  return `$${(Number(cents || 0) / 100).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function previousPeriod() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit',
  }).formatToParts(new Date());
  const year = Number(parts.find((part) => part.type === 'year').value);
  const month = Number(parts.find((part) => part.type === 'month').value);
  const prev = month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 };
  return `${prev.year}-${String(prev.month).padStart(2, '0')}`;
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

export default function CommissionsAdminPage() {
  const { can } = useAuth();
  const canManage = can('commissions.manage');
  const canApprove = can('commissions.approve');
  const [enabled, setEnabled] = useState(null);
  const [period, setPeriod] = useState(previousPeriod);
  const [list, setList] = useState({ rows: [], total: 0, page: 1, pageSize: 25 });
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState(null);
  const [report, setReport] = useState('statement');
  const [reportRows, setReportRows] = useState([]);
  const [preview, setPreview] = useState(null);
  const [pay, setPay] = useState({ sponsor_org_id: '', amount_cents: '', paid_on: '', method: 'check', reference: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetchHomeOrgEnabled().then((row) => setEnabled(!!row.enabled));
  }, []);

  function loadList(nextPage = page) {
    return api.get('/commissions/closes', { params: { page: nextPage, pageSize: 25 } })
      .then(({ data }) => setList(data));
  }

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    loadList(page).catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load closes')); });
    return () => { cancelled = true; };
  }, [enabled, page]);

  useEffect(() => {
    if (!enabled || !period) return undefined;
    let cancelled = false;
    const path = {
      statement: '/commissions/reports/statement',
      new: '/commissions/reports/new',
      renewals: '/commissions/reports/renewals',
      active: '/commissions/reports/active',
      totals: '/commissions/reports/totals',
    }[report];
    api.get(path, { params: { period, page: 1, pageSize: 100 } })
      .then(({ data }) => {
        if (cancelled) return;
        if (report === 'statement') setReportRows(data.close?.lines || data.lines || []);
        else if (report === 'totals') setReportRows([
          { sponsor_name: 'All members (including Kingdom Direct)', active_count: data.total_active },
          { sponsor_name: 'Kingdom Direct', active_count: data.kingdom_direct },
          ...(data.by_sponsor || []),
        ]);
        else setReportRows(data.rows || []);
      })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load the report')); });
    return () => { cancelled = true; };
  }, [enabled, report, period, detail?.id, detail?.status]);

  async function openClose(id) {
    setErr('');
    setPreview(null);
    const { data } = await api.get(`/commissions/closes/${id}`);
    setDetail(data);
    const first = (data.lines || []).find((line) => Number(line.net_owed_cents) > 0);
    setPay((current) => ({
      ...current,
      sponsor_org_id: first ? String(first.sponsor_org_id) : '',
      amount_cents: first ? String(first.net_owed_cents) : '',
      paid_on: current.paid_on || new Date().toISOString().slice(0, 10),
    }));
  }

  async function createDraft(event) {
    event.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const { data } = await api.post('/commissions/closes', { period });
      setDetail(data);
      await loadList(1);
      setPage(1);
    } catch (error) {
      setErr(parseApiError(error, 'Could not create the draft'));
    } finally {
      setBusy(false);
    }
  }

  async function act(path, body) {
    setBusy(true);
    setErr('');
    try {
      const { data } = await api.post(path, body);
      if (data?.id) setDetail(data);
      else if (detail) await openClose(detail.id);
      if (data?.rows && data.external_call === false) setPreview(data);
      await loadList(page);
    } catch (error) {
      setErr(parseApiError(error, 'That action failed'));
    } finally {
      setBusy(false);
    }
  }

  if (enabled === null) return <div className="empty-state">Loading…</div>;
  if (!enabled) {
    return (
      <div>
        <PageHeader title="Commissions" subtitle="Sponsor $2 per membership year" />
        <div className="alert alert-secondary">Home Org is off, so commissions are hidden.</div>
      </div>
    );
  }

  const pages = Math.max(1, Math.ceil(Number(list.total || 0) / Number(list.pageSize || 25)));

  return (
    <div>
      <PageHeader title="Commissions" subtitle="Kingdom Connections owes each sponsor $2 once per membership year. Payout is a CSV and a marked-paid date. Nothing here charges a card." />
      {err && <div className="alert alert-warning">{err}</div>}

      <form className="row g-2 align-items-end mb-3" onSubmit={createDraft}>
        <div className="col-auto">
          <label className="form-label" htmlFor="commission-period">Month (Central)</label>
          <input id="commission-period" className="form-control" type="month" value={period} onChange={(event) => setPeriod(event.target.value)} required />
        </div>
        {canManage && (
          <div className="col-auto">
            <button className="btn btn-primary" type="submit" disabled={busy}>Create draft close</button>
          </div>
        )}
      </form>

      <div className="card mb-3"><div className="card-body">
        <h6 className="small text-uppercase text-muted">Closes</h6>
        <table className="table table-sm mb-2">
          <thead><tr><th>Period</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {(list.rows || []).map((row) => (
              <tr key={row.id}>
                <td>{row.period}</td>
                <td>{row.status}</td>
                <td><button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => openClose(row.id)}>Open</button></td>
              </tr>
            ))}
            {!list.rows?.length && <tr><td colSpan="3" className="text-muted">No closes yet.</td></tr>}
          </tbody>
        </table>
        <div className="d-flex gap-2">
          <button type="button" className="btn btn-sm btn-outline-secondary" disabled={page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button>
          <span className="small align-self-center">Page {page} of {pages}</span>
          <button type="button" className="btn btn-sm btn-outline-secondary" disabled={page >= pages} onClick={() => setPage((value) => value + 1)}>Next</button>
        </div>
      </div></div>

      {detail && (
        <div className="card mb-3"><div className="card-body">
          <div className="d-flex flex-wrap justify-content-between gap-2 mb-2">
            <h6 className="mb-0">{detail.period} · {detail.status}{detail.locked ? ' · locked' : ''}</h6>
            <div className="d-flex flex-wrap gap-2">
              {canManage && detail.status === 'draft' && (
                <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => act(`/commissions/closes/${detail.id}/refresh`)}>Refresh draft</button>
              )}
              {canApprove && detail.status === 'draft' && (
                <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={() => act(`/commissions/closes/${detail.id}/approve`)}>Approve</button>
              )}
              {canManage && (
                <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => downloadCsv(`/commissions/closes/${detail.id}/export.csv`, {}, `commissions-${detail.period}.csv`)}>Export CSV</button>
              )}
              {canManage && detail.status !== 'draft' && (
                <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => act(`/commissions/closes/${detail.id}/preview-payout`)}>Preview payout</button>
              )}
            </div>
          </div>
          {detail.single_admin_warning && <div className="alert alert-warning py-2">{detail.single_admin_warning}</div>}
          <p className="small text-muted">This is a credit Kingdom Connections owes. Preview payout does not send money. Automated payouts stay off.</p>
          <div className="table-responsive">
            <table className="table table-sm">
              <thead>
                <tr>
                  <th>Sponsor</th><th className="text-end">Earned</th><th className="text-end">Clawbacks</th>
                  <th className="text-end" style={{ verticalAlign: 'middle' }}><EarlierMonthsColumnTitle /></th><th className="text-end">Carried forward</th>
                  <th className="text-end">Paid</th><th className="text-end">Net owed</th><th>Status</th>
                </tr>
              </thead>
              <tbody>
                {(detail.lines || []).map((line) => (
                  <tr key={line.sponsor_org_id}>
                    <td>{line.sponsor_name}</td>
                    <td className="text-end">{money(line.earned_cents)}</td>
                    <td className="text-end">{money(line.clawback_cents)}</td>
                    <td className="text-end">{money(line.prior_unclosed_cents)}</td>
                    <td className="text-end">{money(line.carried_forward_cents)}</td>
                    <td className="text-end">{money(line.paid_cents)}</td>
                    <td className="text-end">{money(line.net_owed_cents)}</td>
                    <td>{line.paid_status}</td>
                  </tr>
                ))}
                {!detail.lines?.length && <tr><td colSpan="8" className="text-muted">No sponsor balances for this month.</td></tr>}
              </tbody>
            </table>
          </div>
          <p className="small mb-3">Credits from months not yet approved roll into this close.</p>
          {preview && (
            <div className="alert alert-info">
              Preview only. External call: {String(preview.external_call)}. Flag: {String(preview.payouts_enabled)}.
              <ul className="mb-0">
                {(preview.rows || []).map((row) => (
                  <li key={row.sponsor_org_id}>{row.sponsor_name}: {money(row.amount_cents)}</li>
                ))}
                {!preview.rows?.length && <li>Nothing would be paid.</li>}
              </ul>
            </div>
          )}
          {canManage && detail.status !== 'draft' && (
            <form className="row g-2 align-items-end" onSubmit={(event) => {
              event.preventDefault();
              act(`/commissions/closes/${detail.id}/payments`, {
                sponsor_org_id: Number(pay.sponsor_org_id),
                amount_cents: Number(pay.amount_cents),
                paid_on: pay.paid_on,
                method: pay.method,
                reference: pay.reference || null,
              });
            }}>
              <div className="col-md-3">
                <label className="form-label">Sponsor</label>
                <select className="form-select" value={pay.sponsor_org_id} onChange={(event) => setPay({ ...pay, sponsor_org_id: event.target.value })} required>
                  <option value="">Choose</option>
                  {(detail.lines || []).map((line) => (
                    <option key={line.sponsor_org_id} value={line.sponsor_org_id}>{line.sponsor_name}</option>
                  ))}
                </select>
              </div>
              <div className="col-md-2">
                <label className="form-label">Amount (cents)</label>
                <input className="form-control" value={pay.amount_cents} onChange={(event) => setPay({ ...pay, amount_cents: event.target.value })} required />
              </div>
              <div className="col-md-2">
                <label className="form-label">Paid on</label>
                <input className="form-control" type="date" value={pay.paid_on} onChange={(event) => setPay({ ...pay, paid_on: event.target.value })} required />
              </div>
              <div className="col-md-2">
                <label className="form-label">Method</label>
                <select className="form-select" value={pay.method} onChange={(event) => setPay({ ...pay, method: event.target.value })}>
                  <option value="check">Check</option>
                  <option value="ACH">ACH</option>
                  <option value="other">Other</option>
                </select>
              </div>
              <div className="col-md-2">
                <label className="form-label">Reference</label>
                <input className="form-control" value={pay.reference} onChange={(event) => setPay({ ...pay, reference: event.target.value })} placeholder="Check number" />
              </div>
              <div className="col-md-1">
                <button className="btn btn-primary" type="submit" disabled={busy}>Mark paid</button>
              </div>
            </form>
          )}
        </div></div>
      )}

      <div className="card"><div className="card-body">
        <div className="d-flex flex-wrap justify-content-between gap-2 mb-2">
          <h6 className="mb-0">Reports</h6>
          <div className="d-flex flex-wrap gap-2">
            {[
              ['statement', 'Statement'],
              ['new', 'New memberships'],
              ['renewals', 'Renewals'],
              ['active', 'Active members'],
              ['totals', 'KC total'],
            ].map(([key, label]) => (
              <button key={key} type="button" className={`btn btn-sm ${report === key ? 'btn-primary' : 'btn-outline-secondary'}`} onClick={() => setReport(key)}>{label}</button>
            ))}
            <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => downloadCsv(`/commissions/reports/${report}`, { period }, `commissions-${report}-${period}.csv`)}>CSV</button>
          </div>
        </div>
        <table className={`table table-sm ${report === 'statement' ? 'mb-2' : 'mb-0'}`}>
          <thead>
            <tr>
              {report === 'statement' && <><th>Sponsor</th><th className="text-end">Earned</th><th className="text-end">Clawbacks</th><th className="text-end" style={{ verticalAlign: 'middle' }}><EarlierMonthsColumnTitle /></th><th className="text-end">Net owed</th><th>Paid</th></>}
              {(report === 'new' || report === 'renewals') && <><th>Period</th><th>Sponsor</th><th className="text-end">Members</th></>}
              {(report === 'active' || report === 'totals') && <><th>Scope</th><th>Sponsor</th><th>Tier</th><th className="text-end">Active</th></>}
            </tr>
          </thead>
          <tbody>
            {reportRows.map((row, index) => (
              <tr key={`${row.sponsor_org_id || row.scope || 'row'}-${row.period || ''}-${index}`}>
                {report === 'statement' && (
                  <>
                    <td>{row.sponsor_name}</td>
                    <td className="text-end">{money(row.earned_cents)}</td>
                    <td className="text-end">{money(row.clawback_cents)}</td>
                    <td className="text-end">{money(row.prior_unclosed_cents)}</td>
                    <td className="text-end">{money(row.net_owed_cents)}</td>
                    <td>{row.paid_status}</td>
                  </>
                )}
                {(report === 'new' || report === 'renewals') && (
                  <>
                    <td>{row.period}</td>
                    <td>{row.sponsor_name}</td>
                    <td className="text-end">{row.member_count}</td>
                  </>
                )}
                {(report === 'active' || report === 'totals') && (
                  <>
                    <td>{row.scope || ''}</td>
                    <td>{row.sponsor_name || ''}</td>
                    <td>{row.tier_name || ''}</td>
                    <td className="text-end">{row.active_count}</td>
                  </>
                )}
              </tr>
            ))}
            {!reportRows.length && <tr><td colSpan="5" className="text-muted">Nothing for {period}.</td></tr>}
          </tbody>
        </table>
        {report === 'statement' && (
          <p className="small mb-0">Credits from months not yet approved roll into this close.</p>
        )}
      </div></div>
    </div>
  );
}
