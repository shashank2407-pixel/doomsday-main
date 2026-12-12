import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowDown,
  ArrowUp,
  BookOpen,
  Bot,
  CheckCircle2,
  ChevronRight,
  Dices,
  Eye,
  KeyRound,
  Lock,
  Maximize2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Shield,
  Sparkles,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { ConfirmModal } from '../../components/ConfirmModal';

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

interface PendingConfirm {
  title: string;
  description: string;
  confirmLabel: string;
  tone: 'gold' | 'crimson' | 'emerald';
  action: () => Promise<void>;
}

const FRAGMENTS = ['FRAG-01', 'FRAG-02', 'FRAG-03', 'FRAG-04'] as const;

const DEFAULT_KEYPAD_TONES: Record<string, number> = {
  '0': 293.66,
  '1': 329.63,
  '2': 369.99,
  '3': 415.30,
  '4': 466.16,
  '5': 523.25,
  '6': 587.33,
  '7': 659.25,
  '8': 739.99,
  '9': 830.61,
  OPEN: 1174.66,
};

function playKeypadTone(key: string, serverFreqMap?: Record<string, number>) {
  try {
    const AudioCtx = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const table = serverFreqMap && typeof serverFreqMap[key] === 'number' ? serverFreqMap : DEFAULT_KEYPAD_TONES;
    const freq = table[key] ?? DEFAULT_KEYPAD_TONES['0'];
    const dur = key === 'OPEN' ? 0.38 : 0.24;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    gain.gain.setValueAtTime(0.001, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.22, ctx.currentTime + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur + 0.02);
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 520);
  } catch {
    // WebAudio optional in headless/browser-restricted modes
  }
}

export const Round5DoomsdayVault: React.FC<{ swappedClues?: boolean }> = ({ swappedClues }) => {
  const [state, setState] = useState<any>(null);
  const [selectedChapter, setSelectedChapter] = useState<number>(1);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [timelineOrders, setTimelineOrders] = useState<Record<string, string[]>>({});
  const [fallbackInputs, setFallbackInputs] = useState<Record<string, string>>({});
  const [draftVersions, setDraftVersions] = useState<Record<string, number>>({});
  const [saveBadge, setSaveBadge] = useState<'IDLE' | 'SAVING' | 'SAVED' | 'CONFLICT' | 'FAILED'>('IDLE');
  const [conflictNotice, setConflictNotice] = useState('');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const [showBriefing, setShowBriefing] = useState(false);
  const [activeSideTab, setActiveSideTab] = useState<'LOCKER' | 'TUTOR' | 'GAMBIT'>('LOCKER');
  const [zoomMediaUrl, setZoomMediaUrl] = useState<string | null>(null);
  const [showAccessibleAudio, setShowAccessibleAudio] = useState(false);
  const [audioFailed, setAudioFailed] = useState(false);
  const [ambientMuted, setAmbientMuted] = useState(true);
  const [tutorInput, setTutorInput] = useState('');
  const [tutorBusy, setTutorBusy] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [submittingQId, setSubmittingQId] = useState<string | null>(null);
  const [tacticalBusy, setTacticalBusy] = useState(false);
  const activeSubmitKeysRef = useRef<Record<string, string>>({});

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioPlaying, setAudioPlaying] = useState(false);
  const [audioTime, setAudioTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(6.2);
  const [audioVol, setAudioVol] = useState(0.8);

  const loadState = useCallback(async () => {
    try {
      const res = await apiRequest<any>('/round5/gates');
      setState(res);

      // Default selected chapter cleanly to current unlocked chapter on initial load
      setSelectedChapter((prev) => {
        const unlocked = (res.progress ?? []).find((p: any) => p.status === 'UNLOCKED')?.gate_number;
        if (prev === 1 && unlocked && unlocked > 1) return unlocked;
        return prev;
      });

      setTimelineOrders((prev) => {
        const next = { ...prev };
        for (const q of res.questions ?? []) {
          if (q.gate_number === 4 && Array.isArray(q.options_json) && !next[q.id]) {
            const draftOrder = res.drafts?.gate_4?.payload?.order;
            next[q.id] = Array.isArray(draftOrder) ? draftOrder : q.options_json.map((o: any) => o.id);
          }
        }
        return next;
      });

      if (res.drafts) {
        setAnswers((prev) => {
          const next = { ...prev };
          for (const q of res.questions ?? []) {
            if (q.gate_number !== 4 && q.question_role !== 'OPTIONAL' && next[q.id] === undefined) {
              const savedAns = res.drafts?.[`gate_${q.gate_number}`]?.payload?.answer;
              if (typeof savedAns === 'string' && savedAns.length > 0) {
                next[q.id] = savedAns;
              }
            }
          }
          return next;
        });
        const vers: Record<string, number> = {};
        for (const [k, v] of Object.entries<any>(res.drafts)) {
          vers[k] = Number(v.version ?? 1);
        }
        setDraftVersions((prev) => ({ ...vers, ...prev }));
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to load Round 5 Vault.');
    }
  }, []);

  useEffect(() => {
    void loadState();
    const jitterMs = Math.floor(Math.random() * 1500);
    const id = window.setInterval(() => {
      if (!document.hidden) void loadState();
    }, 5000 + jitterMs);
    const tick = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => {
      clearInterval(id);
      clearInterval(tick);
    };
  }, [loadState]);

  const gates: any[] = state?.gates ?? [];
  const progress: any[] = state?.progress ?? [];
  const questions: any[] = state?.questions ?? [];
  const revealedHints: Record<string, string> = state?.revealedHints ?? {};
  const progressiveHints: Record<string, { tier: number; maxTier: number; hints: string[] }> = state?.progressiveHints ?? {};
  const evidenceLocker: any[] = state?.evidenceLocker ?? [];
  const tactical: TacticalState | null = state?.tactical ?? null;
  const collectedFragments: string[] = state?.collectedFragments ?? [];
  const fallbackDecrypted: string[] = state?.fallbackDecrypted ?? [];
  const pendingFallbackFragments: string[] = state?.pendingFallbackFragments ?? [];
  const bypassEligibility: Record<number, any> = state?.bypassEligibility ?? {};
  const aiTutorHistory: any[] = state?.aiTutorHistory ?? [];

  const collectedClues: string[] = useMemo(
    () => Array.from(new Set(progress.flatMap((p) => (Array.isArray(p.collected_clues_json) ? p.collected_clues_json : [])))),
    [progress]
  );
  const displayedClues = swappedClues ? [...collectedClues].reverse() : collectedClues;

  const shieldSecLeft = tactical?.shieldUntil ? Math.max(0, Math.ceil((new Date(tactical.shieldUntil).getTime() - nowMs) / 1000)) : 0;
  const gambitSecLeft = tactical?.gambitUntil ? Math.max(0, Math.ceil((new Date(tactical.gambitUntil).getTime() - nowMs) / 1000)) : 0;
  const isLockedOut = progress.some((p) => p.status === 'ELIMINATED_LOCKOUT');
  const currentUnlockedGate = progress.find((p) => p.status === 'UNLOCKED')?.gate_number ?? null;

  const activeChapterMeta = gates.find((g) => g.gate_number === selectedChapter) ?? null;
  const activeChapterProg = progress.find((p) => p.gate_number === selectedChapter) ?? null;
  const activeChapterQuestions = questions.filter((q) => q.gate_number === selectedChapter);
  const chapterCooldownLeft = activeChapterProg?.cooldown_until
    ? Math.max(0, Math.ceil((new Date(activeChapterProg.cooldown_until).getTime() - nowMs) / 1000))
    : 0;

  // Persist squad draft to server OCC backend cleanly
  const autosaveDraft = useCallback(
    async (draftKey: string, payload: Record<string, unknown>) => {
      setSaveBadge('SAVING');
      setConflictNotice('');
      const expectedVersion = draftVersions[draftKey] ?? 1;
      try {
        const saved = await apiRequest<{ version: number }>(`/round5/drafts/${draftKey}`, {
          method: 'PUT',
          body: JSON.stringify({ expectedVersion, payload }),
        });
        setDraftVersions((p) => ({ ...p, [draftKey]: saved.version }));
        setSaveBadge('SAVED');
      } catch (err) {
        if (err instanceof ApiError && err.code === 'DRAFT_VERSION_CONFLICT') {
          setSaveBadge('CONFLICT');
          const latestVer = Number((err.details as any)?.latestVersion ?? expectedVersion + 1);
          setDraftVersions((p) => ({ ...p, [draftKey]: latestVer }));
          setConflictNotice(
            `A squadmate saved draft v${latestVer}. Your local unsaved input is preserved—click Save/Submit or reload when ready.`
          );
        } else {
          setSaveBadge('FAILED');
        }
      }
    },
    [draftVersions]
  );

  // Characters roster for Gate 5 Suspect Identification (zero culprit metadata exposed)
  const charactersList: Array<{ id: string; name: string }> = state?.characters ?? [];

  const moveTimelineItem = (questionId: string, idx: number, dir: -1 | 1) => {
    setTimelineOrders((prev) => {
      const arr = [...(prev[questionId] ?? [])];
      const swapIdx = idx + dir;
      if (swapIdx < 0 || swapIdx >= arr.length) return prev;
      [arr[idx], arr[swapIdx]] = [arr[swapIdx], arr[idx]];
      void autosaveDraft('gate_4', { order: arr });
      return { ...prev, [questionId]: arr };
    });
  };

  const triggerProtocol = async (
    protocol: 'AEGIS_SHIELD' | 'QUANTUM_ORACLE' | 'CHRONO_TAX' | 'DOOMS_GAMBIT',
    questionId?: string
  ) => {
    if (tacticalBusy) return;
    setError('');
    setFeedback('');
    setTacticalBusy(true);
    try {
      const res = await apiRequest<{ message: string }>('/round5/tactical', {
        method: 'POST',
        headers: { 'Idempotency-Key': `tac-${protocol}-${Math.floor(Date.now() / 1000)}` },
        body: JSON.stringify({ protocol, questionId }),
      });
      setFeedback(res.message);
      await loadState();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Protocol activation failed.');
    } finally {
      setTacticalBusy(false);
    }
  };

  const handleSubmit = async (gateNumber: number, question: any) => {
    const qId = question.id;
    if (submittingQId === qId) return;
    setError('');
    setFeedback('');
    const payload: unknown = gateNumber === 4 && question.question_role !== 'OPTIONAL' ? timelineOrders[qId] : answers[qId] ?? '';

    const doSubmit = async () => {
      if (submittingQId === qId) return;
      setSubmittingQId(qId);
      const idemKey =
        activeSubmitKeysRef.current[qId] ??
        (activeSubmitKeysRef.current[qId] =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? `sub-${gateNumber}-${qId}-${crypto.randomUUID()}`
            : `sub-${gateNumber}-${qId}-${Date.now()}`);
      try {
        const res = await apiRequest<any>(`/round5/gates/${gateNumber}/submit`, {
          method: 'POST',
          headers: { 'Idempotency-Key': idemKey },
          body: JSON.stringify({ questionId: qId, answer: payload }),
        });
        if (res.isChampion || res.stage1EndingUnlocked) {
          setFeedback('DOOMSDAY VAULT STABILIZED! Stage 1 Ending Debrief unlocked.');
        } else if (res.gateSolved) {
          const bonuses: string[] = [];
          if (res.eclipseBonusPts > 0) bonuses.push(`+${res.eclipseBonusPts} Eclipse Valor`);
          if (res.gambitSurgePts > 0) bonuses.push(`+${res.gambitSurgePts} Gambit Surge`);
          setFeedback(`Chapter 0${gateNumber} cleared!${bonuses.length ? ` (${bonuses.join(' • ')})` : ''} Primary Clue Fragment unlocked.`);
          if (gateNumber < 5) setSelectedChapter(gateNumber + 1);
        } else if (res.optionalBonusPts > 0) {
          setFeedback(`Optional Observation verified! +${res.optionalBonusPts} bonus pts awarded.`);
        } else if (res.correct) {
          setFeedback('Verified! Complete remaining Core objectives in this chapter.');
        } else if (res.pairwiseAccuracy?.valid) {
          setFeedback(
            `Chronology mismatch: ${res.pairwiseAccuracy.correctPairs}/${res.pairwiseAccuracy.totalPairs} causal pairs aligned (${res.pairwiseAccuracy.partialScore} pts partial accuracy).${
              res.cooldownSecondsApplied > 0 ? ` Cooldown: ${res.cooldownSecondsApplied}s.` : ''
            }`
          );
        } else if (res.shieldBlockedCooldown) {
          setFeedback('Incorrect — Aegis Firewall absorbed the cooldown (0s wait) + +5 EN gained.');
        } else if (res.gambitPenaltyPts < 0) {
          setFeedback("Doom's Gambit backfired! (-10 pts, +8s extra cooldown, +5 EN).");
        } else {
          setFeedback(
            `Incorrect! ${
              res.cooldownSecondsApplied > 0 ? `Escalating cooldown: ${res.cooldownSecondsApplied}s` : 'No cooldown yet (grace attempt)'
            } (+5 Desperation EN gained).`
          );
        }
        await loadState();
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Submission failed.');
      } finally {
        delete activeSubmitKeysRef.current[qId];
        setSubmittingQId(null);
      }
    };

    if (gateNumber === 5 && question.question_role !== 'OPTIONAL') {
      const selectedChar = charactersList.find((c) => c.id === String(payload));
      setPendingConfirm({
        title: 'Confirm Final Imposter Identification',
        description: `Accuse "${selectedChar ? selectedChar.name : String(payload || '(unselected)')}" as the Vault sabotage mastermind? A verified identification completes the Doomsday Vault finale.`,
        confirmLabel: 'Confirm & Identify Imposter',
        tone: 'emerald',
        action: doSubmit,
      });
      return;
    }

    await doSubmit();
  };

  const requestHintUnlock = (qId: string, curTier: number, maxTier: number) => {
    setPendingConfirm({
      title: `Unlock Hint Tier ${curTier + 1} of ${maxTier}`,
      description: 'Deterministic CMS hints are audited on your squad log and guide reasoning without spoiling answers or AI dependencies. Proceed?',
      confirmLabel: `Reveal Hint Tier ${curTier + 1}`,
      tone: 'gold',
      action: async () => {
        try {
          await apiRequest(`/round5/hints/${qId}`, {
            method: 'POST',
            headers: { 'Idempotency-Key': `hint-${qId}-${curTier + 1}` },
          });
          setFeedback(`Hint Tier ${curTier + 1} decrypted cleanly.`);
          await loadState();
        } catch (err) {
          setError(err instanceof ApiError ? err.message : 'Unable to unlock hint.');
        }
      },
    });
  };

  const requestChapterBypass = (gateNum: number) => {
    setPendingConfirm({
      title: `Bypass Chapter 0${gateNum} Recovery`,
      description: `Bypassing unlocks Chapter 0${gateNum + 1} immediately so your squad never deadlocks, BUT you receive 0 completion points for Chapter 0${gateNum} and forfeit FRAG-0${gateNum} (+5 Vault synergy). You will also need to solve the Ch.5 Fallback Decryption check before closing the Vault.`,
      confirmLabel: 'Confirm Penalized Bypass',
      tone: 'crimson',
      action: async () => {
        try {
          const res = await apiRequest<{ message: string; unlockedGate: number }>(`/round5/gates/${gateNum}/bypass`, {
            method: 'POST',
            headers: { 'Idempotency-Key': `bypass-${gateNum}-${Date.now()}` },
            body: JSON.stringify({ confirmBypass: true }),
          });
          setFeedback(res.message);
          setSelectedChapter(res.unlockedGate);
          await loadState();
        } catch (err) {
          setError(err instanceof ApiError ? err.message : 'Bypass threshold not met yet.');
        }
      },
    });
  };

  const handleFallbackDecrypt = async (fragmentId: string) => {
    setError('');
    setFeedback('');
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/round5/fallback/decrypt', {
        method: 'POST',
        body: JSON.stringify({ fragmentId, deductionInput: fallbackInputs[fragmentId] ?? '' }),
      });
      if (res.ok) {
        setFeedback(res.message);
      } else {
        setError(res.message);
      }
      await loadState();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Fallback decryption failed.');
    }
  };

  const handleAskTutor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tutorInput.trim() || tutorBusy) return;
    setTutorBusy(true);
    setError('');
    try {
      await apiRequest('/round5/tutor/ask', {
        method: 'POST',
        body: JSON.stringify({ chapterNumber: selectedChapter, question: tutorInput.trim() }),
      });
      setTutorInput('');
      await loadState();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Vault Tutor is temporarily unavailable (hints remain 100% active).');
    } finally {
      setTutorBusy(false);
    }
  };

  // Custom Audio Playback with low-latency scrub & ambient ducking
  const toggleAudioPlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      setAmbientMuted(true); // auto-duck ambient when puzzle transmission plays!
      void el.play();
      setAudioPlaying(true);
    } else {
      el.pause();
      setAudioPlaying(false);
    }
  };

  return (
    <div className="space-y-5">
      <ConfirmModal
        open={Boolean(pendingConfirm)}
        title={pendingConfirm?.title ?? ''}
        description={pendingConfirm?.description ?? ''}
        confirmLabel={pendingConfirm?.confirmLabel}
        tone={pendingConfirm?.tone}
        busy={confirmBusy}
        onCancel={() => !confirmBusy && setPendingConfirm(null)}
        onConfirm={() => {
          if (!pendingConfirm) return;
          setConfirmBusy(true);
          void pendingConfirm.action().finally(() => {
            setConfirmBusy(false);
            setPendingConfirm(null);
          });
        }}
      />

      {zoomMediaUrl && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 p-4"
          onClick={() => setZoomMediaUrl(null)}
        >
          <div className="max-w-5xl space-y-2 text-right" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={() => setZoomMediaUrl(null)}
              className="rounded-lg border border-slateborder bg-[#0A0E1C] px-3 py-1.5 font-mono text-xs text-white"
            >
              Close Full Resolution
            </button>
            <img src={zoomMediaUrl} alt="Forensic Still Zoom" className="max-h-[82vh] w-full rounded-xl border border-avengergold/50 object-contain bg-black" />
          </div>
        </div>
      )}

      {/* TOP INVESTIGATION HEADER: Narrative Title, Sync Status, Fragments & 5 Chapters */}
      <div className="command-surface rounded-2xl border border-avengergold/50 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-[11px] font-bold uppercase tracking-[0.25em] text-avengergold">
              FINALE CASEFILE • {state?.storyTitle ?? 'PROTOCOL ECLIPSE'}
            </p>
            <h2 className="font-display text-2xl font-extrabold uppercase tracking-wide text-white">
              The Doomsday Vault Investigation
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <span
              className={`rounded-lg border px-2.5 py-1 font-bold ${
                saveBadge === 'CONFLICT'
                  ? 'border-crimson bg-crimson/20 text-[#FECDD3]'
                  : saveBadge === 'SAVING'
                  ? 'border-avengergold bg-avengergold/20 text-[#FEF08A]'
                  : 'border-latveria/60 bg-latveria/15 text-[#A7F3D0]'
              }`}
            >
              {saveBadge === 'SAVING'
                ? 'SYNC: SAVING...'
                : saveBadge === 'CONFLICT'
                ? 'SYNC: CONFLICT'
                : saveBadge === 'FAILED'
                ? 'SYNC: RETRYING'
                : 'SERVER SYNC READY'}
            </span>
            <button
              type="button"
              onClick={() => setAmbientMuted((m) => !m)}
              className="inline-flex items-center gap-1 rounded-lg border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200 hover:border-avengergold"
              title="Ambient audio defaults OFF and auto-ducks during transmissions"
            >
              {ambientMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5 text-latveria" />}
              {ambientMuted ? 'Ambience Off' : 'Ambience Low'}
            </button>
            <button
              type="button"
              onClick={() => setShowBriefing((b) => !b)}
              className="inline-flex items-center gap-1 rounded-lg border border-arcblue/55 bg-arcblue/15 px-2.5 py-1 font-bold text-[#BAE6FD]"
            >
              <BookOpen className="h-3.5 w-3.5" /> {showBriefing ? 'Hide Briefing' : 'Case Briefing'}
            </button>
          </div>
        </div>

        {showBriefing && state?.openingBriefing && (
          <div className="command-inset rounded-xl border border-arcblue/40 p-4 text-sm leading-relaxed text-slate-200 space-y-2">
            <p className="font-mono text-xs font-bold uppercase text-arcblue">Incident Briefing</p>
            <p>{state.openingBriefing}</p>
            {Array.isArray(state.characters) && state.characters.length > 0 && (
              <div className="grid gap-2 pt-2 sm:grid-cols-2 lg:grid-cols-4">
                {state.characters.map((ch: any) => (
                  <div key={ch.id} className="rounded-lg border border-slateborder/70 bg-[#050811] px-3 py-2 text-xs">
                    <p className="font-bold text-avengergold">{ch.name} ({ch.badge})</p>
                    <p className="text-slate-300">{ch.role}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 5-Chapter Progression Tabs */}
        <div className="grid gap-2 sm:grid-cols-5">
          {gates.map((g) => {
            const p = progress.find((x) => x.gate_number === g.gate_number);
            const unlockedOrSolved = p && ['UNLOCKED', 'SOLVED'].includes(p.status);
            const active = selectedChapter === g.gate_number;
            return (
              <button
                key={g.gate_number}
                type="button"
                onClick={() => unlockedOrSolved && setSelectedChapter(g.gate_number)}
                disabled={!unlockedOrSolved}
                className={`flex flex-col items-start rounded-xl border p-2.5 text-left font-mono text-xs transition ${
                  active
                    ? 'border-avengergold bg-avengergold/20 text-white shadow-[0_0_16px_rgba(255,194,26,0.2)]'
                    : p?.status === 'SOLVED'
                    ? 'border-latveria/65 bg-latveria/15 text-[#ECFDF5] hover:border-latveria'
                    : p?.status === 'UNLOCKED'
                    ? 'border-arcblue/65 bg-arcblue/15 text-[#E0F2FE]'
                    : 'border-slateborder bg-[#070A14] text-slate-400 opacity-60 cursor-not-allowed'
                }`}
              >
                <div className="flex w-full items-center justify-between font-bold">
                  <span>CH. 0{g.gate_number}</span>
                  {p?.bypass_used ? (
                    <span className="text-[10px] text-amber-300">BYPASSED</span>
                  ) : p?.status === 'SOLVED' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-latveria" />
                  ) : !unlockedOrSolved ? (
                    <Lock className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-avengergold" />
                  )}
                </div>
                <span className="mt-1 truncate w-full font-sans text-xs font-semibold">{g.title}</span>
              </button>
            );
          })}
        </div>

        {/* 4 Clue Fragments + Legacy Clues Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slateborder/60 pt-3 font-mono text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <KeyRound className="h-4 w-4 text-avengergold" />
            <span className="text-slate-300 mr-1">Clue Fragments:</span>
            {FRAGMENTS.map((fid) => {
              const organic = collectedFragments.includes(fid);
              const decrypted = fallbackDecrypted.includes(fid);
              return (
                <span
                  key={fid}
                  className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${
                    organic
                      ? 'border-latveria bg-latveria/20 text-[#ECFDF5]'
                      : decrypted
                      ? 'border-arcblue bg-arcblue/20 text-[#BAE6FD]'
                      : 'border-slateborder bg-[#070A14] text-slate-400'
                  }`}
                >
                  {fid}: {organic ? 'VERIFIED (+5)' : decrypted ? 'FALLBACK OK' : 'UNCOLLECTED'}
                </span>
              );
            })}
          </div>
          {displayedClues.length > 0 && (
            <span className="text-[11px] text-[#FEF08A]">Tokens: {displayedClues.join(' • ')}</span>
          )}
        </div>
      </div>

      {/* Stage 1 & Stage 2 Narrative Endings */}
      {state?.stage1EndingReveal && (
        <div className="command-surface rounded-2xl border-2 border-latveria bg-[#081C15] p-5 sm:p-6 space-y-3">
          <div className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-[0.22em] text-latveria">
            <Sparkles className="h-4 w-4" /> STAGE 1: IMMEDIATE ENDING DEBRIEF
          </div>
          <p className="text-sm sm:text-base leading-relaxed text-white">{state.stage1EndingReveal}</p>
        </div>
      )}

      {state?.stage2PostGameRecap && (
        <div className="command-surface rounded-2xl border-2 border-avengergold bg-[#0B1020] p-5 sm:p-6 space-y-4">
          <p className="font-mono text-xs font-bold uppercase tracking-[0.22em] text-avengergold">
            STAGE 2: GLOBAL POST-GAME CASE RECAP
          </p>
          <h3 className="font-display text-xl font-extrabold text-white">{state.stage2PostGameRecap.headline}</h3>
          <p className="text-sm leading-relaxed text-slate-200">{state.stage2PostGameRecap.truthSummary}</p>
          <div className="grid gap-2 md:grid-cols-2">
            {(state.stage2PostGameRecap.characterResolutions ?? []).map((c: any) => (
              <div key={c.name} className="command-inset rounded-xl border border-slateborder p-3 text-xs">
                <p className="font-bold text-avengergold">{c.name}</p>
                <p className="mt-1 text-slate-200">{c.verdict}</p>
              </div>
            ))}
          </div>
          <div className="command-inset rounded-xl border border-slateborder p-3 text-xs space-y-1">
            <p className="font-mono font-bold text-arcblue">MASTER CHRONOLOGY (UTC)</p>
            {(state.stage2PostGameRecap.masterChronologyUtc ?? []).map((line: string) => (
              <p key={line} className="text-slate-200 font-mono">• {line}</p>
            ))}
          </div>
        </div>
      )}

      {feedback && (
        <div className="rounded-xl border border-avengergold bg-avengergold/15 px-4 py-3 text-sm font-semibold text-[#FEF08A]">
          {feedback}
        </div>
      )}
      {conflictNotice && (
        <div className="rounded-xl border border-amber-400 bg-amber-950/50 px-4 py-3 text-xs font-semibold text-amber-200">
          CONCURRENCY NOTICE: {conflictNotice}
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

      {/* MAIN TWO-COLUMN WORKSPACE: Active Chapter Puzzles (left 7 cols) + Evidence/Tutor/Gambit (right 5 cols) */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7 space-y-4">
          {activeChapterMeta && (
            <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
                <div>
                  <p className="font-mono text-[11px] font-bold uppercase tracking-widest text-avengergold">
                    CHAPTER 0{selectedChapter} • {activeChapterMeta.chapter_subtitle ?? activeChapterMeta.gate_type}
                  </p>
                  <h3 className="font-display text-xl font-extrabold text-white">{activeChapterMeta.title}</h3>
                </div>
                <span className="rounded-md border border-slateborder bg-[#070A14] px-2.5 py-1 font-mono text-xs text-slate-300">
                  Pace: ~{activeChapterMeta.suggested_minutes ?? 12}m
                </span>
              </div>

              {activeChapterMeta.story_intro && (
                <div className="command-inset rounded-xl border border-arcblue/35 p-3.5 text-sm leading-relaxed text-slate-100">
                  {activeChapterMeta.story_intro}
                </div>
              )}

              {activeChapterProg?.status === 'SOLVED' && activeChapterMeta.story_unlock_note && (
                <div className="rounded-xl border border-latveria/55 bg-latveria/10 px-3.5 py-2.5 text-xs font-medium text-[#D1FAE5]">
                  <strong>FINDING RECORDED:</strong> {activeChapterMeta.story_unlock_note}
                </div>
              )}

              {chapterCooldownLeft > 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-crimson bg-crimson/20 px-3.5 py-2 font-mono text-xs text-[#FECDD3]">
                  <AlertTriangle className="h-4 w-4 text-crimson" />
                  Throttling cooldown active: wait <strong>{chapterCooldownLeft}s</strong> before next submission.
                </div>
              )}
            </div>
          )}

          {/* Fallback Decryption Terminal inside Chapter 5 when any Ch.1..4 was bypassed */}
          {selectedChapter === 5 && pendingFallbackFragments.length > 0 && (
            <div className="command-surface rounded-2xl border border-amber-400/70 bg-amber-950/20 p-5 space-y-3">
              <div className="flex items-center gap-2 font-mono text-xs font-bold text-amber-300">
                <AlertTriangle className="h-4 w-4" /> FALLBACK DECRYPTION TERMINAL REQUIRED
              </div>
              <p className="text-xs leading-relaxed text-slate-200">
                Your squad bypassed {pendingFallbackFragments.length} earlier chapter(s). Reconstruct each missing coordinate from your Evidence Locker below to stabilize Vault B:
              </p>
              <div className="space-y-2.5">
                {pendingFallbackFragments.map((fid) => (
                  <div key={fid} className="flex flex-wrap items-center gap-2 rounded-xl border border-slateborder bg-[#070A14] p-3">
                    <span className="font-mono text-xs font-bold text-amber-300 w-20">{fid}</span>
                    <input
                      type="text"
                      value={fallbackInputs[fid] ?? ''}
                      onChange={(e) => setFallbackInputs((p) => ({ ...p, [fid]: e.target.value }))}
                      placeholder={
                        fid === 'FRAG-01'
                          ? 'Mirror scarf color (e.g. CRIMSON)'
                          : fid === 'FRAG-02'
                          ? 'Culprit name (e.g. ORLOV)'
                          : fid === 'FRAG-03'
                          ? 'Chime seal # (e.g. 417)'
                          : 'Tamper UTC HHMM (e.g. 2112)'
                      }
                      className="command-inset flex-1 min-w-[180px] rounded-lg px-3 py-1.5 text-xs text-white"
                    />
                    <button
                      type="button"
                      onClick={() => void handleFallbackDecrypt(fid)}
                      className="rounded-lg bg-amber-400 px-3 py-1.5 font-mono text-xs font-bold text-black hover:bg-amber-300"
                    >
                      Reconstruct
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Questions inside Selected Chapter */}
          {activeChapterQuestions.map((q) => {
            const qSolved = Array.isArray(activeChapterProg?.solved_question_ids_json) && activeChapterProg.solved_question_ids_json.includes(q.id);
            const isOptional = q.question_role === 'OPTIONAL';
            const oracleHint = revealedHints[q.id];
            const tierInfo = progressiveHints[q.id] ?? { tier: 0, maxTier: 0, hints: [] };
            const assetUrl = q.media_key
              ? `/api/v1/round5/media/${q.media_key}${state?.keypadAudioVersion && q.gate_number === 3 ? `?v=${encodeURIComponent(state.keypadAudioVersion)}` : ''}`
              : q.media_asset_id
              ? `/api/v1/media/private/${q.media_asset_id}`
              : null;

            return (
              <div key={q.id} className={`command-surface rounded-2xl border p-5 space-y-4 ${isOptional ? 'border-arcblue/45' : 'border-avengergold/45'}`}>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
                  <span className={`font-mono text-xs font-bold uppercase tracking-wider ${isOptional ? 'text-arcblue' : 'text-avengergold'}`}>
                    {isOptional ? `OPTIONAL DISCOVERY (+${q.max_points ?? 5} PTS)` : `CORE OBJECTIVE • CH. 0${q.gate_number} (+${q.max_points ?? 20} PTS)`}
                  </span>

                  <div className="flex flex-wrap items-center gap-2">
                    {!qSolved && tierInfo.tier < tierInfo.maxTier && (
                      <button
                        type="button"
                        onClick={() => requestHintUnlock(q.id, tierInfo.tier, tierInfo.maxTier)}
                        className="rounded-lg border border-slateborder bg-[#070A14] px-2.5 py-1 font-mono text-[11px] font-bold text-[#FEF08A] hover:border-avengergold"
                      >
                        Hint Tier {tierInfo.tier + 1}/{tierInfo.maxTier}
                      </button>
                    )}
                    {!qSolved && !oracleHint && activeChapterProg?.status === 'UNLOCKED' && tactical && (
                      <button
                        type="button"
                        onClick={() => void triggerProtocol('QUANTUM_ORACLE', q.id)}
                        disabled={tactical.energy < tactical.costs.QUANTUM_ORACLE}
                        className="inline-flex items-center gap-1 rounded-lg border border-latveria/55 bg-latveria/15 px-2.5 py-1 font-mono text-[11px] font-bold text-[#D1FAE5] disabled:opacity-45"
                      >
                        <Eye className="h-3 w-3" /> Oracle ({tactical.costs.QUANTUM_ORACLE} EN)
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

                {/* Progressive CMS Hints Revealed */}
                {tierInfo.hints.length > 0 && (
                  <div className="space-y-1.5">
                    {tierInfo.hints.map((h, i) => (
                      <div key={i} className="rounded-lg border border-avengergold/40 bg-avengergold/10 px-3 py-2 font-mono text-xs text-[#FEF08A]">
                        <strong>HINT TIER {i + 1}:</strong> {h}
                      </div>
                    ))}
                  </div>
                )}

                {oracleHint && (
                  <div className="rounded-xl border border-latveria/55 bg-latveria/15 px-4 py-2.5 font-mono text-xs text-[#ECFDF5]">
                    <strong className="text-latveria">QUANTUM ORACLE INTEL:</strong> {oracleHint}
                  </div>
                )}

                {/* Chapter 1 Visual Forensics Still + Zoom */}
                {q.gate_number === 1 && assetUrl && (
                  <div className="space-y-2">
                    <div className="relative overflow-hidden rounded-xl border border-slateborder bg-black">
                      <img src={assetUrl} alt="Corridor 07B Optical Frame" className="max-h-80 w-full object-contain" />
                      <button
                        type="button"
                        onClick={() => setZoomMediaUrl(assetUrl)}
                        className="absolute bottom-2.5 right-2.5 inline-flex items-center gap-1 rounded-lg border border-slateborder bg-[#070A14]/90 px-2.5 py-1 font-mono text-[11px] font-bold text-white hover:border-avengergold"
                      >
                        <Maximize2 className="h-3.5 w-3.5" /> Inspect Zoom
                      </button>
                    </div>
                  </div>
                )}

                {/* Chapter 3 Audio Transmission with Scrub, Volume, Error Retry & Non-Spoiler Accessibility */}
                {q.gate_number === 3 && assetUrl && (
                  <div className="command-inset rounded-xl border border-slateborder p-4 space-y-3">
                    <audio
                      ref={audioRef}
                      src={assetUrl}
                      onTimeUpdate={(e) => setAudioTime(e.currentTarget.currentTime)}
                      onLoadedMetadata={(e) => {
                        setAudioDuration(e.currentTarget.duration || 6.2);
                        setAudioFailed(false);
                      }}
                      onEnded={() => setAudioPlaying(false)}
                      onError={() => setAudioFailed(true)}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={toggleAudioPlay}
                          disabled={audioFailed}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-avengergold px-3 py-1.5 font-mono text-xs font-bold text-black disabled:opacity-45"
                        >
                          {audioPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                          {audioPlaying ? 'Pause' : 'Play Beacon'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (audioRef.current) {
                              audioRef.current.currentTime = 0;
                              void audioRef.current.play();
                              setAudioPlaying(true);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-slateborder bg-[#070A14] px-2.5 py-1.5 font-mono text-xs text-slate-200"
                        >
                          <RotateCcw className="h-3.5 w-3.5" /> Replay
                        </button>
                      </div>

                      <div className="flex items-center gap-2 font-mono text-[11px] text-slate-300">
                        <Volume2 className="h-3.5 w-3.5" />
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={audioVol}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            setAudioVol(v);
                            if (audioRef.current) audioRef.current.volume = v;
                          }}
                          aria-label="Audio volume"
                        />
                        <span>{audioTime.toFixed(1)}s / {audioDuration.toFixed(1)}s</span>
                      </div>
                    </div>

                    <input
                      type="range"
                      min={0}
                      max={audioDuration || 6.2}
                      step={0.1}
                      value={audioTime}
                      onChange={(e) => {
                        const t = Number(e.target.value);
                        setAudioTime(t);
                        if (audioRef.current) audioRef.current.currentTime = t;
                      }}
                      className="w-full"
                      aria-label="Audio scrub timeline"
                    />

                    {audioFailed && (
                      <div className="flex items-center justify-between rounded-lg border border-crimson bg-crimson/20 px-3 py-2 text-xs text-[#FECDD3]">
                        <span>Audio stream unavailable on weak connection.</span>
                        <button
                          type="button"
                          onClick={() => {
                            setAudioFailed(false);
                            audioRef.current?.load();
                          }}
                          className="inline-flex items-center gap-1 font-mono font-bold underline"
                        >
                          <RefreshCw className="h-3 w-3" /> Retry Audio
                        </button>
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-1">
                      <button
                        type="button"
                        onClick={() => setShowAccessibleAudio((v) => !v)}
                        className="font-mono text-xs font-semibold text-[#BAE6FD] underline"
                      >
                        {showAccessibleAudio ? 'Hide Accessible Pulse Envelope' : 'Open Non-Spoiler Accessible Signal Log'}
                      </button>
                    </div>

                    {showAccessibleAudio && (
                      <div className="rounded-lg border border-arcblue/40 bg-[#050811] p-3 font-mono text-xs space-y-1.5 text-slate-200">
                        {(evidenceLocker.find((e) => e.evidence_id === 'EV5-C3-AUDIO')?.accessibility_json?.segments ?? []).map((seg: any, idx: number) => (
                          <p key={idx}>
                            • <strong>{seg.window}</strong> — {seg.label} ({seg.pulseCount > 0 ? `${seg.pulseCount} distinct tone bursts @ ${seg.frequencyHz}Hz` : 'silent guard pause'})
                          </p>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Gate 2 Server-Gated Revealed Clue (ONLY shown after solving Gate 2) */}
                {q.gate_number === 2 && !isOptional && qSolved && q.unlockedClueText && (
                  <div className="rounded-xl border-2 border-latveria bg-latveria/15 p-4 space-y-1 text-xs">
                    <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-latveria">
                      DECRYPTED AI OBSERVATION CLUE UNLOCKED (CH.02)
                    </p>
                    <p className="text-sm text-white leading-relaxed">{q.unlockedClueText}</p>
                  </div>
                )}

                {/* Chapter 4 Timeline Ordering vs Gate 3 Physical Locker Keypad vs Gate 5 Suspect Dropdown vs Standard Input */}
                {q.gate_number === 4 && !isOptional && Array.isArray(q.options_json) ? (
                  <div className="space-y-2">
                    {(timelineOrders[q.id] ?? []).map((evtId, idx) => {
                      const item = q.options_json.find((o: any) => o.id === evtId);
                      return (
                        <div key={evtId} className="command-inset flex items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-sm text-white">
                          <span>
                            <strong className="font-mono text-avengergold mr-2">{idx + 1}.</strong>
                            {item?.label ?? evtId}
                          </span>
                          <div className="flex gap-1.5 shrink-0">
                            <button
                              type="button"
                              disabled={qSolved}
                              aria-label="Move item up"
                              onClick={() => moveTimelineItem(q.id, idx, -1)}
                              className="rounded-lg border border-slateborder bg-[#0E1428] p-1.5 text-slate-100 hover:border-avengergold disabled:opacity-40"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={qSolved}
                              aria-label="Move item down"
                              onClick={() => moveTimelineItem(q.id, idx, 1)}
                              className="rounded-lg border border-slateborder bg-[#0E1428] p-1.5 text-slate-100 hover:border-avengergold disabled:opacity-40"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {Number(activeChapterProg?.best_partial_score ?? 0) > 0 && (
                      <p className="font-mono text-xs text-[#BAE6FD]">
                        Best Chronology Partial Score Recorded: <strong>{activeChapterProg.best_partial_score} / 20 pts</strong>
                      </p>
                    )}
                  </div>
                ) : q.gate_number === 3 && !isOptional ? (
                  <div className="mx-auto max-w-xs rounded-2xl border-2 border-slateborder bg-[#050811] p-4 space-y-3 shadow-inner">
                    <div className="flex items-center justify-between font-mono text-[10px] text-avengergold uppercase">
                      <span>VAULT LOCKER KEYPAD</span>
                      <span>6-DIGIT ACCESS CODE</span>
                    </div>
                    {/* LCD Keypad Display */}
                    <div className="rounded-xl border border-arcblue/50 bg-[#020408] px-4 py-3 text-center">
                      <p className="font-mono text-2xl font-black tracking-[0.45em] text-avengergold">
                        {(answers[q.id] ?? '').padEnd(6, '_').split('').join(' ')}
                      </p>
                      <input
                        type="text"
                        inputMode="numeric"
                        maxLength={6}
                        aria-label="6-digit locker keypad code"
                        disabled={qSolved}
                        value={answers[q.id] ?? ''}
                        onChange={(e) => {
                          const clean = e.target.value.replace(/[^0-9]/g, '').slice(0, 6);
                          setAnswers((p) => ({ ...p, [q.id]: clean }));
                        }}
                        placeholder="Type or tap 6 digits"
                        className="mt-2 w-full rounded border border-slateborder/60 bg-[#070A14] px-2.5 py-1 text-center font-mono text-xs text-slate-200 focus:border-avengergold focus:outline-none"
                      />
                    </div>
                    {/* Physical 0-9 + CLR/BACK Keypad Buttons */}
                    <div className="grid grid-cols-3 gap-2 font-mono">
                      {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'CLR', '0', 'BACK'].map((k) => (
                        <button
                          key={k}
                          type="button"
                          disabled={qSolved}
                          onClick={() => {
                            const cur = answers[q.id] ?? '';
                            if (k === 'CLR') {
                              setAnswers((p) => ({ ...p, [q.id]: '' }));
                              void autosaveDraft('gate_3', { answer: '' });
                            } else if (k === 'BACK') {
                              const nextVal = cur.slice(0, -1);
                              setAnswers((p) => ({ ...p, [q.id]: nextVal }));
                            } else {
                              playKeypadTone(k, state?.keypadFrequencies);
                              if (cur.length < 6) {
                                const nextVal = cur + k;
                                setAnswers((p) => ({ ...p, [q.id]: nextVal }));
                              }
                            }
                          }}
                          className={`rounded-xl border py-3 text-base font-extrabold transition active:scale-95 disabled:opacity-45 ${
                            k === 'CLR' || k === 'BACK'
                              ? 'border-crimson/50 bg-crimson/15 text-red-200 text-xs hover:bg-crimson/25'
                              : 'border-slateborder bg-[#0E1428] text-white hover:border-avengergold hover:bg-[#17203d]'
                          }`}
                        >
                          {k === 'BACK' ? '⌫' : k}
                        </button>
                      ))}
                    </div>
                    {!qSolved && activeChapterProg?.status === 'UNLOCKED' && (
                      <button
                        type="button"
                        disabled={submittingQId === q.id || (answers[q.id] ?? '').length !== 6}
                        onClick={() => {
                          playKeypadTone('OPEN', state?.keypadFrequencies);
                          void handleSubmit(3, q);
                        }}
                        className="w-full rounded-xl bg-latveria py-3 font-display text-base font-black uppercase tracking-widest text-[#04060B] shadow-[0_0_20px_rgba(16,185,129,0.25)] hover:bg-emerald-400 disabled:opacity-45"
                      >
                        {submittingQId === q.id ? 'VERIFYING...' : 'OPEN'}
                      </button>
                    )}
                  </div>
                ) : q.gate_number === 5 && !isOptional ? (
                  <div className="space-y-3">
                    <label className="block text-xs space-y-1.5">
                      <span className="font-mono font-bold uppercase tracking-wider text-avengergold">
                        Identify the Vault Sabotage Imposter (Synthesize Clues 1–4)
                      </span>
                      <select
                        aria-label="Select the imposter"
                        disabled={qSolved}
                        value={answers[q.id] ?? ''}
                        onChange={(e) => {
                          const val = e.target.value;
                          setAnswers((p) => ({ ...p, [q.id]: val }));
                          void autosaveDraft('gate_5', { answer: val });
                        }}
                        className="command-inset w-full rounded-xl px-4 py-3 text-base font-semibold text-white focus:border-avengergold focus:outline-none disabled:opacity-60"
                      >
                        <option value="">SELECT THE IMPOSTER</option>
                        {charactersList.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            {ch.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : (
                  <input
                    type="text"
                    disabled={qSolved}
                    value={answers[q.id] ?? ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      setAnswers((p) => ({ ...p, [q.id]: val }));
                    }}
                    onBlur={() => void autosaveDraft(`gate_${q.gate_number}`, { answer: answers[q.id] ?? '' })}
                    placeholder={
                      isOptional
                        ? 'Enter optional discovery finding...'
                        : q.gate_number === 2
                        ? 'Enter single-word answer (case-insensitive)...'
                        : 'Enter your evidence-backed answer...'
                    }
                    className="command-inset w-full rounded-xl px-4 py-3 text-base text-white focus:border-avengergold focus:outline-none disabled:opacity-60"
                  />
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  {!qSolved && activeChapterProg?.status === 'UNLOCKED' && !(q.gate_number === 3 && !isOptional) && (
                    <button
                      type="button"
                      disabled={submittingQId === q.id || (q.gate_number === 5 && !isOptional && !(answers[q.id] ?? '').trim())}
                      onClick={() => void handleSubmit(q.gate_number, q)}
                      className="rounded-lg bg-avengergold px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[#04060B] shadow-[0_0_20px_rgba(255,194,26,0.25)] transition hover:bg-[#ffd04d] disabled:opacity-50"
                    >
                      {submittingQId === q.id
                        ? 'Verifying...'
                        : q.gate_number === 5
                        ? 'Identify Imposter & Seal Vault'
                        : isOptional
                        ? 'Verify Optional Bonus'
                        : `Verify Chapter 0${q.gate_number}`}
                    </button>
                  )}

                  {!isOptional && q.gate_number <= 4 && !qSolved && activeChapterProg?.status === 'UNLOCKED' && (
                    <button
                      type="button"
                      onClick={() => requestChapterBypass(q.gate_number)}
                      disabled={!bypassEligibility[q.gate_number]?.eligible}
                      title={
                        bypassEligibility[q.gate_number]?.eligible
                          ? 'Anti-deadlock recovery unlocked'
                          : `Bypass unlocks after ${bypassEligibility[q.gate_number]?.attemptThreshold ?? 5} attempts or ${bypassEligibility[q.gate_number]?.timeThresholdSec ?? 480}s`
                      }
                      className="rounded-lg border border-crimson/55 bg-crimson/15 px-3 py-2 font-mono text-[11px] font-bold text-[#FECDD3] disabled:opacity-45"
                    >
                      {bypassEligibility[q.gate_number]?.eligible
                        ? 'Anti-Deadlock Bypass Ready'
                        : `Bypass (${bypassEligibility[q.gate_number]?.attempts ?? 0}/${bypassEligibility[q.gate_number]?.attemptThreshold ?? 5} att)`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* RIGHT PANEL: Evidence Locker, Socratic AI Vault Tutor & Gambit Strategy Deck */}
        <div className="lg:col-span-5 space-y-4">
          <div className="command-surface rounded-2xl border border-slateborder p-4 space-y-4">
            <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slateborder bg-[#070A14] p-1 font-mono text-xs font-bold">
              <button
                type="button"
                onClick={() => setActiveSideTab('LOCKER')}
                className={`flex items-center justify-center gap-1 rounded-lg py-2 ${activeSideTab === 'LOCKER' ? 'bg-avengergold text-black' : 'text-slate-300'}`}
              >
                <Archive className="h-3.5 w-3.5" /> Locker ({evidenceLocker.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveSideTab('TUTOR')}
                className={`flex items-center justify-center gap-1 rounded-lg py-2 ${activeSideTab === 'TUTOR' ? 'bg-arcblue text-black' : 'text-slate-300'}`}
              >
                <Bot className="h-3.5 w-3.5" /> AI Tutor
              </button>
              <button
                type="button"
                onClick={() => setActiveSideTab('GAMBIT')}
                className={`flex items-center justify-center gap-1 rounded-lg py-2 ${activeSideTab === 'GAMBIT' ? 'bg-latveria text-black' : 'text-slate-300'}`}
              >
                <Zap className="h-3.5 w-3.5" /> Gambit Deck
              </button>
            </div>

            {activeSideTab === 'LOCKER' && (
              <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
                {evidenceLocker.length === 0 ? (
                  <p className="text-xs text-slate-300">No unlocked evidence records yet.</p>
                ) : (
                  evidenceLocker.map((ev) => (
                    <div key={ev.evidence_id} className="command-inset rounded-xl border border-slateborder/80 p-3.5 space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-1 font-mono text-[10px]">
                        <span className="font-bold text-avengergold">
                          {ev.evidence_id} • CH.0{ev.chapter_number}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-bold ${
                            ev.is_primary_clue
                              ? 'bg-latveria/20 text-[#A7F3D0]'
                              : ev.authenticity_status === 'AUTHENTIC_RED_HERRING'
                              ? 'bg-crimson/20 text-[#FECDD3]'
                              : 'bg-slate-800 text-slate-300'
                          }`}
                        >
                          {ev.is_primary_clue ? 'PRIMARY CLUE' : ev.authenticity_status}
                        </span>
                      </div>
                      <p className="font-display text-sm font-bold text-white">{ev.title}</p>
                      <p className="font-mono text-[11px] text-arcblue">
                        Source: {ev.source_label} {ev.displayed_timestamp ? `• ${ev.displayed_timestamp}` : ''}
                      </p>
                      <p className="text-xs leading-relaxed text-slate-200">{ev.content_text}</p>
                    </div>
                  ))
                )}
              </div>
            )}

            {activeSideTab === 'TUTOR' && (
              <div className="space-y-3">
                <p className="text-xs text-slate-300">
                  Socratic companion powered by your verified Gemini 2.5 API key. Sees ONLY your unlocked Evidence Locker and never blocks progression if offline or rate-limited.
                </p>
                <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                  {aiTutorHistory.length === 0 ? (
                    <p className="rounded-xl border border-slateborder bg-[#070A14] p-3 text-xs text-slate-400">
                      Ask how to interpret a telemetry flag, timezone offset, or contradiction across unlocked chapters.
                    </p>
                  ) : (
                    aiTutorHistory.map((turn) => (
                      <div key={turn.id} className="space-y-1.5 rounded-xl border border-slateborder bg-[#070A14] p-3 text-xs">
                        <p className="font-mono text-avengergold">YOU (Ch.0{turn.chapter_number}): {turn.user_prompt}</p>
                        <p className="text-slate-100 leading-relaxed">{turn.assistant_reply}</p>
                      </div>
                    ))
                  )}
                </div>
                <form onSubmit={handleAskTutor} className="flex gap-2">
                  <input
                    type="text"
                    value={tutorInput}
                    onChange={(e) => setTutorInput(e.target.value)}
                    placeholder="Ask Vault Tutor for Socratic help..."
                    className="command-inset flex-1 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <button
                    type="submit"
                    disabled={tutorBusy}
                    className="inline-flex items-center gap-1 rounded-lg bg-arcblue px-3 py-2 font-mono text-xs font-bold text-black disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" /> {tutorBusy ? '...' : 'Ask'}
                  </button>
                </form>
              </div>
            )}

            {activeSideTab === 'GAMBIT' && tactical && !isLockedOut && (
              <div className="space-y-3">
                <div className="flex items-center justify-between font-mono text-xs">
                  <span className="font-bold text-avengergold">EN: {tactical.energy} / 200</span>
                  {tactical.leaderTeamCode && (
                    <span className="text-slate-300">Leader: {tactical.leaderTeamCode} (Ch.{tactical.leaderGate})</span>
                  )}
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-[#070A14] border border-slateborder">
                  <div className="h-full bg-gradient-to-r from-latveria via-avengergold to-crimson" style={{ width: `${Math.min(100, Math.round((tactical.energy / 200) * 100))}%` }} />
                </div>

                {(shieldSecLeft > 0 || gambitSecLeft > 0) && (
                  <div className="flex gap-2 font-mono text-[11px]">
                    {shieldSecLeft > 0 && <span className="rounded border border-arcblue bg-arcblue/20 px-2 py-0.5 text-[#E0F2FE]">SHIELD: {shieldSecLeft}s</span>}
                    {gambitSecLeft > 0 && <span className="rounded border border-multiverse bg-multiverse/20 px-2 py-0.5 text-[#EDE9FE]">GAMBIT: {gambitSecLeft}s</span>}
                  </div>
                )}

                {tactical.sabotagedByCode && tactical.sabotageNote && (
                  <div className="rounded-lg border border-crimson bg-crimson/20 px-3 py-2 font-mono text-[11px] text-[#FFE4E6]">
                    HIT BY {tactical.sabotagedByCode}: {tactical.sabotageNote}
                  </div>
                )}

                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => void triggerProtocol('AEGIS_SHIELD')}
                    disabled={tactical.energy < tactical.costs.AEGIS_SHIELD || !currentUnlockedGate}
                    className="w-full command-inset rounded-xl border border-arcblue/55 p-3 text-left disabled:opacity-45"
                  >
                    <div className="flex justify-between font-mono text-xs font-bold text-[#BAE6FD]">
                      <span className="flex items-center gap-1"><Shield className="h-3.5 w-3.5" /> AEGIS FIREWALL</span>
                      <span>{tactical.costs.AEGIS_SHIELD} EN</span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-300">20s Shield: blocks Chrono Tax &amp; cooldown penalties.</p>
                  </button>

                  <button
                    type="button"
                    onClick={() => void triggerProtocol('CHRONO_TAX')}
                    disabled={tactical.isLeader || !tactical.leaderTeamCode || tactical.energy < tactical.costs.CHRONO_TAX || !currentUnlockedGate}
                    className="w-full command-inset rounded-xl border border-crimson/55 p-3 text-left disabled:opacity-45"
                  >
                    <div className="flex justify-between font-mono text-xs font-bold text-[#FECDD3]">
                      <span className="flex items-center gap-1"><Zap className="h-3.5 w-3.5" /> CHRONO TAX LEADER</span>
                      <span>{tactical.costs.CHRONO_TAX === 0 ? 'FREE BOUNTY' : `${tactical.costs.CHRONO_TAX} EN`}</span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-300">Inject +8s latency on {tactical.leaderTeamCode ?? 'Leader'} +10 EN siphon.</p>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setPendingConfirm({
                        title: "Activate Doom's Gambit?",
                        description: "Costs 30 EN (25s active on Chapters 1–4): Right Core answer fast-tracks the chapter + awards +20 Surge Pts & +50 EN; wrong answer adds +8s cooldown & -10 Pts!",
                        confirmLabel: "Lock In Doom's Gambit",
                        tone: 'crimson',
                        action: () => triggerProtocol('DOOMS_GAMBIT'),
                      })
                    }
                    disabled={!currentUnlockedGate || currentUnlockedGate >= 5 || tactical.energy < tactical.costs.DOOMS_GAMBIT || gambitSecLeft > 0}
                    className="w-full command-inset rounded-xl border border-multiverse/60 p-3 text-left disabled:opacity-45"
                  >
                    <div className="flex justify-between font-mono text-xs font-bold text-[#EDE9FE]">
                      <span className="flex items-center gap-1"><Dices className="h-3.5 w-3.5" /> DOOM&apos;S GAMBIT</span>
                      <span>{tactical.costs.DOOMS_GAMBIT} EN</span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-300">High-stakes Ch.1–4 wager (+20 Pts / -10 Backfire).</p>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
