import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export const EARLIER_MONTHS_LABEL = 'Earlier months, not yet closed';

const POINTS = [
  'A month closes only when Kingdom Connections staff press Approve on it.',
  'Credits from months nobody has approved yet roll into this close, so nothing is lost.',
  'A credit is created only when a member\'s payment is actually received. Comped or $0 memberships earn nothing.',
  'A refund takes the $2 back.',
];

const hitTarget = {
  minWidth: 44,
  minHeight: 44,
  padding: 0,
  borderRadius: 8,
  border: '2px solid #111',
  background: '#fff',
  color: '#111',
  fontWeight: 700,
  fontSize: 18,
  lineHeight: 1,
};

/**
 * Column title plus a ? button. Used on the admin close and statement tables
 * and on the org portal Commissions table. The stored field stays prior_unclosed_cents.
 */
export function EarlierMonthsColumnTitle() {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, textAlign: 'right' }}>
      <span>{EARLIER_MONTHS_LABEL}</span>
      <EarlierMonthsHelp />
    </span>
  );
}

export default function EarlierMonthsHelp() {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const dialogRef = useRef(null);
  const titleId = useId();
  const dialogId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const closeButton = dialogRef.current?.querySelector('button');
    closeButton?.focus();
    function onKey(event) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      buttonRef.current?.focus();
    };
  }, [open]);

  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        aria-label="What does this mean?"
        aria-expanded={open}
        aria-controls={dialogId}
        aria-haspopup="dialog"
        className="earlier-months-help"
        onClick={() => setOpen(true)}
      >
        ?
      </button>
      {open && createPortal(
        <>
          <div
            onClick={() => setOpen(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 1080, background: 'transparent' }}
          />
          <div
            id={dialogId}
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            style={{
              position: 'fixed',
              zIndex: 1090,
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 'min(32rem, calc(100vw - 1.5rem))',
              maxHeight: 'calc(100vh - 1.5rem)',
              overflow: 'auto',
              boxSizing: 'border-box',
              background: '#fff',
              color: '#111',
              border: '3px solid #111',
              borderRadius: 8,
              padding: '1rem',
              fontSize: 18,
              lineHeight: 1.45,
              textAlign: 'left',
              boxShadow: '0 8px 24px rgba(0,0,0,0.28)',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <h2 id={titleId} style={{ fontSize: 20, lineHeight: 1.3, margin: 0, color: '#111', fontWeight: 700 }}>
                {EARLIER_MONTHS_LABEL}
              </h2>
              <button type="button" aria-label="Close" onClick={() => setOpen(false)} style={hitTarget}>
                X
              </button>
            </div>
            <ul style={{ margin: '0.75rem 0 0', paddingLeft: '1.25rem', color: '#111' }}>
              {POINTS.map((point) => (
                <li key={point} style={{ marginBottom: '0.65rem', color: '#111' }}>{point}</li>
              ))}
            </ul>
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
