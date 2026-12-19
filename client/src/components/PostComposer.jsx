import { useState } from 'react';
import api from '../api/client.js';
import { parseApiError } from '../utils/apiError.js';
import { formatCentralInput } from '../utils/date.js';

export const POST_TYPE_OPTIONS = [
  { value: 'prayer', label: 'Prayer' },
  { value: 'class', label: 'Class' },
  { value: 'announcement', label: 'Announcement' },
  { value: 'event', label: 'Event' },
];

export const POST_TYPE_PLURALS = {
  prayer: 'Prayers',
  class: 'Classes',
  announcement: 'Announcements',
  event: 'Events',
  prayer_request: 'Prayer requests',
};

const IMAGE_MAX = 8 * 1024 * 1024;

export function postTypeLabel(type) {
  if (type === 'prayer_request') return 'Prayer request';
  return POST_TYPE_OPTIONS.find((item) => item.value === type)?.label || type || 'Post';
}

export function postTypePlural(type) {
  return POST_TYPE_PLURALS[type] || postTypeLabel(type);
}

export function safeHttpHref(url) {
  if (!url || typeof url !== 'string') return '';
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.href;
  } catch (_err) {
    return '';
  }
}

export function safePostHref(url) {
  return safeHttpHref(url);
}

export function PostLink({ url }) {
  const href = safeHttpHref(url);
  if (!href) return null;
  return <a href={href} target="_blank" rel="noopener noreferrer">{href}</a>;
}

export default function PostComposer({
  initial,
  imageUploadPath,
  submitLabel,
  onSubmit,
  onCancel,
  allowMembersOnly = false,
}) {
  const [type, setType] = useState(initial?.type || 'announcement');
  const [title, setTitle] = useState(initial?.title || '');
  const [body, setBody] = useState(initial?.body || '');
  const [linkUrl, setLinkUrl] = useState(initial?.link_url || '');
  const [starts, setStarts] = useState(formatCentralInput(initial?.event_starts_at));
  const [ends, setEnds] = useState(formatCentralInput(initial?.event_ends_at));
  const [location, setLocation] = useState(initial?.event_location || '');
  const [membersOnly, setMembersOnly] = useState(!!initial?.members_only);
  const [file, setFile] = useState(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [err, setErr] = useState('');
  const [working, setWorking] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setErr('');
    if (!title.trim()) {
      setErr('Title is required.');
      return;
    }
    if (type === 'event' && !starts) {
      setErr('Event start is required. Enter it in Central Time.');
      return;
    }
    if (file && file.size > IMAGE_MAX) {
      setErr('Image must be 8 MB or smaller.');
      return;
    }
    setWorking(true);
    try {
      const payload = {
        type,
        title: title.trim(),
        body,
        link_url: linkUrl.trim() || null,
        event_starts_at: type === 'event' ? starts : null,
        event_ends_at: type === 'event' ? (ends || null) : null,
        event_location: type === 'event' ? (location.trim() || null) : null,
        members_only: type === 'class' && allowMembersOnly ? membersOnly : false,
      };
      if (file) {
        const form = new FormData();
        form.append('image', file);
        const { data } = await api.post(imageUploadPath, form);
        payload.image_url = data.image_url;
      } else if (removeImage) {
        payload.image_url = null;
      }
      await onSubmit(payload);
    } catch (error) {
      setErr(parseApiError(error, 'Could not save the post'));
    } finally {
      setWorking(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="border rounded p-3 mb-3">
      {err && <div className="alert alert-danger py-2">{err}</div>}
      <div className="row g-2">
        <div className="col-md-4">
          <label className="form-label small mb-1">Type</label>
          <select className="form-select" value={type} onChange={(e) => setType(e.target.value)}>
            {POST_TYPE_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
          </select>
        </div>
        <div className="col-md-8">
          <label className="form-label small mb-1">Title</label>
          <input className="form-control" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="col-12">
          <label className="form-label small mb-1">Body</label>
          <textarea className="form-control" rows={5} value={body} maxLength={8000} onChange={(e) => setBody(e.target.value)} />
        </div>
        {type === 'event' && (
          <>
            <div className="col-md-4">
              <label className="form-label small mb-1">Starts (Central Time)</label>
              <input className="form-control" type="datetime-local" required value={starts} onChange={(e) => setStarts(e.target.value)} />
            </div>
            <div className="col-md-4">
              <label className="form-label small mb-1">Ends (Central Time, optional)</label>
              <input className="form-control" type="datetime-local" value={ends} onChange={(e) => setEnds(e.target.value)} />
            </div>
            <div className="col-md-4">
              <label className="form-label small mb-1">Location (optional)</label>
              <input className="form-control" maxLength={255} value={location} onChange={(e) => setLocation(e.target.value)} />
            </div>
          </>
        )}
        {type === 'class' && allowMembersOnly && (
          <div className="col-12">
            <label className="form-check">
              <input className="form-check-input" type="checkbox" checked={membersOnly} onChange={(e) => setMembersOnly(e.target.checked)} />
              <span className="form-check-label">Home Org members only</span>
            </label>
            <div className="small text-muted">Followers will not see this class. It stays on the feed for members whose Home Org is yours.</div>
          </div>
        )}
        <div className="col-md-7">
          <label className="form-label small mb-1">Link (optional)</label>
          <input className="form-control" value={linkUrl} placeholder="https:// video, course, or event link" onChange={(e) => setLinkUrl(e.target.value)} />
        </div>
        <div className="col-md-5">
          <label className="form-label small mb-1">Image (optional, JPEG PNG WEBP GIF, 8 MB)</label>
          <input
            className="form-control"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            onChange={(e) => { setFile(e.target.files?.[0] || null); setRemoveImage(false); }}
          />
          {initial?.image_url && !file && !removeImage && (
            <button type="button" className="btn btn-link btn-sm px-0" onClick={() => setRemoveImage(true)}>Remove current image</button>
          )}
          {removeImage && <div className="small text-muted">The image will be removed when you save.</div>}
        </div>
      </div>
      <div className="d-flex gap-2 mt-3">
        <button type="submit" className="btn btn-primary" disabled={working}>{working ? 'Saving…' : (submitLabel || 'Publish')}</button>
        {onCancel && <button type="button" className="btn btn-light" disabled={working} onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}
