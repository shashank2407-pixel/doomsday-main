import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Crown, ShieldAlert, Sparkles, Trophy } from 'lucide-react';

export interface R5ImposterRevealPayload {
  revealId?: string;
  unlockedAtMs?: number;
  championTeamCode?: string;
  championTeamName?: string;
  imposterId?: string;
  imposterName?: string;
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
}

const STAGE_THRESHOLDS_MS = {
  REALITY_BREAK: 2800,
  IMPOSTER_REVEAL: 6400,
  FINAL_CONFIRMATION: 12000,
};

function playRevealStingOnce(playedKeyRef: React.MutableRefObject<string | null>, revealId: string) {
  if (playedKeyRef.current === revealId) return;
  playedKeyRef.current = revealId;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const notes = [220, 277.18, 329.63, 440];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + i * 0.08);
      gain.gain.setValueAtTime(0.001, ctx.currentTime + i * 0.08);
      gain.gain.exponentialRampToValueAtTime(0.055, ctx.currentTime + i * 0.08 + 0.06);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.08 + 0.9);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + i * 0.08);
      osc.stop(ctx.currentTime + i * 0.08 + 0.95);
    });
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 1500);
  } catch {
    // WebAudio optional in restricted display environments
  }
}

export const FinalImposterRevealCinematic: React.FC<Props> = ({
  reveal,
  serverNowMs,
  clientReceivedAtMs,
  winner,
  leaderboard,
}) => {
  const [tickNow, setTickNow] = useState(() => Date.now());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const playedStingRef = useRef<string | null>(null);

  const unlockedAtMs = Number(reveal?.unlockedAtMs ?? 0);
  const baseServerMs = Number(serverNowMs ?? tickNow);
  const baseClientMs = Number(clientReceivedAtMs ?? tickNow);

  const elapsedMs = useMemo(() => {
    if (!unlockedAtMs || !Number.isFinite(unlockedAtMs)) {
      return STAGE_THRESHOLDS_MS.FINAL_CONFIRMATION + 1000;
    }
    const serverEstimate = baseServerMs + Math.max(0, tickNow - baseClientMs);
    return Math.max(0, serverEstimate - unlockedAtMs);
  }, [unlockedAtMs, baseServerMs, baseClientMs, tickNow]);

  const stage: 1 | 2 | 3 | 4 =
    elapsedMs < STAGE_THRESHOLDS_MS.REALITY_BREAK
      ? 1
      : elapsedMs < STAGE_THRESHOLDS_MS.IMPOSTER_REVEAL
      ? 2
      : elapsedMs < STAGE_THRESHOLDS_MS.FINAL_CONFIRMATION
      ? 3
      : 4;

  // High-frequency tick only during active 12s cinematic window
  useEffect(() => {
    if (stage >= 4) return;
    const timer = window.setInterval(() => setTickNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, [stage]);

  // Play reveal chord once per revealId when entering Stage 3 (skipped if joined already in Stage 4)
  useEffect(() => {
    const rid = reveal?.revealId ?? (unlockedAtMs ? `reveal-${unlockedAtMs}` : '');
    if (stage === 3 && rid) {
      playRevealStingOnce(playedStingRef, rid);
    }
  }, [stage, reveal?.revealId, unlockedAtMs]);

  // Dimensional fracture particle canvas during Stage 2 & Stage 3
  useEffect(() => {
    if (stage !== 2 && stage !== 3) return;
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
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
    const particles = Array.from({ length: 48 }, (_, i) => {
      const angle = (Math.PI * 2 * i) / 48;
      const speed = 1.6 + (i % 5) * 0.75;
      return {
        x: w / 2,
        y: h / 2,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 2 + (i % 4),
        color: stage === 2 ? (i % 2 === 0 ? '#E11D48' : '#38BDF8') : i % 2 === 0 ? '#F59E0B' : '#10B981',
      };
    });

    let raf = 0;
    const draw = () => {
      if (!ctx) return;
      ctx.fillStyle = 'rgba(7, 10, 20, 0.24)';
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
  }, [stage]);

  const championCode = reveal?.championTeamCode ?? winner?.team_code ?? leaderboard[0]?.team_code ?? 'CHAMPION';
  const championName = reveal?.championTeamName ?? winner?.team_name ?? leaderboard[0]?.team_name ?? 'Awaiting Winner';
  const imposterName = reveal?.imposterName ?? 'VAULT B MASTERMIND';

  const stagesMeta = [
    { num: 1, label: '01 • Final Decision' },
    { num: 2, label: '02 • Reality Break' },
    { num: 3, label: '03 • Imposter Reveal' },
    { num: 4, label: '04 • Final Confirmation' },
  ];

  return (
    <div className="command-surface relative mx-auto max-w-5xl overflow-hidden rounded-3xl border-2 border-avengergold/80 bg-[#050812] p-6 sm:p-10 text-center shadow-[0_0_50px_rgba(245,158,11,0.16)] space-y-6">
      {(stage === 2 || stage === 3) && (
        <canvas
          ref={canvasRef}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full opacity-55"
        />
      )}

      <div className="relative z-10 space-y-6">
        {stage === 1 && (
          <div className="py-10 space-y-5">
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full border-2 border-arcblue bg-arcblue/15 animate-pulse">
              <ShieldAlert className="h-10 w-10 text-arcblue" />
            </div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.34em] text-arcblue">
              STAGE 1 OF 4 • FINAL DECISION LOCKED
            </p>
            <h2 className="font-display text-4xl sm:text-5xl font-black uppercase tracking-wider text-white">
              VAULT B OVERRIDE ACCEPTED
            </h2>
            <p className="mx-auto max-w-2xl font-mono text-sm text-slate-300">
              Decryption signature verified by {championCode} — {championName}. Collapsing decoy multiverse feeds now...
            </p>
          </div>
        )}

        {stage === 2 && (
          <div className="py-10 space-y-5">
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full border-2 border-crimson bg-crimson/20 animate-bounce">
              <AlertTriangle className="h-10 w-10 text-crimson" />
            </div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.34em] text-[#FDA4AF]">
              STAGE 2 OF 4 • REALITY BREAK DETECTED
            </p>
            <h2 className="font-display text-4xl sm:text-6xl font-black uppercase tracking-widest text-crimson drop-shadow-[0_0_24px_rgba(225,29,72,0.55)]">
              TIMELINE ILLUSION SHATTERED
            </h2>
            <p className="mx-auto max-w-2xl font-mono text-sm text-[#FFE4E6]">
              Corrupted biometric masks failing across Vault B... Extracting the true sabotage perpetrator...
            </p>
          </div>
        )}

        {stage === 3 && (
          <div className="py-8 space-y-5">
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full border-2 border-avengergold bg-avengergold/20">
              <Sparkles className="h-10 w-10 text-avengergold" />
            </div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.34em] text-avengergold">
              STAGE 3 OF 4 • {reveal?.revealHeadline ?? 'FINAL IMPOSTER REVEAL'}
            </p>
            <div className="mx-auto max-w-3xl rounded-2xl border-2 border-crimson/80 bg-gradient-to-br from-[#230610] via-[#0B1020] to-[#1F1205] p-6 sm:p-8 shadow-[0_0_40px_rgba(225,29,72,0.35)]">
              <p className="font-mono text-xs uppercase tracking-[0.28em] text-[#FDA4AF]">IMPOSTER UNMASKED</p>
              <h2 className="mt-2 font-display text-4xl sm:text-6xl font-black uppercase tracking-wider text-white">
                {imposterName}
              </h2>
              {reveal?.revealSummary && (
                <p className="mt-4 text-sm sm:text-base leading-relaxed text-slate-200">{reveal.revealSummary}</p>
              )}
            </div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.22em] text-latveria">
              VAULT STABILIZED BY {championCode} — {championName}
            </p>
          </div>
        )}

        {stage === 4 && (
          <div className="space-y-6">
            <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full border-2 border-avengergold bg-avengergold/20">
              <Trophy className="h-10 w-10 text-avengergold" />
            </div>
            <p className="font-mono text-xs font-bold uppercase tracking-[0.3em] text-latveria">
              <CheckCircle2 className="mr-1.5 inline h-4 w-4" />
              STAGE 4 OF 4 • FINAL CONFIRMATION • EARTH PROTECTED
            </p>

            {reveal?.imposterName && (
              <div className="mx-auto max-w-3xl rounded-2xl border border-crimson/70 bg-[#180812]/90 px-5 py-4 text-left sm:flex sm:items-center sm:justify-between gap-4">
                <div>
                  <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-[#FDA4AF]">
                    CONFIRMED VAULT B IMPOSTER
                  </p>
                  <p className="mt-1 font-display text-2xl sm:text-3xl font-black uppercase text-white">
                    {reveal.imposterName}
                  </p>
                </div>
                <span className="mt-2 sm:mt-0 inline-flex items-center gap-1.5 rounded-lg border border-latveria/60 bg-latveria/15 px-3 py-1.5 font-mono text-xs font-bold text-[#ECFDF5]">
                  PROTOCOL ECLIPSE VERIFIED
                </span>
              </div>
            )}

            <div>
              <p className="font-mono text-xs uppercase tracking-[0.25em] text-avengergold">
                <Crown className="mr-1 inline h-4 w-4" /> SUPREME DOOMSDAY CHAMPIONS
              </p>
              <h2 className="mt-1 font-display text-4xl sm:text-6xl font-black uppercase tracking-wider text-white">
                {championCode} — {championName}
              </h2>
              {winner?.score != null && (
                <p className="mt-2 font-mono text-2xl font-bold text-latveria">
                  FINAL SCORE: {Number(winner.score)} PTS
                </p>
              )}
            </div>

            {reveal?.revealSummary && (
              <p className="mx-auto max-w-3xl rounded-xl border border-slateborder bg-[#070A14]/90 p-4 text-sm leading-relaxed text-slate-200 text-left">
                {reveal.revealSummary}
              </p>
            )}

            {leaderboard.length > 0 && (
              <div className="mx-auto max-w-2xl space-y-2 pt-2 text-left">
                <p className="text-center font-mono text-xs uppercase tracking-[0.2em] text-slate-300">
                  Final Podium
                </p>
                {leaderboard.slice(0, 3).map((row, idx) => (
                  <div
                    key={row.team_id}
                    className={`flex items-center justify-between rounded-xl border px-4 py-2.5 font-mono text-base ${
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

        {/* 4-Stage Sequence Indicator */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slateborder/60 font-mono text-[11px]">
          {stagesMeta.map((s) => {
            const done = stage > s.num || (stage === 4 && s.num === 4);
            const active = stage === s.num && !(stage === 4 && s.num === 4);
            return (
              <div
                key={s.num}
                className={`rounded-lg border px-2.5 py-1.5 font-bold ${
                  done
                    ? 'border-latveria/65 bg-latveria/15 text-[#ECFDF5]'
                    : active
                    ? 'border-avengergold bg-avengergold/20 text-[#FEF08A] animate-pulse'
                    : 'border-slateborder bg-[#070A14] text-slate-400'
                }`}
              >
                {s.label}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
