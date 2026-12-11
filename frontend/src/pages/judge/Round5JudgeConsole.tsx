import React, { useCallback, useEffect, useState } from 'react';
import { Award, CheckCircle2, RefreshCw, ShieldAlert } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

export const Round5JudgeConsole: React.FC<{
  onNotice?: (msg: string) => void;
  onError?: (err: string) => void;
}> = ({ onNotice, onError }) => {
  const [data, setData] = useState<{ squads: any[]; questions: any[]; audits: any[] }>({
    squads: [],
    questions: [],
    audits: [],
  });
  const [selectedTeamId, setSelectedTeamId] = useState<string>('');
  const [bonusPts, setBonusPts] = useState<string>('5');
  const [bonusReason, setBonusReason] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const loadConsole = useCallback(async () => {
    try {
      const res = await apiRequest<{ squads: any[]; questions: any[]; audits: any[] }>('/round5/judge/console');
      setData(res);
      setSelectedTeamId((prev) => prev || res.squads[0]?.teamId || '');
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Unable to load Round 5 Judge Desk.');
    }
  }, [onError]);

  useEffect(() => {
    void loadConsole();
  }, [loadConsole]);

  const activeSquad = data.squads.find((s) => s.teamId === selectedTeamId) ?? data.squads[0] ?? null;

  const submitBonus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSquad || busy) return;
    setBusy(true);
    try {
      const res = await apiRequest<{ awardedPoints: number; maxRoundScore: number }>('/round5/judge/bonus', {
        method: 'POST',
        body: JSON.stringify({
          teamId: activeSquad.teamId,
          points: Number(bonusPts),
          reason: bonusReason.trim(),
        }),
      });
      setBonusReason('');
      onNotice?.(`Awarded +${res.awardedPoints} non-blocking bonus pts to ${activeSquad.teamCode} (cap ${res.maxRoundScore}).`);
      await loadConsole();
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Bonus award failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="command-surface rounded-2xl border border-avengergold/50 p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-xs font-bold uppercase tracking-[0.22em] text-avengergold">
            ROUND 5 • PROTOCOL ECLIPSE INSPECTION DESK
          </p>
          <h3 className="font-display text-lg font-extrabold text-white">
            5-Chapter Investigation Progress, Fragments, Bypasses &amp; Audit Ledger
          </h3>
          <p className="text-xs text-slate-300">
            Progression is 100% deterministically server-graded; optional bonuses here are non-blocking, capped, and permanently audited.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadConsole()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slateborder bg-[#070A14] px-3 py-1.5 font-mono text-xs text-white hover:border-avengergold"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh Desk
        </button>
      </div>

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-5 command-surface rounded-2xl border border-slateborder p-4 space-y-2.5 max-h-[600px] overflow-y-auto">
          <p className="font-mono text-xs font-bold uppercase text-slate-300">Squad Runs ({data.squads.length})</p>
          {data.squads.length === 0 ? (
            <p className="text-xs text-slate-400">No finalist squads initialized for Round 5 yet.</p>
          ) : (
            data.squads.map((sq) => (
              <button
                key={sq.teamId}
                type="button"
                onClick={() => setSelectedTeamId(sq.teamId)}
                className={`w-full rounded-xl border p-3 text-left transition ${
                  activeSquad?.teamId === sq.teamId
                    ? 'border-avengergold bg-avengergold/15'
                    : 'border-slateborder bg-[#070A14] hover:border-slate-500'
                }`}
              >
                <div className="flex items-center justify-between font-mono text-xs font-bold">
                  <span className="text-white">{sq.teamCode} — {sq.teamName}</span>
                  <span className="text-latveria">{sq.totalR5Score} pts</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5 font-mono text-[10px]">
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-200">{sq.closureStatus}</span>
                  <span className="rounded bg-arcblue/20 px-1.5 py-0.5 text-[#BAE6FD]">
                    Frags: {sq.collectedFragments.length}/4
                  </span>
                  {sq.bypassCount > 0 && (
                    <span className="rounded bg-amber-900/50 px-1.5 py-0.5 text-amber-200">
                      Bypasses: {sq.bypassCount}
                    </span>
                  )}
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 text-slate-300">Hints: {sq.hintsUsedCount}</span>
                </div>
              </button>
            ))
          )}
        </div>

        <div className="lg:col-span-7 space-y-4">
          {activeSquad ? (
            <>
              <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
                  <div>
                    <h4 className="font-display text-lg font-bold text-white">
                      {activeSquad.teamCode} — {activeSquad.teamName}
                    </h4>
                    <p className="font-mono text-xs text-slate-300">
                      Closure State: <strong className="text-avengergold">{activeSquad.closureStatus}</strong>
                      {activeSquad.finalSubmittedAt ? ` • Locked ${new Date(activeSquad.finalSubmittedAt).toLocaleTimeString()}` : ''}
                    </p>
                  </div>
                  <div className="font-mono text-xs text-right">
                    <p className="text-latveria font-bold text-base">{activeSquad.totalR5Score} pts</p>
                    <p className="text-slate-400">Wrong attempts: {activeSquad.totalWrongAttempts} • AI calls: {activeSquad.aiRequestsCount}</p>
                  </div>
                </div>

                <div className="grid grid-cols-5 gap-2 font-mono text-[11px]">
                  {activeSquad.gates.map((g: any) => (
                    <div
                      key={g.gate_number}
                      className={`rounded-lg border p-2 text-center ${
                        g.bypass_used
                          ? 'border-amber-400/60 bg-amber-950/30 text-amber-200'
                          : g.status === 'SOLVED'
                          ? 'border-latveria/65 bg-latveria/15 text-[#ECFDF5]'
                          : 'border-slateborder bg-[#070A14] text-slate-300'
                      }`}
                    >
                      <p className="font-bold">CH.0{g.gate_number}</p>
                      <p className="mt-0.5">{g.bypass_used ? 'BYPASSED' : g.status}</p>
                      {Number(g.best_partial_score ?? 0) > 0 && g.gate_number === 4 && (
                        <p className="text-[10px] text-arcblue">Pair: {g.best_partial_score}p</p>
                      )}
                    </div>
                  ))}
                </div>

                <div className="text-xs font-mono space-y-1 text-slate-200">
                  <p>
                    <CheckCircle2 className="inline h-3.5 w-3.5 text-latveria mr-1" />
                    Organic Clue Fragments: <strong>{activeSquad.collectedFragments.join(', ') || 'None yet'}</strong>
                  </p>
                  {activeSquad.fallbackDecrypted.length > 0 && (
                    <p>
                      <ShieldAlert className="inline h-3.5 w-3.5 text-arcblue mr-1" />
                      Fallback Decrypted: <strong>{activeSquad.fallbackDecrypted.join(', ')}</strong>
                    </p>
                  )}
                </div>

                <form onSubmit={submitBonus} className="command-inset rounded-xl border border-slateborder p-3.5 space-y-2.5 text-xs">
                  <p className="font-mono font-bold text-avengergold flex items-center gap-1.5">
                    <Award className="h-3.5 w-3.5" /> Non-Blocking Optional Synthesis Review Bonus (Audited &amp; Capped)
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <input
                      type="number"
                      step="0.5"
                      min="0.5"
                      max="15"
                      value={bonusPts}
                      onChange={(e) => setBonusPts(e.target.value)}
                      className="command-surface w-24 rounded-lg px-2.5 py-1.5 text-white"
                      required
                    />
                    <input
                      type="text"
                      value={bonusReason}
                      onChange={(e) => setBonusReason(e.target.value)}
                      placeholder="Mandatory justification (min 5 chars)..."
                      className="command-surface flex-1 min-w-[180px] rounded-lg px-2.5 py-1.5 text-white"
                      required
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-lg bg-avengergold px-3.5 py-1.5 font-mono font-bold text-black disabled:opacity-50"
                    >
                      Award Bonus
                    </button>
                  </div>
                </form>
              </div>

              <div className="command-surface rounded-2xl border border-slateborder p-4 space-y-2 max-h-56 overflow-y-auto text-xs font-mono">
                <p className="font-bold text-slate-300 uppercase">Recent Round 5 Audit Stream ({data.audits.length})</p>
                {data.audits.map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-2 border-b border-slateborder/40 py-1 text-[11px] text-slate-200">
                    <span>
                      <strong className="text-avengergold">{a.action_type}</strong> ({a.actor_role})
                    </span>
                    <span className="text-slate-400">{new Date(a.created_at).toLocaleTimeString()}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="command-surface rounded-2xl border border-slateborder p-8 text-center text-xs text-slate-300">
              Select a finalist squad on the left to inspect answers, fragments, bypasses, and audit events.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
