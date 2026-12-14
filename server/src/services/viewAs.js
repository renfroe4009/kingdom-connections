// =============================================================================
// Portal "view as user" — read-only support session.
//
// Distinct from staff users.impersonate (a manager acting as a report, which
// can still change records). A portal view-as token loads the portal user
// and must not write, pay, or reveal full card/bank data.
// =============================================================================

const VIEW_AS_TTL = '15m';

const LAST4_KEYS = new Set(['last4', 'card_last4', 'account_last4', 'ach_last4']);
const ACCOUNT_KEYS = new Set([
  'account_number', 'bank_account', 'bank_account_number', 'card_number', 'pan',
  'full_account_number', 'acct',
]);
const EXPIRY_KEYS = new Set(['expiry', 'card_expiry', 'expiration', 'expiration_date', 'exp_date']);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function assertCanStartPortalViewAs(user) {
  if (!user) throw httpError(401, 'Unauthenticated');
  // Admin role only. Holding portal.impersonate is not enough for any other role.
  if (!user.roles?.includes('admin')) throw httpError(403, 'Forbidden');
}

function requestPath(req) {
  return String(req?.originalUrl || req?.url || '').split('?')[0];
}

function isViewAsStop(req) {
  if (!req || req.method !== 'POST') return false;
  const path = requestPath(req);
  return path === '/api/portal/view-as/stop' || path.endsWith('/portal/view-as/stop');
}

function isPortalViewAsWrite(req) {
  if (!req?.user?.portal_view_as) return false;
  if (isViewAsStop(req)) return false;
  const method = String(req.method || 'GET').toUpperCase();
  return method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS';
}

function formatLast4(value) {
  if (value == null || value === '') return value;
  const text = String(value);
  if (text.includes('•')) return text;
  const digits = text.replace(/\D/g, '');
  if (!digits) return null;
  return `•••• ${digits.slice(-4)}`;
}

function maskExpiry(value) {
  if (value == null || value === '') return value;
  const text = String(value).trim();
  const iso = text.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?/);
  if (iso) return `${iso[2]}/${iso[1]}`;
  const my = text.match(/^(\d{2})\/(\d{2}|\d{4})$/);
  if (my) return text;
  const compact = text.match(/^(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}/${compact[2]}`;
  return null;
}

function keyAction(key) {
  const k = String(key || '').toLowerCase();
  if (LAST4_KEYS.has(k)) return 'last4';
  if (ACCOUNT_KEYS.has(k)) return 'account';
  if (EXPIRY_KEYS.has(k)) return 'expiry';
  if (/routing|\baba\b|cvv|cvc|token|vault|secret|password|processor_response|profile_id|external_txn|external_auth|refund_txn/.test(k)) {
    return 'drop';
  }
  return null;
}

function maskPaymentPayload(value, depth = 0) {
  if (depth > 8 || value == null) return value;
  if (Array.isArray(value)) return value.map((item) => maskPaymentPayload(item, depth + 1));
  if (typeof value !== 'object') return value;
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    const action = keyAction(key);
    if (action === 'drop') continue;
    if (action === 'last4' || action === 'account') {
      out[key] = formatLast4(raw);
      continue;
    }
    if (action === 'expiry') {
      const masked = maskExpiry(raw);
      if (masked != null && masked !== '') out[key] = masked;
      continue;
    }
    out[key] = maskPaymentPayload(raw, depth + 1);
  }
  return out;
}

// Returns true when the response was already sent (write blocked).
function applyViewAsGuard(req, res) {
  if (!req?.user?.portal_view_as) return false;
  if (isPortalViewAsWrite(req)) {
    res.status(403).json({ error: 'View-as is read-only' });
    return true;
  }
  const original = res.json.bind(res);
  res.json = (body) => original(maskPaymentPayload(body));
  return false;
}

module.exports = {
  VIEW_AS_TTL,
  assertCanStartPortalViewAs,
  isPortalViewAsWrite,
  isViewAsStop,
  maskPaymentPayload,
  maskExpiry,
  formatLast4,
  applyViewAsGuard,
};
