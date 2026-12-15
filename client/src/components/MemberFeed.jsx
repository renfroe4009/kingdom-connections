import { useEffect, useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { fetchHomeOrgEnabled } from '../utils/homeOrgFlag.js';
import { formatCentralTime } from '../utils/date.js';
import { toast } from './Toast.jsx';
import { sponsorImageSrc } from './SponsorCard.jsx';
import { POST_TYPE_OPTIONS, postTypeLabel, postTypePlural, PostLink } from './PostComposer.jsx';
import ReportButton from './ReportButton.jsx';

const FILTERS = [
  { value: '', label: 'All' },
  ...POST_TYPE_OPTIONS.map((item) => ({ value: item.value, label: postTypePlural(item.value) })),
  { value: 'prayer_request', label: postTypePlural('prayer_request') },
];

function commentStatusLabel(status) {
  if (status === 'pending') return 'Waiting for approval';
  if (status === 'rejected') return 'Not approved';
  return '';
}

function prayerStatusLabel(row) {
  if (row.kc_hidden) return 'Hidden by Kingdom Connections';
  if (row.status === 'pending') return 'Waiting for approval';
  if (row.status === 'rejected') return 'Not approved';
  if (row.visibility === 'org_feed') return 'On your Home Org feed';
  return 'Visible to your organization admins';
}

function CommentThread({ postId, readOnly, onCount }) {
  const [rows, setRows] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [nextCursor, setNextCursor] = useState(null);
  const [body, setBody] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const params = { limit: 5 };
    if (cursor) params.cursor = cursor;
    api.get(`/portal/posts/${postId}/comments`, { params })
      .then(({ data }) => {
        if (cancelled) return;
        const page = Array.isArray(data?.rows) ? data.rows : [];
        setRows((prev) => (cursor ? prev.concat(page) : page));
        setNextCursor(data?.next_cursor || null);
      })
      .catch((error) => { if (!cancelled) setErr(parseApiError(error, 'Could not load comments')); });
    return () => { cancelled = true; };
  }, [postId, cursor]);

  async function submit(event) {
    event.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const { data } = await api.post(`/portal/posts/${postId}/comments`, { body });
      const comment = data.comment;
      setRows((prev) => [comment, ...prev.filter((row) => row.id !== comment.id)]);
      setBody('');
      if (comment.status === 'published') onCount(1);
      else toast('Submitted for an organization admin to approve', 'success');
    } catch (error) {
      setErr(parseApiError(error, 'Could not add that comment'));
    } finally {
      setBusy(false);
    }
  }

  async function remove(row) {
    setErr('');
    try {
      await api.delete(`/portal/posts/${postId}/comments/${row.id}`);
      setRows((prev) => prev.filter((item) => item.id !== row.id));
      if (row.status === 'published') onCount(-1);
    } catch (error) {
      setErr(parseApiError(error, 'Could not delete that comment'));
    }
  }

  return (
    <div className="mt-2">
      {err && <div className="alert alert-danger py-2">{err}</div>}
      {rows.map((row) => {
        const label = commentStatusLabel(row.status);
        return (
          <div key={row.id} className="border-top py-2">
            <div className="d-flex justify-content-between gap-2">
              <span className="small fw-semibold">{row.author_name || 'Member'}</span>
              <span className="small text-muted">{formatCentralTime(row.created_at)}</span>
            </div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{row.body}</div>
            {label && <div className="small text-muted">{label}{row.review_note ? ` · ${row.review_note}` : ''}</div>}
            <div className="d-flex gap-3">
              {row.mine && !readOnly && (
                <button type="button" className="btn btn-sm btn-link px-0" onClick={() => remove(row)}>Delete</button>
              )}
              <ReportButton itemType="comment" itemId={row.id} readOnly={readOnly} />
            </div>
          </div>
        );
      })}
      {nextCursor && (
        <button type="button" className="btn btn-sm btn-light" onClick={() => setCursor(nextCursor)}>Show more</button>
      )}
      {!readOnly && (
        <form className="d-flex gap-2 mt-2" onSubmit={submit}>
          <input className="form-control" maxLength={1000} value={body} placeholder="Write a comment" onChange={(e) => setBody(e.target.value)} />
          <button className="btn btn-dark" type="submit" disabled={busy || !body.trim()}>{busy ? 'Sending…' : 'Comment'}</button>
        </form>
      )}
    </div>
  );
}

function PrayerBox({ readOnly, homeOrg, enabled }) {
  const [mine, setMine] = useState([]);
  const [body, setBody] = useState('');
  const [visibility, setVisibility] = useState('org_only');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  function loadMine() {
    return api.get('/portal/prayer-requests', { params: { page: 1, pageSize: 20 } })
      .then(({ data }) => setMine(data.rows || []))
      .catch(() => {});
  }

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    api.get('/portal/prayer-requests', { params: { page: 1, pageSize: 20 } })
      .then(({ data }) => { if (!cancelled) setMine(data.rows || []); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [enabled]);

  async function submit(event) {
    event.preventDefault();
    setErr('');
    setBusy(true);
    try {
      await api.post('/portal/prayer-requests', { body, visibility });
      setBody('');
      setVisibility('org_only');
      toast('Prayer request submitted', 'success');
      await loadMine();
    } catch (error) {
      setErr(parseApiError(error, 'Could not submit that prayer request'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="border rounded p-3 mt-3">
      <div className="fw-semibold mb-1">Prayer request</div>
      {homeOrg === undefined && <div className="small text-muted">Loading…</div>}
      {homeOrg === null && <div className="alert alert-light py-2 mb-2">You need a Home Org before you can submit a prayer request.</div>}
      {homeOrg && !readOnly && (
        <form onSubmit={submit}>
          <p className="small text-muted">Org only is the default. Organization admins of {homeOrg.name || 'your Home Org'} can see it. Sharing puts it on that Home Org feed after moderation.</p>
          <textarea className="form-control mb-2" rows={3} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What can we pray for?" />
          <div className="d-flex flex-wrap gap-2">
            <select className="form-select" style={{ maxWidth: 280 }} value={visibility} onChange={(e) => setVisibility(e.target.value)}>
              <option value="org_only">Org only</option>
              <option value="org_feed">Share to org feed</option>
            </select>
            <button className="btn btn-dark" type="submit" disabled={busy || !body.trim()}>{busy ? 'Sending…' : 'Submit'}</button>
          </div>
        </form>
      )}
      {err && <div className="alert alert-danger py-2 mt-2">{err}</div>}
      {mine.length > 0 && <div className="small text-uppercase text-muted mt-3">Your requests</div>}
      {mine.map((row) => (
        <div key={row.id} className="border-top py-2">
          <div className="small text-muted">{formatCentralTime(row.created_at)} · {prayerStatusLabel(row)}</div>
          <div style={{ whiteSpace: 'pre-wrap' }}>{row.body}</div>
          {row.review_note && <div className="small text-muted">{row.review_note}</div>}
        </div>
      ))}
    </div>
  );
}

export default function MemberFeed({ readOnly = false }) {
  const [enabled, setEnabled] = useState(null);
  const [type, setType] = useState('');
  const [cursor, setCursor] = useState(null);
  const [rows, setRows] = useState([]);
  const [nextCursor, setNextCursor] = useState(null);
  const [homeOrg, setHomeOrg] = useState(undefined);
  const [openId, setOpenId] = useState(null);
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
        if (!cursor) setHomeOrg(data?.home_org || null);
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
    setOpenId(null);
    setType(next);
  }

  function setAmen(item) {
    api.post(`/portal/posts/${item.id}/amen`, {})
      .then(({ data }) => {
        setRows((prev) => prev.map((row) => (
          row.id === item.id && row.item_kind !== 'prayer_request'
            ? { ...row, amened: !!data.amened, amen_count: Number(data.amen_count || 0) }
            : row
        )));
      })
      .catch((error) => setErr(parseApiError(error, 'Could not update Amen')));
  }

  function setProgress(item, status) {
    const next = item.progress === status ? (status === 'completed' ? 'started' : null) : status;
    api.post(`/portal/posts/${item.id}/progress`, { status: next })
      .then(({ data }) => {
        setRows((prev) => prev.map((row) => (
          row.id === item.id && row.type === 'class'
            ? { ...row, progress: data.status, progress_completed_at: data.completed_at }
            : row
        )));
        window.dispatchEvent(new CustomEvent('kc-learning-changed'));
      })
      .catch((error) => setErr(parseApiError(error, 'Could not update progress')));
  }

  function setRsvp(item, response) {
    const next = item.rsvp === response ? null : response;
    api.post(`/portal/posts/${item.id}/rsvp`, { response: next })
      .then(({ data }) => {
        setRows((prev) => prev.map((row) => (
          row.id === item.id && row.type === 'event'
            ? { ...row, rsvp: data.response, rsvp_counts: data.counts }
            : row
        )));
      })
      .catch((error) => setErr(parseApiError(error, 'Could not update RSVP')));
  }

  function bumpComments(postId, delta) {
    setRows((prev) => prev.map((row) => (
      row.id === postId && row.item_kind !== 'prayer_request'
        ? { ...row, comment_count: Math.max(0, Number(row.comment_count || 0) + delta) }
        : row
    )));
  }

  return (
    <div className="card mb-3">
      <div className="card-body">
        <div className="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-3">
          <div>
            <small className="text-muted text-uppercase fw-bold">Feed</small>
            <div className="small text-muted">Your sponsor, Kingdom Connections, and sponsors you follow. Newest first. Times are Central.</div>
          </div>
          <div className="btn-group flex-wrap">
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
          const prayer = item.item_kind === 'prayer_request' || item.type === 'prayer_request';
          const image = item.image_url ? sponsorImageSrc(item.image_url) : '';
          const key = `${item.item_kind || 'post'}-${item.id}`;
          return (
            <article key={key} className="border rounded p-3 mb-3">
              <div className="d-flex justify-content-between gap-2 mb-1">
                <span className="small fw-semibold">
                  {item.source?.name || 'Organization'}
                  {item.source?.credit && <span className="fw-normal text-muted"> · {item.source.credit}</span>}
                </span>
                <span className="badge bg-light text-dark">{postTypeLabel(item.type)}</span>
              </div>
              <h4 className="h5 mb-1">{item.title}</h4>
              {prayer && item.author_name && <div className="small text-muted">{item.author_name}</div>}
              {item.published_at && <div className="small text-muted mb-2">{formatCentralTime(item.published_at)}</div>}
              {image && <img className="kc-feed-card__image" src={image} alt="" />}
              {item.body && <p className="mb-2" style={{ whiteSpace: 'pre-wrap' }}>{item.body}</p>}
              <PostLink url={item.link_url} />
              {item.type === 'event' && (
                <div className="small mb-2">
                  {item.event_past && <span className="badge bg-secondary me-2">Past</span>}
                  {item.event_starts_at && <span>{formatCentralTime(item.event_starts_at)}</span>}
                  {item.event_ends_at && <span> – {formatCentralTime(item.event_ends_at)}</span>}
                  {item.event_location && <span> · {item.event_location}</span>}
                  <div className="text-muted">
                    Yes {item.rsvp_counts?.yes || 0} · Maybe {item.rsvp_counts?.maybe || 0} · No {item.rsvp_counts?.no || 0}
                    {item.rsvp ? ` · You said ${item.rsvp}` : ''}
                  </div>
                  {item.event_past ? (
                    <div className="text-muted">RSVP is closed.</div>
                  ) : (
                    <div className="btn-group mt-1">
                      {['yes', 'maybe', 'no'].map((choice) => (
                        <button
                          key={choice}
                          type="button"
                          className={'btn btn-sm text-capitalize ' + (item.rsvp === choice ? 'btn-dark' : 'btn-light')}
                          disabled={readOnly}
                          onClick={() => setRsvp(item, choice)}
                        >
                          {choice}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {item.type === 'class' && (
                <div className="d-flex flex-wrap gap-2 align-items-center mb-2">
                  <button
                    type="button"
                    className={'btn btn-sm ' + (item.progress === 'started' ? 'btn-dark' : 'btn-light')}
                    disabled={readOnly}
                    onClick={() => setProgress(item, 'started')}
                  >
                    Started
                  </button>
                  <button
                    type="button"
                    className={'btn btn-sm ' + (item.progress === 'completed' ? 'btn-dark' : 'btn-light')}
                    disabled={readOnly}
                    onClick={() => setProgress(item, 'completed')}
                  >
                    Completed
                  </button>
                  {item.progress === 'completed' && item.progress_completed_at && (
                    <span className="small text-muted">{formatCentralTime(item.progress_completed_at)}</span>
                  )}
                </div>
              )}
              {!prayer && (
                <div className="d-flex flex-wrap gap-2 mt-2">
                  <button
                    type="button"
                    className={'btn btn-sm ' + (item.amened ? 'btn-dark' : 'btn-light')}
                    disabled={readOnly}
                    onClick={() => setAmen(item)}
                  >
                    {item.amened ? 'You said Amen' : 'Amen'} · {item.amen_count || 0}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-light"
                    onClick={() => setOpenId(openId === key ? null : key)}
                  >
                    Comments ({item.comment_count || 0})
                  </button>
                  <ReportButton itemType="post" itemId={item.id} readOnly={readOnly} />
                </div>
              )}
              {prayer && <ReportButton itemType="prayer_request" itemId={item.id} readOnly={readOnly} />}
              {!prayer && openId === key && (
                <CommentThread postId={item.id} readOnly={readOnly} onCount={(delta) => bumpComments(item.id, delta)} />
              )}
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
        <PrayerBox readOnly={readOnly} homeOrg={homeOrg} enabled={!!enabled} />
      </div>
    </div>
  );
}
