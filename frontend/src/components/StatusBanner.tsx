import React from 'react';
import { AlertTriangle, Radio, ShieldAlert } from 'lucide-react';
import { EventSnapshot } from '../hooks/useEventStream';

export const StatusBanner: React.FC<{ snapshot: EventSnapshot | null; sseConnected: boolean }> = ({
  snapshot,
  sseConnected,
}) => {
  const banner = snapshot?.event.banner_message;
  const severity = snapshot?.event.banner_severity ?? 'INFO';
  const decree = snapshot?.activeDoomDecree;

  return (
    <div className="space-y-2">
      <div className="border-b border-slateborder bg-[#070A14]/95 px-4 py-2 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-3 font-mono">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                sseConnected
                  ? 'border-latveria/50 bg-latveria/15 text-[#A7F3D0]'
                  : 'border-avengergold/50 bg-avengergold/15 text-[#FEF08A]'
              }`}
            >
              <Radio className="h-3 w-3" />
              {sseConnected ? 'LIVE ARENA SYNC' : 'RECONNECTING SYNC'}
            </span>

            {snapshot?.event && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-slateborder bg-[#0E1428] px-2.5 py-0.5 text-[11px] font-semibold text-slate-100">
                <span className="text-avengergold">STATE:</span> {snapshot.event.global_status}
                {snapshot.event.active_round_number ? ` • ROUND ${snapshot.event.active_round_number}` : ''}
              </span>
            )}
          </div>

          <span className="hidden font-mono text-[11px] uppercase tracking-[0.2em] text-slate-300 sm:inline">
            RUAS AI CLUB × MARVEL&apos;S AVENGERS: DOOMSDAY
          </span>
        </div>
      </div>

      {banner && (
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div
            className={`mt-2 flex items-center gap-2.5 rounded-lg border px-4 py-2.5 text-sm font-medium ${
              severity === 'ALERT'
                ? 'border-crimson bg-crimson/20 text-[#FFE4E6]'
                : severity === 'WARN'
                ? 'border-avengergold/60 bg-avengergold/15 text-[#FEF08A]'
                : 'border-arcblue/50 bg-arcblue/15 text-[#E0F2FE]'
            }`}
          >
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{banner}</span>
          </div>
        </div>
      )}

      {decree && (
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <div className="mt-2 flex items-center gap-2.5 rounded-lg border border-latveria/60 bg-latveria/15 px-4 py-2.5 text-sm text-[#D1FAE5]">
            <ShieldAlert className="h-4 w-4 shrink-0 text-latveria" />
            <div>
              <span className="font-mono font-bold uppercase tracking-wider text-latveria">
                DOOM DECREE ACTIVE — {decree.title}:
              </span>{' '}
              <span>{decree.description}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
