import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { parseApiError } from '../utils/apiError.js';

export function sponsorSlugFromSignupPath(path) {
  const match = String(path || '').match(/[?&]partner=([^&]+)/);
  if (!match) return '';
  try { return decodeURIComponent(match[1]); } catch (_err) { return match[1]; }
}

export function useSponsorFollows({ active }) {
  const { user, impersonating } = useAuth();
  const isPortal = !!user?.roles?.includes('portal');
  const viewAs = !!impersonating?.portal_view_as;
  const [rows, setRows] = useState([]);
  const [homeOrg, setHomeOrg] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!active || !isPortal || viewAs) {
      setReady(true);
      return undefined;
    }
    let cancelled = false;
    setReady(false);
    api.get('/portal/follows', { params: { pageSize: 500 } })
      .then(({ data }) => {
        if (cancelled) return;
        setRows(Array.isArray(data?.rows) ? data.rows : []);
        setHomeOrg(data?.home_org || null);
      })
      .catch(() => {
        if (cancelled) return;
        setRows([]);
        setHomeOrg(null);
      })
      .finally(() => { if (!cancelled) setReady(true); });
    return () => { cancelled = true; };
  }, [active, isPortal, viewAs]);

  function isFollowing(slug) {
    return rows.some((row) => row.slug === slug);
  }

  async function follow(slug) {
    const { data } = await api.post('/portal/follows', { slug });
    setRows((prev) => (
      prev.some((row) => row.slug === data.slug)
        ? prev
        : [...prev, { name: data.name, slug: data.slug, city: null, logo_url: null }]
    ));
    return data;
  }

  async function unfollow(slug) {
    await api.delete(`/portal/follows/${encodeURIComponent(slug)}`);
    setRows((prev) => prev.filter((row) => row.slug !== slug));
  }

  return { rows, homeOrg, ready, isPortal, viewAs, isFollowing, follow, unfollow };
}

export function SponsorFollowButton({ slug, follows, className }) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!slug || !follows?.ready || !follows.isPortal || follows.viewAs) return null;
  if (follows.homeOrg?.slug && follows.homeOrg.slug === slug) {
    return <span className="bx-sponsors__home">Your Home Org</span>;
  }
  const following = follows.isFollowing(slug);

  async function toggle() {
    setErr('');
    setBusy(true);
    try {
      if (following) await follows.unfollow(slug);
      else await follows.follow(slug);
    } catch (error) {
      setErr(parseApiError(error, 'Could not update follow'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span>
      <button type="button" className={className || 'btn btn-sm btn-outline-secondary'} disabled={busy} onClick={toggle}>
        {following ? 'Unfollow' : 'Follow'}
      </button>
      {err && <span className="bx-sponsors__follow-note d-block">{err}</span>}
    </span>
  );
}

export function SponsorFollowPanel({ active }) {
  const follows = useSponsorFollows({ active });
  if (!active || !follows.isPortal || follows.viewAs) return null;

  return (
    <div className="card mb-3">
      <div className="card-body">
        <small className="text-muted text-uppercase fw-bold">Following</small>
        <p className="small text-muted mb-2">
          Following a public sponsor adds their posts to your feed. It does not change your Home Org, and that organization does not see your name or contact details.
          {follows.homeOrg?.name ? ` Your sponsor is ${follows.homeOrg.name}.` : ''}
        </p>
        {!follows.ready && <div className="small text-muted">Loading…</div>}
        {follows.ready && follows.rows.length === 0 && <div className="small text-muted">You are not following any other sponsors yet. Use Follow on the Sponsors page.</div>}
        <ul className="list-unstyled mb-0">
          {follows.rows.map((row) => (
            <li key={row.slug} className="d-flex justify-content-between align-items-center gap-2 py-1">
              <span>
                <span className="fw-semibold">{row.name}</span>
                {row.city ? <span className="small text-muted"> · {row.city}</span> : null}
              </span>
              <SponsorFollowButton slug={row.slug} follows={follows} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
