import React, { useEffect, useState } from 'react';

interface RoundIntroProps {
  roundNumber: number;
  introVersion: number;
  roundTitle: string;
  themeHero: string;
  tagline: string;
  accentHex: string;
  skipRequested: boolean;
  onComplete?: () => void;
}

export const RoundIntroOverlay: React.FC<RoundIntroProps> = ({
  roundNumber,
  introVersion,
  roundTitle,
  themeHero,
  tagline,
  accentHex,
  skipRequested,
  onComplete,
}) => {
  const storageKey = `od_intro_seen_r${roundNumber}_v${introVersion}`;
  const alreadySeen = typeof window !== 'undefined' && sessionStorage.getItem(storageKey) === '1';
  const prefersReducedMotion =
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const [visible, setVisible] = useState(!alreadySeen && !skipRequested);

  useEffect(() => {
    if (!visible || skipRequested) {
      sessionStorage.setItem(storageKey, '1');
      setVisible(false);
      onComplete?.();
      return;
    }
    const durationMs = prefersReducedMotion ? 1200 : 4200;
    const timer = window.setTimeout(() => {
      sessionStorage.setItem(storageKey, '1');
      setVisible(false);
      onComplete?.();
    }, durationMs);
    return () => clearTimeout(timer);
  }, [visible, skipRequested, storageKey, prefersReducedMotion, onComplete]);

  if (!visible) return null;

  return (
    <div
      role="dialog"
      aria-label={`Round ${roundNumber} Introduction`}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center overflow-hidden bg-[#04060B] px-6 text-center"
    >
      <img
        src="/brand/doomsday-seal-bg.webp"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20"
      />
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          background: `radial-gradient(circle at center, ${accentHex}26 0%, rgba(4,6,11,0.88) 58%, #04060B 100%)`,
        }}
      />

      <div className="relative z-10 max-w-4xl space-y-6 animate-[fadeIn_450ms_ease-out_forwards]">
        <div className="flex items-center justify-center gap-4">
          <img src="/brand/avengers-a-steel.webp" alt="Avengers Insignia" className="h-12 w-auto drop-shadow-[0_0_18px_rgba(39,224,138,0.35)]" />
          <div className="h-7 w-px bg-slateborder" />
          <img src="/brand/ruas-ai-club.png" alt="RUAS AI Club" className="h-10 w-auto" />
        </div>

        <div
          className="mx-auto inline-flex items-center gap-2 rounded-full border px-5 py-1.5 font-mono text-xs font-bold uppercase tracking-[0.32em]"
          style={{
            borderColor: `${accentHex}80`,
            backgroundColor: `${accentHex}1F`,
            color: '#F8FAFC',
          }}
        >
          OPERATION DOOMSDAY • ROUND 0{roundNumber} • {themeHero}
        </div>

        <h1
          className="font-display text-5xl font-extrabold uppercase tracking-wider text-white sm:text-7xl pb-4"
          style={{ borderBottom: `3px solid ${accentHex}` }}
        >
          {roundTitle}
        </h1>

        <p className="mx-auto max-w-2xl text-lg font-medium text-slate-100 sm:text-2xl">{tagline}</p>

        <p className="pt-2 font-mono text-xs font-bold uppercase tracking-[0.3em] text-latveria">
          INITIALIZING MISSION BRIEFING &amp; ARENA PROTOCOLS...
        </p>
      </div>
    </div>
  );
};
