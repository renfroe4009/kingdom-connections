import { useState } from 'react';
import { useAuth } from '../../auth/AuthContext.jsx';
import { toast } from '../../components/Toast.jsx';
import { parseApiError } from '../../utils/apiError.js';

export default function ViewAsUserButton({ userId, className = 'btn btn-light', label = 'View as user' }) {
  const { can, viewAsPortalUser } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!can('portal.impersonate') || !userId) return null;
  return (
    <button
      type="button"
      className={className}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await viewAsPortalUser(userId);
        } catch (err) {
          toast(parseApiError(err, 'Could not open the portal as that user'), 'error');
          setBusy(false);
        }
      }}
    >
      <iconify-icon icon="solar:eye-line-duotone" class="me-1"></iconify-icon>
      {busy ? 'Opening…' : label}
    </button>
  );
}
