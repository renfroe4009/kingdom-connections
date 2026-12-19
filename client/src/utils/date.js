// =============================================================================
// server/src/db.js configures the mysql2 pool with dateStrings: true, so
// DATETIME columns come back as raw strings like "2026-07-08 14:23:01" —
// no "T", no trailing "Z"/offset. That's a real UTC instant (the pool also
// sets timezone: 'Z'), but new Date("2026-07-08 14:23:01") doesn't know
// that — non-ISO strings without a zone get parsed as LOCAL time by the
// browser, silently shifting every timestamp by the viewer's UTC offset.
// Always go through parseServerDate() instead of new Date(str) directly for
// any timestamp that came from the API.
// =============================================================================
export function parseServerDate(dateStr) {
  if (!dateStr) return null;
  // Already has a zone (Z or +hh:mm) or is a proper ISO string with "T" — trust it.
  if (/[zZ]$|[+-]\d{2}:\d{2}$/.test(dateStr) || dateStr.includes('T')) {
    return new Date(dateStr);
  }
  // "YYYY-MM-DD HH:MM:SS" (MySQL's dateStrings format) — mark it as UTC.
  return new Date(dateStr.replace(' ', 'T') + 'Z');
}

// DATE columns (no time part) come back as a plain "YYYY-MM-DD". Parsed with
// new Date() that is UTC midnight, which shows as the previous day anywhere
// west of UTC — so format the calendar date itself instead.
export function formatDateOnly(dateStr) {
  if (!dateStr) return '';
  const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
  if (!y || !m || !d) return String(dateStr);
  return new Date(y, m - 1, d).toLocaleDateString();
}

const CENTRAL_TIME_ZONE = 'America/Chicago';

// Feed and prayer times are stored in UTC and shown in Central Time.
export function formatCentralTime(dateStr) {
  const dated = parseServerDate(dateStr);
  if (!dated || Number.isNaN(dated.getTime())) return '';
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone: CENTRAL_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(dated);
  const dayKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: CENTRAL_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  if (dayKey.format(dated) === dayKey.format(new Date())) return `Today, ${time} CT`;
  const date = new Intl.DateTimeFormat('en-US', {
    timeZone: CENTRAL_TIME_ZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(dated);
  return `${date}, ${time} CT`;
}

// datetime-local value in America/Chicago, for an event time the server stores in UTC.
export function formatCentralInput(dateStr) {
  const dated = parseServerDate(dateStr);
  if (!dated || Number.isNaN(dated.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: CENTRAL_TIME_ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(dated);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? '00' : map.hour;
  return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}`;
}

export function relativeTime(dateStr) {
  const d = parseServerDate(dateStr);
  if (!d) return '';
  const diff  = Date.now() - d.getTime();
  const mins  = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days  = Math.floor(diff / 86400000);
  if (mins  < 1)  return 'just now';
  if (mins  < 60) return `${mins}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (days  < 7)  return `${days}d ago`;
  return d.toLocaleDateString();
}
