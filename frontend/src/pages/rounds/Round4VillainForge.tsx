import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Flame, Mic, Skull, Vote } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { useAuth } from '../../hooks/useAuth';

export const Round4VillainForge: React.FC<{ isMultiverse: boolean }> = ({ isMultiverse }) => {
  const { user } = useAuth();
  const [pitches, setPitches] = useState<any[]>([]);
  const [tiers, setTiers] = useState<any[]>([]);
  const [myVotes, setMyVotes] = useState<Record<string, string>>({});
  const [villainAssignmentsRevealed, setVillainAssignmentsRevealed] = useState(false);
  const [myAssignedVillain, setMyAssignedVillain] = useState<any | null>(null);
  const [assignedVillains, setAssignedVillains] = useState<any[]>([]);
  const [problemTitle, setProblemTitle] = useState('');
  const [problemDescription, setProblemDescription] = useState('');
  const [submittingPitch, setSubmittingPitch] = useState(false);
  const [votingPitchId, setVotingPitchId] = useState<string | null>(null);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const loadArena = useCallback(async () => {
    try {
      const data = await apiRequest<{
        pitches: any[];
        tiers: any[];
        myVotes?: Record<string, string>;
        villainAssignmentsRevealed?: boolean;
        myAssignedVillain?: any | null;
        assignedVillains?: any[];
      }>('/round4/arena');
      setPitches(data.pitches);
      setTiers(data.tiers);
      if (data.myVotes) setMyVotes(data.myVotes);
      setVillainAssignmentsRevealed(Boolean(data.villainAssignmentsRevealed));
      setMyAssignedVillain(data.myAssignedVillain ?? null);
      setAssignedVillains(data.assignedVillains ?? []);
    } catch {
      // ignore initial wait
    }
  }, []);

  useEffect(() => {
    void loadArena();
    const id = window.setInterval(() => {
      if (!document.hidden) void loadArena();
    }, 4000);
    return () => clearInterval(id);
  }, [loadArena]);

  const handleSubmitPitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submittingPitch) return;
    setError('');
    setMsg('');
    setSubmittingPitch(true);
    try {
      await apiRequest('/round4/pitch', {
        method: 'POST',
        body: JSON.stringify({ problemTitle, problemDescription }),
      });
      setMsg('College problem registered for your 30-second pitch!');
      await loadArena();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to submit pitch.');
    } finally {
      setSubmittingPitch(false);
    }
  };

  const handleVote = async (pitchId: string, severityRating: 'SMALL' | 'BIG' | 'DOOM_LEVEL') => {
    if (votingPitchId) return;
    setError('');
    setMsg('');
    setVotingPitchId(pitchId);
    try {
      await apiRequest('/round4/vote', {
        method: 'POST',
        body: JSON.stringify({ pitchId, severityRating }),
      });
      setMyVotes((prev) => ({ ...prev, [pitchId]: severityRating }));
      setMsg(`Severity vote recorded: ${severityRating.replace('_', '-')}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Vote rejected.');
    } finally {
      setVotingPitchId(null);
    }
  };

  return (
    <div className="space-y-6">
      {villainAssignmentsRevealed && myAssignedVillain && (
        <div className="command-surface relative overflow-hidden rounded-2xl border-2 border-avengergold bg-[#0B1020] p-6 shadow-[0_0_40px_rgba(255,194,26,0.22)]">
          <div className="flex flex-wrap items-center gap-6">
            <img
              src={`/api/v1/media/private/${myAssignedVillain.portraitAssetId}`}
              alt={myAssignedVillain.villainName}
              className="h-32 w-32 rounded-2xl border-2 border-latveria object-cover bg-black shadow-[0_0_25px_rgba(39,224,138,0.25)] shrink-0"
            />
            <div className="space-y-1.5 min-w-0 flex-1">
              <p className="font-mono text-xs font-bold uppercase tracking-[0.25em] text-avengergold">
                DOOMSDAY OFFICIAL VILLAIN ASSIGNMENT • {myAssignedVillain.teamCode}
              </p>
              <h2 className="font-display text-3xl sm:text-4xl font-extrabold uppercase tracking-wide text-latveria">
                {myAssignedVillain.villainName}
              </h2>
              {myAssignedVillain.villainTitle && (
                <p className="font-mono text-sm font-bold text-slate-200">{myAssignedVillain.villainTitle}</p>
              )}
              <p className="text-xs text-slate-300">
                Your squad has been officially bound to <strong className="text-white">{myAssignedVillain.villainName}</strong> inside Operation Doomsday.
              </p>
            </div>
          </div>
        </div>
      )}

      {villainAssignmentsRevealed && !myAssignedVillain && assignedVillains.length > 0 && (
        <div className="command-surface rounded-2xl border border-latveria/55 p-5 space-y-3">
          <p className="font-mono text-xs font-bold uppercase tracking-[0.22em] text-latveria">
            ASSIGNED VILLAIN ROSTER REVEAL ({assignedVillains.length} SQUADS)
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {assignedVillains.map((v) => (
              <div key={v.teamId} className="command-inset rounded-xl border border-slateborder p-3 flex items-center gap-3">
                <img
                  src={`/api/v1/media/private/${v.portraitAssetId}`}
                  alt={v.villainName}
                  className="h-14 w-14 rounded-lg border border-latveria/60 object-cover bg-black shrink-0"
                />
                <div className="min-w-0">
                  <p className="font-mono text-[11px] font-bold text-avengergold truncate">{v.teamCode}</p>
                  <p className="font-display text-sm font-extrabold uppercase text-white truncate">{v.villainName}</p>
                  {v.villainTitle && <p className="text-[11px] text-slate-300 truncate">{v.villainTitle}</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {!isMultiverse && (
        <div className="command-surface relative overflow-hidden rounded-2xl border border-latveria/50 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
            <div>
              <p className="font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-latveria">
                DOOM&apos;S VILLAIN FORGE • PITCH REGISTRATION
              </p>
              <h2 className="font-display text-2xl font-extrabold uppercase tracking-wide text-white">
                Register Your 30-Second Campus Problem
              </h2>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-latveria/50 bg-latveria/15 px-3 py-1 font-mono text-xs font-bold text-[#D1FAE5]">
              <Mic className="h-3.5 w-3.5" /> 30s LIVE MIC
            </span>
          </div>

          <div className="mt-4 grid gap-2 sm:grid-cols-4 text-[11px]">
            <div className="command-inset rounded-lg border border-slateborder p-2.5">
              <p className="font-mono font-bold text-latveria">1. RELATABILITY</p>
              <p className="text-slate-300 mt-0.5">Every student instantly feels the pain (mess lines, dead Wi-Fi, 8 AM labs).</p>
            </div>
            <div className="command-inset rounded-lg border border-slateborder p-2.5">
              <p className="font-mono font-bold text-latveria">2. DOMINO CHAOS</p>
              <p className="text-slate-300 mt-0.5">How does one small annoyance spiral into a campus-wide superhero threat?</p>
            </div>
            <div className="command-inset rounded-lg border border-slateborder p-2.5">
              <p className="font-mono font-bold text-latveria">3. IRONY &amp; FLAIR</p>
              <p className="text-slate-300 mt-0.5">Give your villain a memorable title, dramatic origin, and signature weakness.</p>
            </div>
            <div className="command-inset rounded-lg border border-slateborder p-2.5">
              <p className="font-mono font-bold text-latveria">4. 30-SEC HOOK</p>
              <p className="text-slate-300 mt-0.5">Open strong—Hall Multiverse (50%) + Host Judges (30%) + AI (20%) score you!</p>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-mono text-slate-400 mr-1">Story Sparks:</span>
            {[
              { t: 'Midnight Wi-Fi Vampire', d: 'Campus router bandwidth vanishes precisely at 11:57 PM before portal lock, draining everyone into panic mode.' },
              { t: 'Attendance Proxy Phantom', d: 'Hallway biometric scanner freezes 30 seconds before 8:00 AM roll call, trapping half the hostel outside.' },
              { t: 'Group Project Ghost', d: 'A rogue clone vanishes from every shared doc right after typing "lets discuss tomorrow" until Doom turns it into an invisible army.' },
            ].map((sp) => (
              <button
                key={sp.t}
                type="button"
                onClick={() => {
                  setProblemTitle(sp.t);
                  setProblemDescription(sp.d);
                }}
                className="rounded-md border border-latveria/40 bg-latveria/10 px-2 py-0.5 font-mono text-[#A7F3D0] hover:bg-latveria/20"
              >
                + {sp.t}
              </button>
            ))}
          </div>

          <form onSubmit={handleSubmitPitch} className="mt-4 space-y-3.5">
            <div>
              <label htmlFor="r4-title" className="mb-1 block font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
                Campus Problem Headline
              </label>
              <input
                id="r4-title"
                type="text"
                required
                value={problemTitle}
                onChange={(e) => setProblemTitle(e.target.value)}
                placeholder="e.g. Wi-Fi Dies at Midnight Before Submissions"
                className="command-inset w-full rounded-xl px-4 py-2.5 text-sm text-white focus:border-latveria focus:outline-none"
              />
            </div>

            <div>
              <label htmlFor="r4-desc" className="mb-1 block font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
                Chaos Pitch Summary
              </label>
              <textarea
                id="r4-desc"
                rows={3}
                required
                value={problemDescription}
                onChange={(e) => setProblemDescription(e.target.value)}
                placeholder="Summarize the everyday college chaos Doctor Doom can weaponize..."
                className="command-inset w-full rounded-xl px-4 py-2.5 text-sm text-white focus:border-latveria focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={submittingPitch}
              className="inline-flex items-center gap-2 rounded-lg bg-latveria px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[#04060B] shadow-[0_0_20px_rgba(39,224,138,0.28)] transition hover:bg-[#49eba0] disabled:opacity-50"
            >
              <Skull className="h-4 w-4" /> {submittingPitch ? 'Saving Pitch...' : 'Register Pitch for Forge'}
            </button>
          </form>
        </div>
      )}

      {msg && (
        <div className="flex items-center gap-2 rounded-xl border border-latveria bg-latveria/20 px-4 py-2.5 text-sm font-semibold text-[#ECFDF5]">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-latveria" /> {msg}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-xl border border-crimson bg-crimson/20 px-4 py-2.5 text-sm font-medium text-[#FFE4E6]">
          {error}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {pitches.map((p) => {
          const tier = tiers.find((t) => t.tier_rank === p.final_power_level);
          const isOwn = p.team_id === user?.teamId;
          const isVotingOpen = p.pitch_status === 'VOTING_OPEN';
          return (
            <div
              key={p.id}
              className={`command-surface rounded-2xl p-5 space-y-3.5 transition ${
                isVotingOpen
                  ? 'border-avengergold shadow-[0_0_26px_rgba(255,194,26,0.2)]'
                  : p.pitch_status === 'PITCHING'
                  ? 'border-latveria shadow-[0_0_24px_rgba(39,224,138,0.18)]'
                  : ''
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-xs font-bold uppercase tracking-wider text-avengergold">
                  PITCH #{p.pitch_order} • {p.team_code}
                </span>
                <span
                  className={`rounded-md border px-2.5 py-0.5 font-mono text-[11px] font-bold ${
                    isVotingOpen
                      ? 'border-avengergold/60 bg-avengergold/20 text-[#FEF08A]'
                      : p.pitch_status === 'PITCHING'
                      ? 'border-latveria/60 bg-latveria/20 text-[#D1FAE5]'
                      : 'border-slateborder bg-[#070A14] text-slate-200'
                  }`}
                >
                  {p.pitch_status}
                </span>
              </div>

              <div>
                <h3 className="font-display text-2xl font-extrabold tracking-wide text-white">{p.problem_title}</h3>
                <p className="mt-1 text-sm leading-relaxed text-slate-200">{p.problem_description}</p>
              </div>

              {isVotingOpen && isOwn && (
                <div className="rounded-lg border border-avengergold/40 bg-avengergold/10 px-3.5 py-2.5 font-mono text-xs font-semibold text-[#FEF08A]">
                  Your squad&apos;s pitch is live — rival squads &amp; judges are voting (self-voting locked).
                </div>
              )}

              {isVotingOpen && !isOwn && (
                <div className="border-t border-slateborder pt-3.5">
                  {myVotes[p.id] ? (
                    <div className="inline-flex items-center gap-2 rounded-lg border border-latveria/50 bg-latveria/15 px-3 py-1.5 font-mono text-xs font-bold text-[#ECFDF5]">
                      <CheckCircle2 className="h-4 w-4 text-latveria" /> Vote Recorded: {myVotes[p.id].replace('_', '-')}
                    </div>
                  ) : (
                    <>
                      <p className="mb-2.5 inline-flex items-center gap-1.5 font-mono text-xs font-bold uppercase tracking-wider text-latveria">
                        <Vote className="h-3.5 w-3.5" /> Rate Threat Severity (Hall / Multiverse)
                      </p>
                      <div className="grid grid-cols-3 gap-2">
                        {(['SMALL', 'BIG', 'DOOM_LEVEL'] as const).map((rating) => (
                          <button
                            key={rating}
                            disabled={votingPitchId === p.id}
                            onClick={() => void handleVote(p.id, rating)}
                            className={`rounded-lg border px-2 py-2.5 font-mono text-xs font-bold transition disabled:opacity-50 ${
                              rating === 'DOOM_LEVEL'
                                ? 'border-crimson/60 bg-crimson/15 text-[#FFE4E6] hover:bg-crimson hover:text-white'
                                : rating === 'BIG'
                                ? 'border-avengergold/55 bg-avengergold/15 text-[#FEF08A] hover:bg-avengergold hover:text-[#04060B]'
                                : 'border-slateborder bg-[#070A14] text-slate-100 hover:border-latveria hover:text-[#D1FAE5]'
                            }`}
                          >
                            {rating.replace('_', '-')}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}

              {p.admin_approved && p.villain_name && (
                <div className="command-inset rounded-xl border border-latveria/55 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-display text-xl font-extrabold uppercase tracking-wide text-latveria">
                      <Skull className="h-5 w-5" /> {p.villain_name}
                    </span>
                    <span className="rounded-md border border-avengergold/50 bg-avengergold/15 px-2.5 py-0.5 font-mono text-xs font-bold text-[#FEF08A]">
                      TIER {p.final_power_level}: {tier?.tier_name} {p.doom_plus_one_applied ? '(+1 DOOM TWIST!)' : ''}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-slate-200">{p.origin_story}</p>
                  <p className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-[#FEF08A]">
                    <Flame className="h-3.5 w-3.5 text-avengergold shrink-0" /> {p.power_description}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
