import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/client.js';
import PageHeader from '../../components/PageHeader.jsx';
import BulkActionBar from '../components/BulkActionBar.jsx';
import { useAuth } from '../../auth/AuthContext.jsx';
import { wontRenew } from '../../utils/membershipTerms.js';
import { formatDateOnly } from '../../utils/date.js';
import { fetchHomeOrgEnabled } from '../../utils/homeOrgFlag.js';

const STATUS_TONE = { active: 'success', paused: 'warning', canceled: 'secondary', completed: 'secondary' };

function fmtMoney(n) {
  return `$${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function csvCell(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export default function MembersList() {
  const { can } = useAuth();
  const [rows, setRows] = useState([]);
  const [summary, setSummary] = useState(null);
  const [tiers, setTiers] = useState([]);
  const [tierId, setTierId] = useState('');
  const [status, setStatus] = useState('');
  const [homeOrgOn, setHomeOrgOn] = useState(false);
  const [sponsor, setSponsor] = useState('');
  const [partners, setPartners] = useState([]);
  const [selectedIds, setSelectedIds] = useState(new Set());

  async function load() {
    const params = {};
    if (tierId) params.tier_id = tierId;
    if (status) params.status = status;
    if (homeOrgOn && sponsor) params.sponsor = sponsor;
    const { data } = await api.get('/membership/admin', { params });
    setRows(data.rows);
    setSelectedIds(new Set());
  }
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [tierId, status, homeOrgOn, sponsor]);
  useEffect(() => {
    fetchHomeOrgEnabled().then((flag) => {
      setHomeOrgOn(flag.enabled);
      if (!flag.enabled) return;
      api.get('/partners/options').then((r) => setPartners(r.data?.rows || [])).catch(() => {});
    });
  }, []);
  useEffect(() => {
    api.get('/membership/admin/summary').then((r) => setSummary(r.data)).catch(() => {});
    api.get('/membership/admin/tiers').then((r) => setTiers(r.data)).catch(() => {});
  }, []);

  const canBulk = homeOrgOn && can('partners.write');

  function toggleRow(id) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function exportCsv() {
    const header = ['Member', 'Email', 'Tier', 'Price', 'Status', 'Next Renewal', 'Sponsor'];
    const lines = [header.join(',')];
    rows.forEach((m) => {
      lines.push([
        m.contact_name || m.organization_name || '',
        m.contact_email || '',
        m.tier_name || '',
        m.price ?? '',
        m.status || '',
        wontRenew(m) ? (m.end_date || '') : (m.next_run_date || ''),
        m.sponsor_name || 'Kingdom Direct',
      ].map(csvCell).join(','));
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'members.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  const colSpan = 5 + (homeOrgOn ? 1 : 0) + (canBulk ? 1 : 0);

  return (
    <div>
      <PageHeader title="Members" subtitle="Active and past memberships"
        actions={<>
          {homeOrgOn && (
            <button className="btn btn-light me-2" onClick={exportCsv} type="button">Export</button>
          )}
          <Link to="/admin/membership/tiers" className="btn btn-light">
            <iconify-icon icon="solar:medal-ribbons-star-line-duotone" class="me-1"></iconify-icon> Manage Tiers
          </Link>
        </>} />

      {summary && (
        <div className="row g-3 mb-3">
          <div className="col-md-3">
            <div className="card"><div className="card-body">
              <div className="text-muted small">Active Members</div>
              <div className="fs-4 fw-bold">{summary.totals.active_count}</div>
            </div></div>
          </div>
          <div className="col-md-3">
            <div className="card"><div className="card-body">
              <div className="text-muted small">Annualized Revenue (est.)</div>
              <div className="fs-4 fw-bold">{fmtMoney(summary.annualRevenue)}</div>
            </div></div>
          </div>
          <div className="col-md-6">
            <div className="card"><div className="card-body">
              <div className="text-muted small mb-1">By Tier</div>
              {summary.byTier.length ? summary.byTier.map((t) => (
                <div key={t.tier_name} className="d-flex justify-content-between small">
                  <span>{t.tier_name}</span><strong>{t.member_count} members</strong>
                </div>
              )) : <div className="text-muted small">No tiers yet.</div>}
            </div></div>
          </div>
          {summary.by_sponsor && (
            <div className="col-md-6">
              <div className="card"><div className="card-body">
                <div className="text-muted small mb-1">By Sponsor</div>
                {summary.by_sponsor.length ? summary.by_sponsor.map((s) => (
                  <div key={s.sponsor_org_id || 'direct'} className="d-flex justify-content-between small">
                    <span>{s.sponsor_name}</span><strong>{s.member_count}</strong>
                  </div>
                )) : <div className="text-muted small">No active members.</div>}
              </div></div>
            </div>
          )}
        </div>
      )}

      <div className="card">
        <div className="card-body">
          <div className="row g-2 mb-3">
            <div className="col-md-3">
              <select className="form-select" value={tierId} onChange={(e) => setTierId(e.target.value)}>
                <option value="">All tiers</option>
                {tiers.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </div>
            <div className="col-md-3">
              <select className="form-select" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="canceled">Canceled</option>
                <option value="completed">Completed</option>
              </select>
            </div>
            {homeOrgOn && (
              <div className="col-md-3">
                <select className="form-select" value={sponsor} onChange={(e) => setSponsor(e.target.value)}>
                  <option value="">All sponsors</option>
                  <option value="direct">Kingdom Direct</option>
                  {partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
            )}
          </div>
          {canBulk && (
            <BulkActionBar
              entityType="contact"
              selectedIds={selectedIds}
              onClear={() => setSelectedIds(new Set())}
              onApplied={load}
              showHomeOrg
              onlyHomeOrg
            />
          )}

          <div className="table-responsive">
            <table className="table table-hover align-middle mb-0">
              <thead>
                <tr>
                  {canBulk && <th style={{ width: 32 }}></th>}
                  <th>Member</th>
                  <th>Tier</th>
                  <th className="text-end">Price</th>
                  <th>Status</th>
                  <th>Next Renewal</th>
                  {homeOrgOn && <th>Sponsor</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.subscription_id}>
                    {canBulk && (
                      <td>
                        {m.contact_id ? (
                          <input type="checkbox" className="form-check-input" checked={selectedIds.has(m.contact_id)} onChange={() => toggleRow(m.contact_id)} />
                        ) : null}
                      </td>
                    )}
                    <td>
                      {m.contact_id
                        ? <Link to={`/admin/contacts/${m.contact_id}`}>{m.contact_name || m.contact_email}</Link>
                        : (m.organization_name || '—')}
                    </td>
                    <td>{m.tier_name}</td>
                    <td className="text-end fw-semibold">{fmtMoney(m.price)} {wontRenew(m) ? 'one-time' : `/ ${m.interval_unit}`}</td>
                    <td><span className={`badge bg-${STATUS_TONE[m.status] || 'secondary'}-subtle text-${STATUS_TONE[m.status] || 'secondary'}`}>{m.status}</span></td>
                    <td>{wontRenew(m) ? `Ends ${formatDateOnly(m.end_date)}` : (m.next_run_date ? formatDateOnly(m.next_run_date) : '—')}</td>
                    {homeOrgOn && <td>{m.sponsor_name || 'Kingdom Direct'}</td>}
                  </tr>
                ))}
                {rows.length === 0 && <tr><td colSpan={colSpan}><div className="empty-state">No members yet.</div></td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
