import React, { useCallback, useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Dices, Eye, KeyRound, Lock, Shield, Zap } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

interface TacticalState {
  energy: number;
  shieldUntil: string | null;
  gambitUntil: string | null;
  sabotagedByCode: string | null;
  sabotageNote: string | null;
  lastSabotageAt: string | null;
  isLeader: boolean;
  isTrailing: boolean;
  leaderTeamCode: string | null;
  leaderGate: number;
  activeDecreeCode: string | null;
  costs: {
    AEGIS_SHIELD: number;
    QUANTUM_ORACLE: number;
    CHRONO_TAX: number;
    DOOMS_GAMBIT: number;
  };
}

export const Round5DoomsdayVault: React.FC<{ swappedClues?: boolean }> = ({ swappedClues }) => {
  const [gates, setGates] = useState<any[]>([]);
  const [progress, setProgress] = useState<any[]>([]);
  const [questions, setQuestions] = useState<any[]>([]);
  const [revealedHints, setRevealedHints] = useState<Record<string, string>>({});
  const [tactical, setTactical] = useState<TacticalState | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [timelineOrders, setTimelineOrders] = useState<Record<string, string[]>>({});
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  const loadState = useCallback(async () => {
    try {
      const res = await apiRequest<{
        gates: any[];
        progress: any[];
        questions: any[];
        revealedHints?: Record<string, string>;
        tactical?: TacticalState;
      }>('/round5/gates');
      setGates(res.gates);
      setProgress(res.progress);
      setQuestions(res.questions);
      setRevealedHints(res.revealedHints ?? {});
      setTactical(res.tactical ?? null);
      setTimelineOrders((prev) => {
        const next = { ...prev };
        for (const q of res.questions) {
          if (q.gate_number === 4 && Array.isArray(q.options_json) && !next[q.id]) {
            next[q.id] = q.options_json.map((o: any) => o.id);
          }
        }
        return next;
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load Round 5 Vault.');
    }
  }, []);

  useEffect(() => {
    void loadState();
    const id = window.setInterval(() => {
      if (!document.hidden) void loadState();
    }, 4000);
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(id);
      clearInterval(tick);
    };
  }, [loadState]);

  const moveTimelineItem = (questionId: string, idx: number, dir: -1 | 1) => {
    setTimelineOrders((prev) => {
      const arr = [...(prev[questionId] ?? [])];
      const swapIdx = idx + dir;
      if (swapIdx < 0 || swapIdx >= arr.length) return prev;
      [arr[idx], arr[swapIdx]] = [arr[swapIdx], arr[idx]];
      return { ...prev, [questionId]: arr };
    });
  };

  const triggerProtocol = async (
    protocol: 'AEGIS_SHIELD' | 'QUANTUM_ORACLE' | 'CHRONO_TAX' | 'DOOMS_GAMBIT',
    questionId?: string
  ) => {
    setError('');
    setFeedback('');
    try {
      const res = await apiRequest<{ message: string }>('/round5/tactical', {
        method: 'POST',
        body: JSON.stringify({ protocol, questionId }),
      });
      setFeedback(res.message);
      await loadState();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Protocol activation failed.');
    }
  };

  const handleSubmit = async (gateNumber: number, questionId: string) => {
    setError('');
    setFeedback('');
    const payload = gateNumber === 4 ? timelineOrders[questionId] : answers[questionId] ?? '';
    try {
      const res = await apiRequest<any>(`/round5/gates/${gateNumber}/submit`, {
        method: 'POST',
        body: JSON.stringify({ questionId, answer: payload }),
      });
      if (res.isChampion) {
        setFeedback('VAULT BREACHED! YOUR SQUAD IS THE CHAMPION!');
      } else if (res.gateSolved) {
        const bonuses: string[] = [];
        if (res.eclipseBonusPts > 0) bonuses.push(`+${res.eclipseBonusPts} Eclipse Valor`);
        if (res.gambitSurgePts > 0) bonuses.push(`+${res.gambitSurgePts} Gambit Surge`);
        setFeedback(
          `Gate ${gateNumber} solved!${bonuses.length ? ` (${bonuses.join(' • ')})` : ''} Next gate unlocked.`
        );
      } else if (res.correct) {
        setFeedback('Correct! Complete remaining items in this gate.');
      } else if (res.shieldBlockedCooldown) {
        setFeedback('Wrong answer — Aegis Firewall absorbed the cooldown (0s wait) + +5 EN gained!');
      } else if (res.gambitPenaltyPts < 0) {
        setFeedback("Doom's Gambit backfired! (-10 pts, +8s extra cooldown, +5 EN).");
      } else {
        setFeedback('Incorrect! Cooldown triggered (+5 Desperation EN gained).');
      }
      await loadState();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Submission failed.');
    }
  };

  const collectedClues: string[] = Array.from(
    new Set(progress.flatMap((p) => (Array.isArray(p.collected_clues_json) ? p.collected_clues_json : [])))
  );
  const displayedClues = swappedClues ? [...collectedClues].reverse() : collectedClues;

  const shieldSecLeft = tactical?.shieldUntil ? Math.max(0, Math.ceil((new Date(tactical.shieldUntil).getTime() - nowMs) / 1000)) : 0;
  const gambitSecLeft = tactical?.gambitUntil ? Math.max(0, Math.ceil((new Date(tactical.gambitUntil).getTime() - nowMs) / 1000)) : 0;
  const isLockedOut = progress.some((p) => p.status === 'ELIMINATED_LOCKOUT');
  const currentUnlockedGate = progress.find((p) => p.status === 'UNLOCKED')?.gate_number ?? null;

  return (
    <div className="space-y-6">
      {/* Gate Progress Header */}
      <div className="command-surface rounded-2xl border border-avengergold/50 p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap gap-2">
            {gates.map((g) => {
              const p = progress.find((x) => x.gate_number === g.gate_number);
              return (
                <div
                  key={g.gate_number}
                  className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-bold ${
                    p?.status === 'SOLVED'
                      ? 'border-latveria bg-latveria/20 text-[#ECFDF5]'
                      : p?.status === 'UNLOCKED'
                      ? 'border-avengergold bg-avengergold/20 text-[#FEF08A]'
                      : p?.status === 'ELIMINATED_LOCKOUT'
                      ? 'border-crimson bg-crimson/20 text-[#FFE4E6]'
                      : 'border-slateborder bg-[#070A14] text-slate-300'
                  }`}
                >
                  {p?.status === 'SOLVED' ? <CheckCircle2 className="h-3.5 w-3.5 text-latveria" /> : <Lock className="h-3.5 w-3.5" />}
                  G{g.gate_number}: {g.title}
                </div>
              );
            })}
          </div>

          <div className="inline-flex items-center gap-2 rounded-lg border border-avengergold/40 bg-[#070A14] px-3 py-1.5 font-mono text-xs font-semibold text-[#FEF08A]">
            <KeyRound className="h-4 w-4 text-avengergold" />
            <span>Clues: {displayedClues.length ? displayedClues.join(' • ') : 'None collected'}</span>
          </div>
        </div>
      </div>

      {/* Multiverse Gambit Strategy Deck */}
      {tactical && !isLockedOut && (
        <div className="command-surface rounded-2xl border border-arcblue/45 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-mono text-xs font-bold uppercase tracking-[0.22em] text-arcblue">
                MULTIVERSE GAMBIT • STRATEGY DECK
              </p>
              <h3 className="font-display text-2xl font-extrabold uppercase tracking-wide text-white">
                Tactical Energy: <span className="text-avengergold">{tactical.energy} / 200 EN</span>
              </h3>
            </div>

            <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
              {tactical.leaderTeamCode && (
                <span className="rounded-lg border border-slateborder bg-[#070A14] px-3 py-1 text-slate-200">
                  Leader: <strong className="text-avengergold">{tactical.leaderTeamCode}</strong> (Gate {tactical.leaderGate})
                </span>
              )}
              {tactical.isTrailing && (
                <span className="rounded-lg border border-latveria/60 bg-latveria/15 px-3 py-1 font-bold text-[#D1FAE5]">
                  UNDERDOG DISCOUNT ACTIVE
                </span>
              )}
              {shieldSecLeft > 0 && (
                <span className="rounded-lg border border-arcblue bg-arcblue/20 px-3 py-1 font-bold text-[#E0F2FE]">
                  AEGIS SHIELD: {shieldSecLeft}s
                </span>
              )}
              {gambitSecLeft > 0 && (
                <span className="rounded-lg border border-multiverse bg-multiverse/20 px-3 py-1 font-bold text-[#EDE9FE] animate-pulse">
                  GAMBIT SURGE: {gambitSecLeft}s
                </span>
              )}
            </div>
          </div>

          <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#070A14] border border-slateborder">
            <div
              className="h-full bg-gradient-to-r from-latveria via-avengergold to-crimson transition-all duration-300"
              style={{ width: `${Math.min(100, Math.round((tactical.energy / 200) * 100))}%` }}
            />
          </div>

          {tactical.sabotagedByCode && tactical.sabotageNote && (
            <div className="rounded-lg border border-crimson bg-crimson/20 px-3.5 py-2 font-mono text-xs font-semibold text-[#FFE4E6]">
              INCOMING HIT FROM {tactical.sabotagedByCode}: {tactical.sabotageNote}
            </div>
          )}

          <div className="grid gap-3 md:grid-cols-3">
            <button
              type="button"
              onClick={() => void triggerProtocol('AEGIS_SHIELD')}
              disabled={tactical.energy < tactical.costs.AEGIS_SHIELD || !currentUnlockedGate}
              className="command-inset rounded-xl border border-arcblue/55 p-3.5 text-left transition hover:border-arcblue hover:bg-[#0D1A33] disabled:opacity-45"
            >
              <div className="flex items-center justify-between font-mono text-xs font-bold text-[#BAE6FD]">
                <span className="flex items-center gap-1.5"><Shield className="h-4 w-4 text-arcblue" /> AEGIS FIREWALL</span>
                <span className="text-white">{tactical.costs.AEGIS_SHIELD} EN</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-200">
                20s Shield: blocks rival Chrono Tax, neutralizes wrong-answer cooldowns, and negates Eclipse penalty.
              </p>
            </button>

            <button
              type="button"
              onClick={() => void triggerProtocol('CHRONO_TAX')}
              disabled={tactical.isLeader || !tactical.leaderTeamCode || tactical.energy < tactical.costs.CHRONO_TAX || !currentUnlockedGate}
              className="command-inset rounded-xl border border-crimson/60 p-3.5 text-left transition hover:border-crimson hover:bg-[#230B14] disabled:opacity-45"
            >
              <div className="flex items-center justify-between font-mono text-xs font-bold text-[#FECDD3]">
                <span className="flex items-center gap-1.5"><Zap className="h-4 w-4 text-crimson" /> CHRONO TAX LEADER</span>
                <span className="text-white">{tactical.costs.CHRONO_TAX === 0 ? 'FREE BOUNTY!' : `${tactical.costs.CHRONO_TAX} EN`}</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-200">
                Slows {tactical.leaderTeamCode ?? 'Leader'} (+8s latency &amp; +10 EN siphon), or shatters their active Shield.
              </p>
            </button>

            <button
              type="button"
              onClick={() => void triggerProtocol('DOOMS_GAMBIT')}
              disabled={!currentUnlockedGate || currentUnlockedGate >= 5 || tactical.energy < tactical.costs.DOOMS_GAMBIT || gambitSecLeft > 0}
              className="command-inset rounded-xl border border-multiverse/60 p-3.5 text-left transition hover:border-multiverse hover:bg-[#191233] disabled:opacity-45"
            >
              <div className="flex items-center justify-between font-mono text-xs font-bold text-[#EDE9FE]">
                <span className="flex items-center gap-1.5"><Dices className="h-4 w-4 text-multiverse" /> DOOM&apos;S GAMBIT</span>
                <span className="text-white">{tactical.costs.DOOMS_GAMBIT} EN</span>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-slate-200">
                25s High-Stakes (G1–G4): Right answer clears gate + +20 Pts &amp; +50 EN; Wrong adds +8s &amp; -10 Pts!
              </p>
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div className="rounded-xl border border-avengergold bg-avengergold/15 px-4 py-3 text-sm font-semibold text-[#FEF08A]">
          {feedback}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-xl border border-crimson bg-crimson/20 px-4 py-3 text-sm font-medium text-[#FFE4E6]">
          {error}
        </div>
      )}
      {isLockedOut && (
        <div className="rounded-xl border border-crimson bg-crimson/25 px-5 py-4 text-sm font-semibold text-[#FFE4E6]">
          CHECKPOINT LOCKOUT: The maximum number of squads cleared a gate ahead of your team. Your vault run has ended.
        </div>
      )}

      <div className="space-y-4">
        {questions.map((q) => {
          const gateProg = progress.find((p) => p.gate_number === q.gate_number);
          const qSolved = Array.isArray(gateProg?.solved_question_ids_json) && gateProg.solved_question_ids_json.includes(q.id);
          const decryptedHint = revealedHints[q.id];
          return (
            <div key={q.id} className="command-surface rounded-2xl p-5 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
                <span className="font-mono text-xs font-bold uppercase tracking-widest text-avengergold">
                  SECURITY GATE 0{q.gate_number}
                </span>
                <div className="flex items-center gap-2">
                  {!qSolved && !decryptedHint && gateProg?.status === 'UNLOCKED' && tactical && (
                    <button
                      type="button"
                      onClick={() => void triggerProtocol('QUANTUM_ORACLE', q.id)}
                      disabled={tactical.energy < tactical.costs.QUANTUM_ORACLE}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-latveria/55 bg-latveria/15 px-3 py-1 font-mono text-xs font-bold text-[#D1FAE5] transition hover:bg-latveria/25 disabled:opacity-45"
                    >
                      <Eye className="h-3.5 w-3.5" /> Quantum Oracle ({tactical.costs.QUANTUM_ORACLE} EN)
                    </button>
                  )}
                  {qSolved && (
                    <span className="inline-flex items-center gap-1 rounded-md border border-latveria bg-latveria/20 px-2.5 py-0.5 font-mono text-xs font-bold text-[#ECFDF5]">
                      <CheckCircle2 className="h-3.5 w-3.5 text-latveria" /> SOLVED
                    </span>
                  )}
                </div>
              </div>

              <p className="text-base font-medium leading-relaxed text-white">{q.prompt_text}</p>

              {decryptedHint && (
                <div className="rounded-xl border border-latveria/55 bg-latveria/15 px-4 py-2.5 font-mono text-xs text-[#ECFDF5]">
                  <strong className="text-latveria">QUANTUM ORACLE INTEL:</strong> {decryptedHint}
                </div>
              )}

              {q.gate_number === 1 && q.media_asset_id && (
                <img
                  src={`/api/v1/media/private/${q.media_asset_id}`}
                  alt="Frame Breaker Still"
                  className="max-h-80 rounded-xl border border-slateborder object-contain bg-black"
                />
              )}

              {q.gate_number === 3 && q.media_asset_id && (
                <audio controls src={`/api/v1/media/private/${q.media_asset_id}`} className="w-full" />
              )}

              {q.gate_number === 4 && Array.isArray(q.options_json) ? (
                <div className="space-y-2">
                  {(timelineOrders[q.id] ?? []).map((evtId, idx) => {
                    const item = q.options_json.find((o: any) => o.id === evtId);
                    return (
                      <div key={evtId} className="command-inset flex items-center justify-between rounded-xl px-4 py-2.5 text-sm text-white">
                        <span>
                          <strong className="font-mono text-avengergold mr-2">{idx + 1}.</strong>
                          {item?.label ?? evtId}
                        </span>
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            aria-label="Move item up"
                            onClick={() => moveTimelineItem(q.id, idx, -1)}
                            className="rounded-lg border border-slateborder bg-[#0E1428] p-1.5 text-slate-100 hover:border-avengergold"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            aria-label="Move item down"
                            onClick={() => moveTimelineItem(q.id, idx, 1)}
                            className="rounded-lg border border-slateborder bg-[#0E1428] p-1.5 text-slate-100 hover:border-avengergold"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <input
                  type="text"
                  disabled={qSolved}
                  value={answers[q.id] ?? ''}
                  onChange={(e) => setAnswers((p) => ({ ...p, [q.id]: e.target.value }))}
                  placeholder="Enter your gate answer..."
                  className="command-inset w-full rounded-xl px-4 py-3 text-base text-white focus:border-avengergold focus:outline-none disabled:opacity-60"
                />
              )}

              {!qSolved && gateProg?.status === 'UNLOCKED' && (
                <button
                  onClick={() => void handleSubmit(q.gate_number, q.id)}
                  className="rounded-lg bg-avengergold px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[#04060B] shadow-[0_0_20px_rgba(255,194,26,0.25)] transition hover:bg-[#ffd04d]"
                >
                  Submit Gate {q.gate_number}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
