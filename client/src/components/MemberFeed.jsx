import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { fetchHomeOrgEnabled } from '../utils/homeOrgFlag.js';
import { sponsorImageSrc } from './SponsorCard.jsx';
import { POST_TYPE_OPTIONS, postTypeLabel, safePostHref } from './PostComposer.jsx';

const FILTERS = [{ value: '', label: 'All' }, ...POST_TYPE_OPTIONS.map((item) => ({ value: item.value, label: `${item.label}s` }))];

function when(value) {
  if (!value) return '';
  return String(value).replace('T', ' ').slice(0, 16);
}

export default function MemberFeed() {
  const [enabled, setEnabled] = useState(null);
  const [type, setType] = useState('');
  const [cursor, setCursor] = useState(null);
  const [rows, setRows] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchHomeOrgEnabled()
      .then((row) => { if (!cancelled) setEnabled(!!row.enabled); })
      .catch(() => { if (!cancelled) setEnabled(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setLoading(true);
    const params = { limit: 20 };
    if (type) params.type = type;
    if (cursor) params.cursor = cursor;
    api.get('/portal/feed', { params })
      .then(({ data }) => {
        if (cancelled) return;
        const page = Array.isArray(data?.rows) ? data.rows : [];
        setRows((prev) => (cursor ? prev.concat(page) : page));
        setNextCursor(data?.next_cursor || null);
      })
      .catch((error) => {
        if (cancelled) return;
        if (error?.response?.status === 404) {
          setEnabled(false);
          return;
        }
        setErr(parseApiError(error, 'Could not load the feed'));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [enabled, type, cursor]);

  if (!enabled) return null;

  function chooseType(next) {
    if (next === type) return;
    setErr('');
    setRows([]);
    setNextCursor(null);
    setCursor(null);
    setType(next);
  }

  return (
    <div className="card mb-3">
      <div className="card-body">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
          <div>
            <small className="text-muted text-uppercase fw-bold">Feed</small>
            <div className="small text-muted">Your sponsor, Kingdom Connections, and sponsors you follow. Newest first.</div>
          </div>
          <div className="btn-group">
            {FILTERS.map((item) => (
              <button
                key={item.value || 'all'}
                type="button"
                className={'btn btn-sm ' + (type === item.value ? 'btn-dark' : 'btn-light')}
                onClick={() => chooseType(item.value)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
        {err && <div className="alert alert-danger py-2">{err}</div>}
        {rows.map((item) => {
          const href = safePostHref(item.link_url);
          const image = item.image_url ? sponsorImageSrc(item.image_url) : '';
          return (
            <article key={item.id} className="border rounded p-3 mb-3">
              <div className="d-flex justify-content-between gap-2 mb-1">
                <span className="small fw-semibold">{item.source?.name || 'Organization'}</span>
                <span className="badge bg-light text-dark">{postTypeLabel(item.type)}</span>
              </div>
              <h4 className="h5 mb-1">{item.title}</h4>
              {item.published_at && <div className="small text-muted mb-2">{when(item.published_at)}</div>}
              {image && <img className="kc-feed-card__image" src={image} alt="" />}
              {item.body && <p className="mb-2" style={{ whiteSpace: 'pre-wrap' }}>{item.body}</p>}
              {href && <a href={href} target={href.startsWith('/') ? undefined : '_blank'} rel="noreferrer">{item.link_url}</a>}
            </article>
          );
        })}
        {!loading && rows.length === 0 && <div className="empty-state">Nothing in this feed yet.</div>}
        {nextCursor && (
          <button type="button" className="btn btn-light" disabled={loading} onClick={() => setCursor(nextCursor)}>
            {loading ? 'Loading…' : 'Load more'}
          </button>
        )}
        {loading && rows.length === 0 && <div className="small text-muted">Loading…</div>}
      </div>
    </div>
  );
}
