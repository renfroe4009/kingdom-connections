// =============================================================================
// CORS origin decision.
//
// A missing Origin is rejected in production except for:
//   - webhook paths (Authorize.net, Valor, Twilio, ConnectWise — HMAC
//     callers that never send Origin)
//   - GET /api/health (uptime probes)
//   - GET and HEAD /api/website/media/file/<key> only
//
// That last case is public media-library bytes. An <img> (and a browser
// HEAD of the same URL) does not send Origin. Staging serves those files
// from this API; production R2 URLs never hit it. The exemption is the
// path prefix plus GET/HEAD. POST, PUT, PATCH, DELETE, and OPTIONS on
// that path still require an allowlisted Origin in production, and so
// does every other route.
//
// Outside production a missing Origin is allowed on every path. The Vite
// dev proxy (changeOrigin) rewrites Host and does not add Origin, so
// enforcing this locally breaks the client. A present Origin is still
// checked against the allowlist in every environment.
// =============================================================================

const NO_ORIGIN_OK_PATH = /\/webhook(\/|$)|^\/api\/health$/;
// A real file URL is /api/website/media/file/<key>, and keys contain
// slashes. Require a character after the prefix so /file and /file/ alone,
// and any sibling such as /api/website/media/files, stay covered by the
// normal rule.
const MEDIA_FILE_READ_PATH = /^\/api\/website\/media\/file\/[^/]/;

function isMediaFileRead(path, method) {
  const verb = String(method || '').toUpperCase();
  return (verb === 'GET' || verb === 'HEAD') && MEDIA_FILE_READ_PATH.test(path || '');
}

/**
 * @param {{ path: string, method: string, origin?: string, nodeEnv?: string, allowedOrigins: string[] }} input
 * @returns {boolean}
 */
function corsOriginAllowed({ path, method, origin, nodeEnv, allowedOrigins }) {
  if (origin && allowedOrigins.includes(origin)) return true;
  if (origin) return false;
  if (NO_ORIGIN_OK_PATH.test(path || '')) return true;
  if (nodeEnv !== 'production') return true;
  return isMediaFileRead(path, method);
}

function createCorsDelegate({ allowedOrigins, nodeEnv }) {
  return (req, cb) => {
    const origin = req.headers.origin;
    const allowed = corsOriginAllowed({
      path: req.path,
      method: req.method,
      origin,
      nodeEnv,
      allowedOrigins,
    });
    if (allowed) return cb(null, { origin: true, credentials: true });
    const err = new Error(origin ? `CORS: origin ${origin} not allowed` : 'CORS: Origin header required');
    err.status = 403;
    cb(err);
  };
}

module.exports = {
  NO_ORIGIN_OK_PATH,
  MEDIA_FILE_READ_PATH,
  isMediaFileRead,
  corsOriginAllowed,
  createCorsDelegate,
};
