import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Crown,
  Eye,
  Flame,
  Lock,
  LogOut,
  Radio,
  RefreshCw,
  Scale,
  ShieldCheck,
  Sparkles,
  Trophy,
  Zap,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { useAuth } from '../../hooks/useAuth';
import { EventSnapshot } from '../../hooks/useEventStream';
import { CountdownBadge } from '../../components/CountdownBadge';

type RoundTab = 'r1' | 'r2' | 'r3' | 'r4' | 'r5';

interface R1Entry {
  submission_id: string;
  blind_alias: string;
  prompt_text?: string;
  job_status?: string | null;
  output_asset_id?: string | null;
  score_subject?: number | null;
  score_composition?: number | null;
  score_spatial?: number | null;
  score_color_lighting?: number | null;
  score_background?: number | null;
  score_fine_details?: number | null;
  total_score?: number | null;
  judge_notes?: string | null;
  is_locked?: boolean;
}

const ROUND_META: Array<{ id: number; key: RoundTab; title: string; evalMode: string }> = [
  { id: 1, key: 'r1', title: 'R1: Visual Memory', evalMode: 'Judge Blind Rubric (0–100)' },
  { id: 2, key: 'r2', title: 'R2: Ultron Breach', evalMode: 'Auto-Scored Speed & Trick' },
  { id: 3, key: 'r3', title: 'R3: AI Forensics', evalMode: 'Auto-Class + Judge Review' },
  { id: 4, key: 'r4', title: 'R4: Villain Forge', evalMode: 'Host Panel Vote (30%)' },
  { id: 5, key: 'r5', title: 'R5: Doomsday Vault', evalMode: 'Auto-Scored 5-Gate Race' },
];

const R1EntryCard: React.FC<{
  entry: R1Entry;
  referenceAssetId: string | null;
  onSave: (entry: R1Entry, values: {
    subject: number;
    composition: number;
    spatial: number;
    color: number;
    background: number;
    details: number;
    notes: string;
  }) => Promise<void>;
}> = ({ entry, referenceAssetId, onSave }) => {
  const [subject, setSubject] = useState<number>(Number(entry.score_subject ?? 0));
  const [composition, setComposition] = useState<number>(Number(entry.score_composition ?? 0));
  const [spatial, setSpatial] = useState<number>(Number(entry.score_spatial ?? 0));
  const [color, setColor] = useState<number>(Number(entry.score_color_lighting ?? 0));
  const [background, setBackground] = useState<number>(Number(entry.score_background ?? 0));
  const [details, setDetails] = useState<number>(Number(entry.score_fine_details ?? 0));
  const [notes, setNotes] = useState<string>(entry.judge_notes ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setSubject(Number(entry.score_subject ?? 0));
    setComposition(Number(entry.score_composition ?? 0));
    setSpatial(Number(entry.score_spatial ?? 0));
    setColor(Number(entry.score_color_lighting ?? 0));
    setBackground(Number(entry.score_background ?? 0));
    setDetails(Number(entry.score_fine_details ?? 0));
    setNotes(entry.judge_notes ?? '');
  }, [
    entry.submission_id,
    entry.score_subject,
    entry.score_composition,
    entry.score_spatial,
    entry.score_color_lighting,
    entry.score_background,
    entry.score_fine_details,
    entry.judge_notes,
  ]);

  const liveTotal =
    Math.round((subject + composition + spatial + color + background + details) * 100) / 100;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (entry.is_locked || saving) return;
    setSaving(true);
    try {
      await onSave(entry, { subject, composition, spatial, color, background, details, notes });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="command-surface rounded-2xl border border-slateborder p-5 grid gap-5 lg:grid-cols-2">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="rounded-md border border-avengergold/55 bg-avengergold/15 px-3 py-1 font-mono text-sm font-bold text-[#FEF08A]">
              {entry.blind_alias}
            </span>
            <span className="rounded-md border border-slateborder bg-[#070A14] px-2.5 py-1 font-mono text-[11px] text-slate-200">
              {entry.output_asset_id ? 'IMAGE RENDERED' : `RENDER: ${entry.job_status ?? 'PENDING'}`}
            </span>
          </div>
          {entry.is_locked ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-latveria/65 bg-latveria/20 px-3 py-1 font-mono text-xs font-bold text-[#ECFDF5]">
              <Lock className="h-3.5 w-3.5" /> SCORE LOCKED ({entry.total_score})
            </span>
          ) : (
            <span className="rounded-full border border-amber-400/60 bg-amber-500/15 px-3 py-1 font-mono text-xs font-bold text-[#FEF08A]">
              AWAITING JUDGE SCORE
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-300">
              Reference Scene
            </p>
            {referenceAssetId ? (
              <img
                src={`/api/v1/media/private/${referenceAssetId}`}
                alt="Reference"
                className="h-44 w-full rounded-xl border border-slateborder bg-black object-contain"
              />
            ) : (
              <div className="flex h-44 items-center justify-center rounded-xl border border-slateborder bg-[#070A14] p-3 text-center text-xs text-slate-300">
                No Round 1 Reference Image linked in CMS
              </div>
            )}
          </div>
          <div className="space-y-1">
            <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-slate-300">
              Squad Generated Visual
            </p>
            {entry.output_asset_id ? (
              <img
                src={`/api/v1/media/private/${entry.output_asset_id}`}
                alt={entry.blind_alias}
                className="h-44 w-full rounded-xl border border-avengergold/45 bg-black object-contain"
              />
            ) : (
              <div className="flex h-44 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-slateborder bg-[#070A14] p-3 text-center text-xs text-slate-300">
                <Clock className="h-5 w-5 text-avengergold" />
                <span>Pending AI render or Admin manual image upload</span>
              </div>
            )}
          </div>
        </div>

        {entry.prompt_text && (
          <div className="command-inset rounded-xl p-3 text-xs space-y-1">
            <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-arcblue">
              Blind Reconstruction Prompt
            </p>
            <p className="text-slate-100 leading-relaxed whitespace-pre-wrap">{entry.prompt_text}</p>
          </div>
        )}
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="flex flex-col justify-between gap-4">
        <div className="grid grid-cols-2 gap-3 text-xs">
          <label className="text-slate-200 font-medium">
            Main Subject (0–25)
            <input
              type="number"
              step="0.5"
              min="0"
              max="25"
              disabled={Boolean(entry.is_locked)}
              value={subject}
              onChange={(e) => setSubject(Number(e.target.value))}
              className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white disabled:opacity-60"
            />
          </label>
          <label className="text-slate-200 font-medium">
            Composition (0–20)
            <input
              type="number"
              step="0.5"
              min="0"
              max="20"
              disabled={Boolean(entry.is_locked)}
              value={composition}
              onChange={(e) => setComposition(Number(e.target.value))}
              className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white disabled:opacity-60"
            />
          </label>
          <label className="text-slate-200 font-medium">
            Spatial Accuracy (0–20)
            <input
              type="number"
              step="0.5"
              min="0"
              max="20"
              disabled={Boolean(entry.is_locked)}
              value={spatial}
              onChange={(e) => setSpatial(Number(e.target.value))}
              className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white disabled:opacity-60"
            />
          </label>
          <label className="text-slate-200 font-medium">
            Color &amp; Lighting (0–15)
            <input
              type="number"
              step="0.5"
              min="0"
              max="15"
              disabled={Boolean(entry.is_locked)}
              value={color}
              onChange={(e) => setColor(Number(e.target.value))}
              className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white disabled:opacity-60"
            />
          </label>
          <label className="text-slate-200 font-medium">
            Background (0–10)
            <input
              type="number"
              step="0.5"
              min="0"
              max="10"
              disabled={Boolean(entry.is_locked)}
              value={background}
              onChange={(e) => setBackground(Number(e.target.value))}
              className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white disabled:opacity-60"
            />
          </label>
          <label className="text-slate-200 font-medium">
            Fine Details (0–10)
            <input
              type="number"
              step="0.5"
              min="0"
              max="10"
              disabled={Boolean(entry.is_locked)}
              value={details}
              onChange={(e) => setDetails(Number(e.target.value))}
              className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white disabled:opacity-60"
            />
          </label>
          <label className="col-span-2 text-slate-200 font-medium">
            Judge Notes (Optional)
            <input
              type="text"
              disabled={Boolean(entry.is_locked)}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Observations on visual fidelity..."
              className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white disabled:opacity-60"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slateborder bg-[#070A14] px-4 py-3">
          <div className="font-mono text-xs">
            <span className="text-slate-300">TOTAL SCORE: </span>
            <span className="text-lg font-extrabold text-avengergold">{liveTotal} / 100</span>
          </div>
          <button
            type="submit"
            disabled={Boolean(entry.is_locked) || saving}
            className="rounded-lg bg-avengergold px-4 py-2 font-display text-xs font-bold uppercase tracking-wider text-[#04060B] transition hover:bg-[#ffd04d] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {entry.is_locked ? 'Score Locked ✓' : saving ? 'Locking...' : 'Save & Lock Blind Score'}
          </button>
        </div>
      </form>
    </div>
  );
};

export const BlindJudgePortal: React.FC<{
  snapshot: EventSnapshot | null;
  sseConnected?: boolean;
  lastSseEvent?: { type: string; data: any } | null;
}> = ({ snapshot, sseConnected = false, lastSseEvent = null }) => {
  const { user, logout } = useAuth();
  const activeRoundNum = snapshot?.event.active_round_number ?? 1;
  const globalStatus = snapshot?.event.global_status ?? 'SETUP';

  const [tab, setTab] = useState<RoundTab>(() => {
    if (activeRoundNum >= 1 && activeRoundNum <= 5) return `r${activeRoundNum}` as RoundTab;
    return 'r1';
  });

  const [r1Data, setR1Data] = useState<{
    referenceAssetId: string | null;
    roundStatus?: string;
    totalLockedCount?: number;
    entries: R1Entry[];
  }>({ referenceAssetId: null, entries: [] });
  const [r3Queue, setR3Queue] = useState<any[]>([]);
  const [r4Data, setR4Data] = useState<{ pitches: any[]; myVotes: Record<string, string> }>({
    pitches: [],
    myVotes: {},
  });
  const [pulse, setPulse] = useState<any>(null);
  const [r5Board, setR5Board] = useState<{ gates: any[]; progress: any[]; tactical?: any[] }>({
    gates: [],
    progress: [],
    tactical: [],
  });
  const [standingsByRound, setStandingsByRound] = useState<Record<number, any[]>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const lastPhaseSwitchRef = useRef<string>('');
  const selectedRoundNum = Number(tab.slice(1));

  // Automatically jump Judge view when Admin enters EVALUATION / ROUND_LOCKED / active round changes
  useEffect(() => {
    const key = `${activeRoundNum}:${globalStatus}`;
    if (!snapshot?.event) return;
    if (lastPhaseSwitchRef.current === key) return;
    const prevKey = lastPhaseSwitchRef.current;
    lastPhaseSwitchRef.current = key;

    if (
      activeRoundNum >= 1 &&
      activeRoundNum <= 5 &&
      (prevKey === '' ||
        ['EVALUATION', 'ROUND_LOCKED', 'ROUND_ACTIVE', 'RESULTS'].includes(globalStatus) ||
        prevKey.split(':')[0] !== String(activeRoundNum))
    ) {
      setTab(`r${activeRoundNum}` as RoundTab);
    }
  }, [activeRoundNum, globalStatus, snapshot?.event]);

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const results = await Promise.allSettled([
        apiRequest<{ referenceAssetId: string | null; roundStatus?: string; totalLockedCount?: number; entries: R1Entry[] }>(
          '/round1/judge/entries'
        ),
        apiRequest<{ queue: any[] }>('/round3/judge/review-queue'),
        apiRequest<{ pitches: any[]; myVotes?: Record<string, string> }>('/round4/arena'),
        apiRequest<any>('/event/display-pulse'),
        apiRequest<{ gates: any[]; progress: any[]; tactical?: any[] }>('/event/r5-board'),
        apiRequest<{ standings: any[] }>(`/event/judge/round-standings/${selectedRoundNum}`),
      ]);

      const [r1Res, r3Res, r4Res, pulseRes, r5Res, lbRes] = results;
      if (r1Res.status === 'fulfilled') setR1Data(r1Res.value);
      if (r3Res.status === 'fulfilled') setR3Queue(r3Res.value.queue ?? []);
      if (r4Res.status === 'fulfilled') {
        setR4Data({ pitches: r4Res.value.pitches ?? [], myVotes: r4Res.value.myVotes ?? {} });
      }
      if (pulseRes.status === 'fulfilled') setPulse(pulseRes.value);
      if (r5Res.status === 'fulfilled') setR5Board(r5Res.value);
      if (lbRes.status === 'fulfilled') {
        setStandingsByRound((prev) => ({ ...prev, [selectedRoundNum]: lbRes.value.standings ?? [] }));
      }
    } finally {
      setRefreshing(false);
    }
  }, [selectedRoundNum]);

  useEffect(() => {
    void loadAll();
  }, [loadAll, snapshot?.event.version, globalStatus, activeRoundNum, lastSseEvent]);

  useEffect(() => {
    if (!['ROUND_ACTIVE', 'ROUND_LOCKED', 'EVALUATION'].includes(globalStatus)) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void loadAll();
    }, 3500);
    return () => clearInterval(id);
  }, [loadAll, globalStatus]);

  const activeRoundObj = useMemo(
    () => snapshot?.rounds.find((r) => r.id === activeRoundNum) ?? null,
    [snapshot?.rounds, activeRoundNum]
  );

  const roundMap = useMemo(() => {
    const map = new Map<number, EventSnapshot['rounds'][number]>();
    for (const r of snapshot?.rounds ?? []) map.set(r.id, r);
    return map;
  }, [snapshot?.rounds]);

  const saveR1Score = async (
    entry: R1Entry,
    values: {
      subject: number;
      composition: number;
      spatial: number;
      color: number;
      background: number;
      details: number;
      notes: string;
    }
  ) => {
    setError('');
    setMsg('');
    try {
      await apiRequest('/round1/judge/scores', {
        method: 'POST',
        body: JSON.stringify({
          submissionId: entry.submission_id,
          scoreSubject: values.subject,
          scoreComposition: values.composition,
          scoreSpatial: values.spatial,
          scoreColorLighting: values.color,
          scoreBackground: values.background,
          scoreFineDetails: values.details,
          judgeNotes: values.notes,
          lockScore: true,
        }),
      });
      setMsg(`Saved & locked blind score for ${entry.blind_alias}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Save failed.');
    }
  };

  const saveR3Review = async (item: any, e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');
    setMsg('');
    const fd = new FormData(e.currentTarget);
    try {
      await apiRequest(`/round3/judge/review/${item.answer_id}`, {
        method: 'POST',
        body: JSON.stringify({
          anomalyPts: Number(fd.get('anomalyPts')),
          explanationPts: Number(fd.get('explanationPts')),
          judgeComment: String(fd.get('comment') || ''),
        }),
      });
      setMsg(`Verified Round 3 review for ${item.display_code}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Review failed.');
    }
  };

  const castHostVote = async (pitchId: string, severityRating: 'SMALL' | 'BIG' | 'DOOM_LEVEL') => {
    setError('');
    setMsg('');
    try {
      await apiRequest('/round4/vote', {
        method: 'POST',
        body: JSON.stringify({ pitchId, severityRating }),
      });
      setMsg(`Host Panel vote recorded (${severityRating}).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Vote failed.');
    }
  };

  const r1LockedScored = r1Data.entries.filter((e) => e.is_locked).length;
  const r1RenderedCount = r1Data.entries.filter((e) => Boolean(e.output_asset_id)).length;
  const r2Sessions = pulse?.round2?.sessions ?? [];
  const r2SolvedCount = r2Sessions.filter((s: any) => s.status === 'SOLVED').length;
  const r3ReviewedCount = r3Queue.filter((q) => Boolean(q.reviewed_by_judge_id)).length;
  const r4OpenVotes = r4Data.pitches.filter((p) => p.pitch_status === 'VOTING_OPEN').length;
  const r5ProgressByTeam = useMemo(() => {
    const map = new Map<string, { teamCode: string; teamName: string; teamStatus: string; gates: Record<number, string> }>();
    for (const row of r5Board.progress ?? []) {
      const existing = map.get(row.team_id) ?? {
        teamCode: row.team_code,
        teamName: row.team_name,
        teamStatus: row.team_status,
        gates: {} as Record<number, string>,
      };
      existing.gates[Number(row.gate_number)] = String(row.gate_status);
      map.set(row.team_id, existing);
    }
    return Array.from(map.values());
  }, [r5Board.progress]);

  const currentStandings = standingsByRound[selectedRoundNum] ?? [];

  const renderStandingsCard = (roundId: number, title: string) => {
    if (currentStandings.length === 0) return null;
    return (
      <section className="command-surface rounded-2xl border border-avengergold/40 p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 font-display text-base font-bold uppercase text-avengergold">
            <Trophy className="h-4 w-4" /> {title}
          </h3>
          <span className="font-mono text-xs text-slate-300">{currentStandings.length} Squads Ranked</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-slateborder text-slate-300">
              <tr>
                <th className="py-2 pr-3">Rank</th>
                <th className="pr-3">Squad</th>
                <th className="pr-3">Status</th>
                <th className="text-right">Round {roundId} Pts</th>
              </tr>
            </thead>
            <tbody>
              {currentStandings.map((row: any, idx: number) => (
                <tr key={row.team_id} className="border-b border-slateborder/50">
                  <td className="py-2 pr-3 font-bold text-avengergold">#{row.rank ?? idx + 1}</td>
                  <td className="pr-3 font-semibold text-white">
                    {row.team_code} — {row.team_name}
                  </td>
                  <td className="pr-3 text-slate-300">{row.team_status ?? row.status ?? 'ACTIVE'}</td>
                  <td className="text-right font-bold text-latveria">
                    {Number(row.computed_total_score ?? row.total_points ?? 0).toFixed(2)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  };

  return (
    <div className="command-grid-bg min-h-screen text-[#EEF2F7]">
      <header className="border-b border-slateborder bg-[#070B16]/95 px-6 py-4 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <img src="/brand/avengers-a-steel.webp" alt="" className="h-10 w-auto object-contain" />
            <div>
              <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-avengergold">
                BLIND JUDGE PORTAL • {user?.displayName}
              </p>
              <h1 className="font-display text-xl font-extrabold uppercase tracking-wide text-white">
                Operation Doomsday Evaluation
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-xs font-bold ${
                sseConnected
                  ? 'border-latveria/55 bg-latveria/15 text-[#D1FAE5]'
                  : 'border-amber-400/55 bg-amber-500/15 text-[#FEF08A]'
              }`}
            >
              <Radio className="h-3.5 w-3.5" /> {sseConnected ? 'LIVE SYNC' : 'POLLING'}
            </span>

            <span className="rounded-lg border border-arcblue/50 bg-arcblue/15 px-3 py-1 font-mono text-xs font-bold text-[#E0F2FE]">
              R{activeRoundNum} • {globalStatus}
            </span>

            <CountdownBadge
              closesAt={activeRoundObj?.closes_at}
              paused={Boolean(activeRoundObj?.paused_at)}
              closed={['ROUND_LOCKED', 'EVALUATION', 'RESULTS', 'ELIMINATION', 'COMPLETED'].includes(globalStatus)}
              closedLabel={globalStatus === 'COMPLETED' ? 'COMPLETED' : 'LOCKED'}
            />

            <button
              type="button"
              onClick={() => void loadAll()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slateborder bg-[#0E1428] px-3 py-1.5 font-mono text-xs font-semibold text-slate-100 hover:border-avengergold disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} /> Refresh
            </button>

            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slateborder bg-[#0E1428] px-3 py-1.5 font-mono text-xs font-semibold text-slate-100 hover:border-crimson"
            >
              <LogOut className="h-3.5 w-3.5" /> Logout
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl p-6 space-y-6">
        {globalStatus === 'EVALUATION' && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-avengergold/70 bg-avengergold/15 px-5 py-3.5">
            <div className="flex items-center gap-3">
              <Scale className="h-6 w-6 shrink-0 text-avengergold" />
              <div>
                <p className="font-mono text-xs font-bold uppercase tracking-[0.2em] text-[#FEF08A]">
                  EVALUATION PHASE ACTIVE — ROUND 0{activeRoundNum}
                </p>
                <p className="text-sm text-white">
                  {activeRoundNum === 1
                    ? 'Round 1 blind submissions are unlocked below. Score every ENTRY card (0–100 pts) and lock your verdict.'
                    : activeRoundNum === 3
                    ? 'Round 3 Forensic Review Queue is active below. Grade Anomaly Identification & Contradiction Explanations.'
                    : activeRoundNum === 4
                    ? 'Round 4 Villain Forge evaluation & Host Panel voting controls are active below.'
                    : `Round ${activeRoundNum} is auto-scored by the arena engine — live squad results and leaderboard are reflected below.`}
                </p>
              </div>
            </div>
            {tab !== `r${activeRoundNum}` && (
              <button
                type="button"
                onClick={() => setTab(`r${activeRoundNum}` as RoundTab)}
                className="rounded-lg bg-avengergold px-3.5 py-2 font-mono text-xs font-bold text-[#04060B]"
              >
                Jump to Round 0{activeRoundNum}
              </button>
            )}
          </div>
        )}

        {/* All 5 Rounds Navigation */}
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          {ROUND_META.map((meta) => {
            const rInfo = roundMap.get(meta.id);
            const rStatus = rInfo?.status ?? 'LOCKED';
            const isCurrentActive = activeRoundNum === meta.id;
            const isSelected = tab === meta.key;
            const countLabel =
              meta.id === 1
                ? `${r1LockedScored}/${r1Data.entries.length} Scored`
                : meta.id === 2
                ? `${r2SolvedCount}/${r2Sessions.length} Breached`
                : meta.id === 3
                ? `${r3ReviewedCount}/${r3Queue.length} Verified`
                : meta.id === 4
                ? `${r4OpenVotes} Open • ${r4Data.pitches.length} Total`
                : `${r5ProgressByTeam.length} Finalists`;

            return (
              <button
                key={meta.key}
                type="button"
                onClick={() => setTab(meta.key)}
                className={`rounded-xl border p-3.5 text-left transition ${
                  isSelected
                    ? 'border-avengergold bg-avengergold/15 shadow-[0_0_20px_rgba(255,194,26,0.2)]'
                    : isCurrentActive
                    ? 'border-arcblue/65 bg-[#0E1428] hover:border-avengergold/70'
                    : 'border-slateborder bg-[#090D1A] hover:border-slate-400'
                }`}
              >
                <div className="flex items-center justify-between gap-1 font-mono text-[10px] font-bold">
                  <span className={isSelected ? 'text-avengergold' : 'text-arcblue'}>
                    {isCurrentActive ? `● LIVE R0${meta.id}` : `ROUND 0${meta.id}`}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 ${
                      rStatus === 'EVALUATION'
                        ? 'bg-avengergold/25 text-[#FEF08A]'
                        : rStatus === 'ACTIVE'
                        ? 'bg-latveria/20 text-[#ECFDF5]'
                        : 'bg-slate-800 text-slate-200'
                    }`}
                  >
                    {rStatus}
                  </span>
                </div>
                <p className="mt-1.5 font-display text-sm font-bold text-white">{meta.title}</p>
                <p className="text-[11px] text-slate-300">{meta.evalMode}</p>
                <p className="mt-1.5 font-mono text-[11px] font-bold text-latveria">{countLabel}</p>
              </button>
            );
          })}
        </div>

        {msg && (
          <div className="rounded-xl border border-latveria bg-latveria/15 px-4 py-2.5 text-sm font-semibold text-emerald-100">
            {msg}
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-xl border border-crimson bg-crimson/20 px-4 py-2.5 text-sm font-medium text-[#FFE4E6]">
            {error}
          </div>
        )}

        {/* ROUND 1 */}
        {tab === 'r1' && (
          <div className="space-y-5">
            <div className="command-surface flex flex-wrap items-center justify-between gap-3 rounded-xl p-4 text-xs font-mono">
              <div className="flex flex-wrap items-center gap-3">
                <span className="inline-flex items-center gap-1.5 font-bold text-avengergold">
                  <Eye className="h-4 w-4" /> Round 1 Blind Visual Rubric
                </span>
                <span className="rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200">
                  Phase: <strong className="text-white">{roundMap.get(1)?.status ?? r1Data.roundStatus ?? 'LOCKED'}</strong>
                </span>
                <span className="rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200">
                  Entries: <strong className="text-white">{r1Data.entries.length}</strong>
                </span>
                <span className="rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200">
                  Images Ready: <strong className="text-arcblue">{r1RenderedCount}</strong>
                </span>
                <span className="rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200">
                  Locked by You: <strong className="text-latveria">{r1LockedScored} / {r1Data.entries.length}</strong>
                </span>
              </div>
              {r1Data.referenceAssetId && (
                <span className="inline-flex items-center gap-1.5 text-emerald-300">
                  <ShieldCheck className="h-4 w-4" /> Reference Image Linked
                </span>
              )}
            </div>

            {r1Data.entries.length === 0 ? (
              <div className="command-surface rounded-2xl border border-slateborder p-8 text-center space-y-3">
                <AlertTriangle className="mx-auto h-9 w-9 text-avengergold" />
                <h2 className="font-display text-xl font-bold uppercase text-white">
                  No Blind Round 1 Entries Ready Yet
                </h2>
                <p className="mx-auto max-w-xl text-sm text-slate-200">
                  {Number(r1Data.totalLockedCount ?? 0) === 0
                    ? `No squads have locked a Round 1 submission yet (Round 1 is currently ${roundMap.get(1)?.status ?? 'LOCKED'}). As soon as squads submit and Command enters Lock Submissions or Evaluation, blind cards will appear here automatically.`
                    : `${r1Data.totalLockedCount} locked submission(s) exist — click Refresh or ask Admin to run Lock / Evaluation to reveal them.`}
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {r1Data.entries.map((entry) => (
                  <R1EntryCard
                    key={entry.submission_id}
                    entry={entry}
                    referenceAssetId={r1Data.referenceAssetId}
                    onSave={saveR1Score}
                  />
                ))}
              </div>
            )}

            {renderStandingsCard(1, 'Official Round 1 Standings (Published)')}
          </div>
        )}

        {/* ROUND 2 */}
        {tab === 'r2' && (
          <div className="space-y-5">
            <div className="command-surface rounded-2xl border border-crimson/45 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 font-display text-lg font-bold uppercase text-crimson">
                  <Zap className="h-5 w-5" /> Round 2 — Ultron Prompt-Breach Interrogation
                </h2>
                <span className="rounded-full border border-arcblue/60 bg-arcblue/15 px-3 py-1 font-mono text-xs font-bold text-[#E0F2FE]">
                  AUTO-SCORED ROUND • READ-ONLY JUDGE VIEW
                </span>
              </div>
              <p className="text-sm text-slate-200">
                Scored automatically by breach completion rank (20 / 16 / 12 / 8 / 4 Speed Pts), minus Hint Card penalties (-5 pts) and plus any Admin Best-Trick bonuses (+5 pts). Secret target phrases &amp; forbidden words remain isolated on the server.
              </p>
              {pulse?.round2?.activeHeat && (
                <div className="inline-flex flex-wrap gap-3 rounded-lg border border-slateborder bg-[#070A14] px-3.5 py-2 font-mono text-xs">
                  <span>
                    Active Batch: <strong className="text-avengergold">#{pulse.round2.activeHeat.heat_number}</strong>
                  </span>
                  <span>
                    Status: <strong className="text-latveria">{pulse.round2.activeHeat.status}</strong>
                  </span>
                  <span>
                    Duration: <strong className="text-white">{pulse.round2.activeHeat.duration_seconds}s</strong>
                  </span>
                </div>
              )}
            </div>

            <section className="command-surface rounded-2xl p-5 space-y-3">
              <h3 className="font-display text-base font-bold uppercase text-white">
                Squad Interrogation Telemetry ({r2Sessions.length} Sessions)
              </h3>
              {r2Sessions.length === 0 ? (
                <p className="text-sm text-slate-300">No Round 2 batches/sessions assigned yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono">
                    <thead className="border-b border-slateborder text-slate-300">
                      <tr>
                        <th className="py-2 pr-3">Squad</th>
                        <th className="pr-3">Status</th>
                        <th className="pr-3">Batch Rank</th>
                        <th className="pr-3">Speed Pts</th>
                        <th className="pr-3">Elapsed</th>
                        <th>Lockouts</th>
                      </tr>
                    </thead>
                    <tbody>
                      {r2Sessions.map((s: any) => (
                        <tr key={s.team_code} className="border-b border-slateborder/50">
                          <td className="py-2.5 pr-3 font-bold text-white">
                            {s.team_code} — {s.team_name}
                          </td>
                          <td className="pr-3">
                            <span
                              className={`rounded px-2 py-0.5 font-bold ${
                                s.status === 'SOLVED'
                                  ? 'bg-latveria/20 text-[#ECFDF5]'
                                  : s.status === 'LOCKED_OUT'
                                  ? 'bg-crimson/25 text-[#FFE4E6]'
                                  : 'bg-arcblue/20 text-[#E0F2FE]'
                              }`}
                            >
                              {s.status}
                            </span>
                          </td>
                          <td className="pr-3 text-avengergold">{s.heat_position ? `#${s.heat_position}` : '—'}</td>
                          <td className="pr-3 font-bold text-latveria">+{Number(s.speed_points ?? 0)}</td>
                          <td className="pr-3 text-slate-200">{s.elapsed_ms ? `${(s.elapsed_ms / 1000).toFixed(2)}s` : '—'}</td>
                          <td className="text-[#FECDD3]">{s.lockout_count ?? 0}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {renderStandingsCard(2, 'Round 2 Live & Official Standings')}
          </div>
        )}

        {/* ROUND 3 */}
        {tab === 'r3' && (
          <div className="space-y-4">
            <div className="command-surface rounded-2xl border border-purple-400/45 p-5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-display text-base font-bold uppercase text-purple-200">
                  Round 3 Judge Marking Scheme (Blind Forensic Review)
                </p>
                <div className="flex flex-wrap gap-2 font-mono text-xs">
                  <span className="rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200">
                    Queue: <strong className="text-white">{r3Queue.length}</strong>
                  </span>
                  <span className="rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200">
                    Judge Verified: <strong className="text-latveria">{r3ReviewedCount} / {r3Queue.length}</strong>
                  </span>
                </div>
              </div>
              <p className="text-xs text-slate-200">
                <strong>Classification:</strong> Auto-graded (`AUTHENTIC` / `COMPROMISED`).{' '}
                <strong>Anomaly Identification &amp; Contradiction Explanation:</strong> Graded directly by you so valid human wording receives full or partial credit regardless of exact phrasing.
              </p>
            </div>

            {r3Queue.length === 0 ? (
              <div className="command-surface rounded-2xl border border-slateborder p-8 text-center space-y-2">
                <Activity className="mx-auto h-9 w-9 text-purple-300" />
                <h2 className="font-display text-xl font-bold uppercase text-white">
                  No Locked Round 3 Forensic Reviews Yet
                </h2>
                <p className="text-sm text-slate-300">
                  Once squads lock their Round 3 forensic submissions (or submissions close), anomaly &amp; explanation answers appear here automatically.
                </p>
              </div>
            ) : (
              r3Queue.map((item, idx) => (
                <form
                  key={item.answer_id}
                  onSubmit={(e) => void saveR3Review(item, e)}
                  className="command-surface rounded-2xl border border-slateborder p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-purple-200">
                    <span>
                      #{idx + 1} • RECORD {item.display_code} • Status: {item.auto_match_status} • Squad Pick:{' '}
                      <strong>{item.selected_classification}</strong> (Key: {item.correct_classification})
                    </span>
                    <div className="flex items-center gap-2">
                      <span>
                        Auto Class: {item.classification_pts}/{item.max_classification_pts} | Max Anom: {item.max_anomaly_pts} | Max Exp:{' '}
                        {item.max_explanation_pts}
                      </span>
                      {item.reviewed_by_judge_id && (
                        <span className="inline-flex items-center gap-1 rounded bg-latveria/20 px-2 py-0.5 font-bold text-[#ECFDF5]">
                          <CheckCircle2 className="h-3 w-3" /> VERIFIED
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="grid gap-3 md:grid-cols-3 text-xs">
                    <div className="rounded-xl bg-black p-2 flex items-center justify-center border border-slateborder">
                      <img src={`/api/v1/media/private/${item.competition_asset_id}`} alt={item.display_code} className="max-h-40 object-contain rounded" />
                    </div>
                    <div className="command-inset rounded-xl p-3">
                      <p className="text-slate-300 font-semibold">Squad Anomaly Identification:</p>
                      <p className="mt-1 text-sm text-[#EEF2F7]">{item.anomaly_description || '(blank)'}</p>
                      <p className="mt-2 text-slate-300 font-semibold">Squad Contradiction Explanation:</p>
                      <p className="mt-1 text-sm text-[#EEF2F7]">{item.contradiction_explanation || '(blank)'}</p>
                    </div>
                    <div className="command-inset rounded-xl p-3">
                      <p className="text-slate-300 font-semibold">Canonical Answer Key:</p>
                      <p className="mt-1 text-sm text-emerald-300">{item.canonical_description || '(none)'}</p>
                      <p className="mt-2 text-slate-300 font-semibold">Explanation Rubric:</p>
                      <p className="mt-1 text-sm text-slate-100">
                        {item.explanation_rubric || 'Award full marks for accurate reasoning, half for partial.'}
                      </p>
                    </div>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3 text-xs">
                    <label className="text-slate-200">
                      Anomaly Pts (0–{item.max_anomaly_pts})
                      <input
                        name="anomalyPts"
                        type="number"
                        step="0.5"
                        min="0"
                        max={item.max_anomaly_pts}
                        defaultValue={item.anomaly_pts}
                        className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white"
                      />
                    </label>
                    <label className="text-slate-200">
                      Explanation Pts (0–{item.max_explanation_pts})
                      <input
                        name="explanationPts"
                        type="number"
                        step="0.5"
                        min="0"
                        max={item.max_explanation_pts}
                        defaultValue={item.explanation_pts}
                        className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white"
                      />
                    </label>
                    <label className="text-slate-200">
                      Judge Note (optional)
                      <input
                        name="comment"
                        defaultValue={item.judge_comment ?? ''}
                        placeholder="e.g. Valid phrasing / Partial credit"
                        className="command-inset mt-1 w-full rounded-lg p-2 text-sm text-white"
                      />
                    </label>
                  </div>
                  <button
                    type="submit"
                    className="rounded-lg bg-purple-500 px-4 py-2 font-mono text-xs font-bold text-white hover:bg-purple-400"
                  >
                    Verify &amp; Save Score
                  </button>
                </form>
              ))
            )}

            {renderStandingsCard(3, 'Official Round 3 Standings (Published)')}
          </div>
        )}

        {/* ROUND 4 */}
        {tab === 'r4' && (
          <div className="space-y-5">
            <div className="command-surface rounded-2xl border border-latveria/45 p-5 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 font-display text-lg font-bold uppercase text-latveria">
                  <Flame className="h-5 w-5" /> Round 4 — AI Villain Forge &amp; Host Panel Vote
                </h2>
                <span className="rounded-full border border-avengergold/55 bg-avengergold/15 px-3 py-1 font-mono text-xs font-bold text-[#FEF08A]">
                  50% HALL + 30% JUDGE PANEL + 20% AI
                </span>
              </div>
              <p className="text-sm text-slate-200">
                When Admin opens voting on a squad pitch, cast your official Host Panel severity vote (<strong>SMALL</strong> / <strong>BIG</strong> / <strong>DOOM_LEVEL</strong>). All queued and revealed pitches appear below.
              </p>
            </div>

            {r4Data.pitches.length === 0 ? (
              <div className="command-surface rounded-2xl border border-slateborder p-8 text-center text-sm text-slate-300">
                No Round 4 problem pitches have been submitted by teams yet.
              </div>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                {r4Data.pitches.map((p) => {
                  const myVote = r4Data.myVotes[p.id];
                  const isOpen = p.pitch_status === 'VOTING_OPEN';
                  return (
                    <div
                      key={p.id}
                      className={`command-surface rounded-2xl border p-5 space-y-3 ${
                        isOpen ? 'border-avengergold/70 shadow-[0_0_24px_rgba(255,194,26,0.16)]' : 'border-slateborder'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                        <span className="font-bold text-avengergold">
                          PITCH #{p.pitch_order} • {p.team_code} ({p.team_name})
                        </span>
                        <span
                          className={`rounded px-2 py-0.5 font-bold ${
                            isOpen
                              ? 'bg-avengergold/25 text-[#FEF08A]'
                              : p.admin_approved
                              ? 'bg-latveria/20 text-[#ECFDF5]'
                              : 'bg-slate-800 text-slate-200'
                          }`}
                        >
                          {p.pitch_status}
                        </span>
                      </div>
                      <h3 className="font-display text-lg font-bold text-white">{p.problem_title}</h3>
                      <p className="text-sm text-slate-200 leading-relaxed">{p.problem_description}</p>

                      {p.admin_approved && p.villain_name && (
                        <div className="command-inset rounded-xl border border-latveria/45 p-3 text-xs space-y-1">
                          <p className="font-display font-bold text-latveria">
                            FORGED VILLAIN: {p.villain_name} (Power {p.final_power_level})
                          </p>
                          <p className="text-slate-200">{p.power_description}</p>
                        </div>
                      )}

                      {isOpen ? (
                        <div className="space-y-2 pt-1">
                          <p className="font-mono text-[11px] font-bold uppercase text-[#FEF08A]">
                            Cast Host Panel Severity Vote {myVote ? `(Selected: ${myVote})` : ''}
                          </p>
                          <div className="grid grid-cols-3 gap-2">
                            {(['SMALL', 'BIG', 'DOOM_LEVEL'] as const).map((rating) => (
                              <button
                                key={rating}
                                type="button"
                                onClick={() => void castHostVote(p.id, rating)}
                                className={`rounded-lg border py-2 font-mono text-xs font-bold transition ${
                                  myVote === rating
                                    ? 'border-avengergold bg-avengergold text-[#04060B]'
                                    : 'border-slateborder bg-[#070A14] text-white hover:border-avengergold'
                                }`}
                              >
                                {rating}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <p className="font-mono text-[11px] text-slate-300">
                          {myVote ? `Your recorded Host Vote: ${myVote}` : 'Voting currently closed for this pitch.'}
                        </p>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {renderStandingsCard(4, 'Official Round 4 Standings (Published)')}
          </div>
        )}

        {/* ROUND 5 */}
        {tab === 'r5' && (
          <div className="space-y-5">
            <div className="command-surface rounded-2xl border border-avengergold/45 p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 font-display text-lg font-bold uppercase text-avengergold">
                  <Sparkles className="h-5 w-5" /> Round 5 — Doomsday Vault Finale
                </h2>
                <span className="rounded-full border border-arcblue/60 bg-arcblue/15 px-3 py-1 font-mono text-xs font-bold text-[#E0F2FE]">
                  AUTO-SCORED FINALE • READ-ONLY JUDGE VIEW
                </span>
              </div>
              <p className="text-sm text-slate-200">
                5 sequential security gates auto-evaluated by exact answer/alias verification plus tactical Aegis Shield &amp; Energy Sabotage protocols. First squad to breach Gate 5 claims the Multiverse Crown.
              </p>

              {pulse?.champion && (
                <div className="flex items-center gap-3 rounded-xl border border-avengergold bg-avengergold/20 px-4 py-3">
                  <Crown className="h-6 w-6 text-avengergold" />
                  <p className="font-display text-base font-bold text-white">
                    CHAMPION CROWNED: {pulse.champion.team_code} — {pulse.champion.team_name}
                  </p>
                </div>
              )}

              {snapshot?.activeDoomDecree && (
                <div className="flex items-center gap-2 rounded-xl border border-crimson bg-crimson/20 px-4 py-2.5 font-mono text-xs text-[#FFE4E6]">
                  <AlertTriangle className="h-4 w-4 text-avengergold" />
                  <span>
                    DOOM DECREE ACTIVE: <strong>{snapshot.activeDoomDecree.title}</strong> — {snapshot.activeDoomDecree.description}
                  </span>
                </div>
              )}
            </div>

            <section className="command-surface rounded-2xl p-5 space-y-3">
              <h3 className="font-display text-base font-bold uppercase text-white">
                Finalist Gate Progress Matrix ({r5ProgressByTeam.length} Squads)
              </h3>
              {r5ProgressByTeam.length === 0 ? (
                <p className="text-sm text-slate-300">Round 5 finalist gate progress will appear here once Round 5 opens.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono">
                    <thead className="border-b border-slateborder text-slate-300">
                      <tr>
                        <th className="py-2 pr-3">Squad</th>
                        {[1, 2, 3, 4, 5].map((g) => (
                          <th key={g} className="px-2 text-center">
                            Gate {g}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {r5ProgressByTeam.map((t) => (
                        <tr key={t.teamCode} className="border-b border-slateborder/50">
                          <td className="py-2.5 pr-3 font-bold text-white">
                            {t.teamCode} — {t.teamName}
                          </td>
                          {[1, 2, 3, 4, 5].map((g) => {
                            const st = t.gates[g] ?? 'LOCKED';
                            return (
                              <td key={g} className="px-2 text-center">
                                <span
                                  className={`inline-block rounded px-2 py-0.5 text-[10px] font-bold ${
                                    st === 'SOLVED'
                                      ? 'bg-latveria/25 text-[#ECFDF5]'
                                      : st === 'UNLOCKED'
                                      ? 'bg-avengergold/25 text-[#FEF08A]'
                                      : 'bg-slate-800 text-slate-400'
                                  }`}
                                >
                                  {st}
                                </span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {renderStandingsCard(5, 'Round 5 Live & Official Standings')}
          </div>
        )}
      </main>
    </div>
  );
};
