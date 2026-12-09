import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Eye, Lock, ShieldCheck } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { useAuth } from '../../hooks/useAuth';
import { ConfirmModal } from '../../components/ConfirmModal';

export const Round1Workspace: React.FC<{ round: any }> = ({ round }) => {
  const { user } = useAuth();
  const draftKey = `od_r1_draft_${user?.teamId}`;
  const [promptText, setPromptText] = useState(() => localStorage.getItem(draftKey) ?? '');
  const [lockedSub, setLockedSub] = useState<any>(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const pendingKeyRef = useRef<string>('');

  const minChars = round.config_json?.min_prompt_chars ?? 10;
  const maxChars = round.config_json?.max_prompt_chars ?? 1000;

  useEffect(() => {
    void apiRequest<{ submission: any }>('/round1/submission')
      .then((res) => {
        if (res.submission) setLockedSub(res.submission);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!lockedSub) localStorage.setItem(draftKey, promptText);
  }, [promptText, lockedSub, draftKey]);

  const executeLockSubmit = async () => {
    if (submitting || lockedSub) return;
    setError('');
    setSubmitting(true);
    if (!pendingKeyRef.current) pendingKeyRef.current = crypto.randomUUID();
    try {
      const receipt = await apiRequest('/round1/submission', {
        method: 'POST',
        idempotencyKey: pendingKeyRef.current,
        body: JSON.stringify({ promptText }),
      });
      setLockedSub({
        prompt_text: promptText,
        prompt_sha256: receipt.sha256,
        submitted_at: receipt.lockedAt,
        status: 'LOCKED',
      });
      localStorage.removeItem(draftKey);
      setConfirmOpen(false);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALREADY_LOCKED') {
        const res = await apiRequest<{ submission: any }>('/round1/submission').catch(() => null);
        if (res?.submission) {
          setLockedSub(res.submission);
          localStorage.removeItem(draftKey);
          setConfirmOpen(false);
          return;
        }
      }
      setError(err instanceof ApiError ? err.message : 'Submission failed.');
      setConfirmOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  if (lockedSub) {
    return (
      <div className="command-surface rounded-2xl border border-latveria/60 p-6 sm:p-8 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slateborder pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-latveria/60 bg-latveria/15 text-latveria">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div>
              <p className="font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-latveria">
                SUBMISSION SEALED • READ ONLY
              </p>
              <h2 className="font-display text-2xl font-extrabold uppercase tracking-wide text-white">
                Round 1 Prompt Permanently Locked
              </h2>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-full border border-latveria/60 bg-latveria/15 px-3.5 py-1 font-mono text-xs font-bold text-[#D1FAE5]">
            <ShieldCheck className="h-4 w-4 text-latveria" /> CONFIRMED RECEIPT
          </span>
        </div>

        <div className="command-inset rounded-xl p-5">
          <p className="mb-2 font-mono text-[11px] font-bold uppercase tracking-wider text-slate-300">
            Locked Reconstruction Prompt
          </p>
          <p className="text-base leading-relaxed text-white whitespace-pre-wrap">{lockedSub.prompt_text}</p>
        </div>

        <div className="flex flex-wrap items-center gap-4 font-mono text-xs text-slate-200">
          <span className="rounded-md border border-slateborder bg-[#070A14] px-3 py-1.5">
            Locked At: <strong className="text-white">{new Date(lockedSub.submitted_at).toLocaleTimeString()}</strong>
          </span>
          <span className="rounded-md border border-slateborder bg-[#070A14] px-3 py-1.5">
            SHA-256: <strong className="text-latveria">{String(lockedSub.prompt_sha256).slice(0, 20)}...</strong>
          </span>
        </div>
      </div>
    );
  }

  const trimmedLen = promptText.trim().length;
  const ready = trimmedLen >= minChars;
  const pct = Math.min(100, Math.round((promptText.length / maxChars) * 100));

  return (
    <div className="command-surface rounded-2xl p-6 sm:p-8 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slateborder pb-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-[0.22em] text-avengergold">
            <Eye className="h-4 w-4" /> STAGE 01 • MEMORY RECONSTRUCTION
          </div>
          <h2 className="font-display text-2xl font-extrabold uppercase tracking-wide text-white sm:text-3xl">
            Assemble the Scene
          </h2>
          <p className="max-w-3xl text-sm leading-relaxed text-slate-200">
            Observe the 15-second classified scene on the main projector, then write one precise visual prompt.
            Drafts save locally as you type—once locked, your submission cannot be edited.
          </p>
        </div>

        <span className="rounded-lg border border-avengergold/50 bg-avengergold/15 px-3 py-1.5 font-mono text-xs font-bold text-[#FEF08A]">
          ONE-SHOT LOCK
        </span>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !submitting && !lockedSub) setConfirmOpen(true);
        }}
        className="space-y-4"
      >
        <div>
          <div className="mb-2 flex items-center justify-between font-mono text-xs">
            <label htmlFor="r1-prompt" className="font-bold uppercase tracking-wider text-slate-200">
              Visual Reconstruction Prompt
            </label>
            <span className={ready ? 'font-bold text-latveria' : 'font-bold text-avengergold'}>
              {promptText.length} / {maxChars} chars {ready ? '• READY TO LOCK' : `• Need ${minChars - trimmedLen} more`}
            </span>
          </div>

          <textarea
            id="r1-prompt"
            rows={7}
            value={promptText}
            onChange={(e) => setPromptText(e.target.value)}
            maxLength={maxChars}
            placeholder="Describe subject pose, framing, composition, spatial layout, lighting, color palette, background architecture, and fine props..."
            className="command-inset w-full rounded-xl p-4 text-base leading-relaxed text-white transition focus:border-avengergold focus:outline-none"
          />

          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-[#070A14]">
            <div
              className={`h-full transition-all duration-300 ${ready ? 'bg-latveria' : 'bg-avengergold'}`}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-crimson bg-crimson/20 px-4 py-2.5 text-sm font-medium text-[#FFE4E6]">
            {error}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <span className="font-mono text-xs text-slate-300">
            Minimum {minChars} characters • Local draft autosave active
          </span>
          <button
            type="submit"
            disabled={submitting || !ready}
            className="inline-flex items-center gap-2 rounded-lg bg-avengergold px-6 py-3 font-display text-base font-extrabold uppercase tracking-wider text-[#04060B] shadow-[0_0_24px_rgba(255,194,26,0.28)] transition hover:bg-[#ffd04d] disabled:opacity-45"
          >
            <Lock className="h-4 w-4" />
            {submitting ? 'Sealing Submission...' : 'Submit & Lock Permanently'}
          </button>
        </div>
      </form>

      <ConfirmModal
        open={confirmOpen}
        tone="gold"
        busy={submitting}
        title="Lock Round 1 Prompt Permanently?"
        description="Once sealed, your squad prompt receives a cryptographic SHA-256 receipt and cannot be modified for the remainder of Round 1."
        confirmLabel="Confirm & Lock Prompt"
        onConfirm={() => void executeLockSubmit()}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
};
