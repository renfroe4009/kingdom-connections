import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { formatCentralTime } from '../utils/date.js';

function when(row) {
  if (row.status === 'completed' && row.completed_at) return `Completed ${formatCentralTime(row.completed_at)}`;
  if (row.started_at) return `Started ${formatCentralTime(row.started_at)}`;
  return row.status === 'completed' ? 'Completed' : 'Started';
}

export default function MyLearning({ variant = 'card' }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');

  function load() {
    return api.get('/portal/learning')
      .then(({ data: body }) => setData(body))
      .catch((error) => {
        if (error?.response?.status === 404) {
          setData(null);
          return;
        }
        setErr(parseApiError(error, 'Could not load your learning'));
      });
  }

  useEffect(() => {
    let cancelled = false;
    api.get('/portal/learning')
      .then(({ data: body }) => { if (!cancelled) setData(body); })
      .catch((error) => {
        if (cancelled || error?.response?.status === 404) return;
        setErr(parseApiError(error, 'Could not load your learning'));
      });
    function refresh() { if (!cancelled) load(); }
    window.addEventListener('kc-learning-changed', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('kc-learning-changed', refresh);
    };
  }, []);

  if (!data && !err) return null;

  const classes = data?.classes || [];
  const badges = data?.badges || [];
  const body = (
    <>
      <div className="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-2">
        <div>
          <small className="text-muted text-uppercase fw-bold">My learning</small>
          <div className="small text-muted">Classes you have started or completed. Times are Central.</div>
        </div>
        <div className="text-end">
          <div className="fs-4 fw-bolder mb-0">{data?.badge_count || 0}</div>
          <div className="small text-muted">Badges</div>
        </div>
      </div>
      {err && <div className="alert alert-danger py-2">{err}</div>}
      {badges.length > 0 && (
        <div className="d-flex flex-wrap gap-2 mb-3">
          {badges.map((badge) => (
            <span key={badge.key} className="badge bg-light text-dark border" title={formatCentralTime(badge.earned_at)}>
              {badge.label}
            </span>
          ))}
        </div>
      )}
      {classes.length === 0 && <div className="small text-muted">You have not started a class yet. Mark one Started or Completed on the feed.</div>}
      {classes.map((row) => (
        <div key={row.post_id} className="border-top py-2">
          <div className="fw-semibold">{row.title}</div>
          <div className="small text-muted">{row.source_name} · {when(row)}</div>
        </div>
      ))}
      {variant === 'card' && (
        <Link to="/portal/learning" className="small d-inline-block mt-2">Open learning →</Link>
      )}
    </>
  );

  if (variant === 'card') return <div className="card mb-3"><div className="card-body">{body}</div></div>;
  return <div className="mb-4">{body}</div>;
}
