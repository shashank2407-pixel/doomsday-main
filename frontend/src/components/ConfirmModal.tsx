import React, { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'gold' | 'crimson' | 'emerald';
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  description,
  confirmLabel = 'Confirm Action',
  cancelLabel = 'Cancel',
  tone = 'gold',
  busy = false,
  onConfirm,
  onCancel,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!open) return null;

  const confirmClasses =
    tone === 'crimson'
      ? 'bg-crimson text-white hover:bg-[#f03e52] shadow-[0_0_24px_rgba(229,36,59,0.35)]'
      : tone === 'emerald'
      ? 'bg-latveria text-[#04060B] hover:bg-[#49eba0] shadow-[0_0_24px_rgba(39,224,138,0.35)]'
      : 'bg-avengergold text-[#04060B] hover:bg-[#ffd04d] shadow-[0_0_24px_rgba(255,194,26,0.35)]';

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 px-4 backdrop-blur-sm animate-[fadeIn_180ms_ease-out_forwards]"
    >
      <div className="command-surface w-full max-w-md rounded-xl p-6 space-y-5 border border-slateborder">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-avengergold/50 bg-avengergold/15 text-avengergold">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-avengergold">
                Tactical Confirmation
              </p>
              <h3 id="confirm-modal-title" className="font-display text-2xl font-bold tracking-wide text-white">
                {title}
              </h3>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="rounded-lg border border-slateborder bg-[#070A14] p-1.5 text-slate-300 transition hover:border-white/40 hover:text-white disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-sm leading-relaxed text-slate-200">{description}</p>

        <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slateborder pt-4">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg border border-slateborder bg-[#070A14] px-4 py-2 font-mono text-xs font-semibold uppercase tracking-wider text-slate-200 transition hover:border-slate-400 hover:text-white disabled:opacity-40"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`rounded-lg px-5 py-2 font-display text-sm font-bold uppercase tracking-wider transition disabled:opacity-50 ${confirmClasses}`}
          >
            {busy ? 'Processing...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
