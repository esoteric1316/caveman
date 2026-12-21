import { useEffect, useRef } from 'react';
import { resolveConfirm, useApp } from '../state/store';

/** Permission / confirmation prompt for sensitive actions. Escape declines. */
export function ConfirmDialog(): React.JSX.Element | null {
  const confirm = useApp((s) => s.confirms[0]);
  const denyRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!confirm) return;
    denyRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        resolveConfirm(confirm.id, false);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [confirm]);

  if (!confirm) return null;
  return (
    <div className="modal-backdrop">
      <div
        className="modal confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
      >
        <h2 id="confirm-title">{confirm.title}</h2>
        <p className="confirm-body">{confirm.body}</p>
        <div className="modal-actions">
          <button
            ref={denyRef}
            type="button"
            className="text-button"
            onClick={() => resolveConfirm(confirm.id, false)}
          >
            Deny
          </button>
          <button
            type="button"
            className="text-button primary"
            onClick={() => resolveConfirm(confirm.id, true)}
          >
            {confirm.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
