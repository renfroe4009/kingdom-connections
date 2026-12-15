import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../api/client.js';
import { formatCentralTime } from '../utils/date.js';

export default function NotificationBell({ apiBase, readOnly = false }) {
  const nav = useNavigate();
  const box = useRef(null);
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [rows, setRows] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [unread, setUnread] = useState(0);

  function apply(data, append) {
    const page = Array.isArray(data?.rows) ? data.rows : [];
    setRows((prev) => (append ? prev.concat(page) : page));
    setCursor(data?.next_cursor || null);
    if (data?.unread_count != null) setUnread(Number(data.unread_count) || 0);
  }

  function load(nextCursor, append) {
    const params = { limit: 20 };
    if (nextCursor) params.cursor = nextCursor;
    return api.get(apiBase, { params })
      .then(({ data }) => apply(data, append))
      .catch((error) => {
        if (error?.response?.status === 404) setHidden(true);
      });
  }

  useEffect(() => {
    let cancelled = false;
    api.get(apiBase, { params: { limit: 20 } })
      .then(({ data }) => { if (!cancelled) apply(data, false); })
      .catch((error) => { if (!cancelled && error?.response?.status === 404) setHidden(true); });
    return () => { cancelled = true; };
  }, [apiBase]);

  useEffect(() => {
    function onDoc(event) {
      if (box.current && !box.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, []);

  async function markOne(row) {
    if (!readOnly && row.unread) {
      try {
        const { data } = await api.post(`${apiBase}/${row.id}/read`);
        setRows((prev) => prev.map((item) => (item.id === row.id ? { ...item, unread: false } : item)));
        if (data?.unread_count != null) setUnread(Number(data.unread_count) || 0);
      } catch (_err) { /* the link still opens */ }
    }
    setOpen(false);
    if (row.link_path) nav(row.link_path);
  }

  async function markAll() {
    if (readOnly) return;
    const { data } = await api.post(`${apiBase}/read-all`);
    setRows((prev) => prev.map((item) => ({ ...item, unread: false })));
    setUnread(Number(data?.unread_count) || 0);
  }

  if (hidden) return null;

  return (
    <div className="position-relative" ref={box}>
      <button
        type="button"
        className="btn btn-light btn-sm border position-relative d-flex align-items-center justify-content-center"
        style={{ width: 44, height: 44 }}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        onClick={() => { setOpen((value) => !value); if (!open) load(null, false); }}
      >
        <iconify-icon icon="solar:bell-line-duotone" class="fs-5"></iconify-icon>
        {unread > 0 && (
          <span className="position-absolute top-0 start-100 translate-middle badge rounded-pill bg-danger">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </button>
      {open && (
        <div className="dropdown-menu dropdown-menu-end shadow show p-0" style={{ minWidth: 320, maxWidth: 380, position: 'absolute', right: 0, top: '100%', zIndex: 1050 }}>
          <div className="d-flex justify-content-between align-items-center px-3 py-2 border-bottom">
            <span className="fw-semibold">Notifications</span>
            <button type="button" className="btn btn-sm btn-link" disabled={readOnly || unread === 0} onClick={markAll}>Mark all read</button>
          </div>
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            {rows.map((row) => (
              <button
                key={row.id}
                type="button"
                className={'dropdown-item text-wrap py-2' + (row.unread ? ' fw-semibold' : '')}
                onClick={() => markOne(row)}
              >
                <div>{row.title}</div>
                {row.body && <div className="small text-muted fw-normal">{row.body}</div>}
                <div className="small text-muted fw-normal">{formatCentralTime(row.created_at)}</div>
              </button>
            ))}
            {rows.length === 0 && <div className="px-3 py-3 small text-muted">No notifications.</div>}
          </div>
          {cursor && (
            <button type="button" className="dropdown-item text-center border-top" onClick={() => load(cursor, true)}>Load more</button>
          )}
        </div>
      )}
    </div>
  );
}
