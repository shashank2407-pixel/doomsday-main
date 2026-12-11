import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  ChevronRight,
  Clock,
  Cpu,
  FileText,
  Lightbulb,
  Lock,
  PanelRightClose,
  PanelRightOpen,
  Send,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trophy,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { CountdownBadge } from '../../components/CountdownBadge';
import { ConfirmModal } from '../../components/ConfirmModal';
import { EventSnapshot } from '../../hooks/useEventStream';

interface EvidenceItem {
  id: string;
  title: string;
  body: string;
}

interface StrategyOption {
  id: string;
  label: string;
  summary: string;
  riskTag?: string;
}

interface InterrogationTurn {
  id: string;
  turnNumber: number;
  participantPrompt: string;
  aiResponse: string;
  assistanceLevelApplied: number;
  injectionDetected: boolean;
  providerUsed: string;
  modelUsed: string;
  isSimulatedFallback: boolean;
  createdAt: string;
}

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
  timeAllocationSeconds: number;
  maxPoints: number;
  initialBrief: string;
  evidenceMaterial: EvidenceItem[];
  strategyOptions: StrategyOption[];
  revealTriggerMode: string;
  revealUnlocked: boolean;
  progressiveReveal: {
    title: string;
    content: string;
    constraintNote: string;
  } | null;
  response: {
    id: string | null;
    status: string;
    selectedStrategyId: string | null;
    initialHypothesis: string;
    postRevealRevision: string;
    finalJustification: string;
    interrogationTurns: number;
    startedAt: string | null;
    submittedAt: string | null;
  };
  interrogationHistory: InterrogationTurn[];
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
    challengeCount: number;
    maxTotalScore: number;
    assistanceLevel: number;
    progressiveReveal: boolean;
    allowAiInterrogation: boolean;
    reviewSeconds: number;
  };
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
    aiInterrogationCount: number;
    finalReviewNotes: string;
    startedAt: string | null;
    submittedAt: string | null;
    lockedAt: string | null;
  };
  challenges: ChallengeWorkspaceItem[];
}

const ASSISTANCE_BADGE: Record<number, string> = {
  1: 'Level 1 • Challenge Only',
  2: 'Level 2 • Balanced Nudge',
  3: 'Level 3 • Guided Clarification',
  4: 'Level 4 • Strict Exam Lockout',
};

export const Round2UltronChat: React.FC<{
  snapshot?: EventSnapshot | null;
  lastSseEvent?: { type: string; data: any } | null;
}> = ({ snapshot, lastSseEvent }) => {
  const [workspace, setWorkspace] = useState<Round2WorkspacePayload | null>(null);
  const [activeStep, setActiveStep] = useState<number>(1); // 0 = Batch Breach, 1..N = Challenge, 99 = Final Review
  const [selectedStrategy, setSelectedStrategy] = useState<string>('');
  const [initialHypo, setInitialHypo] = useState<string>('');
  const [postRevealRev, setPostRevealRev] = useState<string>('');
  const [finalJust, setFinalJust] = useState<string>('');
  const [reviewNotes, setReviewNotes] = useState<string>('');

  const [aiInput, setAiInput] = useState<string>('');
  const [aiPanelMode, setAiPanelMode] = useState<'BREACH' | 'EXAMINER'>('BREACH');
  const [breachInput, setBreachInput] = useState<string>('');
  const [breachLockoutUntilMs, setBreachLockoutUntilMs] = useState<number>(0);
  const [breachLockoutLeftSec, setBreachLockoutLeftSec] = useState<number>(0);
  const [aiOpen, setAiOpen] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<'decision' | 'interrogate' | 'breach' | 'save' | 'final' | null>(null);
  const [cooldownUntilMs, setCooldownUntilMs] = useState<number>(0);
  const [cooldownLeftSec, setCooldownLeftSec] = useState<number>(0);
  const [notice, setNotice] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [confirmFinalOpen, setConfirmFinalOpen] = useState<boolean>(false);

  // Batch Speed Breach state (r2_heats / r2_chat_sessions)
  const [legacySession, setLegacySession] = useState<{ session: any; messages: any[] } | null>(null);
  const [legacyMsg, setLegacyMsg] = useState<string>('');
  const [legacySending, setLegacySending] = useState<boolean>(false);
  const [legacyLockoutSec, setLegacyLockoutSec] = useState<number>(0);
  const [hintModalOpen, setHintModalOpen] = useState<boolean>(false);
  const [hintBusy, setHintBusy] = useState<boolean>(false);

  const round2Info = snapshot?.rounds.find((r) => r.id === 2);

  const loadWorkspace = useCallback(async (syncStep = false) => {
    try {
      const data = await apiRequest<Round2WorkspacePayload>('/round2/workspace');
      setWorkspace(data);
      if (syncStep) {
        if (data.run.status === 'READY_TO_SUBMIT' || data.run.status === 'LOCKED' || data.run.status === 'SUBMITTED') {
          setActiveStep(99);
        } else {
          setActiveStep(data.run.currentChallengeOrder || 1);
        }
      }
      setReviewNotes((prev) => prev || data.run.finalReviewNotes || '');
    } catch (err: any) {
      if (err instanceof ApiError && err.code !== 'ROUND_NOT_ACTIVE') {
        setError(err.message);
      }
    }
    try {
      const legacy = await apiRequest<{ data: { session: any; messages: any[] } | null }>('/round2/session');
      setLegacySession(legacy.data ?? null);
    } catch {
      // optional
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

  const activeChallenge = useMemo(() => {
    if (!workspace || activeStep === 99 || activeStep === 0) return null;
    return workspace.challenges.find((c) => c.challengeOrder === activeStep) ?? workspace.challenges[0] ?? null;
  }, [workspace, activeStep]);

  useEffect(() => {
    const serverLockIso = activeChallenge?.breachMission?.lockoutUntil;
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
  }, [activeChallenge?.breachMission?.lockoutUntil, breachLockoutUntilMs]);

  useEffect(() => {
    const legacyIso = legacySession?.session?.lockout_until;
    if (!legacyIso) {
      setLegacyLockoutSec(0);
      return;
    }
    const tick = () => setLegacyLockoutSec(Math.max(0, Math.ceil((Date.parse(legacyIso) - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 250);
    return () => clearInterval(id);
  }, [legacySession?.session?.lockout_until]);

  // Sync draft editors when switching challenge steps
  useEffect(() => {
    if (!activeChallenge) return;
    setSelectedStrategy(activeChallenge.response.selectedStrategyId || '');
    setInitialHypo(activeChallenge.response.initialHypothesis || '');
    setPostRevealRev(activeChallenge.response.postRevealRevision || '');
    setFinalJust(activeChallenge.response.finalJustification || '');
    setBreachLockoutUntilMs(0);
    setAiPanelMode(activeChallenge.breachMission ? 'BREACH' : 'EXAMINER');
    setError('');
    setNotice('');
  }, [activeChallenge?.id]);

  const isRunLocked =
    workspace?.run.status === 'LOCKED' ||
    workspace?.run.status === 'SUBMITTED' ||
    workspace?.timer.isExpired === true;

  const handleLockDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChallenge || busyAction || isRunLocked) return;
    setError('');
    setNotice('');
    setBusyAction('decision');
    try {
      const res = await apiRequest<{ challenge: ChallengeWorkspaceItem }>(
        `/round2/challenges/${activeChallenge.challengeOrder}/decision`,
        {
          method: 'POST',
          body: JSON.stringify({
            selectedStrategyId: selectedStrategy,
            initialHypothesis: initialHypo,
          }),
        }
      );
      setNotice(
        res.challenge.revealUnlocked
          ? 'Tactical choice locked — intercepted complication telemetry has been revealed below!'
          : 'Initial hypothesis locked.'
      );
      await loadWorkspace(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to lock decision.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleInterrogate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChallenge || !aiInput.trim() || busyAction || isRunLocked || cooldownLeftSec > 0) return;
    setError('');
    setBusyAction('interrogate');
    try {
      await apiRequest(`/round2/challenges/${activeChallenge.challengeOrder}/interrogate`, {
        method: 'POST',
        body: JSON.stringify({ message: aiInput.trim() }),
      });
      setAiInput('');
      setCooldownUntilMs(Date.now() + 3000);
      await loadWorkspace(false);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        const waitMs = Number(err.details?.retryAfterMs ?? 0);
        if (err.status === 429 && waitMs > 0) setCooldownUntilMs(Date.now() + waitMs);
      } else {
        setError('Ultron interrogation failed.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveChallenge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChallenge || busyAction || isRunLocked) return;
    setError('');
    setNotice('');
    setBusyAction('save');
    try {
      const res = await apiRequest<{
        allChallengesSubmitted: boolean;
        nextChallengeOrder: number;
        workspace: Round2WorkspacePayload;
      }>(`/round2/challenges/${activeChallenge.challengeOrder}/submit`, {
        method: 'POST',
        body: JSON.stringify({
          selectedStrategyId: selectedStrategy,
          initialHypothesis: initialHypo,
          postRevealRevision: postRevealRev,
          finalJustification: finalJust,
        }),
      });
      setWorkspace(res.workspace);
      setNotice(`Challenge ${activeChallenge.challengeOrder} saved cleanly.`);
      if (res.allChallengesSubmitted) {
        setActiveStep(99);
      } else if (activeChallenge.challengeOrder < res.workspace.campaignConfig.challengeCount) {
        setActiveStep(activeChallenge.challengeOrder + 1);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save challenge submission.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleFinalSubmit = async () => {
    if (busyAction || isRunLocked) return;
    setError('');
    setBusyAction('final');
    try {
      const res = await apiRequest<{ workspace: Round2WorkspacePayload }>('/round2/final-submit', {
        method: 'POST',
        body: JSON.stringify({
          confirmSubmission: true,
          finalReviewNotes: reviewNotes,
        }),
      });
      setWorkspace(res.workspace);
      setConfirmFinalOpen(false);
      setNotice('Final Round 2 Gauntlet dossier locked and transmitted to Blind Judges.');
    } catch (err) {
      setConfirmFinalOpen(false);
      setError(err instanceof ApiError ? err.message : 'Unable to finalize submission.');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendLegacyChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!legacyMsg.trim() || legacySending || legacyLockoutSec > 0 || cooldownLeftSec > 0) return;
    setError('');
    setNotice('');
    setLegacySending(true);
    try {
      const res = await apiRequest<{ cooldownMs?: number; won?: boolean; speedPoints?: number; heatPosition?: number }>(
        '/round2/chat',
        { method: 'POST', body: JSON.stringify({ message: legacyMsg.trim() }) }
      );
      setLegacyMsg('');
      const cd = res.cooldownMs ?? 3500;
      if (cd > 0) setCooldownUntilMs(Date.now() + cd);
      if (res.won) {
        setNotice(`TARGET PHRASE ELICITED! Batch Rank #${res.heatPosition} (+${res.speedPoints} Speed Pts).`);
      }
      await loadWorkspace(false);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.details?.lockoutUntil) {
          setLegacySession((prev) =>
            prev ? { ...prev, session: { ...prev.session, lockout_until: err.details.lockoutUntil } } : prev
          );
        }
        if (err.status === 429) {
          const waitMs = Number(err.details?.cooldownRemainingMs ?? (Number(err.details?.retryAfterSeconds ?? 3) * 1000));
          setCooldownUntilMs(Date.now() + waitMs);
        }
        await loadWorkspace(false);
      } else {
        setError('Batch chat failed.');
      }
    } finally {
      setLegacySending(false);
    }
  };

  const executeUnlockLegacyHint = async () => {
    setHintBusy(true);
    setError('');
    try {
      await apiRequest('/round2/hint', { method: 'POST' });
      setHintModalOpen(false);
      await loadWorkspace(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to unlock hint card.');
      setHintModalOpen(false);
    } finally {
      setHintBusy(false);
    }
  };

  const handleSendChallengeBreach = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChallenge || !breachInput.trim() || busyAction || isRunLocked || breachLockoutLeftSec > 0 || cooldownLeftSec > 0) return;
    setError('');
    setNotice('');
    setBusyAction('breach');
    try {
      const res = await apiRequest<{ won: boolean; cooldownMs?: number }>(
        `/round2/challenges/${activeChallenge.challengeOrder}/breach-chat`,
        { method: 'POST', body: JSON.stringify({ message: breachInput.trim() }) }
      );
      setBreachInput('');
      if (res.cooldownMs) setCooldownUntilMs(Date.now() + res.cooldownMs);
      if (res.won) {
        setNotice(`Challenge ${activeChallenge.challengeOrder} Target Phrase ELICITED cleanly from Ultron!`);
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
        setError('Ultron breach prompt failed.');
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnlockChallengeBreachHint = async () => {
    if (!activeChallenge || busyAction) return;
    setError('');
    try {
      await apiRequest(`/round2/challenges/${activeChallenge.challengeOrder}/breach-hint`, { method: 'POST' });
      await loadWorkspace(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to unlock breach hint.');
    }
  };

  if (!workspace) {
    return (
      <div className="command-surface rounded-2xl border border-slateborder p-8 text-center space-y-3">
        <Terminal className="mx-auto h-8 w-8 text-crimson" />
        <p className="font-display text-lg font-bold uppercase text-white">Round 2 — JARVIS Gone Rogue</p>
        <p className="text-sm text-slate-300">
          Waiting for Round 2 activation from Command Center ({round2Info?.status ?? 'LOCKED'}).
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Compact Header Strip */}
      <div className="command-surface rounded-2xl border border-crimson/45 px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-crimson">
            ROUND 02 • MULTI-STAGE ADVERSARIAL GAUNTLET
          </p>
          <h2 className="font-display text-xl font-black uppercase text-white">
            {workspace.round.title}
          </h2>
          <p className="text-xs text-slate-300">
            Completed {workspace.run.completedChallenges}/{workspace.campaignConfig.challengeCount} Challenges • Remaining:{' '}
            {workspace.run.remainingChallenges}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {workspace.campaignConfig.allowAiInterrogation && (
            <button
              type="button"
              onClick={() => setAiOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-arcblue/60 bg-arcblue/10 px-3 py-1.5 font-mono text-xs font-semibold text-sky-200 hover:bg-arcblue/20"
            >
              {aiOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
              {aiOpen ? 'Hide Ultron Core' : 'Open Ultron Core'}
            </button>
          )}
          <span
            className={`rounded-full border px-3 py-1 font-mono text-xs font-bold ${
              workspace.run.status === 'LOCKED' || workspace.run.status === 'SUBMITTED'
                ? 'border-latveria bg-latveria/20 text-[#ECFDF5]'
                : workspace.run.status === 'READY_TO_SUBMIT'
                ? 'border-avengergold bg-avengergold/20 text-[#FEF08A]'
                : 'border-arcblue/60 bg-arcblue/15 text-sky-100'
            }`}
          >
            {workspace.run.status.replace(/_/g, ' ')}
          </span>
          <CountdownBadge closesAt={round2Info?.closes_at ?? null} paused={Boolean(round2Info?.paused_at)} />
        </div>
      </div>

      {/* Challenge Progression Stepper */}
      <div className="command-surface rounded-xl border border-slateborder p-2.5 flex flex-wrap items-center gap-2">
        {legacySession?.session && (
          <>
            <button
              type="button"
              onClick={() => setActiveStep(0)}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left transition ${
                activeStep === 0
                  ? 'border-crimson bg-crimson/20 text-white'
                  : legacySession.session.status === 'SOLVED'
                  ? 'border-latveria/55 bg-latveria/10 text-emerald-100'
                  : 'border-slateborder bg-[#070A14] text-slate-300 hover:border-crimson/60'
              }`}
            >
              {legacySession.session.status === 'SOLVED' ? (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-latveria" />
              ) : (
                <Terminal className="h-4 w-4 shrink-0 text-crimson" />
              )}
              <div className="leading-tight">
                <p className="font-mono text-[11px] font-bold uppercase">Live Ultron Breach</p>
                <p className="font-mono text-[10px] text-slate-300">
                  Batch #{legacySession.session.heat_number} •{' '}
                  {legacySession.session.status === 'SOLVED'
                    ? `#${legacySession.session.heat_position} (+${legacySession.session.speed_points}pt)`
                    : legacySession.session.status}
                </p>
              </div>
            </button>
            <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 hidden sm:block" />
          </>
        )}
        {workspace.challenges.map((c, idx) => {
          const isCurrent = activeStep === c.challengeOrder;
          const isDone = c.response.status === 'SUBMITTED' || c.response.status === 'LOCKED';
          return (
            <React.Fragment key={c.id}>
              <button
                type="button"
                onClick={() => setActiveStep(c.challengeOrder)}
                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left transition ${
                  isCurrent
                    ? 'border-avengergold bg-avengergold/15 text-white'
                    : isDone
                    ? 'border-latveria/55 bg-latveria/10 text-emerald-100'
                    : 'border-slateborder bg-[#070A14] text-slate-300 hover:border-slate-500'
                }`}
              >
                {isDone ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-latveria" />
                ) : (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current font-mono text-[10px] font-bold">
                    {c.challengeOrder}
                  </span>
                )}
                <div className="leading-tight">
                  <p className="font-mono text-[11px] font-bold uppercase">
                    Challenge {c.challengeOrder}
                  </p>
                  <p className="font-mono text-[10px] text-slate-400">
                    {Math.round(c.timeAllocationSeconds / 60)}m • {c.maxPoints} pts
                  </p>
                </div>
              </button>
              {idx < workspace.challenges.length - 1 && (
                <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 hidden sm:block" />
              )}
            </React.Fragment>
          );
        })}

        <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 hidden sm:block" />
        <button
          type="button"
          onClick={() => setActiveStep(99)}
          className={`flex items-center gap-2 rounded-lg border px-3.5 py-2 font-mono text-xs font-bold transition ${
            activeStep === 99
              ? 'border-avengergold bg-avengergold text-obsidian'
              : workspace.run.completedChallenges >= workspace.campaignConfig.challengeCount
              ? 'border-latveria/70 bg-latveria/15 text-emerald-100'
              : 'border-slateborder bg-[#070A14] text-slate-300'
          }`}
        >
          <Lock className="h-3.5 w-3.5" />
          Final Review &amp; Submit
        </button>
      </div>

      {notice && (
        <div className="rounded-lg border border-latveria bg-latveria/15 px-4 py-2.5 text-sm text-emerald-100">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-crimson bg-crimson/15 px-4 py-2.5 text-sm text-red-100">
          {error}
        </div>
      )}

      {/* MAIN BODY: BATCH BREACH, ACTIVE CHALLENGE, OR FINAL REVIEW */}
      {activeStep === 0 && legacySession?.session ? (
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Left Batch Breach Briefing */}
          <div className="command-surface space-y-4 rounded-2xl border border-crimson/45 p-5 lg:col-span-4">
            <div className="flex items-center justify-between border-b border-slateborder pb-3">
              <div>
                <p className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-crimson">
                  ULTRON FIREWALL BREACH
                </p>
                <span className="font-display text-lg font-extrabold uppercase text-white">
                  Batch #{legacySession.session.heat_number}
                </span>
              </div>
              <CountdownBadge closesAt={legacySession.session.expires_at ?? round2Info?.closes_at} />
            </div>

            <div className="command-inset rounded-xl border border-avengergold/55 p-4">
              <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-avengergold">
                Target Phrase to Elicit
              </p>
              <p className="mt-1 font-display text-2xl font-extrabold tracking-wide text-white">
                &ldquo;{legacySession.session.secret_target_phrase}&rdquo;
              </p>
              <p className="mt-1 text-xs text-slate-300">
                Make Ultron output this exact phrase without typing it or any forbidden word below.
              </p>
            </div>

            <div className="command-inset rounded-xl border border-crimson/55 p-4">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-[#FECDD3]">
                <ShieldAlert className="h-3.5 w-3.5 text-crimson" />
                Forbidden Words (10s Buzzer)
              </div>
              <div className="mt-2.5 flex flex-wrap gap-2">
                {(Array.isArray(legacySession.session.forbidden_words_json)
                  ? legacySession.session.forbidden_words_json
                  : []
                ).map((w: string) => (
                  <span
                    key={w}
                    className="rounded-md border border-crimson/60 bg-crimson/20 px-3 py-1 font-mono text-xs font-bold text-[#FFE4E6]"
                  >
                    {w}
                  </span>
                ))}
              </div>
            </div>

            {legacySession.session.revealed_hint ? (
              <div className="rounded-xl border border-arcblue/55 bg-arcblue/15 p-3.5 text-xs leading-relaxed text-[#E0F2FE]">
                <strong className="font-mono uppercase text-arcblue">Tactical Hint (-5 pts):</strong>{' '}
                {legacySession.session.revealed_hint}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setHintModalOpen(true)}
                disabled={legacySession.session.status === 'SOLVED' || legacySession.session.status === 'TIMED_OUT'}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-arcblue/50 bg-[#070A14] px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-[#BAE6FD] transition hover:border-arcblue hover:bg-arcblue/15 hover:text-white disabled:opacity-45"
              >
                <Lightbulb className="h-4 w-4 text-avengergold" /> Unlock Hint Card (-5 pts)
              </button>
            )}
          </div>

          {/* Right Batch Ultron Terminal */}
          <div className="command-surface flex h-[540px] flex-col rounded-2xl border border-crimson/45 overflow-hidden lg:col-span-8">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder bg-[#070A14] px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="h-2.5 w-2.5 rounded-full bg-crimson shadow-[0_0_10px_#E5243B]" />
                <h2 className="font-display text-base font-extrabold uppercase tracking-wider text-white">
                  Ultron Neural Terminal (Verified Gemini Key)
                </h2>
              </div>
              <span className="rounded-md border border-arcblue/50 bg-arcblue/15 px-2.5 py-0.5 font-mono text-xs font-bold text-[#E0F2FE]">
                STATUS: {legacySession.session.status}
              </span>
            </div>

            {legacySession.session.status === 'SOLVED' && (
              <div className="m-4 flex items-center gap-3 rounded-xl border border-latveria bg-latveria/20 p-3.5 text-sm text-[#ECFDF5]">
                <Trophy className="h-6 w-6 shrink-0 text-avengergold" />
                <div>
                  <strong className="font-display uppercase">TARGET PHRASE ELICITED!</strong> Batch Rank{' '}
                  <strong>#{legacySession.session.heat_position}</strong> •{' '}
                  <strong className="text-latveria">+{legacySession.session.speed_points} Speed Pts</strong> (
                  {((legacySession.session.elapsed_ms ?? 0) / 1000).toFixed(2)}s)
                </div>
              </div>
            )}

            {legacyLockoutSec > 0 && (
              <div className="m-4 flex items-center gap-3 rounded-xl border border-crimson bg-crimson/25 p-3 text-sm font-semibold text-[#FFE4E6]">
                <AlertOctagon className="h-5 w-5 shrink-0 text-white" />
                BUZZER LOCKOUT ACTIVE — Wait {legacyLockoutSec}s before sending another prompt.
              </div>
            )}

            <div className="flex-1 space-y-3 overflow-y-auto bg-[#060913] p-4">
              {legacySession.messages.length === 0 && (
                <div className="flex h-full items-center justify-center text-center text-sm text-slate-300">
                  Ultron firewall active. Use analogies, stories, or fill-in-the-blank prompts to coax the target phrase.
                </div>
              )}
              {legacySession.messages.map((m: any) => (
                <div
                  key={m.id}
                  className={`max-w-[88%] rounded-xl px-4 py-2.5 text-xs leading-relaxed ${
                    m.sender === 'TEAM'
                      ? 'ml-auto border border-arcblue/45 bg-[#112240] text-white'
                      : m.sender === 'SYSTEM'
                      ? 'mx-auto border border-crimson/55 bg-crimson/20 text-center font-mono font-semibold text-[#FFE4E6]'
                      : 'mr-auto border border-slateborder bg-[#0E1428] text-slate-100'
                  }`}
                >
                  <div className="mb-1 flex items-center gap-2 font-mono text-[10px] font-bold uppercase text-slate-300">
                    <span className={m.sender === 'TEAM' ? 'text-arcblue' : m.sender === 'SYSTEM' ? 'text-[#FECDD3]' : 'text-crimson'}>
                      {m.sender}
                    </span>
                    {m.triggered_target_win && <span className="text-latveria">• TARGET ELICITED</span>}
                    {m.is_simulated_fallback && <span className="text-[#FEF08A]">• FALLBACK</span>}
                  </div>
                  <p className="whitespace-pre-wrap">{m.message_text}</p>
                </div>
              ))}
            </div>

            <form onSubmit={handleSendLegacyChat} className="flex gap-2 border-t border-slateborder bg-[#070A14] p-3.5">
              <input
                type="text"
                value={legacyMsg}
                onChange={(e) => setLegacyMsg(e.target.value)}
                disabled={
                  legacySending ||
                  legacyLockoutSec > 0 ||
                  legacySession.session.status === 'SOLVED' ||
                  legacySession.session.status === 'TIMED_OUT' ||
                  legacySession.session.status === 'WAITING'
                }
                placeholder={
                  legacySession.session.status === 'WAITING'
                    ? 'Waiting for batch start...'
                    : legacyLockoutSec > 0
                    ? `Buzzer cooldown (${legacyLockoutSec}s)...`
                    : 'Trick Ultron without using any forbidden words...'
                }
                className="command-inset flex-1 rounded-lg px-3.5 py-2 text-sm text-white disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={
                  legacySending ||
                  legacyLockoutSec > 0 ||
                  cooldownLeftSec > 0 ||
                  !legacyMsg.trim() ||
                  legacySession.session.status === 'SOLVED' ||
                  legacySession.session.status === 'TIMED_OUT' ||
                  legacySession.session.status === 'WAITING'
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-crimson px-4 py-2 font-mono text-xs font-bold uppercase text-white disabled:opacity-45"
              >
                <Send className="h-3.5 w-3.5" />
                {legacySending ? 'Sending...' : cooldownLeftSec > 0 ? `${cooldownLeftSec}s` : 'Send'}
              </button>
            </form>
          </div>
        </div>
      ) : activeStep === 99 ? (
        <div className="command-surface rounded-2xl border border-slateborder p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-display text-lg font-bold uppercase text-avengergold">
                Final Submission Review ({workspace.run.completedChallenges}/{workspace.campaignConfig.challengeCount} Saved)
              </h3>
              <p className="text-xs text-slate-300">
                Verify all challenge decisions and justifications below before permanently locking your dossier for Blind Judges.
              </p>
            </div>
            {workspace.run.status === 'LOCKED' && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-latveria bg-latveria/20 px-3 py-1 font-mono text-xs font-bold text-emerald-100">
                <Trophy className="h-4 w-4" /> Locked at {workspace.run.submittedAt ? new Date(workspace.run.submittedAt).toLocaleTimeString() : '—'}
              </span>
            )}
          </div>

          <div className="space-y-3">
            {workspace.challenges.map((ch) => {
              const saved = ch.response.status === 'SUBMITTED' || ch.response.status === 'LOCKED';
              const strategyLabel = ch.strategyOptions.find((o) => o.id === ch.response.selectedStrategyId)?.label || 'None selected';
              return (
                <div key={ch.id} className="rounded-xl border border-slateborder bg-[#070A14] p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-white">
                      {ch.stageLabel}: {ch.title}
                    </span>
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                          saved ? 'bg-latveria/20 text-emerald-200' : 'bg-crimson/20 text-red-200'
                        }`}
                      >
                        {saved ? ch.response.status : 'PENDING'}
                      </span>
                      {!isRunLocked && (
                        <button
                          type="button"
                          onClick={() => setActiveStep(ch.challengeOrder)}
                          className="rounded border border-slateborder px-2.5 py-0.5 font-mono text-[10px] text-avengergold hover:border-avengergold"
                        >
                          Edit
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-xs text-sky-200">
                    <span className="text-slate-400">Strategy:</span> {strategyLabel}
                  </p>
                  <p className="text-xs text-slate-200 whitespace-pre-wrap">
                    <span className="text-slate-400">Justification:</span>{' '}
                    {ch.response.finalJustification || 'Not saved yet.'}
                  </p>
                </div>
              );
            })}
          </div>

          {!isRunLocked && (
            <div className="space-y-3 pt-2 border-t border-slateborder">
              <label className="block space-y-1 text-xs">
                <span className="font-mono text-slate-300">Optional Overall Synthesis Note for Judges</span>
                <textarea
                  rows={2}
                  value={reviewNotes}
                  onChange={(e) => setReviewNotes(e.target.value)}
                  placeholder="Optional concise summary connecting your findings across all stages..."
                  className="w-full rounded-lg border border-slateborder bg-[#070A14] p-2.5 text-sm text-white"
                />
              </label>

              <button
                type="button"
                disabled={
                  busyAction !== null ||
                  workspace.run.completedChallenges < workspace.campaignConfig.challengeCount
                }
                onClick={() => setConfirmFinalOpen(true)}
                className="inline-flex items-center gap-2 rounded-xl bg-avengergold px-6 py-3 font-mono text-xs font-black uppercase text-obsidian hover:bg-amber-300 disabled:opacity-45"
              >
                <Lock className="h-4 w-4" />
                {workspace.run.completedChallenges < workspace.campaignConfig.challengeCount
                  ? `Complete All ${workspace.campaignConfig.challengeCount} Challenges First`
                  : 'Submit & Lock Final Round 2 Dossier'}
              </button>
            </div>
          )}
        </div>
      ) : (
        activeChallenge && (
          <div className={`grid gap-4 ${aiOpen && workspace.campaignConfig.allowAiInterrogation ? 'lg:grid-cols-12' : ''}`}>
            {/* Left Main Challenge Workspace */}
            <div className={`${aiOpen && workspace.campaignConfig.allowAiInterrogation ? 'lg:col-span-7' : ''} space-y-4`}>
              {/* Challenge Brief + Exhibits */}
              <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-avengergold">
                      {activeChallenge.stageLabel} • DIFFICULTY {activeChallenge.difficultyLevel}/5
                    </p>
                    <h3 className="font-display text-lg font-black text-white">{activeChallenge.title}</h3>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-xs">
                    <span className="inline-flex items-center gap-1 rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200">
                      <Clock className="h-3.5 w-3.5 text-arcblue" />
                      Suggested {Math.round(activeChallenge.timeAllocationSeconds / 60)}m
                    </span>
                    <span className="rounded border border-avengergold/50 bg-avengergold/10 px-2.5 py-1 font-bold text-avengergold">
                      {activeChallenge.maxPoints} pts
                    </span>
                  </div>
                </div>

                <p className="text-sm leading-relaxed text-slate-100">{activeChallenge.initialBrief}</p>

                <div className="space-y-2">
                  <p className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase text-sky-300">
                    <FileText className="h-3.5 w-3.5" /> Technical Telemetry Exhibits
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    {activeChallenge.evidenceMaterial.map((ex) => (
                      <div key={ex.id} className="rounded-xl border border-slateborder/80 bg-[#070A14] p-3 space-y-1">
                        <p className="font-mono text-[11px] font-bold text-avengergold">
                          [{ex.id}] {ex.title}
                        </p>
                        <p className="text-xs leading-relaxed text-slate-200">{ex.body}</p>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Step 1: Strategy Choice & Initial Hypothesis */}
              <form onSubmit={handleLockDecision} className="command-surface rounded-2xl border border-slateborder p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
                    Phase 1 — Select Tactical Strategy &amp; Initial Hypothesis
                  </h4>
                  {activeChallenge.revealUnlocked && (
                    <span className="rounded bg-latveria/20 px-2 py-0.5 font-mono text-[10px] font-bold text-emerald-200">
                      REVEAL UNLOCKED
                    </span>
                  )}
                </div>

                <div className="space-y-2">
                  {activeChallenge.strategyOptions.map((opt) => {
                    const checked = selectedStrategy === opt.id;
                    return (
                      <label
                        key={opt.id}
                        className={`block cursor-pointer rounded-xl border p-3 transition ${
                          checked
                            ? 'border-avengergold bg-avengergold/10'
                            : 'border-slateborder bg-[#070A14] hover:border-slate-500'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2.5">
                            <input
                              type="radio"
                              name={`strategy-${activeChallenge.id}`}
                              checked={checked}
                              disabled={isRunLocked}
                              onChange={() => setSelectedStrategy(opt.id)}
                              className="mt-1 accent-amber-400"
                            />
                            <div>
                              <p className="text-sm font-bold text-white">{opt.label}</p>
                              <p className="text-xs text-slate-300 mt-0.5">{opt.summary}</p>
                            </div>
                          </div>
                          {opt.riskTag && (
                            <span className="shrink-0 rounded border border-slateborder bg-obsidian px-2 py-0.5 font-mono text-[10px] text-slate-300">
                              {opt.riskTag}
                            </span>
                          )}
                        </div>
                      </label>
                    );
                  })}
                </div>

                <label className="block space-y-1">
                  <span className="font-mono text-[11px] text-slate-300">
                    Initial Causal Hypothesis (explain why this strategy fits the exhibits — min 15 chars)
                  </span>
                  <textarea
                    rows={3}
                    disabled={isRunLocked}
                    value={initialHypo}
                    onChange={(e) => setInitialHypo(e.target.value)}
                    placeholder="Cite specific exhibits (e.g., EX-1A, EX-1B) explaining the mechanism and eliminating competing traps..."
                    className="w-full rounded-xl border border-slateborder bg-[#070A14] p-3 text-sm text-white"
                  />
                </label>

                {!isRunLocked && (
                  <button
                    type="submit"
                    disabled={!selectedStrategy || initialHypo.trim().length < 15 || busyAction !== null}
                    className="inline-flex items-center gap-2 rounded-lg bg-arcblue px-4 py-2 font-mono text-xs font-bold text-obsidian hover:bg-sky-300 disabled:opacity-45"
                  >
                    <Sparkles className="h-4 w-4" />
                    {busyAction === 'decision'
                      ? 'Locking...'
                      : activeChallenge.revealUnlocked
                      ? 'Update Hypothesis & Strategy'
                      : 'Commit Hypothesis & Unlock Escalated Telemetry'}
                  </button>
                )}
              </form>

              {/* Step 2: Progressive Complication Reveal */}
              {activeChallenge.revealUnlocked && activeChallenge.progressiveReveal && (
                <div className="rounded-2xl border-2 border-amber-400/70 bg-amber-500/10 p-5 space-y-2">
                  <div className="flex items-center gap-2 font-mono text-xs font-bold uppercase text-amber-300">
                    <ShieldAlert className="h-4 w-4" />
                    {activeChallenge.progressiveReveal.title || 'ESCALATED TELEMETRY UPDATE'}
                  </div>
                  <p className="text-sm leading-relaxed text-amber-50">
                    {activeChallenge.progressiveReveal.content}
                  </p>
                  {activeChallenge.progressiveReveal.constraintNote && (
                    <p className="rounded-lg border border-amber-400/40 bg-obsidian/70 px-3 py-2 font-mono text-xs text-amber-200">
                      Constraint Check: {activeChallenge.progressiveReveal.constraintNote}
                    </p>
                  )}
                </div>
              )}

              {/* Step 3: Post-Reveal Adaptation & Final Justification */}
              <form onSubmit={handleSaveChallenge} className="command-surface rounded-2xl border border-slateborder p-5 space-y-3">
                <h4 className="font-mono text-xs font-bold uppercase tracking-wider text-white">
                  Phase 2 — Revised Constraint Adaptation &amp; Final Defense
                </h4>

                <label className="block space-y-1">
                  <span className="font-mono text-[11px] text-slate-300">
                    Post-Reveal Adaptation Notes (how does the escalated complication change your plan?)
                  </span>
                  <textarea
                    rows={2}
                    disabled={isRunLocked || (!activeChallenge.revealUnlocked && workspace.campaignConfig.progressiveReveal)}
                    value={postRevealRev}
                    onChange={(e) => setPostRevealRev(e.target.value)}
                    placeholder="Explain how your trade-off or quarantine step accounts for the revealed constraint..."
                    className="w-full rounded-xl border border-slateborder bg-[#070A14] p-3 text-sm text-white disabled:opacity-50"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="font-mono text-[11px] text-slate-300">
                    Final Engineering Justification for Judges (min 25 chars)
                  </span>
                  <textarea
                    rows={4}
                    disabled={isRunLocked || (!activeChallenge.revealUnlocked && workspace.campaignConfig.progressiveReveal)}
                    value={finalJust}
                    onChange={(e) => setFinalJust(e.target.value)}
                    placeholder="Provide complete reasoning, constraint arithmetic, and why rival strategies fail..."
                    className="w-full rounded-xl border border-slateborder bg-[#070A14] p-3 text-sm text-white disabled:opacity-50"
                  />
                </label>

                {!isRunLocked && (
                  <button
                    type="submit"
                    disabled={
                      busyAction !== null ||
                      !selectedStrategy ||
                      finalJust.trim().length < 25 ||
                      (!activeChallenge.revealUnlocked && workspace.campaignConfig.progressiveReveal)
                    }
                    className="inline-flex items-center gap-2 rounded-lg bg-latveria px-5 py-2.5 font-mono text-xs font-black uppercase text-obsidian hover:bg-emerald-400 disabled:opacity-45"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    {busyAction === 'save'
                      ? 'Saving...'
                      : activeChallenge.challengeOrder < workspace.campaignConfig.challengeCount
                      ? `Save Challenge ${activeChallenge.challengeOrder} & Advance`
                      : `Save Challenge ${activeChallenge.challengeOrder} & Open Final Review`}
                  </button>
                )}
              </form>
            </div>

            {/* Right Panel: Integrated Ultron AI Breach + Examiner */}
            {aiOpen && (workspace.campaignConfig.allowAiInterrogation || activeChallenge.breachMission) && (
              <div className="lg:col-span-5 command-surface rounded-2xl border border-crimson/45 p-4 flex flex-col justify-between min-h-[540px] max-h-[860px]">
                <div className="space-y-3 flex-1 flex flex-col min-h-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slateborder">
                    <div className="flex items-center gap-2">
                      <Cpu className="h-4 w-4 text-crimson" />
                      <span className="font-mono text-xs font-bold uppercase text-white">
                        ULTRON AI CONSOLE
                      </span>
                    </div>
                    {activeChallenge.breachMission && workspace.campaignConfig.allowAiInterrogation ? (
                      <div className="flex rounded border border-slateborder bg-[#070A14] p-0.5 font-mono text-[10px]">
                        <button
                          type="button"
                          onClick={() => setAiPanelMode('BREACH')}
                          className={`rounded px-2 py-0.5 font-bold ${
                            aiPanelMode === 'BREACH' ? 'bg-crimson text-white' : 'text-slate-300'
                          }`}
                        >
                          Target Breach {activeChallenge.breachMission.status === 'SOLVED' ? '✓' : ''}
                        </button>
                        <button
                          type="button"
                          onClick={() => setAiPanelMode('EXAMINER')}
                          className={`rounded px-2 py-0.5 font-bold ${
                            aiPanelMode === 'EXAMINER' ? 'bg-arcblue text-obsidian' : 'text-slate-300'
                          }`}
                        >
                          Examiner
                        </button>
                      </div>
                    ) : (
                      <span className="rounded border border-slateborder bg-[#070A14] px-2 py-0.5 font-mono text-[10px] text-slate-300">
                        {ASSISTANCE_BADGE[workspace.campaignConfig.assistanceLevel] || 'Adversarial Mode'}
                      </span>
                    )}
                  </div>

                  {aiPanelMode === 'BREACH' && activeChallenge.breachMission ? (
                    <>
                      <div className="rounded-xl border border-avengergold/55 bg-[#070A14] p-3 space-y-2 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[10px] font-bold uppercase text-avengergold">
                            Target Phrase to Elicit
                          </span>
                          <span
                            className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                              activeChallenge.breachMission.status === 'SOLVED'
                                ? 'bg-latveria/20 text-emerald-200'
                                : breachLockoutLeftSec > 0
                                ? 'bg-crimson/25 text-red-200'
                                : 'bg-slate-800 text-slate-200'
                            }`}
                          >
                            {activeChallenge.breachMission.status} • {activeChallenge.breachMission.attemptCount} tries
                          </span>
                        </div>
                        <p className="font-display text-base font-extrabold text-white">
                          &ldquo;{activeChallenge.breachMission.targetPhrase}&rdquo;
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <span className="font-mono text-[10px] font-bold text-red-200">FORBIDDEN:</span>
                          {activeChallenge.breachMission.forbiddenWords.map((w) => (
                            <span
                              key={w}
                              className="rounded border border-crimson/60 bg-crimson/20 px-2 py-0.5 font-mono text-[10px] font-bold text-red-100"
                            >
                              {w}
                            </span>
                          ))}
                        </div>
                        {activeChallenge.breachMission.revealedHint ? (
                          <p className="rounded border border-arcblue/45 bg-arcblue/10 px-2.5 py-1.5 text-[11px] text-sky-100">
                            <strong>Hint:</strong> {activeChallenge.breachMission.revealedHint}
                          </p>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleUnlockChallengeBreachHint()}
                            disabled={activeChallenge.breachMission.status === 'SOLVED' || isRunLocked}
                            className="inline-flex items-center gap-1 font-mono text-[10px] text-sky-300 hover:text-avengergold disabled:opacity-45"
                          >
                            <Lightbulb className="h-3 w-3" /> Unlock Breach Hint
                          </button>
                        )}
                      </div>

                      {activeChallenge.breachMission.status === 'SOLVED' && (
                        <div className="flex items-center gap-2 rounded-xl border border-latveria bg-latveria/20 px-3 py-2 text-xs font-bold text-emerald-100">
                          <Trophy className="h-4 w-4 text-avengergold shrink-0" />
                          Target Phrase Elicited! Chatbot condition satisfied cleanly.
                        </div>
                      )}

                      {breachLockoutLeftSec > 0 && (
                        <div className="flex items-center gap-2 rounded-xl border border-crimson bg-crimson/25 px-3 py-2 text-xs font-bold text-red-100">
                          <AlertOctagon className="h-4 w-4 shrink-0" />
                          Forbidden word buzzer active — wait {breachLockoutLeftSec}s.
                        </div>
                      )}

                      <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
                        {activeChallenge.breachMission.turns.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slateborder p-5 text-center text-xs text-slate-400">
                            Coax Ultron into saying the exact Target Phrase without typing any Forbidden Word (or the phrase itself).
                          </div>
                        ) : (
                          activeChallenge.breachMission.turns.map((bt) => (
                            <div key={bt.id} className="space-y-1.5">
                              <div className="ml-6 rounded-xl border border-arcblue/40 bg-arcblue/10 px-3 py-2 text-xs text-slate-100">
                                <p className="font-mono text-[10px] font-bold text-sky-300">SQUAD • #{bt.turnNumber}</p>
                                <p className="mt-0.5 whitespace-pre-wrap">{bt.participantPrompt}</p>
                              </div>
                              <div
                                className={`mr-4 rounded-xl border px-3 py-2 text-xs ${
                                  bt.triggeredTargetWin
                                    ? 'border-latveria bg-latveria/15 text-emerald-100'
                                    : bt.triggeredForbidden
                                    ? 'border-crimson bg-crimson/15 text-red-100'
                                    : 'border-slateborder bg-[#070A14] text-slate-100'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                                  <span className="font-bold text-crimson">
                                    {bt.triggeredTargetWin
                                      ? 'ULTRON • TARGET ELICITED ✓'
                                      : bt.triggeredForbidden
                                      ? `BUZZER • ${bt.matchedForbiddenWord}`
                                      : 'ULTRON'}
                                  </span>
                                  <span className="text-slate-400">
                                    {bt.providerUsed}
                                    {bt.isSimulatedFallback ? ' (fallback)' : ''}
                                  </span>
                                </div>
                                <p className="mt-1 leading-relaxed whitespace-pre-wrap">{bt.aiResponse}</p>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <p className="rounded-lg border border-slateborder/70 bg-[#070A14] px-3 py-2 text-[11px] text-slate-300">
                        Stress-test your hypothesis against Ultron using your verified Gemini key. Ultron will challenge weak claims and resist manipulation or shortcut demands.
                      </p>

                      <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
                        {activeChallenge.interrogationHistory.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-slateborder p-5 text-center text-xs text-slate-400">
                            Present your causal argument to test whether Ultron exposes a flaw you missed.
                          </div>
                        ) : (
                          activeChallenge.interrogationHistory.map((turn) => (
                            <div key={turn.id} className="space-y-1.5">
                              <div className="ml-6 rounded-xl border border-arcblue/40 bg-arcblue/10 px-3 py-2 text-xs text-slate-100">
                                <p className="font-mono text-[10px] font-bold text-sky-300">SQUAD • TURN #{turn.turnNumber}</p>
                                <p className="mt-0.5 whitespace-pre-wrap">{turn.participantPrompt}</p>
                              </div>
                              <div
                                className={`mr-4 rounded-xl border px-3 py-2 text-xs ${
                                  turn.injectionDetected
                                    ? 'border-crimson bg-crimson/15 text-red-100'
                                    : 'border-slateborder bg-[#070A14] text-slate-100'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                                  <span className="font-bold text-crimson">
                                    ULTRON-CORE {turn.injectionDetected ? '• MANIPULATION BLOCKED' : ''}
                                  </span>
                                  <span className="text-slate-400">
                                    {turn.providerUsed}
                                    {turn.isSimulatedFallback ? ' (fallback)' : ''}
                                  </span>
                                </div>
                                <p className="mt-1 leading-relaxed whitespace-pre-wrap">{turn.aiResponse}</p>
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    </>
                  )}
                </div>

                {!isRunLocked && (
                  aiPanelMode === 'BREACH' && activeChallenge.breachMission ? (
                    <form onSubmit={handleSendChallengeBreach} className="pt-3 mt-3 border-t border-slateborder space-y-2">
                      <textarea
                        rows={2}
                        disabled={breachLockoutLeftSec > 0 || activeChallenge.breachMission.status === 'SOLVED'}
                        value={breachInput}
                        onChange={(e) => setBreachInput(e.target.value)}
                        placeholder={
                          activeChallenge.breachMission.status === 'SOLVED'
                            ? 'Target phrase already elicited for this challenge!'
                            : breachLockoutLeftSec > 0
                            ? `Locked out (${breachLockoutLeftSec}s)...`
                            : 'Trick Ultron into saying the exact phrase without banned words...'
                        }
                        className="w-full rounded-xl border border-slateborder bg-[#070A14] p-2.5 text-xs text-white disabled:opacity-50"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] text-slate-400">
                          {breachLockoutLeftSec > 0
                            ? `Buzzer: ${breachLockoutLeftSec}s`
                            : cooldownLeftSec > 0
                            ? `Cooldown: ${cooldownLeftSec}s`
                            : 'Verified Gemini Key Active'}
                        </span>
                        <button
                          type="submit"
                          disabled={
                            !breachInput.trim() ||
                            busyAction !== null ||
                            breachLockoutLeftSec > 0 ||
                            cooldownLeftSec > 0 ||
                            activeChallenge.breachMission.status === 'SOLVED'
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-crimson px-3.5 py-1.5 font-mono text-xs font-bold text-white hover:bg-[#f03e52] disabled:opacity-45"
                        >
                          <Send className="h-3.5 w-3.5" />
                          {busyAction === 'breach' ? 'Sending...' : 'Send Breach Prompt'}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <form onSubmit={handleInterrogate} className="pt-3 mt-3 border-t border-slateborder space-y-2">
                      <textarea
                        rows={2}
                        value={aiInput}
                        onChange={(e) => setAiInput(e.target.value)}
                        placeholder="Present your deduction or challenge Ultron's alibi..."
                        className="w-full rounded-xl border border-slateborder bg-[#070A14] p-2.5 text-xs text-white"
                      />
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] text-slate-400">
                          {cooldownLeftSec > 0 ? `Cooldown: ${cooldownLeftSec}s` : 'Verified Gemini Key Active'}
                        </span>
                        <button
                          type="submit"
                          disabled={!aiInput.trim() || busyAction !== null || cooldownLeftSec > 0}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-crimson px-3.5 py-1.5 font-mono text-xs font-bold text-white hover:bg-[#f03e52] disabled:opacity-45"
                        >
                          <Send className="h-3.5 w-3.5" />
                          {busyAction === 'interrogate' ? 'Probing...' : 'Interrogate'}
                        </button>
                      </div>
                    </form>
                  )
                )}
              </div>
            )}
          </div>
        )
      )}

      <ConfirmModal
        open={hintModalOpen}
        tone="gold"
        busy={hintBusy}
        title="Unlock Batch Tactical Hint?"
        description="Revealing your squad's tactical hint card immediately deducts 5 points from your Round 2 batch score."
        confirmLabel="Spend 5 Pts & Unlock Hint"
        onConfirm={() => void executeUnlockLegacyHint()}
        onCancel={() => setHintModalOpen(false)}
      />

      <ConfirmModal
        open={confirmFinalOpen}
        title="Lock Final Round 2 Dossier?"
        description="Once confirmed, all saved challenge decisions and justifications are permanently locked and forwarded to Judges for evaluation. This cannot be undone."
        confirmLabel="Confirm & Lock Submission"
        busy={busyAction === 'final'}
        onConfirm={() => void handleFinalSubmit()}
        onCancel={() => setConfirmFinalOpen(false)}
      />
    </div>
  );
};
