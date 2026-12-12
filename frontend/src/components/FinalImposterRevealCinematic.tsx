import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crown,
  Play,
  Radio,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';

export interface R5ImposterRevealPayload {
  revealId?: string;
  unlockedAtMs?: number;
  answerIdentifier?: string;
  championTeamCode?: string;
  championTeamName?: string;
  imposterId?: string;
  imposterName?: string;
  doctorVName?: string;
  recordingMediaKey?: string;
  revealHeadline?: string;
  revealSummary?: string;
}

interface Props {
  reveal: R5ImposterRevealPayload | null | undefined;
  serverNowMs?: number;
  clientReceivedAtMs?: number;
  winner?: { team_code?: string; team_name?: string; score?: number } | null;
  leaderboard: Array<{
    team_id: string;
    team_code: string;
    team_name: string;
    computed_total_score?: number;
  }>;
  onCloseOverlay?: () => void;
}

const SCENE_THRESHOLDS_MS = {
  SCENE_2_INSTANCES: 3500,
  SCENE_3_IMPOSSIBLE: 7500,
  SCENE_4_SIX_MINUTES: 12000,
  SCENE_5_PROTOCOL_FAIL: 16500,
  SCENE_6_CANON_EVENT: 20500,
  SCENE_7_RECORDING: 25000,
  SCENE_8_SHUTDOWN: 35000,
  SCENE_9_FINAL: 40000,
};

const DOCTOR_V_SCRIPT = [
  'You found the six minutes.',
  'That was the moment I knew the records could never tell the whole story.',
  'There were two facilities. Two histories. Two versions of the same experiment.',
  'But I crossed.',
  'There was no other version of me waiting on the other side.',
  'The Protocol recognised the contradiction before anyone else did.',
  'It tried to correct what I had done.',
  'It changed events that were never supposed to change.',
  'I thought I was opening a passage between two worlds.',
  'I never understood what I was asking them to become.',
];

function playSubtleSting(playedKeyRef: React.MutableRefObject<string | null>, key: string) {
  if (playedKeyRef.current === key) return;
  playedKeyRef.current = key;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [196, 246.94, 293.66, 392];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.09);
      gain.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.045, ctx.currentTime + i * 0.09 + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.09 + 1.0);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.09);
      osc.stop(ctx.currentTime + i * 0.09 + 1.05);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 1500);
  } catch {
    // WebAudio optional
  }
}

export const FinalImposterRevealCinematic: React.FC<Props> = ({
  reveal,
  serverNowMs,
  clientReceivedAtMs,
  winner,
  leaderboard,
  onCloseOverlay,
}) => {
  const [tickNow, setTickNow] = useState(() => Date.now());
  const [localReplayStartMs, setLocalReplayStartMs] = useState<number | null>(null);
  const [audioMuted, setAudioMuted] = useState(false);
  const [audioFailed, setAudioFailed] = useState(false);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const docVAudioRef = useRef<HTMLAudioElement | null>(null);
  const playedStingRef = useRef<string | null>(null);

  const reducedMotion =
    typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

  const unlockedAtMs = Number(reveal?.unlockedAtMs ?? 0);
  const baseServerMs = Number(serverNowMs ?? tickNow);
  const baseClientMs = Number(clientReceivedAtMs ?? tickNow);

  const elapsedMs = useMemo(() => {
    if (localReplayStartMs !== null) {
      return Math.max(0, tickNow - localReplayStartMs);
    }
    if (reducedMotion || !unlockedAtMs || !Number.isFinite(unlockedAtMs)) {
      return SCENE_THRESHOLDS_MS.SCENE_9_FINAL + 1000;
    }
    const serverEstimate = baseServerMs + Math.max(0, tickNow - baseClientMs);
    return Math.max(0, serverEstimate - unlockedAtMs);
  }, [localReplayStartMs, reducedMotion, unlockedAtMs, baseServerMs, baseClientMs, tickNow]);

  const scene: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 =
    elapsedMs < SCENE_THRESHOLDS_MS.SCENE_2_INSTANCES
      ? 1
      : elapsedMs < SCENE_THRESHOLDS_MS.SCENE_3_IMPOSSIBLE
      ? 2
      : elapsedMs < SCENE_THRESHOLDS_MS.SCENE_4_SIX_MINUTES
      ? 3
      : elapsedMs < SCENE_THRESHOLDS_MS.SCENE_5_PROTOCOL_FAIL
      ? 4
      : elapsedMs < SCENE_THRESHOLDS_MS.SCENE_6_CANON_EVENT
      ? 5
      : elapsedMs < SCENE_THRESHOLDS_MS.SCENE_7_RECORDING
      ? 6
      : elapsedMs < SCENE_THRESHOLDS_MS.SCENE_8_SHUTDOWN
      ? 7
      : elapsedMs < SCENE_THRESHOLDS_MS.SCENE_9_FINAL
      ? 8
      : 9;

  useEffect(() => {
    if (scene >= 9) return;
    const timer = window.setInterval(() => setTickNow(Date.now()), 120);
    return () => window.clearInterval(timer);
  }, [scene]);

  // Play reveal chord upon Scene 6 (CANON EVENT climax)
  useEffect(() => {
    const rid = reveal?.revealId ?? (unlockedAtMs ? `reveal-${unlockedAtMs}` : '');
    if (scene === 6 && rid && !audioMuted) {
      playSubtleSting(playedStingRef, `${rid}-s6-${localReplayStartMs ?? 'live'}`);
    }
  }, [scene, reveal?.revealId, unlockedAtMs, audioMuted, localReplayStartMs]);

  // Trigger static pre-rendered Doctor V audio bed automatically on Scene 7
  useEffect(() => {
    const el = docVAudioRef.current;
    if (!el) return;
    if (scene === 7 && !audioMuted) {
      el.currentTime = 0;
      void el.play().catch(() => {
        setAudioFailed(true);
      });
    } else if (scene !== 7 && !el.paused) {
      el.pause();
    }
  }, [scene, audioMuted]);

  // Particle lattice canvas on Scenes 4, 5, and 6
  useEffect(() => {
    if (reducedMotion || (scene !== 4 && scene !== 5 && scene !== 6)) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return;

    const w = (canvas.width = canvas.clientWidth || 960);
    const h = (canvas.height = canvas.clientHeight || 420);
    const particles = Array.from({ length: 40 }, (_, i) => {
      const angle = (Math.PI * 2 * i) / 40;
      const speed = scene === 5 ? 2.4 : 1.1;
      return {
        x: w / 2,
        y: h / 2,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 1.8 + (i % 3),
        color: scene === 5 ? (i % 2 === 0 ? '#E11D48' : '#38BDF8') : scene === 6 ? '#F59E0B' : '#A78BFA',
      };
    });

    let raf = 0;
    const draw = () => {
      if (!ctx) return;
      ctx.fillStyle = 'rgba(5, 8, 18, 0.25)';
      ctx.fillRect(0, 0, w, h);
      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.x < 0 || p.x > w || p.y < 0 || p.y > h) {
          p.x = w / 2;
          p.y = h / 2;
        }
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.fill();
      }
      raf = window.requestAnimationFrame(draw);
    };
    raf = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(raf);
  }, [scene, reducedMotion]);

  const championCode = reveal?.championTeamCode ?? winner?.team_code ?? leaderboard[0]?.team_code ?? 'CHAMPION';
  const championName = reveal?.championTeamName ?? winner?.team_name ?? leaderboard[0]?.team_name ?? 'Awaiting Winner';

  const sceneLabels = [
    '01 • Archive Check',
    '02 • Two Instances',
    '03 • V-01 Conflict',
    '04 • Six Minutes',
    '05 • Protocol Fail',
    '06 • Discovery',
    '07 • D.V. Recording',
    '08 • Shutdown',
    '09 • Complete',
  ];

  // Progress index inside Doctor V's 10-line recording (Scene 7 spans 10s = 1 line/sec)
  const docVVisibleLines =
    scene > 7
      ? DOCTOR_V_SCRIPT.length
      : scene === 7
      ? Math.max(1, Math.min(DOCTOR_V_SCRIPT.length, Math.floor((elapsedMs - SCENE_THRESHOLDS_MS.SCENE_7_RECORDING) / 950) + 1))
      : 0;

  return (
    <div className="command-surface relative mx-auto max-w-5xl overflow-hidden rounded-3xl border-2 border-avengergold/80 bg-[#050812] p-5 sm:p-9 text-center shadow-[0_0_50px_rgba(245,158,11,0.18)] space-y-5">
      <audio
        ref={docVAudioRef}
        src="/api/v1/round5/media/vault-docv-01"
        muted={audioMuted}
        onError={() => setAudioFailed(true)}
      />

      {!reducedMotion && (scene === 4 || scene === 5 || scene === 6) && (
        <canvas ref={canvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full opacity-55" />
      )}

      <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
        <span className="rounded-md border border-avengergold/40 bg-avengergold/10 px-2.5 py-1 font-bold text-avengergold">
          SCENE {scene} OF 9
        </span>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setAudioMuted((m) => !m)}
            className="inline-flex items-center gap-1 rounded-lg border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200 hover:border-avengergold"
          >
            {audioMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5 text-latveria" />}
            {audioMuted ? 'Sound Off' : 'Sound On'}
          </button>
          <button
            type="button"
            onClick={() => {
              playedStingRef.current = null;
              setLocalReplayStartMs(Date.now());
              setTickNow(Date.now());
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-arcblue/55 bg-arcblue/15 px-2.5 py-1 font-bold text-[#BAE6FD]"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Replay Sequence
          </button>
          {scene < 9 && (
            <button
              type="button"
              onClick={() => setLocalReplayStartMs(Date.now() - (SCENE_THRESHOLDS_MS.SCENE_9_FINAL + 1000))}
              className="rounded-lg border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-300 hover:text-white"
            >
              Skip to Final Screen
            </button>
          )}
          {onCloseOverlay && (
            <button
              type="button"
              onClick={onCloseOverlay}
              className="rounded-lg border border-latveria/60 bg-latveria/15 px-2.5 py-1 font-bold text-[#ECFDF5]"
            >
              Close Overlay
            </button>
          )}
        </div>
      </div>

      <div className="relative z-10 min-h-[340px] flex flex-col justify-center space-y-5">
        {/* SCENE 1 — THE FINAL SUBMISSION */}
        {scene === 1 && (
          <div className="py-8 space-y-5">
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full border-2 border-arcblue bg-arcblue/15">
              <ShieldAlert className="h-10 w-10 text-arcblue" />
            </div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.34em] text-arcblue">FINAL ARCHIVE VERIFICATION</p>
            <h2 className="font-display text-3xl sm:text-5xl font-black uppercase tracking-wider text-white">
              CROSS-REFERENCE COMPLETE
            </h2>
            <p className="mx-auto max-w-xl font-mono text-xs text-slate-300">
              LEGACY TERMINAL CONFIRMING SUBMISSION BY {championCode} — {championName}
            </p>
            <div className="mx-auto grid max-w-2xl grid-cols-2 sm:grid-cols-4 gap-2 pt-2 font-mono text-[10px] text-amber-200">
              <div className="rounded border border-avengergold/40 bg-[#0A1020] p-2">EV5-01 • LAB B-02</div>
              <div className="rounded border border-avengergold/40 bg-[#0A1020] p-2">EV5-05 • PORTALS</div>
              <div className="rounded border border-avengergold/40 bg-[#0A1020] p-2">EV5-07 • 4 CLOCKS</div>
              <div className="rounded border border-avengergold/40 bg-[#0A1020] p-2">EV5-09 • ROSTERS</div>
            </div>
          </div>
        )}

        {/* SCENE 2 — TWO INSTANCES */}
        {scene === 2 && (
          <div className="py-6 space-y-5">
            <p className="font-mono text-xs font-bold uppercase tracking-[0.3em] text-purple-300">PARALLEL COMPLEX ARCHITECTURE</p>
            <div className="mx-auto grid max-w-3xl gap-4 sm:grid-cols-2 items-center">
              <div className="rounded-2xl border-2 border-arcblue/65 bg-[#071124] p-5 text-left space-y-2">
                <p className="font-mono text-xs font-bold text-arcblue">INSTANCE ALPHA</p>
                <p className="text-xs text-slate-200">NORTH Anchor Log • 01:47 UTC</p>
                <p className="text-xs text-slate-300">Outbound Control Room • New York &amp; Berlin Feed</p>
              </div>
              <div className="rounded-2xl border-2 border-purple-400/65 bg-[#120A24] p-5 text-left space-y-2">
                <p className="font-mono text-xs font-bold text-purple-300">INSTANCE BETA</p>
                <p className="text-xs text-slate-200">Independent History &amp; Personnel Archive</p>
                <p className="text-xs text-slate-300">Mirror Wing Portal Structure • Unregistered Arrival</p>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-4 font-mono text-sm font-bold tracking-[0.22em] text-avengergold">
              <span>TWO FACILITIES</span>
              <span>•</span>
              <span>TWO HISTORIES</span>
              <span>•</span>
              <span>ONE CONNECTION</span>
            </div>
          </div>
        )}

        {/* SCENE 3 — THE IMPOSSIBLE PRESENCE */}
        {scene === 3 && (
          <div className="py-5 space-y-5">
            <p className="font-mono text-xs font-bold uppercase tracking-[0.3em] text-crimson">PERSONNEL REGISTER COMPARISON • V-01</p>
            <div className="mx-auto max-w-3xl rounded-2xl border-2 border-crimson/70 bg-[#170812] p-5 space-y-3 text-left font-mono text-xs sm:text-sm">
              <div className="flex justify-between rounded border border-latveria/50 bg-[#081512] px-3 py-2 text-emerald-200">
                <span>INSTANCE ALPHA — CREDENTIAL V-01</span>
                <strong>PRESENT</strong>
              </div>
              <div className="flex justify-between rounded border border-avengergold/60 bg-[#191205] px-3 py-2 text-amber-200">
                <span>INSTANCE BETA — CREDENTIAL V-01</span>
                <strong>PRESENT</strong>
              </div>
              <div className="flex justify-between rounded border border-crimson bg-crimson/20 px-3 py-2 text-red-100">
                <span>ALTERNATE INSTANCE IN BETA ARCHIVE</span>
                <strong>NOT FOUND</strong>
              </div>
            </div>
            <div className="space-y-1">
              <p className="font-mono text-xs uppercase tracking-[0.25em] text-slate-300">ONE IDENTITY. TWO HISTORIES.</p>
              <p className="font-mono text-sm font-bold text-avengergold">SIGNATURE CLEARED: D.V.</p>
              <h2 className="font-display text-4xl sm:text-6xl font-black uppercase tracking-wider text-white">DOCTOR V</h2>
            </div>
          </div>
        )}

        {/* SCENE 4 — THE MISSING SIX MINUTES */}
        {scene === 4 && (
          <div className="py-6 space-y-5">
            <p className="font-mono text-xs font-bold uppercase tracking-[0.3em] text-purple-300">CHRONOLOGICAL RECONSTRUCTION</p>
            <div className="mx-auto max-w-3xl space-y-3">
              <div className="grid sm:grid-cols-2 gap-3 font-mono text-xs sm:text-sm">
                <div className="rounded-xl border-2 border-crimson bg-crimson/20 p-4 text-left">
                  <p className="text-[10px] text-red-200">TOKYO RECEIVER (EVT-D)</p>
                  <p className="font-bold text-white mt-1">01:52 UTC — RETURN SIGNAL RECEIVED</p>
                </div>
                <div className="rounded-xl border-2 border-avengergold bg-avengergold/15 p-4 text-left">
                  <p className="text-[10px] text-amber-200">NEW YORK TRANSMITTER (EVT-A)</p>
                  <p className="font-bold text-white mt-1">01:58 UTC — FIRST TRANSMISSION SENT</p>
                </div>
              </div>
              <div className="h-1.5 w-full rounded-full bg-gradient-to-r from-crimson via-purple-400 to-avengergold" />
              <p className="font-display text-2xl sm:text-3xl font-black uppercase tracking-wider text-crimson">
                THE RESPONSE CAME BEFORE THE CALL
              </p>
              <p className="font-mono text-xs sm:text-sm text-sky-200">
                THE CROSSING PRECEDED THE OFFICIAL EXPERIMENT
              </p>
            </div>
          </div>
        )}

        {/* SCENE 5 — THE PROTOCOL'S FAILURE */}
        {scene === 5 && (
          <div className="py-6 space-y-5">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border-2 border-crimson bg-crimson/25">
              <AlertTriangle className="h-8 w-8 text-crimson" />
            </div>
            <div className="mx-auto max-w-2xl rounded-2xl border-2 border-crimson/80 bg-[#1B0712]/90 p-5 space-y-2 font-mono text-xs sm:text-sm text-red-100">
              <p>INCONSISTENT HISTORIES DETECTED</p>
              <p>CROSS-INSTANCE IDENTITY CONFLICT: V-01</p>
              <p className="text-amber-300">RECONCILIATION INITIATED...</p>
            </div>
            <h2 className="font-display text-3xl sm:text-5xl font-black uppercase tracking-widest text-crimson">
              RECONCILIATION FAILED
            </h2>
            <p className="font-mono text-xs sm:text-sm font-bold text-[#FDA4AF]">
              TEMPORAL ANOMALIES DETECTED • DOCTOR V CROSSED • THE PROTOCOL CAUSED THE DISTORTIONS
            </p>
          </div>
        )}

        {/* SCENE 6 — THE FINAL DISCOVERY */}
        {scene === 6 && (
          <div className="py-8 space-y-5">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border-2 border-avengergold bg-avengergold/20">
              <Sparkles className="h-8 w-8 text-avengergold" />
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3 font-mono text-xs sm:text-sm font-bold tracking-[0.25em] text-sky-200">
              <span>DIFFERENT PATHS</span>
              <span>•</span>
              <span>DIFFERENT HISTORIES</span>
              <span>•</span>
              <span>ONE FIXED EVENT</span>
            </div>
            <div className="mx-auto max-w-3xl rounded-3xl border-2 border-avengergold bg-gradient-to-br from-[#1B1204] via-[#0B1020] to-[#061D14] p-7 shadow-[0_0_45px_rgba(245,158,11,0.3)]">
              <h2 className="font-display text-4xl sm:text-6xl font-black uppercase tracking-[0.18em] text-avengergold">
                CANON EVENT
              </h2>
            </div>
          </div>
        )}

        {/* SCENE 7 — DOCTOR V'S FINAL RECORDING */}
        {scene === 7 && (
          <div className="py-4 space-y-4 text-left mx-auto max-w-3xl">
            <div className="flex items-center justify-between font-mono text-xs font-bold text-avengergold border-b border-slateborder pb-2">
              <span className="flex items-center gap-2">
                <Radio className="h-4 w-4 text-crimson" /> ARCHIVE TAPE EV5-13 • DOCTOR V&apos;S FINAL RECORDING
              </span>
              <button
                type="button"
                onClick={() => {
                  if (docVAudioRef.current) {
                    docVAudioRef.current.currentTime = 0;
                    void docVAudioRef.current.play().catch(() => setAudioFailed(true));
                  }
                }}
                className="inline-flex items-center gap-1 rounded border border-slateborder bg-[#070A14] px-2 py-0.5 text-[10px] text-white"
              >
                <Play className="h-3 w-3" /> Play Audio
              </button>
            </div>
            {audioFailed && (
              <p className="font-mono text-[10px] text-amber-300">
                Audio stream muted/blocked by browser autoplay rules — closed captions synchronized below.
              </p>
            )}
            <div className="space-y-1.5 rounded-2xl border border-slateborder bg-[#070A14] p-4 sm:p-5 text-xs sm:text-sm leading-relaxed text-slate-100">
              {DOCTOR_V_SCRIPT.slice(0, docVVisibleLines).map((line, i) => (
                <p key={i} className={i === docVVisibleLines - 1 ? 'text-amber-200 font-semibold' : 'text-slate-300'}>
                  &ldquo;{line}&rdquo;
                </p>
              ))}
            </div>
          </div>
        )}

        {/* SCENE 8 — THE DOOMSDAY PROTOCOL SHUTDOWN */}
        {scene === 8 && (
          <div className="py-6 space-y-5">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border-2 border-latveria bg-latveria/20">
              <ShieldCheck className="h-8 w-8 text-latveria" />
            </div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.3em] text-arcblue">FINAL RECONCILIATION SEQUENCE</p>
            <div className="mx-auto max-w-2xl rounded-2xl border-2 border-latveria/70 bg-[#051812] p-5 font-mono text-xs sm:text-sm space-y-2 text-left text-emerald-200">
              <p>PROTOCOL STATUS: TERMINATED</p>
              <p>PORTAL STATUS: CLOSED</p>
              <p>INSTANCE ALPHA: STABLE</p>
              <p>INSTANCE BETA: STABLE</p>
              <p>TIMELINE STATUS: RESTORED</p>
            </div>
          </div>
        )}

        {/* SCENE 9 — THE FINAL SCREEN */}
        {scene === 9 && (
          <div className="space-y-5">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full border-2 border-avengergold bg-avengergold/20">
              <Trophy className="h-8 w-8 text-avengergold" />
            </div>

            <div className="space-y-2">
              <p className="font-mono text-xs font-bold uppercase tracking-[0.3em] text-latveria">
                <CheckCircle2 className="mr-1.5 inline h-4 w-4" />
                THE EVENT WAS UNDERSTOOD
              </p>
              <h2 className="font-display text-4xl sm:text-6xl font-black uppercase tracking-wider text-white">
                DOOMSDAY AVERTED
              </h2>
              <p className="font-display text-2xl sm:text-4xl font-black uppercase tracking-[0.2em] text-avengergold">
                CANON EVENT
              </p>
              <div className="flex flex-wrap justify-center gap-3 pt-1 font-mono text-[11px] font-bold text-emerald-200">
                <span>ALL TIMELINES RESTORED</span>
                <span>•</span>
                <span>THE DOOMSDAY VAULT HAS BEEN SECURED</span>
                <span>•</span>
                <span>INVESTIGATION COMPLETE</span>
              </div>
            </div>

            <div className="mx-auto max-w-2xl rounded-2xl border border-avengergold/60 bg-avengergold/10 px-5 py-4 space-y-1">
              <p className="font-mono text-xs uppercase tracking-[0.25em] text-avengergold">
                <Crown className="mr-1 inline h-4 w-4" /> WINNER DECLARED
              </p>
              <h3 className="font-display text-2xl sm:text-4xl font-black uppercase text-white">
                {championCode} — {championName}
              </h3>
              {winner?.score != null && (
                <p className="font-mono text-lg font-bold text-latveria">FINAL SCORE: {Number(winner.score)} PTS</p>
              )}
            </div>

            {reveal?.revealSummary && (
              <p className="mx-auto max-w-3xl rounded-xl border border-slateborder bg-[#070A14]/90 p-4 text-xs sm:text-sm leading-relaxed text-slate-200 text-left">
                {reveal.revealSummary}
              </p>
            )}

            {leaderboard.length > 0 && (
              <div className="mx-auto max-w-2xl space-y-2 pt-1 text-left">
                <p className="text-center font-mono text-xs uppercase tracking-[0.2em] text-slate-300">Final Podium</p>
                {leaderboard.slice(0, 3).map((row, idx) => (
                  <div
                    key={row.team_id}
                    className={`flex items-center justify-between rounded-xl border px-4 py-2 font-mono text-sm ${
                      idx === 0
                        ? 'border-avengergold bg-avengergold/15 text-white'
                        : 'border-slateborder bg-[#070A14] text-slate-200'
                    }`}
                  >
                    <span>
                      #{idx + 1} {row.team_code} — {row.team_name}
                    </span>
                    <span className="font-bold text-avengergold">{Number(row.computed_total_score ?? 0)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 9-Scene Sequence Indicator */}
      <div className="relative z-10 grid grid-cols-3 sm:grid-cols-9 gap-1 pt-2 border-t border-slateborder/60 font-mono text-[9px]">
        {sceneLabels.map((lbl, idx) => {
          const sNum = idx + 1;
          const done = scene > sNum || scene === 9;
          const active = scene === sNum && scene < 9;
          return (
            <div
              key={lbl}
              className={`rounded border px-1.5 py-1 font-bold truncate ${
                done
                  ? 'border-latveria/65 bg-latveria/15 text-[#ECFDF5]'
                  : active
                  ? 'border-avengergold bg-avengergold/20 text-[#FEF08A]'
                  : 'border-slateborder bg-[#070A14] text-slate-400'
              }`}
              title={lbl}
            >
              {lbl}
            </div>
          );
        })}
      </div>
    </div>
  );
};
