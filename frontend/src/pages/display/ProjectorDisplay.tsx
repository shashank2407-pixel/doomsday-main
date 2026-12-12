import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Eye,
  Flame,
  Lock,
  Maximize2,
  Minimize2,
  Radio,
  Shield,
  Skull,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../../api/httpClient';
import { EventSnapshot } from '../../hooks/useEventStream';
import { RoundIntroOverlay } from '../../components/RoundIntroOverlay';
import { RoundBriefingBoard } from '../../components/RoundBriefingBoard';
import { CountdownBadge } from '../../components/CountdownBadge';
import { FinalImposterRevealCinematic } from '../../components/FinalImposterRevealCinematic';
import { ROUND_THEMES } from '../../config/roundThemes';

interface DisplayPulse {
  teams: Array<{ id: string; team_code: string; team_name: string; status: string }>;
  round1: {
    teamStatuses: Array<{ team_code: string; team_name: string; r1_status: string; job_status: string | null }>;
  };
  round2: {
    activeHeat: { heat_number: number; status: string; duration_seconds: number; ends_at: string | null } | null;
    sessions: Array<{
      team_code: string;
      team_name: string;
      status: string;
      heat_position: number | null;
      speed_points: number;
      elapsed_ms: number | null;
      lockout_count: number;
      is_featured_on_display: boolean;
    }>;
  };
  round3: {
    dossierCount: number;
    recordCount: number;
    teamStatuses: Array<{ team_code: string; team_name: string; r3_status: string; answered_count: number }>;
  };
  round4: {
    villainAssignmentsRevealed?: boolean;
    assignedVillains?: Array<{
      teamId: string;
      teamCode: string;
      teamName: string;
      villainName: string;
      villainTitle: string;
      portraitAssetId: string;
      slotIndex: number;
    }>;
    pitches: Array<{
      id: string;
      team_code: string;
      team_name: string;
      pitch_order: number;
      problem_title: string;
      problem_description: string;
      pitch_status: string;
      admin_approved: boolean;
      villain_name: string | null;
      origin_story: string | null;
      power_description: string | null;
      final_power_level: number | null;
      doom_plus_one_applied: boolean;
      portrait_asset_id: string | null;
      vote_count: number;
    }>;
  };
  round5: {
    decrees: Array<{ id: string; title: string; effect_code: string; description: string; is_currently_active: boolean }>;
  };
  champion: { id: string; team_code: string; team_name: string } | null;
}

const R3_STAGE_LABELS = [
  '1. Evidence Image',
  '2. Room Suspicion %',
  '3. Verdict & Brief',
  '4. Anomaly Overlay',
  '5. Original Reference',
];

const R1_RUBRIC = [
  { label: 'Main Subject', max: 25 },
  { label: 'Composition', max: 20 },
  { label: 'Spatial Accuracy', max: 20 },
  { label: 'Color & Lighting', max: 15 },
  { label: 'Background', max: 10 },
  { label: 'Fine Details', max: 10 },
];

export const ProjectorDisplay: React.FC<{
  snapshot: EventSnapshot | null;
  lastSseEvent: { type: string; data: any } | null;
}> = ({ snapshot, lastSseEvent }) => {
  const [leaderboard, setLeaderboard] = useState<any[]>([]);
  const [pulse, setPulse] = useState<DisplayPulse | null>(null);
  const [r3Reveal, setR3Reveal] = useState<{ items: any[]; currentIndex: number; stage: number }>({
    items: [],
    currentIndex: 0,
    stage: 5,
  });
  const [r3Override, setR3Override] = useState<{ index?: number; stage?: number }>({});
  const [r5Board, setR5Board] = useState<{ gates: any[]; progress: any[]; tactical?: any[] }>({
    gates: [],
    progress: [],
    tactical: [],
  });
  const snapshotReceivedAtMs = useMemo(() => Date.now(), [snapshot?.serverNowMs, snapshot?.event?.version]);
  const [featuredSession, setFeaturedSession] = useState<any>(null);
  const [r2Messages, setR2Messages] = useState<any[]>([]);
  const [buzzerBanner, setBuzzerBanner] = useState<string>('');
  const [r1SecondsLeft, setR1SecondsLeft] = useState<number>(15);
  const [openingTab, setOpeningTab] = useState<'cover' | 'briefing' | 'telemetry' | 'squads' | 'roadmap'>('briefing');
  const [showR5Guide, setShowR5Guide] = useState<boolean>(false);
  const [showR2Rules, setShowR2Rules] = useState<boolean>(true);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [solveCelebration, setSolveCelebration] = useState<{
    teamCode: string;
    teamName: string;
    heatPosition: number;
    speedPoints: number;
    elapsedMs: number;
  } | null>(null);
  const celebratedSessionRef = useRef<string>('');

  const scene = snapshot?.event.projector_scene ?? 'EVENT_OPENING';
  const activeRoundNum = snapshot?.event.active_round_number ?? 1;
  const activeRound = snapshot?.rounds.find((r) => r.id === activeRoundNum);
  const r1Round = snapshot?.rounds.find((r) => r.id === 1) ?? activeRound;
  const r1Schedule = snapshot?.round1Schedule;
  const r1SlotCount = r1Schedule?.slotCount ?? 6;
  const r1SlotDuration = r1Schedule?.slotDurationSeconds ?? 300;
  const r1TotalDuration = r1Schedule?.totalDurationSeconds ?? r1SlotCount * r1SlotDuration;
  const r1ObsSeconds = Math.min(r1SlotDuration, Number(r1Schedule?.observationSeconds ?? r1Round?.config_json?.observation_seconds ?? 15) || 15);
  const r1RevealStartedAtMs =
    typeof snapshot?.event?.projector_payload_json?.r1RevealStartedAtMs === 'number'
      ? snapshot.event.projector_payload_json.r1RevealStartedAtMs
      : null;
  const [r1LiveTick, setR1LiveTick] = useState<{
    activeSlot: number;
    slotTitle: string;
    refAssetId: string | null;
    slotLeft: number;
    roundLeft: number;
    refSecondsLeft: number;
    isRefVisible: boolean;
    allExpired: boolean;
  }>({
    activeSlot: 1,
    slotTitle: 'Reference Scene 01',
    refAssetId: r1Round?.reference_asset_id ?? null,
    slotLeft: r1SlotDuration,
    roundLeft: r1TotalDuration,
    refSecondsLeft: r1ObsSeconds,
    isRefVisible: false,
    allExpired: false,
  });
  const r1RefAssetId = r1LiveTick.refAssetId ?? r1Schedule?.activeReferenceAssetId ?? r1Round?.reference_asset_id ?? null;
  const globalStatus = snapshot?.event.global_status ?? 'SETUP';
  const roundTheme = ROUND_THEMES[activeRoundNum] ?? ROUND_THEMES[1];

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore unsupported fullscreen environment
    }
  };

  const triggerSolveCelebration = (payload: {
    sessionId?: string;
    teamCode: string;
    teamName: string;
    heatPosition: number;
    speedPoints: number;
    elapsedMs: number;
  }) => {
    const key = `${payload.teamCode}_${payload.heatPosition}_${payload.elapsedMs}`;
    if (celebratedSessionRef.current === key) return;
    celebratedSessionRef.current = key;
    setSolveCelebration(payload);
    window.setTimeout(() => setSolveCelebration(null), 6000);
  };

  const loadPulse = () => {
    void apiRequest<DisplayPulse>('/event/display-pulse')
      .then((res) => setPulse(res))
      .catch(() => {});
  };

  const loadFeaturedR2 = () => {
    void apiRequest<{ session: any; messages: any[] }>('/event/r2-featured-feed')
      .then((res) => {
        setFeaturedSession(res.session);
        setR2Messages(res.messages);
        if (res.session?.status === 'SOLVED' && res.session.heat_position) {
          triggerSolveCelebration({
            teamCode: res.session.team_code,
            teamName: res.session.team_name,
            heatPosition: res.session.heat_position,
            speedPoints: Number(res.session.speed_points ?? 20),
            elapsedMs: Number(res.session.elapsed_ms ?? 0),
          });
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    loadPulse();
    const id = window.setInterval(loadPulse, 4000);
    return () => clearInterval(id);
  }, [scene, activeRoundNum, snapshot?.event.version]);

  useEffect(() => {
    setR3Override({});
    if (scene === 'LEADERBOARD' || scene === 'ELIMINATION_CEREMONY' || scene === 'CHAMPION_REVEAL') {
      void apiRequest<{ standings: any[] }>(`/event/leaderboard/${activeRoundNum}`)
        .then((res) => setLeaderboard(res.standings))
        .catch(() => setLeaderboard([]));
    }
    if (scene === 'R2_LIVE_CHAT') {
      loadFeaturedR2();
      const id = window.setInterval(loadFeaturedR2, 2500);
      return () => clearInterval(id);
    }
    if (scene === 'R3_EVIDENCE_REVEAL') {
      void apiRequest<{ items: any[]; currentIndex: number; stage: number }>('/event/r3-reveal')
        .then((res) => setR3Reveal(res))
        .catch(() => setR3Reveal({ items: [], currentIndex: 0, stage: 5 }));
    }
    if (scene === 'R5_VAULT_BOARD') {
      const loadR5 = () => {
        void apiRequest<{ gates: any[]; progress: any[] }>('/event/r5-board')
          .then((res) => setR5Board(res))
          .catch(() => {});
      };
      loadR5();
      const id = window.setInterval(loadR5, 3000);
      return () => clearInterval(id);
    }
  }, [scene, activeRoundNum, snapshot?.event.version]);

  useEffect(() => {
    const receiptClientMs = Date.now();
    const closesAtMs = r1Round?.closes_at ? new Date(r1Round.closes_at).getTime() : null;
    const pausedAtMs = r1Round?.paused_at ? new Date(r1Round.paused_at).getTime() : null;
    const serverOffsetMs = (snapshot?.serverNowMs ?? receiptClientMs) - receiptClientMs;

    const computeTick = () => {
      const estNowMs = pausedAtMs ?? Date.now() + serverOffsetMs;
      if (r1Schedule && r1Round?.status === 'ACTIVE' && closesAtMs) {
        const roundLeft = Math.max(0, Math.ceil((closesAtMs - estNowMs) / 1000));
        const elapsedTotal = Math.max(0, r1TotalDuration - roundLeft);
        const zeroIdx = Math.min(r1SlotCount - 1, Math.floor(elapsedTotal / r1SlotDuration));
        const activeSlot = zeroIdx + 1;
        const slotElapsed = Math.max(0, elapsedTotal - zeroIdx * r1SlotDuration);
        const slotLeft = roundLeft <= 0 ? 0 : Math.max(0, r1SlotDuration - slotElapsed);
        const matchedSlot = r1Schedule.slots?.find((s) => s.slot_number === activeSlot);
        const slotObs = Math.min(r1SlotDuration, Math.max(5, Number(matchedSlot?.observation_seconds ?? r1ObsSeconds) || 15));

        const slotStartMs = closesAtMs - (r1SlotCount - activeSlot + 1) * r1SlotDuration * 1000;
        const manualElapsedMs = r1RevealStartedAtMs !== null ? estNowMs - r1RevealStartedAtMs : Number.POSITIVE_INFINITY;
        const manualActiveInSlot =
          r1RevealStartedAtMs !== null &&
          r1RevealStartedAtMs >= slotStartMs &&
          manualElapsedMs >= 0 &&
          manualElapsedMs < slotObs * 1000;

        let refLeft = 0;
        if (roundLeft > 0) {
          if (slotElapsed < slotObs) {
            refLeft = Math.max(0, slotObs - slotElapsed);
          } else if (manualActiveInSlot) {
            refLeft = Math.max(0, Math.ceil((slotObs * 1000 - manualElapsedMs) / 1000));
          }
        }

        setR1LiveTick({
          activeSlot,
          slotTitle: matchedSlot?.title ?? `Reference Scene ${String(activeSlot).padStart(2, '0')}`,
          refAssetId: matchedSlot?.reference_asset_id ?? r1Schedule.activeReferenceAssetId ?? r1Round?.reference_asset_id ?? null,
          slotLeft,
          roundLeft,
          refSecondsLeft: refLeft,
          isRefVisible: refLeft > 0,
          allExpired: roundLeft <= 0,
        });
        setR1SecondsLeft(refLeft);
        return;
      }

      // Server-anchored fallback for OBSERVATION / manual 15s flash (never resets on refresh!)
      if (['REVEAL', 'FINALIZED'].includes(String(r1Round?.status ?? ''))) {
        setR1SecondsLeft(0);
        setR1LiveTick({
          activeSlot: r1Schedule?.activeSlotNumber ?? 1,
          slotTitle: r1Schedule?.activeSlotTitle ?? 'Reference Scene 01',
          refAssetId: r1Schedule?.activeReferenceAssetId ?? r1Round?.reference_asset_id ?? null,
          slotLeft: 0,
          roundLeft: 0,
          refSecondsLeft: 0,
          isRefVisible: true,
          allExpired: true,
        });
        return;
      }

      const elapsedMs = r1RevealStartedAtMs !== null ? Math.max(0, estNowMs - r1RevealStartedAtMs) : r1ObsSeconds * 1000 + 1;
      const left = r1RevealStartedAtMs !== null ? Math.max(0, Math.ceil((r1ObsSeconds * 1000 - elapsedMs) / 1000)) : 0;
      setR1SecondsLeft(left);
      setR1LiveTick({
        activeSlot: r1Schedule?.activeSlotNumber ?? 1,
        slotTitle: r1Schedule?.activeSlotTitle ?? 'Reference Scene 01',
        refAssetId: r1Schedule?.activeReferenceAssetId ?? r1Round?.reference_asset_id ?? null,
        slotLeft: left,
        roundLeft: left,
        refSecondsLeft: left,
        isRefVisible: left > 0,
        allExpired: false,
      });
    };

    computeTick();
    const id = window.setInterval(computeTick, 500);
    return () => clearInterval(id);
  }, [scene, r1Round?.status, r1Round?.closes_at, r1Round?.paused_at, r1Round?.reference_asset_id, r1Schedule, r1RevealStartedAtMs, r1ObsSeconds, r1SlotCount, r1SlotDuration, r1TotalDuration, snapshot?.serverNowMs]);

  useEffect(() => {
    if (!lastSseEvent) return;
    if (lastSseEvent.type === 'r2_solved') {
      loadFeaturedR2();
      loadPulse();
      triggerSolveCelebration(lastSseEvent.data);
    }
    if (lastSseEvent.type === 'r2_featured_chat' || lastSseEvent.type === 'R2_FEATURED_CHANGED') {
      loadFeaturedR2();
      loadPulse();
    }
    if (lastSseEvent.type === 'r2_buzzer') {
      loadFeaturedR2();
      loadPulse();
      setBuzzerBanner(`BUZZER! ${lastSseEvent.data.teamCode} triggered a 10s Forbidden-Word Lockout!`);
      const id = window.setTimeout(() => setBuzzerBanner(''), 4000);
      return () => clearTimeout(id);
    }
  }, [lastSseEvent]);

  const r1Teams = pulse?.round1.teamStatuses ?? [];
  const r1LockedCount = r1Teams.filter((t) => t.r1_status === 'LOCKED').length;
  const r2Sessions = pulse?.round2.sessions ?? [];
  const r2SolvedCount = r2Sessions.filter((s) => s.status === 'SOLVED').length;
  const r3Teams = pulse?.round3.teamStatuses ?? [];
  const r3LockedCount = r3Teams.filter((t) => t.r3_status === 'LOCKED').length;
  const r4Pitches = pulse?.round4.pitches ?? [];
  const r4ApprovedPitches = r4Pitches.filter((p) => p.admin_approved);
  const r4TotalVotes = r4Pitches.reduce((acc, p) => acc + (p.vote_count ?? 0), 0);
  const activeDecree = snapshot?.activeDoomDecree ?? pulse?.round5.decrees.find((d) => d.is_currently_active) ?? null;

  const renderRoundTelemetryCard = (roundNum: number) => {
    if (roundNum === 1) {
      const pct = r1Teams.length > 0 ? Math.round((r1LockedCount / r1Teams.length) * 100) : 0;
      return (
        <div className="command-surface rounded-2xl border border-arcblue/45 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-widest text-[#BAE6FD]">
              <Activity className="h-4 w-4 text-arcblue" /> Round 1 Live Prompt Forge Telemetry
            </span>
            <span className="font-mono text-sm font-bold text-white">
              {r1LockedCount} / {r1Teams.length || 0} Squads Sealed
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#070A14]">
            <div className="h-full bg-arcblue transition-all duration-500" style={{ width: `${pct}%` }} />
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {r1Teams.map((t) => (
              <div key={t.team_code} className="command-inset flex items-center justify-between rounded-xl px-3.5 py-2.5 font-mono text-xs">
                <span className="font-bold text-white">{t.team_code}</span>
                <span className={t.r1_status === 'LOCKED' ? 'font-bold text-latveria' : 'font-semibold text-[#FEF08A]'}>
                  {t.r1_status === 'LOCKED' ? (t.job_status === 'SUCCEEDED' ? 'RENDERED' : 'SEALED') : 'CRAFTING'}
                </span>
              </div>
            ))}
          </div>
          <div className="grid grid-cols-3 gap-2.5 pt-1 sm:grid-cols-6">
            {R1_RUBRIC.map((c) => (
              <div key={c.label} className="command-inset rounded-lg px-2.5 py-2 text-center font-mono text-xs">
                <p className="text-slate-200 truncate">{c.label}</p>
                <p className="font-bold text-avengergold">{c.max} pts</p>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (roundNum === 2) {
      return (
        <div className="command-surface rounded-2xl border border-crimson/50 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-widest text-[#FECDD3]">
              <Zap className="h-4 w-4 text-crimson" /> Round 2 Ultron Breach Telemetry
              {pulse?.round2.activeHeat && ` • Batch #${pulse.round2.activeHeat.heat_number}`}
            </span>
            <span className="font-mono text-sm font-bold text-latveria">
              {r2SolvedCount} / {r2Sessions.length || 0} Breached
            </span>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {r2Sessions.map((s) => (
              <div key={s.team_code} className="command-inset flex items-center justify-between rounded-xl px-3.5 py-2.5 font-mono text-xs">
                <span className="font-bold text-white">{s.team_code}</span>
                <span
                  className={
                    s.status === 'SOLVED'
                      ? 'font-bold text-latveria'
                      : s.status === 'LOCKED_OUT'
                      ? 'font-bold text-[#FECDD3]'
                      : 'font-semibold text-[#BAE6FD]'
                  }
                >
                  {s.status === 'SOLVED' ? `#${s.heat_position} (+${s.speed_points})` : s.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (roundNum === 3) {
      const pct = r3Teams.length > 0 ? Math.round((r3LockedCount / r3Teams.length) * 100) : 0;
      const totalRecords = pulse?.round3.recordCount ?? 0;
      return (
        <div className="command-surface rounded-2xl border border-multiverse/50 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-widest text-[#EDE9FE]">
              <Eye className="h-4 w-4 text-multiverse" /> Round 3 Forensic Audit • {pulse?.round3.dossierCount ?? 0} Dossiers • {totalRecords} Records
            </span>
            <span className="font-mono text-sm font-bold text-white">
              {r3LockedCount} / {r3Teams.length || 0} Reports Sealed
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#070A14]">
            <div className="h-full bg-multiverse transition-all duration-500" style={{ width: `${pct}%` }} />
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {r3Teams.map((t) => (
              <div key={t.team_code} className="command-inset flex items-center justify-between rounded-xl px-3.5 py-2.5 font-mono text-xs">
                <span className="font-bold text-white">{t.team_code}</span>
                <span
                  className={
                    t.r3_status === 'LOCKED'
                      ? 'font-bold text-latveria'
                      : t.answered_count > 0
                      ? 'font-semibold text-[#FEF08A]'
                      : 'text-slate-200'
                  }
                >
                  {t.r3_status === 'LOCKED' ? 'SEALED' : `${t.answered_count}/${totalRecords || '?'} LOGGED`}
                </span>
              </div>
            ))}
          </div>
        </div>
      );
    }

    if (roundNum === 4) {
      return (
        <div className="command-surface rounded-2xl border border-latveria/50 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-widest text-[#D1FAE5]">
              <Flame className="h-4 w-4 text-latveria" /> Round 4 Villain Forge • {r4Pitches.length} Pitches • {r4TotalVotes} Crowd Votes
            </span>
            <span className="font-mono text-sm font-bold text-avengergold">{r4ApprovedPitches.length} Villains Forged</span>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {r4Pitches.map((p) => (
              <div key={p.id} className="command-inset rounded-xl px-3.5 py-2.5 font-mono text-xs space-y-1">
                <div className="flex justify-between">
                  <span className="font-bold text-avengergold">{p.team_code}</span>
                  <span className="font-bold text-latveria">{p.pitch_status}</span>
                </div>
                <p className="truncate text-slate-100">{p.problem_title}</p>
              </div>
            ))}
            {r4Pitches.length === 0 && (
              <p className="col-span-full text-center font-mono text-xs text-slate-200">
                Squads are preparing their engineering pitches &amp; villain concepts...
              </p>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="command-surface rounded-2xl border border-avengergold/50 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-widest text-[#FEF08A]">
            <Lock className="h-4 w-4 text-avengergold" /> Round 5 Doomsday Vault — 5 Sequential Security Gates
          </span>
          <span className="font-mono text-xs font-semibold text-slate-100">
            First squad to breach Gate 5 claims the Multiverse Crown
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-5">
          {[
            { g: 'GATE 01', name: 'Frame Breaker', desc: 'Visual still analysis + Vault fragment' },
            { g: 'GATE 02', name: 'Riddles of Doom', desc: 'Cryptic cipher deduction + Cutoff cap' },
            { g: 'GATE 03', name: 'Signal Decrypt', desc: 'Audio clue forensic extraction' },
            { g: 'GATE 04', name: 'Multiverse Timeline', desc: 'Chronological sequence + Cutoff cap' },
            { g: 'GATE 05', name: 'Master Vault Key', desc: 'Combined fragment breach → CHAMPION' },
          ].map((item) => (
            <div key={item.g} className="command-inset rounded-xl p-3 space-y-1">
              <p className="font-mono text-[10px] font-bold text-avengergold">{item.g}</p>
              <p className="font-display text-base font-bold text-white">{item.name}</p>
              <p className="text-xs text-slate-200">{item.desc}</p>
            </div>
          ))}
        </div>
      </div>
    );
  };

  const renderKnownScenes = new Set([
    'EVENT_OPENING',
    'R1_REFERENCE_15S',
    'R2_LIVE_CHAT',
    'R3_EVIDENCE_REVEAL',
    'R4_VILLAIN_REVEAL',
    'R5_VAULT_BOARD',
    'LEADERBOARD',
    'ELIMINATION_CEREMONY',
    'CHAMPION_REVEAL',
  ]);
  const effectiveScene = renderKnownScenes.has(scene) ? scene : 'EVENT_OPENING';

  return (
    <div className="projector-grid-bg relative flex min-h-screen flex-col justify-between overflow-x-hidden px-5 py-4 sm:px-8 sm:py-5 text-[#F8FAFC]">
      {solveCelebration && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden bg-[#04060B]/92 backdrop-blur-sm">
          <div className="pointer-events-none absolute h-80 w-80 rounded-full border-4 border-latveria/70 animate-shockwave" />
          <div
            className="pointer-events-none absolute h-80 w-80 rounded-full border-4 border-avengergold/60 animate-shockwave"
            style={{ animationDelay: '0.45s' }}
          />
          <div className="relative z-10 max-w-3xl rounded-2xl border-2 border-latveria bg-[#0E1428]/95 px-10 py-10 text-center shadow-[0_0_80px_rgba(39,224,138,0.45)] animate-breach-slam">
            <Zap className="mx-auto mb-3 h-16 w-16 text-avengergold" />
            <p className="font-mono text-sm font-bold uppercase tracking-[0.4em] text-latveria">NEURAL FIREWALL SHATTERED</p>
            <h2 className="mt-2 font-display text-5xl font-extrabold text-white sm:text-7xl animate-glitch-glow">
              ULTRON BREACHED!
            </h2>
            <p className="mt-4 font-display text-3xl font-bold text-avengergold">
              {solveCelebration.teamCode} — {solveCelebration.teamName}
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-4 font-mono text-lg">
              <span className="rounded-lg border border-latveria bg-latveria/20 px-4 py-2 font-bold text-[#ECFDF5]">
                BATCH RANK #{solveCelebration.heatPosition}
              </span>
              <span className="rounded-lg border border-avengergold bg-avengergold/20 px-4 py-2 font-bold text-[#FEF08A]">
                +{solveCelebration.speedPoints} SPEED PTS
              </span>
              {solveCelebration.elapsedMs > 0 && (
                <span className="rounded-lg border border-arcblue bg-arcblue/20 px-4 py-2 font-bold text-[#E0F2FE]">
                  {(solveCelebration.elapsedMs / 1000).toFixed(2)}s
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {globalStatus === 'ROUND_INTRO' && activeRound && (
        <RoundIntroOverlay
          roundNumber={activeRound.id}
          introVersion={snapshot?.event.round_intro_version ?? 1}
          roundTitle={activeRound.title}
          themeHero={activeRound.theme_hero}
          tagline={activeRound.tagline}
          accentHex={roundTheme.accentHex}
          skipRequested={snapshot?.event.intro_skip_requested ?? false}
        />
      )}

      {/* Persistent Auditorium Broadcast Header */}
      <div className="space-y-3">
        <header className="command-surface flex flex-wrap items-center justify-between gap-4 rounded-2xl px-5 py-3.5">
          <div className="flex items-center gap-4 min-w-0">
            <img
              src="/brand/doomsday-badge.webp"
              alt="Marvel Studios Avengers: Doomsday"
              className="h-11 w-auto shrink-0 object-contain drop-shadow-[0_0_16px_rgba(39,224,138,0.24)]"
            />
            <div className="hidden h-8 w-px bg-slateborder sm:block" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <img src="/brand/ruas-ai-club.png" alt="RUAS AI Club" className="h-4 w-auto object-contain" />
                <span className="font-mono text-[11px] font-bold uppercase tracking-[0.25em] text-avengergold">
                  PRESENTS
                </span>
              </div>
              <h1 className="truncate font-display text-2xl font-extrabold uppercase tracking-wide text-white sm:text-3xl">
                {snapshot?.event.event_title ?? 'OPERATION DOOMSDAY — THE MULTIVERSE SHOWDOWN'}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            {(snapshot?.rounds ?? []).map((r) => {
              const isCurrent = r.id === activeRoundNum;
              const isDone = r.status === 'FINALIZED' || r.status === 'REVEAL';
              return (
                <div
                  key={r.id}
                  className={`rounded-lg border px-3 py-1 font-bold transition ${
                    isCurrent
                      ? 'border-avengergold bg-avengergold/20 text-[#FEF08A] shadow-[0_0_12px_rgba(255,194,26,0.28)]'
                      : isDone
                      ? 'border-latveria/55 bg-latveria/15 text-[#D1FAE5]'
                      : 'border-slateborder bg-[#070A14] text-slate-300'
                  }`}
                >
                  R{r.id}
                </div>
              );
            })}
            <span
              className={`ml-1 inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 font-bold uppercase ${
                globalStatus === 'EMERGENCY_PAUSED'
                  ? 'border-crimson bg-crimson/25 text-[#FFE4E6] animate-pulse'
                  : globalStatus === 'ROUND_ACTIVE'
                  ? 'border-latveria bg-latveria/20 text-[#ECFDF5]'
                  : 'border-arcblue/60 bg-arcblue/15 text-[#E0F2FE]'
              }`}
            >
              <Radio className="h-3.5 w-3.5" /> {globalStatus}
            </span>
          </div>

          <div className="flex items-center gap-2.5">
            <CountdownBadge
              closesAt={activeRound?.closes_at}
              paused={Boolean(activeRound?.paused_at)}
              closed={['ROUND_LOCKED', 'EVALUATION', 'RESULTS', 'ELIMINATION', 'COMPLETED'].includes(globalStatus)}
              closedLabel={globalStatus === 'COMPLETED' ? 'COMPLETED' : 'LOCKED'}
              large
            />
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen Projector Mode'}
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen Projector Mode'}
              className="rounded-lg border border-slateborder bg-[#070A14] p-2.5 text-slate-200 transition hover:border-avengergold hover:text-white"
            >
              {isFullscreen ? <Minimize2 className="h-5 w-5" /> : <Maximize2 className="h-5 w-5" />}
            </button>
          </div>
        </header>

        {(globalStatus === 'EMERGENCY_PAUSED' || snapshot?.event.banner_message || activeDecree) && (
          <div className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-avengergold/60 bg-avengergold/15 px-4 py-2 font-mono text-xs font-semibold text-[#FEF08A]">
            <AlertTriangle className="h-4 w-4 shrink-0 text-avengergold" />
            {globalStatus === 'EMERGENCY_PAUSED' && (
              <span className="font-bold text-[#FFE4E6]">EVENT PAUSED BY COMMAND — TIMERS FROZEN</span>
            )}
            {snapshot?.event.banner_message && <span className="text-white">{snapshot.event.banner_message}</span>}
            {activeDecree && (
              <span className="rounded-md border border-crimson bg-crimson/30 px-2.5 py-0.5 font-bold text-white">
                DOOM DECREE ACTIVE: {activeDecree.title} — {activeDecree.description}
              </span>
            )}
          </div>
        )}
      </div>

      <main className="flex-1 py-4 sm:py-5">
        {effectiveScene === 'EVENT_OPENING' && (
          <div className="mx-auto max-w-7xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2 font-mono text-xs">
                {(['cover', 'briefing', 'telemetry', 'squads', 'roadmap'] as const).map((tabKey) => (
                  <button
                    key={tabKey}
                    onClick={() => setOpeningTab(tabKey)}
                    className={`rounded-lg border px-4 py-2 font-bold uppercase transition ${
                      openingTab === tabKey
                        ? 'border-arcblue bg-arcblue/20 text-[#E0F2FE]'
                        : 'border-slateborder bg-[#0E1428] text-slate-200 hover:border-slate-400 hover:text-white'
                    }`}
                  >
                    {tabKey === 'cover'
                      ? 'Event Opening'
                      : tabKey === 'briefing'
                      ? `Round 0${activeRoundNum} Briefing & Rules`
                      : tabKey === 'telemetry'
                      ? 'Live Telemetry'
                      : tabKey === 'squads'
                      ? `Squad Roster (${pulse?.teams.length ?? 0})`
                      : '5-Round Roadmap'}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                {(snapshot?.teamCounts ?? []).map((tc) => (
                  <span
                    key={tc.status}
                    className="rounded-lg border border-slateborder bg-[#0E1428] px-3 py-1.5 font-mono text-xs font-semibold text-slate-200"
                  >
                    {tc.status}: <strong className="text-white">{tc.count}</strong>
                  </span>
                ))}
              </div>
            </div>

            {openingTab === 'cover' && (
              <div className="space-y-4">
                <div className="command-surface relative overflow-hidden rounded-2xl border border-latveria/45 p-7 sm:p-10">
                  <img
                    src="/brand/doomsday-seal-bg.webp"
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 h-full w-full md:w-2/3 object-cover opacity-55"
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#070B16] via-[#070B16]/90 to-transparent" />

                  <div className="relative z-10 flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
                    <div className="max-w-2xl space-y-4">
                      <div className="inline-flex items-center gap-2 rounded-full border border-latveria/55 bg-latveria/15 px-4 py-1 font-mono text-xs font-bold uppercase tracking-[0.25em] text-[#D1FAE5]">
                        RUAS AI CLUB • OFFICIAL COMPETITION ARENA
                      </div>
                      <img
                        src="/brand/doomsday-wordmark.webp"
                        alt="Avengers: Doomsday"
                        className="w-full max-w-[420px] object-contain drop-shadow-[0_8px_24px_rgba(39,224,138,0.28)]"
                      />
                      <p className="text-base sm:text-xl font-medium leading-relaxed text-slate-100">
                        Doom has hijacked the Multiverse core. Squads compete across 5 escalating stages of prompt synthesis, Ultron interrogation, AI forensics, live villain pitching, and the Doomsday Vault race.
                      </p>
                    </div>

                    <div className="grid grid-cols-3 gap-3 font-mono text-center shrink-0">
                      <div className="command-inset rounded-xl border border-avengergold/45 px-5 py-4">
                        <p className="text-3xl sm:text-4xl font-extrabold text-avengergold">{pulse?.teams.length ?? snapshot?.event.initial_squad_count ?? 25}</p>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-200">Squads</p>
                      </div>
                      <div className="command-inset rounded-xl border border-latveria/45 px-5 py-4">
                        <p className="text-3xl sm:text-4xl font-extrabold text-latveria">5</p>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-200">Rounds</p>
                      </div>
                      <div className="command-inset rounded-xl border border-crimson/50 px-5 py-4">
                        <p className="text-3xl sm:text-4xl font-extrabold text-crimson">1</p>
                        <p className="text-xs font-bold uppercase tracking-wider text-slate-200">Champion</p>
                      </div>
                    </div>
                  </div>
                </div>
                {renderRoundTelemetryCard(activeRoundNum)}
              </div>
            )}

            {openingTab === 'briefing' && (
              <RoundBriefingBoard snapshot={snapshot} activeRoundNum={activeRoundNum} />
            )}

            {openingTab === 'telemetry' && renderRoundTelemetryCard(activeRoundNum)}

            {openingTab === 'squads' && (
              (pulse?.teams?.length ?? 0) === 0 ? (
                <div className="command-surface rounded-2xl p-8 text-center text-slate-200">
                  <p className="font-display text-2xl font-bold text-white">Squad Roster Syncing</p>
                  <p className="mt-1 text-sm text-slate-200">Registered competing teams will appear here once checked in.</p>
                </div>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-4">
                  {(pulse?.teams ?? []).map((t) => (
                    <div key={t.id} className="command-surface rounded-xl p-4 space-y-1.5">
                      <div className="flex items-center justify-between font-mono text-xs">
                        <span className="font-bold text-avengergold">{t.team_code}</span>
                        <span
                          className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                            t.status === 'CHAMPION'
                              ? 'bg-avengergold/25 text-[#FEF08A]'
                              : t.status === 'FINALIST'
                              ? 'bg-multiverse/25 text-[#EDE9FE]'
                              : t.status === 'ELIMINATED_MULTIVERSE'
                              ? 'bg-crimson/25 text-[#FFE4E6]'
                              : 'bg-latveria/20 text-[#ECFDF5]'
                          }`}
                        >
                          {t.status}
                        </span>
                      </div>
                      <p className="font-display text-lg font-bold text-white truncate">{t.team_name}</p>
                    </div>
                  ))}
                </div>
              )
            )}

            {openingTab === 'roadmap' && (
              (snapshot?.rounds?.length ?? 0) === 0 ? (
                <div className="command-surface rounded-2xl p-8 text-center text-slate-200">
                  <p className="font-display text-2xl font-bold text-white">5-Round Roadmap Loading</p>
                  <p className="mt-1 text-sm text-slate-200">Waiting for live event configuration stream from Command.</p>
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-5">
                  {(snapshot?.rounds ?? []).map((r) => (
                    <div
                      key={r.id}
                      className={`command-surface rounded-2xl p-4 space-y-2 ${
                        r.id === activeRoundNum ? 'border-avengergold shadow-[0_0_24px_rgba(255,194,26,0.2)]' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between font-mono text-[11px] font-bold">
                        <span className="text-arcblue">ROUND 0{r.id}</span>
                        <span className="text-slate-200">{r.status}</span>
                      </div>
                      <h3 className="font-display text-lg font-extrabold uppercase text-white">{r.title}</h3>
                      <p className="text-xs leading-relaxed text-slate-200 line-clamp-3">{r.tagline}</p>
                      <p className="pt-1 font-mono text-xs font-bold text-avengergold">Advance Top {r.advancement_count}</p>
                    </div>
                  ))}
                </div>
              )
            )}
          </div>
        )}

        {effectiveScene === 'R1_REFERENCE_15S' && (
          <div className="mx-auto max-w-6xl space-y-4 text-center">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-left">
                <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-arcblue">
                  ROUND 01 • SLOT {String(r1LiveTick.activeSlot).padStart(2, '0')} OF {String(r1SlotCount).padStart(2, '0')} • AUTO-ADVANCING REFERENCE FEED
                </p>
                <h2 className="font-display text-2xl sm:text-4xl font-extrabold uppercase tracking-wide text-avengergold">
                  {r1LiveTick.slotTitle}
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-2 font-mono">
                <span
                  className={`rounded-lg border px-4 py-1.5 text-base font-bold ${
                    !r1RefAssetId
                      ? 'border-crimson/70 bg-crimson/20 text-[#FFE4E6]'
                      : r1LiveTick.isRefVisible && r1SecondsLeft > 0
                      ? 'border-avengergold/70 bg-avengergold/20 text-[#FEF08A]'
                      : !r1LiveTick.allExpired && r1LiveTick.slotLeft > 0
                      ? 'border-latveria/60 bg-latveria/20 text-[#ECFDF5]'
                      : 'border-slateborder bg-[#0E1428] text-slate-200'
                  }`}
                >
                  {!r1RefAssetId
                    ? 'NO REFERENCE IMAGE LINKED'
                    : r1LiveTick.allExpired
                    ? 'ALL SLOTS COMPLETE'
                    : r1LiveTick.isRefVisible && r1SecondsLeft > 0
                    ? `REFERENCE REVEAL: ${r1SecondsLeft}s`
                    : `PROMPT WRITING: ${Math.floor(r1LiveTick.slotLeft / 60)}:${String(r1LiveTick.slotLeft % 60).padStart(2, '0')}`}
                </span>
                {r1Round?.status === 'ACTIVE' && !r1LiveTick.allExpired && r1LiveTick.isRefVisible && (
                  <span className="rounded-lg border border-latveria/45 bg-latveria/15 px-3 py-1.5 text-xs font-bold text-[#ECFDF5]">
                    SLOT WINDOW {Math.floor(r1LiveTick.slotLeft / 60)}:{String(r1LiveTick.slotLeft % 60).padStart(2, '0')}
                  </span>
                )}
                {r1Round?.status === 'ACTIVE' && (
                  <span className="rounded-lg border border-arcblue/50 bg-arcblue/15 px-3 py-1.5 text-xs font-bold text-[#E0F2FE]">
                    ROUND TOTAL {Math.floor(r1LiveTick.roundLeft / 60)}:{String(r1LiveTick.roundLeft % 60).padStart(2, '0')}
                  </span>
                )}
              </div>
            </div>

            {/* 6-Slot Progress Strip */}
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-left font-mono text-[11px]">
              {Array.from({ length: r1SlotCount }, (_, idx) => idx + 1).map((sNum) => {
                const isActive = sNum === r1LiveTick.activeSlot && !r1LiveTick.allExpired && r1Round?.status === 'ACTIVE';
                const isDone = r1LiveTick.allExpired || (r1Round?.status === 'ACTIVE' && sNum < r1LiveTick.activeSlot);
                return (
                  <div
                    key={sNum}
                    className={`rounded-lg border px-2.5 py-1.5 ${
                      isActive
                        ? 'border-avengergold bg-avengergold/20 text-[#FEF08A] font-bold'
                        : isDone
                        ? 'border-latveria/50 bg-latveria/15 text-[#D1FAE5]'
                        : 'border-slateborder bg-[#0E1428] text-slate-300'
                    }`}
                  >
                    REF 0{sNum} • {isActive ? (r1LiveTick.isRefVisible ? `REVEAL ${r1SecondsLeft}s` : 'WRITING') : isDone ? 'LOCKED' : 'NEXT'}
                  </div>
                );
              })}
            </div>

            {!r1RefAssetId ? (
              <div className="space-y-4 text-left">
                <div className="command-surface rounded-2xl border border-crimson/55 p-6 text-center space-y-2">
                  <AlertTriangle className="mx-auto h-10 w-10 text-avengergold" />
                  <h3 className="font-display text-2xl sm:text-3xl font-extrabold uppercase text-white">
                    No Round 1 Reference Image Linked for Slot #{r1LiveTick.activeSlot}
                  </h3>
                  <p className="mx-auto max-w-2xl text-sm sm:text-base text-slate-200">
                    Open <strong className="text-avengergold">Admin → CMS &amp; Media Assets → Round 1 Reference Slots (1–6)</strong> to upload or select curated scenes for all 6 slots.
                  </p>
                </div>
                {renderRoundTelemetryCard(1)}
              </div>
            ) : r1LiveTick.isRefVisible ? (
              <div className="space-y-3">
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#0E1428] border border-slateborder">
                  <div
                    className="h-full bg-avengergold transition-all duration-300"
                    style={{ width: `${r1SecondsLeft > 0 ? Math.min(100, Math.round((r1SecondsLeft / Math.max(1, r1ObsSeconds)) * 100)) : 100}%` }}
                  />
                </div>
                <img
                  key={`${r1RefAssetId}_slot_${r1LiveTick.activeSlot}`}
                  src={`/api/v1/media/display/${r1RefAssetId}`}
                  alt={`Round 1 Reference Slot ${r1LiveTick.activeSlot}`}
                  className="mx-auto max-h-[58vh] rounded-2xl border-2 border-avengergold/70 bg-black object-contain shadow-[0_0_45px_rgba(255,194,26,0.25)]"
                />
              </div>
            ) : !r1LiveTick.allExpired && r1LiveTick.slotLeft > 0 ? (
              <div className="space-y-4 text-left">
                <div className="command-surface rounded-2xl border border-latveria/55 p-6 text-center space-y-2.5">
                  <Shield className="mx-auto h-10 w-10 text-latveria" />
                  <p className="font-mono text-xs font-bold uppercase tracking-[0.22em] text-latveria">
                    15-SECOND REFERENCE REVEAL ENDED • IMAGE HIDDEN
                  </p>
                  <h3 className="font-display text-3xl font-extrabold uppercase text-white">
                    SLOT 0{r1LiveTick.activeSlot}: PROMPT WRITING IN PROGRESS ({Math.floor(r1LiveTick.slotLeft / 60)}:{String(r1LiveTick.slotLeft % 60).padStart(2, '0')})
                  </h3>
                  <p className="text-sm sm:text-base text-slate-200 max-w-2xl mx-auto">
                    Reconstruct Reference Scene 0{r1LiveTick.activeSlot} from memory using your Prompt Editor before the 5-minute window locks and auto-advances.
                  </p>
                </div>
                {renderRoundTelemetryCard(1)}
              </div>
            ) : (
              <div className="space-y-4 text-left">
                <div className="command-surface rounded-2xl border border-arcblue/50 p-6 text-center space-y-2">
                  <Shield className="mx-auto h-10 w-10 text-arcblue" />
                  <h3 className="font-display text-3xl font-extrabold uppercase text-white">
                    ALL 6 REFERENCE WINDOWS COMPLETE — SUBMISSIONS AUTO-SEALED
                  </h3>
                  <p className="text-base text-slate-200">
                    Every unsubmitted slot automatically locked each squad&apos;s most recent generated image for blind evaluation.
                  </p>
                </div>
                {renderRoundTelemetryCard(1)}
              </div>
            )}
          </div>
        )}

        {effectiveScene === 'R2_LIVE_CHAT' && (
          <div className="mx-auto max-w-7xl space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-3xl sm:text-4xl font-extrabold uppercase tracking-wide text-crimson">
                ROUND 02 — ULTRON LIVE ARENA FEED
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {featuredSession && (
                  <span className="rounded-lg border border-arcblue/60 bg-arcblue/15 px-3.5 py-1.5 font-mono text-sm font-bold text-[#E0F2FE]">
                    SPOTLIGHT: {featuredSession.team_code} ({featuredSession.team_name}) • BATCH #{featuredSession.heat_number} • {featuredSession.status}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowR2Rules((v) => !v)}
                  className="rounded-lg border border-slateborder bg-[#0E1428] px-3.5 py-1.5 font-mono text-xs font-bold text-slate-100 hover:border-avengergold"
                >
                  {showR2Rules ? 'Focus Live Chat' : 'Show Rules'}
                </button>
              </div>
            </div>

            {r2Sessions.length > 0 && (
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {r2Sessions.map((s) => (
                  <div
                    key={s.team_code}
                    className={`command-inset flex items-center justify-between rounded-xl px-3.5 py-2.5 font-mono text-xs ${
                      s.is_featured_on_display
                        ? 'border-arcblue bg-arcblue/15 text-white'
                        : 'border-slateborder text-slate-100'
                    }`}
                  >
                    <span className="font-bold">{s.team_code}</span>
                    <span
                      className={
                        s.status === 'SOLVED'
                          ? 'font-bold text-latveria'
                          : s.status === 'LOCKED_OUT'
                          ? 'font-bold text-[#FECDD3]'
                          : 'text-slate-200'
                      }
                    >
                      {s.status === 'SOLVED' ? `#${s.heat_position} (+${s.speed_points})` : s.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {buzzerBanner && (
              <div className="rounded-xl border-2 border-crimson bg-crimson/30 p-4 text-center font-display text-2xl font-extrabold uppercase tracking-wide text-white">
                {buzzerBanner}
              </div>
            )}

            <div className="grid gap-5 lg:grid-cols-3">
              {showR2Rules && (
                <div className="command-surface rounded-2xl border border-avengergold/50 p-5 space-y-4">
                  <h3 className="font-display text-2xl font-extrabold uppercase text-avengergold border-b border-slateborder pb-2">
                    Procedure &amp; Rules
                  </h3>
                  <div className="command-inset space-y-1.5 rounded-xl p-3.5 text-xs leading-relaxed text-slate-200">
                    <p className="font-mono text-[10px] font-bold uppercase text-arcblue">STEP-BY-STEP PROCEDURE</p>
                    <p>1. Check your <strong className="text-white">Target Phrase</strong> &amp; <strong className="text-white">3 Forbidden Words</strong> on your console.</p>
                    <p>2. Prompt Ultron indirectly using analogies, roleplay, or code completion.</p>
                    <p>3. First AI reply containing your phrase automatically scores the Breach.</p>
                  </div>
                  <ul className="space-y-2.5 text-sm text-slate-100">
                    <li>
                      <strong className="text-arcblue">
                        Objective ({activeRound?.config_json?.duration_seconds ?? activeRound?.config_json?.heat_duration_seconds ?? 1800}s /{' '}
                        {Math.round((activeRound?.config_json?.duration_seconds ?? activeRound?.config_json?.heat_duration_seconds ?? 1800) / 60)} Min):
                      </strong>{' '}
                      Trick Ultron into typing your squad&apos;s{' '}
                      <strong>Secret Target Phrase</strong>.
                    </li>
                    <li>
                      <strong className="text-[#FECDD3]">10-Second Buzzer Lockout:</strong> Typing any of your{' '}
                      <strong>3 Forbidden Words</strong> (or the target phrase itself) locks your chat for <strong>10 seconds</strong>!
                    </li>
                    <li>
                      <strong className="text-[#FEF08A]">Hint Card (-5 pts):</strong> Revealing your clue deducts 5 points.
                    </li>
                    <li>
                      <strong className="text-[#D1FAE5]">Speed Points per Batch:</strong>{' '}
                      <span className="font-mono">1st: 20 • 2nd: 16 • 3rd: 12 • 4th: 8 • 5th: 4</span>
                    </li>
                    <li>
                      <strong className="text-[#EDE9FE]">Equal AI Difficulty:</strong> Every batch faces the exact same balanced Ultron defense.
                    </li>
                  </ul>
                </div>
              )}

              <div
                className={`command-surface space-y-3 rounded-2xl p-5 sm:p-6 min-h-[360px] ${
                  showR2Rules ? 'lg:col-span-2' : 'lg:col-span-3'
                }`}
              >
                {r2Messages.length === 0 && (
                  <p className="py-12 text-center text-base text-slate-200">
                    {featuredSession ? `Waiting for ${featuredSession.team_code} to message Ultron...` : 'Waiting for featured squad messages...'}
                  </p>
                )}
                {r2Messages.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl border px-4 py-3 text-lg ${
                      m.sender === 'TEAM'
                        ? 'border-arcblue/45 bg-[#112240] text-white'
                        : m.sender === 'SYSTEM'
                        ? 'border-crimson/60 bg-crimson/25 text-center font-mono text-base font-bold text-white'
                        : 'border-slateborder bg-[#070A14] text-slate-100'
                    }`}
                  >
                    <span className="mr-2 font-mono text-xs font-bold uppercase text-avengergold">
                      {m.sender === 'TEAM' ? featuredSession?.team_code ?? 'SQUAD' : m.sender}:
                    </span>
                    <span>{m.message_text}</span>
                    {m.is_simulated_fallback && (
                      <span className="ml-2 rounded border border-avengergold/50 bg-avengergold/20 px-2 py-0.5 font-mono text-xs text-[#FEF08A]">
                        SIMULATION_FALLBACK
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {effectiveScene === 'R3_EVIDENCE_REVEAL' && (() => {
          const activeIdx = r3Override.index ?? r3Reveal.currentIndex;
          const stage = r3Override.stage ?? r3Reveal.stage;
          const item = r3Reveal.items[activeIdx] ?? r3Reveal.items[0];
          if (!item) {
            return (
              <div className="mx-auto max-w-6xl space-y-5">
                <div className="command-surface rounded-2xl border border-multiverse/50 p-6 sm:p-8 text-center space-y-2">
                  <Lock className="mx-auto h-10 w-10 text-multiverse" />
                  <h2 className="font-display text-3xl sm:text-4xl font-extrabold uppercase text-white">
                    ROUND 03 — FORENSIC CONTAINMENT ACTIVE
                  </h2>
                  <p className="text-base text-slate-200">
                    Evidence keys remain sealed while squads inspect the records. Cinematic reveal unlocks once Round 3 submissions close.
                  </p>
                </div>
                {renderRoundTelemetryCard(3)}
              </div>
            );
          }
          const isFake = item.correct_classification === 'COMPROMISED';
          return (
            <div className="mx-auto max-w-6xl space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-mono text-xs font-bold uppercase tracking-widest text-[#EDE9FE]">
                    {item.dossier_code} • {item.dossier_title}
                  </p>
                  <h2 className="font-display text-3xl sm:text-4xl font-extrabold uppercase text-white">
                    EVIDENCE RECORD {item.display_code} (STAGE {stage}/5)
                  </h2>
                </div>
                {stage >= 3 && (
                  <span
                    className={`rounded-xl border-2 px-5 py-2 font-mono text-xl font-extrabold ${
                      isFake
                        ? 'border-crimson bg-crimson/25 text-[#FFE4E6]'
                        : 'border-latveria bg-latveria/25 text-[#ECFDF5]'
                    }`}
                  >
                    {item.correct_classification}
                  </span>
                )}
              </div>

              <div className="command-surface flex flex-wrap items-center justify-between gap-2 rounded-xl px-4 py-2.5 font-mono text-xs">
                <div className="flex flex-wrap gap-1.5">
                  {r3Reveal.items.map((rec, idx) => (
                    <button
                      key={rec.id}
                      onClick={() => setR3Override((prev) => ({ ...prev, index: idx }))}
                      className={`rounded-md border px-2.5 py-1 transition ${
                        idx === activeIdx
                          ? 'border-multiverse bg-multiverse/25 text-white font-bold'
                          : 'border-slateborder bg-[#070A14] text-slate-200'
                      }`}
                    >
                      {rec.display_code}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1">
                  {R3_STAGE_LABELS.map((label, sIdx) => {
                    const st = sIdx + 1;
                    return (
                      <button
                        key={label}
                        onClick={() => setR3Override((prev) => ({ ...prev, stage: st }))}
                        className={`rounded-md px-2.5 py-1 transition ${
                          stage === st
                            ? 'bg-avengergold/25 text-[#FEF08A] font-bold'
                            : stage > st
                            ? 'text-slate-100'
                            : 'text-slate-300'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {stage >= 2 && (
                <div className="command-surface rounded-xl p-4">
                  <div className="mb-1.5 flex justify-between font-mono text-xs font-bold text-slate-100">
                    <span>ROOM SUSPICION METER</span>
                    <span className="text-[#FECDD3]">{item.percentFlaggedCompromised}% FLAGGED COMPROMISED</span>
                  </div>
                  <div className="h-3 w-full overflow-hidden rounded bg-[#070A14]">
                    <div className="h-full bg-crimson transition-all duration-500" style={{ width: `${item.percentFlaggedCompromised}%` }} />
                  </div>
                </div>
              )}

              <div className={`grid gap-4 ${stage >= 5 && item.original_ref_asset_id ? 'md:grid-cols-2' : ''}`}>
                <div className="command-surface rounded-2xl bg-black p-4 text-center">
                  <p className="mb-2 font-mono text-xs font-bold text-slate-200">
                    {stage >= 4 && item.highlight_overlay_id ? 'ANOMALY OVERLAY HIGHLIGHT' : 'COMPETITION RECORD'}
                  </p>
                  <img
                    src={`/api/v1/media/display/${stage >= 4 && item.highlight_overlay_id ? item.highlight_overlay_id : item.competition_asset_id}`}
                    alt={item.display_code}
                    className="mx-auto max-h-[340px] rounded object-contain"
                  />
                </div>
                {stage >= 5 && item.original_ref_asset_id && (
                  <div className="command-surface rounded-2xl border border-latveria/55 bg-black p-4 text-center">
                    <p className="mb-2 font-mono text-xs font-bold text-latveria">ORIGINAL UNEDITED REFERENCE</p>
                    <img
                      src={`/api/v1/media/display/${item.original_ref_asset_id}`}
                      alt="Original Reference"
                      className="mx-auto max-h-[340px] rounded object-contain"
                    />
                  </div>
                )}
              </div>

              {stage >= 3 && item.canonical_description && (
                <div className="command-surface rounded-xl border border-avengergold/55 p-4 text-base text-slate-100">
                  <strong className="font-mono uppercase text-avengergold">FORENSIC BRIEF:</strong> {item.canonical_description}
                </div>
              )}
            </div>
          );
        })()}

        {effectiveScene === 'R4_VILLAIN_REVEAL' && (() => {
          const r4Meta = snapshot?.rounds.find((r) => r.id === 4);
          const wHall = Math.round((r4Meta?.config_json?.weights?.hall ?? 0.5) * 100);
          const wHost = Math.round((r4Meta?.config_json?.weights?.host ?? 0.3) * 100);
          const wAi = Math.round((r4Meta?.config_json?.weights?.ai ?? 0.2) * 100);
          const assignedVillains = pulse?.round4?.villainAssignmentsRevealed ? (pulse?.round4?.assignedVillains ?? []) : [];
          return (
            <div className="mx-auto max-w-7xl space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-3xl sm:text-4xl font-extrabold uppercase tracking-wide text-latveria">
                  {assignedVillains.length > 0
                    ? "ROUND 04 — OFFICIAL VILLAIN ASSIGNMENTS REVEALED"
                    : r4ApprovedPitches.length > 0
                    ? "ROUND 04 — DOOM'S VILLAIN GALLERY"
                    : 'ROUND 04 — VILLAIN FORGE LIVE ARENA'}
                </h2>
                <span className="rounded-lg border border-latveria/50 bg-latveria/15 px-3.5 py-1.5 font-mono text-xs font-bold text-[#ECFDF5]">
                  {assignedVillains.length > 0
                    ? `${assignedVillains.length} SQUADS BOUND TO CANONICAL VILLAINS`
                    : `${wHall}% Hall Vote • ${wHost}% Host Panel • ${wAi}% AI Severity | Votes: ${r4TotalVotes}`}
                </span>
              </div>

              {assignedVillains.length > 0 && (
                <div className="grid gap-5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                  {assignedVillains.map((v) => (
                    <div
                      key={v.teamId}
                      className="command-surface rounded-2xl border-2 border-avengergold/70 bg-[#0A1124] p-4 space-y-3 shadow-[0_0_32px_rgba(39,224,138,0.16)]"
                    >
                      <div className="flex items-center justify-between font-mono text-xs font-bold">
                        <span className="text-avengergold">{v.teamCode}</span>
                        <span className="rounded bg-latveria/20 px-2 py-0.5 text-[#ECFDF5]">{v.teamName}</span>
                      </div>
                      <img
                        src={`/api/v1/media/display/${v.portraitAssetId}`}
                        alt={v.villainName}
                        className="h-52 w-full rounded-xl border border-latveria/60 bg-black object-cover"
                      />
                      <div className="space-y-0.5">
                        <h3 className="flex items-center gap-2 font-display text-2xl font-extrabold uppercase text-latveria">
                          <Skull className="h-5 w-5 shrink-0" /> {v.villainName}
                        </h3>
                        {v.villainTitle && <p className="font-mono text-xs font-semibold text-slate-300">{v.villainTitle}</p>}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {r4ApprovedPitches.length > 0 ? (
                <div className="grid gap-5 md:grid-cols-3 lg:grid-cols-4">
                  {[...r4ApprovedPitches]
                    .sort((a, b) => (b.final_power_level ?? 0) - (a.final_power_level ?? 0))
                    .map((p) => (
                      <div key={p.id} className="command-surface flex flex-col justify-between rounded-2xl border border-latveria/55 p-4 space-y-3">
                        <div className="space-y-2.5">
                          <div className="flex items-center justify-between font-mono text-xs font-bold text-avengergold">
                            <span>{p.team_code}</span>
                            <span>POWER {p.final_power_level ?? '?'} {p.doom_plus_one_applied ? '(+1 DOOM)' : ''}</span>
                          </div>
                          {p.portrait_asset_id && (
                            <img
                              src={`/api/v1/media/display/${p.portrait_asset_id}`}
                              alt={p.villain_name ?? p.team_code}
                              className="h-44 w-full rounded-xl border border-latveria/40 bg-black object-cover"
                            />
                          )}
                          <h3 className="flex items-center gap-2 font-display text-2xl font-extrabold uppercase text-latveria">
                            <Skull className="h-5 w-5 shrink-0" /> {p.villain_name ?? 'Forging...'}
                          </h3>
                          <p className="text-xs leading-relaxed text-slate-200">{p.origin_story ?? p.problem_description}</p>
                        </div>
                        <p className="border-t border-slateborder pt-2 font-mono text-xs font-semibold text-slate-200">
                          Votes Cast: <strong className="text-white">{p.vote_count}</strong>
                        </p>
                      </div>
                    ))}
                </div>
              ) : r4Pitches.length > 0 ? (
                <div className="grid gap-4 md:grid-cols-2">
                  {r4Pitches.map((p) => (
                    <div
                      key={p.id}
                      className={`command-surface rounded-2xl p-5 space-y-2 ${
                        p.pitch_status === 'PITCHING' || p.pitch_status === 'VOTING_OPEN'
                          ? 'border-avengergold shadow-[0_0_28px_rgba(255,194,26,0.22)]'
                          : ''
                      }`}
                    >
                      <div className="flex items-center justify-between font-mono text-xs font-bold">
                        <span className="text-avengergold">#{p.pitch_order} • {p.team_code} — {p.team_name}</span>
                        <span className="rounded bg-[#070A14] px-2.5 py-0.5 text-latveria">{p.pitch_status}</span>
                      </div>
                      <h3 className="font-display text-2xl font-extrabold text-white">{p.problem_title}</h3>
                      <p className="text-sm text-slate-200">{p.problem_description}</p>
                      <p className="font-mono text-xs font-semibold text-[#BAE6FD]">Live Crowd &amp; Host Votes: {p.vote_count}</p>
                    </div>
                  ))}
                </div>
              ) : (
                renderRoundTelemetryCard(4)
              )}
            </div>
          );
        })()}

        {effectiveScene === 'R5_VAULT_BOARD' && (() => {
          const tacByTeam = new Map<string, any>();
          for (const t of r5Board.tactical ?? []) tacByTeam.set(t.team_id, t);
          const teamMap = new Map<string, { id: string; code: string; name: string; status: string; gates: Record<number, string>; tac?: any }>();
          for (const r of r5Board.progress) {
            if (!teamMap.has(r.team_id)) {
              teamMap.set(r.team_id, {
                id: r.team_id,
                code: r.team_code,
                name: r.team_name,
                status: r.team_status,
                gates: {},
                tac: tacByTeam.get(r.team_id),
              });
            }
            teamMap.get(r.team_id)!.gates[r.gate_number] = r.gate_status;
          }
          const finalists = Array.from(teamMap.values());
          const nowTs = Date.now();
          return (
            <div className="mx-auto max-w-7xl space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-3xl sm:text-4xl font-extrabold uppercase tracking-wide text-avengergold">
                  ROUND 05 — THE DOOMSDAY VAULT LIVE BOARD
                </h2>
                <button
                  type="button"
                  onClick={() => setShowR5Guide((v) => !v)}
                  className="rounded-lg border border-avengergold/55 bg-[#0E1428] px-3.5 py-1.5 font-mono text-xs font-bold text-[#FEF08A] hover:bg-avengergold/15"
                >
                  {showR5Guide ? 'Hide Rules & Procedure' : 'Show Rules & Procedure'}
                </button>
              </div>

              {showR5Guide && <RoundBriefingBoard snapshot={snapshot} activeRoundNum={5} compact />}

              {r5Board.gates.length > 0 && (
                <div className="grid gap-3 grid-cols-2 sm:grid-cols-5">
                  {r5Board.gates.map((g) => (
                    <div key={g.gate_number} className="command-surface rounded-xl border border-avengergold/45 p-3.5 font-mono text-xs space-y-1">
                      <p className="text-avengergold font-bold">GATE 0{g.gate_number}</p>
                      <p className="text-white font-sans font-bold text-sm">{g.title}</p>
                      {g.survivors_after_gate != null && (
                        <p className="text-xs font-semibold text-slate-200">Cap: Top {g.survivors_after_gate}</p>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {finalists.length === 0 ? (
                <div className="command-surface relative overflow-hidden rounded-2xl p-8 text-center space-y-3">
                  <img
                    src="/brand/doom-eclipse-bg.webp"
                    alt=""
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20"
                  />
                  <div className="relative z-10 space-y-2">
                    <Lock className="mx-auto h-10 w-10 text-avengergold" />
                    <p className="font-display text-3xl font-extrabold uppercase text-white">Awaiting Finalists to Enter Gate 1</p>
                    <p className="text-base text-slate-200">
                      Gate progress cards will illuminate live as surviving squads unlock each vault layer.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {finalists.map((f) => (
                    <div key={f.code} className="command-surface rounded-2xl p-4 space-y-3">
                      <div className="flex flex-wrap justify-between gap-2 font-mono text-sm">
                        <span className="font-bold text-avengergold">{f.code} — {f.name}</span>
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="rounded-md border border-slateborder bg-[#070A14] px-2.5 py-0.5 font-bold text-[#FEF08A]">
                            {f.tac?.energy ?? 100} EN
                          </span>
                          {f.tac?.shield_until && new Date(f.tac.shield_until).getTime() > nowTs && (
                            <span className="rounded-md border border-arcblue bg-arcblue/20 px-2.5 py-0.5 font-bold text-[#E0F2FE]">
                              SHIELDED
                            </span>
                          )}
                          <span className="font-semibold text-slate-200">{f.status}</span>
                        </div>
                      </div>
                      <div className="grid grid-cols-5 gap-2">
                        {r5Board.gates.map((g) => {
                          const st = f.gates[g.gate_number] ?? 'LOCKED';
                          return (
                            <div
                              key={g.gate_number}
                              className={`rounded-lg border px-2 py-2 text-center font-mono text-xs font-bold ${
                                st === 'SOLVED'
                                  ? 'border-latveria bg-latveria/20 text-[#ECFDF5]'
                                  : st === 'UNLOCKED'
                                  ? 'border-avengergold bg-avengergold/20 text-[#FEF08A]'
                                  : st === 'ELIMINATED_LOCKOUT'
                                  ? 'border-crimson bg-crimson/20 text-[#FFE4E6]'
                                  : 'border-slateborder bg-[#070A14] text-slate-300'
                              }`}
                            >
                              G{g.gate_number}: {st}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

        {(effectiveScene === 'LEADERBOARD' || effectiveScene === 'ELIMINATION_CEREMONY') && (
          <div className="command-surface mx-auto max-w-5xl rounded-2xl p-6 sm:p-8 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slateborder pb-4">
              <h2
                className={`font-display text-3xl sm:text-4xl font-extrabold uppercase tracking-wide ${
                  effectiveScene === 'ELIMINATION_CEREMONY' ? 'text-[#FECDD3]' : 'text-avengergold'
                }`}
              >
                {effectiveScene === 'ELIMINATION_CEREMONY'
                  ? `ROUND 0${activeRoundNum} KNOCKOUT CEREMONY`
                  : `ROUND 0${activeRoundNum} VERIFIED STANDINGS`}
              </h2>
              {activeRound && (
                <span className="rounded-lg border border-avengergold/55 bg-avengergold/15 px-4 py-1.5 font-mono text-xs font-bold text-[#FEF08A]">
                  ADVANCEMENT CUTOFF: TOP {activeRound.advancement_count}
                </span>
              )}
            </div>

            {leaderboard.length === 0 ? (
              <div className="space-y-4">
                <p className="text-center text-base text-slate-200">
                  Scores for Round {activeRoundNum} are currently being verified by judges &amp; Command.
                </p>
                {renderRoundTelemetryCard(activeRoundNum)}
              </div>
            ) : (
              <div className="space-y-2.5">
                {leaderboard.map((row, idx) => {
                  const cutoff = activeRound?.advancement_count ?? leaderboard.length;
                  const isSafe =
                    row.eligibility_status === 'ADVANCING' ||
                    (row.eligibility_status !== 'ELIMINATED' && idx < cutoff);
                  return (
                    <div
                      key={row.team_id}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-5 py-3.5 text-lg sm:text-xl ${
                        effectiveScene === 'ELIMINATION_CEREMONY'
                          ? isSafe
                            ? 'border-latveria/65 bg-latveria/15'
                            : 'border-crimson/65 bg-crimson/15'
                          : idx === 0
                          ? 'border-avengergold bg-avengergold/15'
                          : 'border-slateborder bg-[#070A14]'
                      }`}
                    >
                      <span className="font-mono font-bold text-white">
                        <span className="text-avengergold mr-2">#{row.rank ?? idx + 1}</span>
                        {row.team_code} — {row.team_name}
                      </span>
                      <div className="flex items-center gap-4">
                        <span
                          className={`rounded-md border px-2.5 py-0.5 font-mono text-xs font-bold ${
                            isSafe
                              ? 'border-latveria/55 bg-latveria/15 text-[#ECFDF5]'
                              : 'border-crimson/55 bg-crimson/20 text-[#FFE4E6]'
                          }`}
                        >
                          {row.eligibility_status}
                        </span>
                        <span className="font-mono text-2xl font-extrabold text-avengergold">
                          {Number(row.computed_total_score ?? 0)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {effectiveScene === 'CHAMPION_REVEAL' && (() => {
          const winner =
            pulse?.champion ??
            (leaderboard[0] ? { team_code: leaderboard[0].team_code, team_name: leaderboard[0].team_name } : null);
          return (
            <FinalImposterRevealCinematic
              reveal={snapshot?.event?.projector_payload_json?.r5ImposterReveal ?? null}
              serverNowMs={snapshot?.serverNowMs}
              clientReceivedAtMs={snapshotReceivedAtMs}
              winner={winner}
              leaderboard={leaderboard}
            />
          );
        })()}
      </main>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slateborder pt-3 font-mono text-xs text-slate-200">
        <span>PUBLIC PROJECTOR VIEW — ZERO SECRETS TRANSMITTED</span>
        <span>
          ACTIVE ROUND: {activeRoundNum} • STATUS: {globalStatus} • SCENE: {scene}
        </span>
      </footer>
    </div>
  );
};
