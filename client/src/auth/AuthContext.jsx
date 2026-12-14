import { createContext, useContext, useEffect, useState } from 'react';
import api from '../api/client.js';

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try { const raw = localStorage.getItem('lc_user'); return raw ? JSON.parse(raw) : null; }
    catch { localStorage.removeItem('lc_user'); return null; }
  });
  const [loading, setLoading] = useState(true);
  // impersonating holds { id, email, first_name, last_name } of the agent being viewed as
  const [impersonating, setImpersonating] = useState(() => {
    try { const raw = localStorage.getItem('lc_impersonate_user'); return raw ? JSON.parse(raw) : null; }
    catch { localStorage.removeItem('lc_impersonate_user'); return null; }
  });

  useEffect(() => {
    let cancelled = false;
    async function refresh() {
      const token = localStorage.getItem('lc_token');
      if (!token) { setLoading(false); return; }
      try {
        const { data } = await api.get('/auth/me');
        if (cancelled) return;
        setUser(data.user);
        localStorage.setItem('lc_user', JSON.stringify(data.user));
      } catch (_e) { /* handled by interceptor */ }
      finally { if (!cancelled) setLoading(false); }
    }
    refresh();
    return () => { cancelled = true; };
  }, []);

  // Shared by a normal login and a successful MFA verify — both end with
  // the same { token, user } shape.
  function establishSession(data) {
    localStorage.setItem('lc_token', data.token);
    localStorage.setItem('lc_user', JSON.stringify(data.user));
    setUser(data.user);
    return data.user;
  }

  // Returns the logged-in user on success, or { mfaRequired: true, mfaToken }
  // when the account has TOTP enrolled — no session is established yet in
  // that case; the caller must show a code-entry step and call verifyMfa().
  async function login(email, password) {
    const { data } = await api.post('/auth/login', { email, password });
    if (data.mfa_required) return { mfaRequired: true, mfaToken: data.mfa_token };
    return establishSession(data);
  }

  // Completes a login that returned mfaRequired — code XOR recoveryCode.
  async function verifyMfa(mfaToken, { code, recoveryCode } = {}) {
    const { data } = await api.post('/auth/mfa/verify', {
      mfa_token: mfaToken,
      ...(code ? { code } : {}),
      ...(recoveryCode ? { recovery_code: recoveryCode } : {}),
    });
    return establishSession(data);
  }

  function viewingAsPortalUser() {
    try {
      const raw = localStorage.getItem('lc_impersonate_user');
      return !!(raw && JSON.parse(raw).portal_view_as);
    } catch (_err) {
      return false;
    }
  }

  async function logout() {
    if (viewingAsPortalUser()) {
      try { await api.post('/portal/view-as/stop'); } catch (_e) { /* still leave the session */ }
    } else {
      // Fire-and-forget — server is stateless JWT, so this is only for logging.
      try { await api.post('/auth/logout'); } catch (_e) { /* ignore */ }
    }
    localStorage.removeItem('lc_token');
    localStorage.removeItem('lc_user');
    localStorage.removeItem('lc_impersonate_token');
    localStorage.removeItem('lc_impersonate_user');
    setUser(null);
    setImpersonating(null);
  }

  async function viewAsPortalUser(userId) {
    const { data } = await api.post(`/portal/admin/view-as/${userId}`);
    const person = { ...(data.impersonating || {}), portal_view_as: true };
    localStorage.setItem('lc_impersonate_token', data.token);
    localStorage.setItem('lc_impersonate_user', JSON.stringify(person));
    window.location.assign('/portal/dashboard');
  }

  async function exitPortalViewAs() {
    try { await api.post('/portal/view-as/stop'); } catch (_e) { /* logged when the token is still valid */ }
    localStorage.removeItem('lc_impersonate_token');
    localStorage.removeItem('lc_impersonate_user');
    window.location.assign('/admin/portal');
  }

  // Start impersonating a report — fetches a short-lived token from the server.
  async function impersonate(userId) {
    const { data } = await api.post(`/users/${userId}/impersonate`);
    localStorage.setItem('lc_impersonate_token', data.token);
    localStorage.setItem('lc_impersonate_user', JSON.stringify(data.impersonating));
    setImpersonating(data.impersonating);
  }

  // Return to the manager's own session.
  function stopImpersonating() {
    localStorage.removeItem('lc_impersonate_token');
    localStorage.removeItem('lc_impersonate_user');
    setImpersonating(null);
  }

  // Which admin dashboard shows on login — 'nonprofit' (default) or 'sales'.
  async function updateDashboardPreference(value) {
    await api.put('/auth/me/dashboard', { default_dashboard: value });
    setUser((u) => {
      const next = { ...u, default_dashboard: value };
      localStorage.setItem('lc_user', JSON.stringify(next));
      return next;
    });
  }

  const can = (perm) =>
    !!user && (user.roles?.includes('admin') || user.permissions?.includes(perm));

  return (
    <AuthCtx.Provider value={{ user, loading, login, verifyMfa, logout, can, impersonating, impersonate, stopImpersonating, viewAsPortalUser, exitPortalViewAs, updateDashboardPreference }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);
