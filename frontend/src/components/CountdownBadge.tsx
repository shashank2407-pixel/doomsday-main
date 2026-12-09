import React from 'react';
import { CheckCircle2, Clock, PauseCircle } from 'lucide-react';
import { useServerClock } from '../hooks/useServerClock';

export const CountdownBadge: React.FC<{
  closesAt: string | null | undefined;
  paused?: boolean;
  closed?: boolean;
  closedLabel?: string;
  large?: boolean;
}> = ({ closesAt, paused, closed = false, closedLabel = 'LOCKED', large = false }) => {
  const { remainingSeconds } = useServerClock(closesAt);

  if (paused) {
    return (
      <span
        className={`inline-flex items-center gap-2 rounded-lg border border-amber-400/60 bg-amber-500/20 font-mono font-bold text-[#FEF08A] ${
          large ? 'px-4 py-2 text-lg' : 'px-3 py-1.5 text-sm'
        }`}
      >
        <PauseCircle className={large ? 'h-5 w-5' : 'h-4 w-4'} /> PAUSED
      </span>
    );
  }

  if (closed) {
    return (
      <span
        className={`inline-flex items-center gap-2 rounded-lg border border-latveria/55 bg-latveria/15 font-mono font-bold text-[#D1FAE5] ${
          large ? 'px-4 py-2 text-lg' : 'px-3 py-1.5 text-sm'
        }`}
      >
        <CheckCircle2 className={large ? 'h-5 w-5' : 'h-4 w-4'} /> {closedLabel}
      </span>
    );
  }

  if (!closesAt) {
    return (
      <span
        className={`inline-flex items-center gap-2 rounded-lg border border-slateborder bg-[#070A14] font-mono font-semibold text-slate-200 ${
          large ? 'px-4 py-2 text-lg' : 'px-3 py-1.5 text-sm'
        }`}
      >
        <Clock className={`${large ? 'h-5 w-5' : 'h-4 w-4'} text-slate-300`} /> STANDBY
      </span>
    );
  }

  const mins = Math.floor(remainingSeconds / 60);
  const secs = remainingSeconds % 60;
  const formatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  const urgent = remainingSeconds > 0 && remainingSeconds <= 60;

  return (
    <span
      className={`inline-flex items-center gap-2 rounded-lg border font-mono font-bold tabular-nums tracking-wider transition ${
        large ? 'px-5 py-2 text-xl sm:text-2xl' : 'px-3.5 py-1.5 text-sm'
      } ${
        urgent
          ? 'border-crimson bg-crimson/25 text-[#FFE4E6] shadow-[0_0_20px_rgba(229,36,59,0.35)] animate-pulse'
          : 'border-avengergold/60 bg-[#070A14] text-avengergold shadow-[0_0_14px_rgba(255,194,26,0.16)]'
      }`}
    >
      <Clock className={large ? 'h-5 w-5' : 'h-4 w-4'} /> {formatted}
    </span>
  );
};
