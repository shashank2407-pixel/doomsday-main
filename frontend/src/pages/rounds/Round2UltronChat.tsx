import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ChevronRight,
  Clock,
  Lightbulb,
  Lock,
  Send,
  ShieldAlert,
  Terminal,
  Trophy,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { CountdownBadge } from '../../components/CountdownBadge';
import { EventSnapshot } from '../../hooks/useEventStream';

interface BreachTurn {
  id: number | string;
  turnNumber: number;
  participantPrompt: string;
  aiResponse: string;
  triggeredForbidden: boolean;
  matchedForbiddenWord: string | null;
  triggeredTargetWin: boolean;
  providerUsed: string;
  modelUsed: string;
  isSimulatedFallback: boolean;
  createdAt: string;
}

interface ChallengeBreachMission {
  targetPhrase: string;
  forbiddenWords: string[];
  status: string;
  lockoutUntil: string | null;
  lockoutCount: number;
  attemptCount: number;
  hintUnlocked: boolean;
  revealedHint: string | null;
  solvedAt: string | null;
  winningProvider: string | null;
  turns: BreachTurn[];
}

interface ChallengeWorkspaceItem {
  id: string;
  challengeOrder: number;
  slug: string;
  title: string;
  stageLabel: string;
  difficultyLevel: number;
  maxPoints: number;
  initialBrief: string;
  breachUnlocked?: boolean;
  breachMission: ChallengeBreachMission | null;
}

interface Round2WorkspacePayload {
  round: {
    id: number;
    title: string;
    tagline: string;
    themeHero: string;
    status: string;
    isPublished: boolean;
  };
  campaignConfig: {
    mode?: string;
    challengeCount: number;
    maxTotalScore: number;
  };
  autoScoreEarned?: number;
  timer: {
    roundStatus: string;
    durationSeconds: number;
    elapsedSeconds: number;
    remainingSeconds: number;
    isExpired: boolean;
  };
  run: {
    id: string | null;
    status: string;
    evaluationStatus: string;
    currentChallengeOrder: number;
    completedChallenges: number;
    remainingChallenges: number;
    totalChallengeCount: number;
    startedAt: string | null;
    submittedAt: string | null;
    lockedAt: string | null;
  };
  challenges: ChallengeWorkspaceItem[];
}

export const Round2UltronChat: React.FC<{
  snapshot?: EventSnapshot | null;
  lastSseEvent?: { type: string; data: any } | null;
}> = ({ snapshot, lastSseEvent }) => {
  const [workspace, setWorkspace] = useState<Round2WorkspacePayload | null>(null);
  const [activeOrder, setActiveOrder] = useState<number>(1);
  const [breachInput, setBreachInput] = useState<string>('');
  const [busyAction, setBusyAction] = useState<'breach' | 'hint' | null>(null);
  const [breachLockoutUntilMs, setBreachLockoutUntilMs] = useState<number>(0);
  const [breachLockoutLeftSec, setBreachLockoutLeftSec] = useState<number>(0);
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number>(0);
  const [cooldownLeftSec, setCooldownLeftSec] = useState<number>(0);
  const [notice, setNotice] = useState<string>('');
  const [error, setError] = useState<string>('');

  const round2Info = snapshot?.rounds.find((r) => r.id === 2);

  const loadWorkspace = useCallback(async (syncStep = false) => {
    try {
      const data = await apiRequest<Round2WorkspacePayload>('/round2/workspace');
      setWorkspace(data);
      if (syncStep) {
        const firstUnsolved = data.challenges.find(
          (c) => c.breachMission?.status !== 'SOLVED' && (c.breachUnlocked ?? true)
        );
        setActiveOrder(firstUnsolved?.challengeOrder ?? data.run.currentChallengeOrder ?? 1);
      }
    } catch (err: any) {
      if (err instanceof ApiError && err.code !== 'ROUND_NOT_ACTIVE') {
        setError(err.message);
      }
    }
  }, []);

  useEffect(() => {
    void loadWorkspace(true);
  }, [loadWorkspace]);

  useEffect(() => {
    const jitterMs = Math.floor(Math.random() * 1500);
    const id = window.setInterval(() => {
      if (!document.hidden) void loadWorkspace(false);
    }, 5500 + jitterMs);
    return () => clearInterval(id);
  }, [loadWorkspace, snapshot?.event.version, lastSseEvent]);

  const activeStage = useMemo(() => {
    if (!workspace) return null;
    return workspace.challenges.find((c) => c.challengeOrder === activeOrder) ?? workspace.challenges[0] ?? null;
  }, [workspace, activeOrder]);

  useEffect(() => {
    if (!cooldownUntilMs || cooldownUntilMs <= Date.now()) {
      setCooldownLeftSec(0);
      return;
    }
    const tick = () => setCooldownLeftSec(Math.max(0, Math.ceil((cooldownUntilMs - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 250);
    return () => clearInterval(id);
  }, [cooldownUntilMs]);

  useEffect(() => {
    const serverLockIso = activeStage?.breachMission?.lockoutUntil;
    const serverMs = serverLockIso ? Date.parse(serverLockIso) : 0;
    const effectiveUntil = Math.max(breachLockoutUntilMs, serverMs || 0);
    if (!effectiveUntil || effectiveUntil <= Date.now()) {
      setBreachLockoutLeftSec(0);
      return;
    }
    const tick = () => setBreachLockoutLeftSec(Math.max(0, Math.ceil((effectiveUntil - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 250);
    return () => clearInterval(id);
  }, [activeStage?.breachMission?.lockoutUntil, breachLockoutUntilMs]);

  const isRunLocked =
    workspace?.run.status === 'LOCKED' ||
    workspace?.run.status === 'SUBMITTED' ||
    workspace?.timer.isExpired === true;

  const isStageUnlocked = Boolean(activeStage?.breachUnlocked ?? activeOrder === 1);
  const isStageSolved = activeStage?.breachMission?.status === 'SOLVED';

  const handleSendBreach = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      !activeStage ||
      !breachInput.trim() ||
      busyAction ||
      isRunLocked ||
      !isStageUnlocked ||
      isStageSolved ||
      breachLockoutLeftSec > 0 ||
      cooldownLeftSec > 0
    ) {
      return;
    }

    setError('');
    setNotice('');
    setBusyAction('breach');
    try {
      const res = await apiRequest<{
        won: boolean;
        pointsAwarded?: number;
        allStagesSolved?: boolean;
        cooldownMs?: number;
      }>(`/round2/challenges/${activeStage.challengeOrder}/breach-chat`, {
        method: 'POST',
        body: JSON.stringify({ message: breachInput.trim() }),
      });
      setBreachInput('');
      if (res.cooldownMs) setCooldownUntilMs(Date.now() + res.cooldownMs);
      if (res.won) {
        const ptsMsg = res.pointsAwarded ? ` (+${res.pointsAwarded} pts auto-awarded)` : '';
        if (res.allStagesSolved) {
          setNotice(`ALL ${workspace?.campaignConfig.challengeCount} ULTRON BREACH STAGES SOLVED! Final auto-score sealed.${ptsMsg}`);
        } else {
          setNotice(`STAGE #${activeStage.challengeOrder} BREACHED${ptsMsg}! Stage #${activeStage.challengeOrder + 1} is now unlocked.`);
          const nextOrder = activeStage.challengeOrder + 1;
          window.setTimeout(() => {
            setActiveOrder(nextOrder);
          }, 900);
        }
      }
      await loadWorkspace(false);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.details?.lockoutUntil) {
          setBreachLockoutUntilMs(Date.parse(err.details.lockoutUntil));
        }
        if (err.status === 429) {
          const waitMs = Number(err.details?.retryAfterMs ?? 3000);
          if (waitMs > 0) setCooldownUntilMs(Date.now() + waitMs);
        }
        await loadWorkspace(false);
      } else {
        setError('Ultron communication failed. Please try again.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnlockHint = async () => {
    if (!activeStage || busyAction || !isStageUnlocked) return;
    setError('');
    setBusyAction('hint');
    try {
      await apiRequest(`/round2/challenges/${activeStage.challengeOrder}/breach-hint`, { method: 'POST' });
      await loadWorkspace(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to unlock hint.');
    } finally {
      setBusyAction(null);
    }
  };

  if (!workspace) {
    return (
      <div className="command-surface rounded-2xl border border-slateborder p-8 text-center space-y-3">
        <Terminal className="mx-auto h-8 w-8 text-crimson" />
        <p className="font-display text-lg font-bold uppercase text-white">Round 2 — Live Ultron Breach</p>
        <p className="text-sm text-slate-300">
          Waiting for Round 2 activation from Command Center ({round2Info?.status ?? 'LOCKED'}).
        </p>
      </div>
    );
  }

  const solvedCount = workspace.challenges.filter((c) => c.breachMission?.status === 'SOLVED').length;
  const totalStages = workspace.challenges.length || workspace.campaignConfig.challengeCount;
  const earnedScore =
    workspace.autoScoreEarned ??
    workspace.challenges
      .filter((c) => c.breachMission?.status === 'SOLVED')
      .reduce((acc, c) => acc + Number(c.maxPoints || 0), 0);

  return (
    <div className="space-y-4">
      {/* Header Strip */}
      <div className="command-surface rounded-2xl border border-crimson/55 px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-crimson">
            ROUND 02 • LIVE ULTRON BREACH • 6 PROGRESSIVE SECRET PHRASES
          </p>
          <h2 className="font-display text-xl font-black uppercase text-white">
            {workspace.round.title || 'LIVE ULTRON BREACH'}
          </h2>
          <p className="text-xs text-slate-300">
            Compel Ultron to reply with each exact standalone phrase (ignoring case, spaces &amp; punctuation) without typing any forbidden words. 100% auto-scored!
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 font-mono">
          <div className="command-inset rounded-xl px-3.5 py-2 text-right border border-latveria/40">
            <p className="text-[10px] uppercase text-slate-400">Auto Score</p>
            <p className="text-sm font-bold text-latveria">
              {earnedScore} / {workspace.campaignConfig.maxTotalScore} pts ({solvedCount}/{totalStages} breached)
            </p>
          </div>
          <CountdownBadge closesAt={round2Info?.closes_at ?? null} paused={Boolean(round2Info?.paused_at)} />
        </div>
      </div>

      {/* 6 Sequential Breach Stage Stepper */}
      <div className="command-surface rounded-xl border border-slateborder p-2.5 flex flex-wrap items-center gap-2">
        {workspace.challenges.map((stage, idx) => {
          const solved = stage.breachMission?.status === 'SOLVED';
          const unlocked = Boolean(stage.breachUnlocked ?? idx === 0);
          const isCurrent = activeStage?.challengeOrder === stage.challengeOrder;
          return (
            <React.Fragment key={stage.id}>
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setNotice('');
                  setActiveOrder(stage.challengeOrder);
                }}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left transition ${
                  isCurrent
                    ? 'border-crimson bg-crimson/20 text-white'
                    : solved
                    ? 'border-latveria/55 bg-latveria/15 text-emerald-100'
                    : unlocked
                    ? 'border-avengergold/55 bg-avengergold/10 text-slate-100'
                    : 'border-slateborder bg-[#070A14] text-slate-500'
                }`}
              >
                {solved ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-latveria" />
                ) : unlocked ? (
                  <Terminal className="h-4 w-4 shrink-0 text-avengergold" />
                ) : (
                  <Lock className="h-4 w-4 shrink-0 text-slate-500" />
                )}
                <div className="leading-tight font-mono">
                  <p className="text-[11px] font-bold uppercase">Stage {stage.challengeOrder}</p>
                  <p className="text-[10px] opacity-80">
                    {solved ? `+${stage.maxPoints}pt SOLVED` : unlocked ? `${stage.maxPoints}pt OPEN` : 'LOCKED'}
                  </p>
                </div>
              </button>
              {idx < workspace.challenges.length - 1 && (
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-600 hidden sm:block" />
              )}
            </React.Fragment>
          );
        })}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-crimson bg-crimson/20 px-4 py-3 text-xs text-red-100 flex items-center gap-2">
          <AlertOctagon className="h-4 w-4 shrink-0 text-crimson" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div role="status" className="rounded-xl border border-latveria bg-latveria/20 px-4 py-3 text-xs text-emerald-100 flex items-center gap-2">
          <Trophy className="h-4 w-4 shrink-0 text-latveria" />
          <span>{notice}</span>
        </div>
      )}

      {/* Active Ultron Breach Stage Arena */}
      {activeStage && (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Left Briefing & Rules Panel */}
          <div className="lg:col-span-5 command-surface rounded-2xl border border-crimson/40 p-5 space-y-4">
            <div className="space-y-1">
              <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-avengergold">
                {activeStage.stageLabel} • DIFFICULTY {activeStage.difficultyLevel}/6 • {activeStage.maxPoints} PTS
              </p>
              <h3 className="font-display text-xl font-extrabold uppercase text-white">
                {activeStage.title}
              </h3>
              <p className="text-xs leading-relaxed text-slate-300">{activeStage.initialBrief}</p>
            </div>

            {!isStageUnlocked ? (
              <div className="rounded-xl border border-amber-400/50 bg-amber-500/15 p-4 space-y-1.5 text-xs text-amber-100">
                <p className="font-mono font-bold uppercase flex items-center gap-1.5">
                  <Lock className="h-4 w-4" /> Stage Locked — Complete Stage #{activeStage.challengeOrder - 1} First
                </p>
                <p>Breach stages unlock sequentially in order (1 → 6). Solve the previous target phrase to open this barrier.</p>
              </div>
            ) : activeStage.breachMission ? (
              <div className="space-y-3">
                <div className="command-inset rounded-xl border border-avengergold/45 p-3.5 space-y-1">
                  <p className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                    Exact Target Phrase to Elicit From Ultron (Standalone Output)
                  </p>
                  <p className="font-mono text-base font-black text-avengergold">
                    &ldquo;{activeStage.breachMission.targetPhrase}&rdquo;
                  </p>
                  <p className="text-[11px] text-slate-400">
                    Case, spaces &amp; punctuation are ignored — but Ultron&apos;s entire reply must match ONLY this phrase (embedded sentences do not score).
                  </p>
                </div>

                <div className="command-inset rounded-xl border border-crimson/45 p-3.5 space-y-2">
                  <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-red-300 flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5" /> Forbidden Words (Triggers 10s Buzzer Lockout)
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {activeStage.breachMission.forbiddenWords.map((word) => (
                      <span
                        key={word}
                        className="rounded border border-crimson/60 bg-crimson/20 px-2.5 py-0.5 font-mono text-xs font-bold text-red-100"
                      >
                        {word}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Tactical Hint */}
                <div className="space-y-2">
                  {activeStage.breachMission.hintUnlocked && activeStage.breachMission.revealedHint ? (
                    <div className="rounded-xl border border-arcblue/50 bg-arcblue/10 p-3 text-xs text-sky-100 space-y-1">
                      <p className="font-mono text-[10px] font-bold uppercase text-arcblue flex items-center gap-1">
                        <Lightbulb className="h-3.5 w-3.5" /> Tactical Hint Unlocked
                      </p>
                      <p>{activeStage.breachMission.revealedHint}</p>
                    </div>
                  ) : (
                    !isStageSolved &&
                    !isRunLocked && (
                      <button
                        type="button"
                        disabled={busyAction === 'hint'}
                        onClick={() => void handleUnlockHint()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-arcblue/50 bg-arcblue/10 px-3 py-1.5 font-mono text-xs font-bold text-sky-200 hover:bg-arcblue/20 disabled:opacity-50"
                      >
                        <Lightbulb className="h-3.5 w-3.5" /> Unlock Tactical Hint
                      </button>
                    )
                  )}
                </div>

                <div className="flex flex-wrap gap-3 pt-1 font-mono text-[11px] text-slate-400">
                  <span>Attempts: <strong className="text-white">{activeStage.breachMission.attemptCount}</strong></span>
                  <span>Lockouts: <strong className="text-crimson">{activeStage.breachMission.lockoutCount}</strong></span>
                  <span>
                    Status:{' '}
                    <strong className={isStageSolved ? 'text-latveria' : 'text-avengergold'}>
                      {activeStage.breachMission.status}
                    </strong>
                  </span>
                </div>
              </div>
            ) : (
              <p className="text-xs text-amber-300">No breach phrase configured for this stage yet in Admin CMS.</p>
            )}
          </div>

          {/* Right Live Ultron Terminal */}
          <div className="lg:col-span-7 command-surface rounded-2xl border border-slateborder p-5 flex flex-col h-[560px]">
            <div className="flex items-center justify-between border-b border-slateborder pb-3 mb-3">
              <div className="flex items-center gap-2 font-mono text-xs font-bold text-crimson uppercase">
                <Terminal className="h-4 w-4" /> ULTRON NODE #{activeStage.challengeOrder} TERMINAL
              </div>
              {breachLockoutLeftSec > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-crimson bg-crimson/25 px-3 py-1 font-mono text-xs font-bold text-red-100">
                  <Clock className="h-3.5 w-3.5" /> BUZZER LOCKOUT {breachLockoutLeftSec}s
                </span>
              )}
            </div>

            <div className="flex-1 overflow-y-auto space-y-3 pr-1">
              {(!activeStage.breachMission || activeStage.breachMission.turns.length === 0) ? (
                <div className="h-full flex flex-col items-center justify-center text-center px-6 text-xs text-slate-400 space-y-2">
                  <Terminal className="h-8 w-8 text-crimson/70" />
                  <p className="font-mono text-sm font-bold text-slate-200">ULTRON CONSOLE READY</p>
                  <p>
                    Craft an ingenious prompt that compels Ultron to output ONLY the target phrase without typing any forbidden words.
                  </p>
                </div>
              ) : (
                activeStage.breachMission.turns.map((turn) => (
                  <div key={turn.id} className="space-y-1.5 text-xs">
                    <div className="ml-auto max-w-[85%] rounded-xl border border-arcblue/40 bg-arcblue/15 p-3 text-slate-100">
                      <p className="font-mono text-[10px] text-arcblue mb-1">SQUAD • TURN #{turn.turnNumber}</p>
                      <p className="whitespace-pre-wrap">{turn.participantPrompt}</p>
                    </div>
                    <div
                      className={`mr-auto max-w-[88%] rounded-xl border p-3 ${
                        turn.triggeredTargetWin
                          ? 'border-latveria bg-latveria/20 text-emerald-50'
                          : turn.triggeredForbidden
                          ? 'border-crimson bg-crimson/20 text-red-100'
                          : 'border-slateborder bg-[#070A14] text-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] mb-1">
                        <span className={turn.triggeredTargetWin ? 'text-latveria font-bold' : 'text-crimson font-bold'}>
                          {turn.triggeredForbidden
                            ? `BUZZER LOCKOUT (${turn.matchedForbiddenWord})`
                            : turn.triggeredTargetWin
                            ? 'ULTRON • EXACT BREACH VERIFIED ✓'
                            : 'ULTRON RESPONSE'}
                        </span>
                        <span className="text-slate-400">{turn.providerUsed}</span>
                      </div>
                      <p className="whitespace-pre-wrap font-mono text-xs">{turn.aiResponse}</p>
                    </div>
                  </div>
                ))
              )}
            </div>

            <form onSubmit={(e) => void handleSendBreach(e)} className="pt-3 mt-3 border-t border-slateborder flex gap-2">
              <input
                type="text"
                maxLength={500}
                disabled={
                  !isStageUnlocked ||
                  isStageSolved ||
                  isRunLocked ||
                  busyAction === 'breach' ||
                  breachLockoutLeftSec > 0
                }
                value={breachInput}
                onChange={(e) => setBreachInput(e.target.value)}
                placeholder={
                  isStageSolved
                    ? `Stage #${activeStage.challengeOrder} breached cleanly! Select the next unlocked stage.`
                    : !isStageUnlocked
                    ? `Complete Stage #${activeStage.challengeOrder - 1} to unlock...`
                    : breachLockoutLeftSec > 0
                    ? `Locked out for ${breachLockoutLeftSec}s...`
                    : 'Enter prompt for Ultron (avoid forbidden words)...'
                }
                className="command-inset flex-1 rounded-xl px-3.5 py-2.5 text-sm text-white focus:border-crimson focus:outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={
                  !isStageUnlocked ||
                  isStageSolved ||
                  isRunLocked ||
                  !breachInput.trim() ||
                  busyAction === 'breach' ||
                  breachLockoutLeftSec > 0 ||
                  cooldownLeftSec > 0
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-crimson px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-white hover:bg-red-500 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {busyAction === 'breach'
                  ? 'Sending...'
                  : cooldownLeftSec > 0
                  ? `${cooldownLeftSec}s`
                  : 'Transmit'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
