import api from '../api/client.js';

let cached = null;
let inflight = null;

export function resetHomeOrgFlagCache() {
  cached = null;
  inflight = null;
}

/** Any authenticated user. A 401 or network error keeps the UI unchanged (flag off). */
export function fetchHomeOrgEnabled() {
  if (cached) return Promise.resolve(cached);
  if (!inflight) {
    inflight = api.get('/partners/feature')
      .then((r) => {
        cached = { enabled: !!r.data?.enabled };
        return cached;
      })
      .catch(() => {
        cached = { enabled: false };
        return cached;
      })
      .finally(() => { inflight = null; });
  }
  return inflight;
}
