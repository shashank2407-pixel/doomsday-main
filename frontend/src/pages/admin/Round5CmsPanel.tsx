import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock, ShieldCheck, Sparkles, XCircle } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

export const Round5CmsPanel: React.FC<{
  onMessage?: (msg: string) => void;
  onError?: (err: string) => void;
}> = ({ onMessage, onError }) => {
  const [bundle, setBundle] = useState<any>(null);
  const [durationSec, setDurationSec] = useState<number>(3600);
  const [freeAttempts, setFreeAttempts] = useState<number>(3);
  const [bypassAttempts, setBypassAttempts] = useState<number>(5);
  const [bypassSeconds, setBypassSeconds] = useState<number>(480);
  const [checkpointsOn, setCheckpointsOn] = useState<boolean>(false);
  const [aiTutorOn, setAiTutorOn] = useState<boolean>(true);
  const [busy, setBusy] = useState(false);

  const loadBundle = useCallback(async () => {
    try {
      const res = await apiRequest<any>('/admin/round5/overhaul/cms');
      setBundle(res);
      if (res.round) {
        setDurationSec(Number(res.round.duration_seconds ?? 3600));
        const cfg = res.round.config_json ?? {};
        setFreeAttempts(Number(cfg.free_attempts_before_cooldown ?? 3));
        setBypassAttempts(Number(cfg.bypass_attempt_threshold ?? 5));
        setBypassSeconds(Number(cfg.bypass_time_threshold_seconds ?? 480));
        setCheckpointsOn(Boolean(cfg.checkpoint_lockouts_enabled ?? false));
        setAiTutorOn(Boolean(cfg.ai_tutor_enabled ?? true));
      }
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Unable to load Round 5 Narrative CMS.');
    }
  }, [onError]);

  useEffect(() => {
    void loadBundle();
  }, [loadBundle]);

  const savePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await apiRequest('/admin/round5/overhaul/policy', {
        method: 'PATCH',
        body: JSON.stringify({
          durationSeconds: Number(durationSec),
          freeAttemptsBeforeCooldown: Number(freeAttempts),
          bypassAttemptThreshold: Number(bypassAttempts),
          bypassTimeThresholdSeconds: Number(bypassSeconds),
          checkpointLockoutsEnabled: checkpointsOn,
          aiTutorEnabled: aiTutorOn,
        }),
      });
      onMessage?.('Saved Round 5 Protocol Eclipse policy & verified narrative integrity.');
      await loadBundle();
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed saving Round 5 policy.');
    } finally {
      setBusy(false);
    }
  };

  const toggleRecap = async (released: boolean) => {
    setBusy(true);
    try {
      await apiRequest('/admin/round5/overhaul/recap-toggle', {
        method: 'POST',
        body: JSON.stringify({ released }),
      });
      onMessage?.(released ? 'Global Post-Game Case Recap UNLOCKED cleanly.' : 'Post-Game Case Recap hidden.');
      await loadBundle();
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed toggling Stage 2 recap.');
    } finally {
      setBusy(false);
    }
  };

  const enableTestClock = async () => {
    setBusy(true);
    try {
      await apiRequest('/admin/round5/overhaul/test-clock', {
        method: 'POST',
        body: JSON.stringify({ multiplier: 60, durationSeconds: 60, bypassTimeThresholdSeconds: 8 }),
      });
      onMessage?.('Accelerated Test Mode armed cleanly (60s round window, 8s bypass timer).');
      await loadBundle();
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Accelerated clock unavailable in production.');
    } finally {
      setBusy(false);
    }
  };

  const runIntegrityCheck = async () => {
    try {
      await apiRequest('/admin/round5/overhaul/validate', { method: 'POST' });
      await loadBundle();
      onMessage?.('Pre-Publish Narrative & Asset Integrity audit refreshed.');
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Integrity audit failed.');
    }
  };

  if (!bundle) return null;
  const validation = bundle.validation;
  const recapReleased = Boolean(bundle.round?.config_json?.post_game_recap_released);

  return (
    <section className="rounded-xl border border-avengergold/55 bg-slatecard p-5 space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
        <div>
          <p className="font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-avengergold">
            ROUND 5 — PROTOCOL ECLIPSE NARRATIVE CMS &amp; PRE-PUBLISH VALIDATOR
          </p>
          <h3 className="font-display text-base font-extrabold text-white">
            {bundle.narrativeBible?.title ?? 'The Doomsday Vault Investigation'} (v{bundle.narrativeBible?.version_number ?? 1})
          </h3>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void runIntegrityCheck()}
            className="inline-flex items-center gap-1 rounded border border-arcblue/55 bg-arcblue/15 px-3 py-1.5 font-mono font-bold text-[#BAE6FD]"
          >
            <ShieldCheck className="h-3.5 w-3.5" /> Run Integrity Check
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void toggleRecap(!recapReleased)}
            className={`inline-flex items-center gap-1 rounded border px-3 py-1.5 font-mono font-bold ${
              recapReleased
                ? 'border-latveria bg-latveria/20 text-[#ECFDF5]'
                : 'border-avengergold bg-avengergold/20 text-[#FEF08A]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {recapReleased ? 'Stage 2 Recap RELEASED (Hide)' : 'Release Stage 2 Post-Game Recap'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void enableTestClock()}
            className="inline-flex items-center gap-1 rounded border border-purple-400/55 bg-purple-950/50 px-3 py-1.5 font-mono font-bold text-purple-200"
          >
            <Clock className="h-3.5 w-3.5" /> Test 60x Clock (Dev/Test Only)
          </button>
        </div>
      </div>

      {/* 8-Point Pre-Publish Narrative Graph Validator */}
      {validation && (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {validation.checks.map((c: any) => (
            <div
              key={c.id}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 font-mono text-[11px] ${
                c.ok ? 'border-latveria/55 bg-latveria/10 text-[#ECFDF5]' : 'border-crimson bg-crimson/20 text-[#FECDD3]'
              }`}
            >
              {c.ok ? <CheckCircle2 className="h-4 w-4 shrink-0 text-latveria" /> : <XCircle className="h-4 w-4 shrink-0 text-crimson" />}
              <span>{c.label}</span>
            </div>
          ))}
        </div>
      )}

      {/* Competition Rules, Anti-Deadlock Thresholds & Story Summary */}
      <form onSubmit={savePolicy} className="grid gap-3 md:grid-cols-3 rounded-lg border border-slateborder bg-obsidian p-4">
        <label className="space-y-1">
          <span className="font-mono text-slate-300">Round Duration (sec, default 3600 = 60m)</span>
          <input type="number" value={durationSec} onChange={(e) => setDurationSec(Number(e.target.value))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
        </label>
        <label className="space-y-1">
          <span className="font-mono text-slate-300">Free Attempts Before Cooldown</span>
          <input type="number" value={freeAttempts} onChange={(e) => setFreeAttempts(Number(e.target.value))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
        </label>
        <label className="space-y-1">
          <span className="font-mono text-slate-300">Bypass Attempt Threshold</span>
          <input type="number" value={bypassAttempts} onChange={(e) => setBypassAttempts(Number(e.target.value))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
        </label>
        <label className="space-y-1">
          <span className="font-mono text-slate-300">Bypass Wait Threshold (sec)</span>
          <input type="number" value={bypassSeconds} onChange={(e) => setBypassSeconds(Number(e.target.value))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
        </label>
        <label className="flex items-center gap-2 pt-5 text-slate-200">
          <input type="checkbox" checked={checkpointsOn} onChange={(e) => setCheckpointsOn(e.target.checked)} />
          Enable Gate 2/4 Survivor Elimination Checkpoints
        </label>
        <label className="flex items-center gap-2 pt-5 text-slate-200">
          <input type="checkbox" checked={aiTutorOn} onChange={(e) => setAiTutorOn(e.target.checked)} />
          Enable Socratic AI Vault Tutor (Participant Key)
        </label>
        <div className="md:col-span-3 flex flex-wrap items-center justify-between gap-2 pt-1">
          <span className="font-mono text-[11px] text-slate-300">
            Assets verified: {(validation?.assetInventory ?? []).map((a: any) => `${a.mediaKey} (${Math.round(a.byteLength / 1024)} KB)`).join(' • ')}
          </span>
          <button type="submit" disabled={busy} className="rounded bg-avengergold px-4 py-2 font-mono font-bold text-black disabled:opacity-50">
            Validate &amp; Save Round 5 CMS
          </button>
        </div>
      </form>

      {/* Evidence Inventory Summary */}
      <details className="rounded-lg border border-slateborder bg-obsidian p-3">
        <summary className="cursor-pointer font-mono font-bold text-[#BAE6FD]">
          Canonical Evidence Graph ({(bundle.evidence ?? []).length} items across Chapters 1–5) &amp; Chapters ({(bundle.gates ?? []).length})
        </summary>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          {(bundle.evidence ?? []).map((ev: any) => (
            <div key={ev.evidence_id} className="rounded border border-slateborder/60 bg-slatecard p-2.5 text-[11px]">
              <p className="font-mono font-bold text-avengergold">
                {ev.evidence_id} (Ch.0{ev.chapter_number}) {ev.contributes_fragment ? `-> ${ev.contributes_fragment}` : ''}
              </p>
              <p className="font-bold text-white">{ev.title}</p>
              <p className="text-slate-300">Depends on: {Array.isArray(ev.depends_on_json) && ev.depends_on_json.length ? ev.depends_on_json.join(', ') : 'Root evidence'}</p>
            </div>
          ))}
        </div>
      </details>
    </section>
  );
};
