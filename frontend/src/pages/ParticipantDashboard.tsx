import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, KeyRound, Lock, LogOut, Shield, Sparkles, Trophy } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { EventSnapshot } from '../hooks/useEventStream';
import { CountdownBadge } from '../components/CountdownBadge';
import { RoundIntroOverlay } from '../components/RoundIntroOverlay';
import { StatusBanner } from '../components/StatusBanner';
import { ROUND_THEMES } from '../config/roundThemes';
import { Round1Workspace } from './rounds/Round1Workspace';
import { Round2UltronChat } from './rounds/Round2UltronChat';
import { Round3ForensicsLab } from './rounds/Round3ForensicsLab';
import { Round4VillainForge } from './rounds/Round4VillainForge';
import { Round5DoomsdayVault } from './rounds/Round5DoomsdayVault';

export const ParticipantDashboard: React.FC<{
  snapshot: EventSnapshot | null;
  sseConnected: boolean;
  lastSseEvent?: { type: string; data: any } | null;
}> = ({ snapshot, sseConnected, lastSseEvent }) => {
  const { user, logout, refreshMe } = useAuth();
  const [introDismissedKey, setIntroDismissedKey] = useState('');

  useEffect(() => {
    void refreshMe();
  }, [snapshot?.event.global_status, snapshot?.event.active_round_number, refreshMe]);

  const activeRoundNum = snapshot?.event.active_round_number ?? 1;
  const activeRound = snapshot?.rounds.find((r) => r.id === activeRoundNum);
  const roundTheme = ROUND_THEMES[activeRoundNum] ?? ROUND_THEMES[1];
  const showIntro =
    snapshot?.event.global_status === 'ROUND_INTRO' &&
    activeRound &&
    introDismissedKey !== `${activeRoundNum}_${snapshot.event.round_intro_version}`;

  const isChampion = user?.teamStatus === 'CHAMPION';
  const isEliminatedMultiverse = user?.teamStatus === 'ELIMINATED_MULTIVERSE';
  const isLightsOut = snapshot?.activeDoomDecree?.effect_code === 'LIGHTS_OUT';

  return (
    <div className={`command-grid-bg min-h-screen text-[#F8FAFC] ${isLightsOut ? 'lights-out-decree' : ''}`}>
      {showIntro && activeRound && snapshot && (
        <RoundIntroOverlay
          roundNumber={activeRound.id}
          introVersion={snapshot.event.round_intro_version}
          roundTitle={activeRound.title}
          themeHero={activeRound.theme_hero}
          tagline={activeRound.tagline}
          accentHex={roundTheme.accentHex}
          skipRequested={snapshot.event.intro_skip_requested}
          onComplete={() => setIntroDismissedKey(`${activeRound.id}_${snapshot.event.round_intro_version}`)}
        />
      )}

      {/* Top Avengers Command Header */}
      <header className="border-b border-slateborder bg-[#090D1C]/95 backdrop-blur-md px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5 min-w-0">
            <img
              src="/brand/avengers-a-steel.webp"
              alt="Avengers Doomsday Crest"
              className="h-10 w-auto shrink-0 drop-shadow-[0_0_12px_rgba(39,224,138,0.28)]"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded border border-avengergold/50 bg-avengergold/15 px-2 py-0.5 font-mono text-[11px] font-bold uppercase tracking-wider text-avengergold">
                  {user?.teamCode}
                </span>
                <span className="truncate font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
                  {user?.teamName}
                </span>
              </div>
              <h1 className="mt-0.5 truncate font-display text-xl font-extrabold uppercase tracking-wide text-white sm:text-2xl">
                {activeRound ? `Round 0${activeRound.id}: ${activeRound.title}` : 'Operation Doomsday'}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wider ${
                user?.teamStatus === 'CHAMPION'
                  ? 'border-avengergold bg-avengergold/20 text-[#FEF08A]'
                  : isEliminatedMultiverse
                  ? 'border-multiverse/60 bg-multiverse/20 text-[#EDE9FE]'
                  : 'border-latveria/55 bg-latveria/15 text-[#A7F3D0]'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              {user?.teamStatus}
            </span>

            <CountdownBadge
              closesAt={activeRound?.closes_at}
              paused={Boolean(activeRound?.paused_at)}
              closed={['ROUND_LOCKED', 'EVALUATION', 'RESULTS', 'ELIMINATION', 'COMPLETED'].includes(snapshot?.event.global_status ?? '')}
              closedLabel={snapshot?.event.global_status === 'COMPLETED' ? 'COMPLETED' : 'LOCKED'}
            />

            <Link
              to="/onboarding/gemini"
              className="inline-flex items-center gap-1.5 rounded-lg border border-arcblue/50 bg-arcblue/10 px-3 py-1.5 font-mono text-xs font-semibold text-[#BAE6FD] transition hover:border-arcblue hover:text-white"
              title="Manage or replace your verified Gemini 2.5 API key"
            >
              <KeyRound className="h-3.5 w-3.5 text-latveria" />
              <span>Gemini Key ✓</span>
            </Link>

            <button
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slateborder bg-[#070A14] px-3 py-1.5 font-mono text-xs font-semibold text-slate-100 transition hover:border-crimson hover:bg-crimson/15 hover:text-white"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <StatusBanner snapshot={snapshot} sseConnected={sseConnected} />

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* Compact 5-Round Progression Bar */}
        {snapshot?.rounds && snapshot.rounds.length > 0 && (
          <section aria-label="Event Round Progression" className="command-surface rounded-xl p-3 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slateborder">
              <div className="flex items-center gap-2">
                <img src="/brand/doomsday-badge.webp" alt="Avengers: Doomsday" className="h-5 w-auto object-contain" />
                <span className={`font-mono text-[11px] font-bold uppercase tracking-[0.2em] ${roundTheme.badgeText}`}>
                  {roundTheme.code}
                </span>
              </div>
              {activeRound && (
                <span className="font-mono text-xs font-semibold text-slate-200">
                  Advancement Cutoff: <strong className="text-avengergold">Top {activeRound.advancement_count}</strong>
                </span>
              )}
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
              {snapshot.rounds.map((r) => {
                const isCurrent = r.id === activeRoundNum;
                const isCompleted = r.status === 'FINALIZED' || r.status === 'REVEAL';
                return (
                  <div
                    key={r.id}
                    className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 font-mono text-xs transition ${
                      isCurrent
                        ? 'border-avengergold bg-avengergold/15 text-white shadow-[0_0_16px_rgba(255,194,26,0.18)]'
                        : isCompleted
                        ? 'border-latveria/50 bg-latveria/10 text-[#D1FAE5]'
                        : 'border-slateborder bg-[#070A14] text-slate-200'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className={`text-[10px] font-bold ${isCurrent ? 'text-avengergold' : isCompleted ? 'text-latveria' : 'text-slate-300'}`}>
                        ROUND 0{r.id}
                      </p>
                      <p className="truncate font-sans text-xs font-semibold text-white">{r.title}</p>
                    </div>
                    {isCompleted ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-latveria" />
                    ) : isCurrent ? (
                      <span className="h-2 w-2 shrink-0 rounded-full bg-avengergold shadow-[0_0_8px_#FFC21A]" />
                    ) : (
                      <Lock className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {isChampion && (
          <div className="space-y-6">
            <div className="relative overflow-hidden rounded-2xl border-2 border-avengergold bg-[#10172F] p-6 sm:p-8 shadow-[0_0_40px_rgba(255,194,26,0.2)]">
              <img
                src="/brand/doom-eclipse-bg.webp"
                alt=""
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-15"
              />
              <div className="relative z-10 flex flex-wrap items-center gap-5">
                <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl border border-avengergold/60 bg-avengergold/20 text-avengergold">
                  <Trophy className="h-9 w-9" />
                </div>
                <div className="space-y-1">
                  <p className="font-mono text-xs font-bold uppercase tracking-[0.25em] text-latveria">
                    SUPREME SURVIVOR CROWNED
                  </p>
                  <h2 className="font-display text-2xl font-extrabold uppercase tracking-wide text-avengergold sm:text-4xl">
                    DOOMSDAY VAULT BREACHED — CHAMPION!
                  </h2>
                  <p className="max-w-2xl text-sm leading-relaxed text-slate-100 sm:text-base">
                    Your squad cracked Gate 5 first and conquered Operation Doomsday: The Multiverse Showdown. Your victory has been verified and locked across the arena.
                  </p>
                </div>
              </div>
            </div>
            {activeRoundNum === 5 && (
              <Round5DoomsdayVault swappedClues={snapshot?.activeDoomDecree?.effect_code === 'SWAPPED_CLUES'} />
            )}
          </div>
        )}

        {isEliminatedMultiverse && activeRoundNum !== 4 && (
          <div className="command-surface overflow-hidden rounded-2xl border border-multiverse/50">
            <div className="relative h-36 sm:h-44 overflow-hidden">
              <img
                src="/brand/multiverse-ensemble.webp"
                alt="The Multiverse"
                className="h-full w-full object-cover object-top opacity-45"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0E1428] via-[#0E1428]/60 to-transparent" />
              <div className="absolute bottom-4 left-6 flex items-center gap-2">
                <Sparkles className="h-5 w-5 text-multiverse" />
                <span className="font-mono text-xs font-bold uppercase tracking-[0.25em] text-[#EDE9FE]">
                  MULTIVERSE SPECTATOR &amp; JURY CORPS
                </span>
              </div>
            </div>
            <div className="p-6 sm:p-8 space-y-2">
              <h2 className="font-display text-3xl font-extrabold uppercase tracking-wide text-white">
                Welcome to The Multiverse
              </h2>
              <p className="max-w-2xl text-sm leading-relaxed text-slate-200">
                Your squad was eliminated from main-bracket progression, but you remain active in The Multiverse.
                Watch the main projector feed and stand ready—your live severity votes in <strong className="text-latveria">Round 4 (Villain Forge)</strong> directly shape the finalists!
              </p>
            </div>
          </div>
        )}

        {!isChampion && (!isEliminatedMultiverse || activeRoundNum === 4) && (
          <>
            {!activeRound || snapshot?.event.global_status === 'SETUP' || snapshot?.event.global_status === 'READY' ? (
              <div className="command-surface relative overflow-hidden rounded-2xl p-8 sm:p-12 text-center">
                <img
                  src="/brand/doomsday-seal-bg.webp"
                  alt=""
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-15"
                />
                <div className="relative z-10 mx-auto max-w-xl space-y-4">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-xl border border-avengergold/50 bg-[#070A14] text-avengergold">
                    <Lock className="h-7 w-7" />
                  </div>
                  <p className="font-mono text-xs font-bold uppercase tracking-[0.28em] text-latveria">
                    ARENA SYSTEMS ARMED
                  </p>
                  <h2 className="font-display text-3xl font-extrabold uppercase tracking-wide text-white sm:text-4xl">
                    Stand By for Operator Signal
                  </h2>
                  <p className="text-sm leading-relaxed text-slate-200 sm:text-base">
                    Your squad terminal is synced with central Command. This workspace will unlock automatically when the host initiates the next round.
                  </p>
                </div>
              </div>
            ) : (
              <>
                {activeRoundNum === 1 && <Round1Workspace round={activeRound} />}
                {activeRoundNum === 2 && <Round2UltronChat snapshot={snapshot} lastSseEvent={lastSseEvent} />}
                {activeRoundNum === 3 && <Round3ForensicsLab round={activeRound} />}
                {activeRoundNum === 4 && <Round4VillainForge isMultiverse={isEliminatedMultiverse} />}
                {activeRoundNum === 5 && (
                  <Round5DoomsdayVault swappedClues={snapshot?.activeDoomDecree?.effect_code === 'SWAPPED_CLUES'} />
                )}
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
};
