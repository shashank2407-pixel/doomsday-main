import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  Crown,
  Filter,
  Lock,
  Maximize2,
  Save,
  Scale,
  Sparkles,
  Trophy,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

export interface R1JudgeEntry {
  submission_id: string;
  blind_alias: string | null;
  team_id?: string;
  team_code?: string;
  team_name?: string;
  participant_name?: string;
  prompt_text: string;
  char_count: number;
  status: string;
  submitted_at: string;
  submission_order: number | null;
  time_taken_ms: number | null;
  generation_number_used: number | null;
  generation_count_used: number;
  max_generations_allowance: number | null;
  is_first_finisher: boolean;
  first_finisher_tie_group: number | null;
  ai_flag_status: 'PENDING' | 'NONE' | 'EXCEPTIONAL';
  ai_flag_json: {
    recommendedFlag?: string;
    primaryDimension?: string | null;
    confidence?: string;
    reasons?: string[];
    summary?: string;
    source?: string;
  } | null;
  output_asset_id: string | null;
  thumbnail_asset_id: string | null;
  job_status: string;
  score_subject: number | null;
  score_composition: number | null;
  score_spatial: number | null;
  score_color_lighting: number | null;
  score_background: number | null;
  score_fine_details: number | null;
  total_score: number | null;
  average_rubric_score: number | null;
  bonus_total: number;
  effective_total_score: number | null;
  is_score_tied: boolean;
  judge_score_count: number;
  judge_notes: string;
  is_locked: boolean;
  scored_slots_count?: number;
  slots?: Array<{
    slot_number: number;
    slot_title: string;
    reference_asset_id: string | null;
    submission_status: 'SUBMITTED' | 'AUTO_SAVED' | 'MISSING';
    auto_saved: boolean;
    output_asset_id: string | null;
    thumbnail_asset_id: string | null;
    prompt_text: string;
    generation_number_used: number | null;
    submitted_at: string | null;
    my_score: {
      score_subject: number;
      score_composition: number;
      score_spatial: number;
      score_color_lighting: number;
      score_background: number;
      score_fine_details: number;
      total_score: number;
      judge_notes: string;
      is_locked: boolean;
    } | null;
    average_slot_score: number | null;
  }>;
  bonus_awards: Array<{
    id: string;
    points: number;
    reason_code: string;
    justification: string;
    judge_name: string;
    created_at: string;
  }>;
}

export interface R1JudgeData {
  referenceAssetId: string | null;
  roundStatus: string;
  totalLockedCount: number;
  config?: {
    bonusPointsEnabled: boolean;
    maxBonusPoints: number;
    firstFinisherEnabled: boolean;
    blindJudging: boolean;
    rubricDimensions?: Array<{ key: string; label: string; description: string; maxPoints: number }>;
  };
  entries: R1JudgeEntry[];
}

interface Props {
  data: R1JudgeData;
  onRefresh: () => Promise<void>;
  onStatusMsg: (msg: string) => void;
}

function formatDurationMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}m ${secs}s`;
}

const DEFAULT_DIMS = [
  { key: 'subject', label: 'Subject & Challenge Interpretation', description: 'Core subjects & brief alignment', maxPoints: 25 },
  { key: 'composition', label: 'Composition & Visual Layout', description: 'Balance, framing & focus', maxPoints: 20 },
  { key: 'spatial', label: 'Spatial Depth & Creativity', description: 'Originality, perspective & depth', maxPoints: 20 },
  { key: 'color_lighting', label: 'Color & Lighting Execution', description: 'Palette, highlights & mood', maxPoints: 15 },
  { key: 'background', label: 'Environment Coherence', description: 'Setting consistency', maxPoints: 10 },
  { key: 'fine_details', label: 'Detail Fidelity & Craft', description: 'Textures, props & clarity', maxPoints: 10 },
];

export const Round1JudgeConsole: React.FC<Props> = ({ data, onRefresh, onStatusMsg }) => {
  const [filterMode, setFilterMode] = useState<'ALL' | 'EXCEPTIONAL' | 'TIED' | 'UNSCORED'>('ALL');
  const [sortMode, setSortMode] = useState<'ORDER' | 'SCORE_DESC'>('ORDER');
  const [fullResEntry, setFullResEntry] = useState<R1JudgeEntry | null>(null);
  const [scanningAi, setScanningAi] = useState(false);

  const entries = data.entries ?? [];
  const firstFinisherCount = entries.filter((e) => e.is_first_finisher).length;
  const exceptionalCount = entries.filter((e) => e.ai_flag_status === 'EXCEPTIONAL').length;
  const tiedEntries = entries.filter((e) => e.is_score_tied);

  const visibleEntries = useMemo(() => {
    let list = [...entries];
    if (filterMode === 'EXCEPTIONAL') list = list.filter((e) => e.ai_flag_status === 'EXCEPTIONAL');
    else if (filterMode === 'TIED') list = list.filter((e) => e.is_score_tied);
    else if (filterMode === 'UNSCORED') list = list.filter((e) => !e.is_locked);

    if (sortMode === 'SCORE_DESC') {
      list.sort((a, b) => (b.effective_total_score ?? -1) - (a.effective_total_score ?? -1));
    } else {
      list.sort((a, b) => (a.submission_order ?? 9999) - (b.submission_order ?? 9999));
    }
    return list;
  }, [entries, filterMode, sortMode]);

  const handleRunExceptionalScan = async () => {
    setScanningAi(true);
    try {
      const res = await apiRequest<{ scanned: number; flaggedExceptional: number }>('/round1/judge/analyze-exceptional', {
        method: 'POST',
      });
      await onRefresh();
      onStatusMsg(`AI Exceptional Review scanned ${res.scanned} submissions (${res.flaggedExceptional} highlighted).`);
    } catch (err) {
      onStatusMsg(err instanceof ApiError ? err.message : 'Unable to run AI exceptional scan.');
    } finally {
      setScanningAi(false);
    }
  };

  const dims = data.config?.rubricDimensions?.length === 6 ? data.config.rubricDimensions : DEFAULT_DIMS;

  return (
    <div className="space-y-4">
      {/* Top Evaluation Overview & Controls */}
      <div className="command-surface rounded-2xl border border-arcblue/45 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-arcblue">
              ROUND 1 EVALUATION CONSOLE • {data.roundStatus}
            </p>
            <h2 className="font-display text-xl font-extrabold uppercase text-white">
              Submission Queue, First-Finisher &amp; Tie-Breaker Desk
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={scanningAi || entries.length === 0}
              onClick={() => void handleRunExceptionalScan()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-avengergold/60 bg-avengergold/15 px-3.5 py-2 font-mono text-xs font-bold text-avengergold hover:bg-avengergold hover:text-[#04060B] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {scanningAi ? 'Analyzing...' : 'Refresh AI Exceptional Flags'}
            </button>
          </div>
        </div>

        {/* Metrics Ribbon */}
        <div className="grid gap-3 sm:grid-cols-4 text-xs font-mono">
          <div className="command-inset rounded-xl p-3">
            <p className="text-slate-400 text-[10px] uppercase">Final Submissions</p>
            <p className="text-lg font-bold text-white">{data.totalLockedCount}</p>
          </div>
          <div className="command-inset rounded-xl p-3">
            <p className="text-slate-400 text-[10px] uppercase">First Finisher</p>
            <p className="text-lg font-bold text-avengergold">
              {firstFinisherCount > 0 ? (firstFinisherCount > 1 ? `Tied (${firstFinisherCount})` : 'Identified ✓') : 'Pending'}
            </p>
          </div>
          <div className="command-inset rounded-xl p-3">
            <p className="text-slate-400 text-[10px] uppercase">AI Exceptional Flags</p>
            <p className="text-lg font-bold text-latveria">{exceptionalCount}</p>
          </div>
          <div className="command-inset rounded-xl p-3">
            <p className="text-slate-400 text-[10px] uppercase">Score Ties Detected</p>
            <p className="text-lg font-bold text-amber-300">{tiedEntries.length}</p>
          </div>
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs font-mono">
          <div className="flex flex-wrap items-center gap-1.5">
            <Filter className="h-3.5 w-3.5 text-slate-400 mr-1" />
            {(['ALL', 'EXCEPTIONAL', 'TIED', 'UNSCORED'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setFilterMode(m)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                  filterMode === m
                    ? 'border-avengergold bg-avengergold text-[#04060B]'
                    : 'border-slateborder bg-[#070A14] text-slate-300'
                }`}
              >
                {m}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-slate-400">Sort:</span>
            <button
              type="button"
              onClick={() => setSortMode('ORDER')}
              className={`rounded-lg border px-2.5 py-1 text-[11px] ${
                sortMode === 'ORDER' ? 'border-arcblue bg-arcblue/20 text-arcblue font-bold' : 'border-slateborder text-slate-300'
              }`}
            >
              Finish Order
            </button>
            <button
              type="button"
              onClick={() => setSortMode('SCORE_DESC')}
              className={`rounded-lg border px-2.5 py-1 text-[11px] ${
                sortMode === 'SCORE_DESC' ? 'border-arcblue bg-arcblue/20 text-arcblue font-bold' : 'border-slateborder text-slate-300'
              }`}
            >
              Effective Score
            </button>
          </div>
        </div>
      </div>

      {/* Dedicated Tie-Breaker Visibility Panel (Part 7D) */}
      {tiedEntries.length > 0 && (
        <section className="command-surface rounded-2xl border border-amber-400/55 p-5 space-y-3">
          <div className="flex items-center gap-2 text-amber-300">
            <Scale className="h-5 w-5" />
            <h3 className="font-display text-base font-extrabold uppercase">
              Tie-Breaker Evidence Panel ({tiedEntries.length} Tied Entries)
            </h3>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left font-mono text-xs">
              <thead>
                <tr className="border-b border-slateborder text-slate-400">
                  <th className="py-2 pr-3">Entry</th>
                  <th className="py-2 pr-3">Effective Score</th>
                  <th className="py-2 pr-3">Base Rubric</th>
                  <th className="py-2 pr-3">Bonus</th>
                  <th className="py-2 pr-3">Submit Timestamp</th>
                  <th className="py-2 pr-3">First Finisher</th>
                  <th className="py-2 pr-3">AI Flag</th>
                  <th className="py-2">Notes</th>
                </tr>
              </thead>
              <tbody>
                {tiedEntries.map((t) => (
                  <tr key={t.submission_id} className="border-b border-slateborder/40 text-slate-200">
                    <td className="py-2 pr-3 font-bold text-white">
                      {t.team_name ? `${t.team_name} (${t.blind_alias || ''})` : t.blind_alias || 'ENTRY'}
                    </td>
                    <td className="py-2 pr-3 font-bold text-avengergold">{t.effective_total_score}</td>
                    <td className="py-2 pr-3">{t.average_rubric_score ?? '—'}</td>
                    <td className="py-2 pr-3 text-latveria">+{t.bonus_total}</td>
                    <td className="py-2 pr-3">{new Date(t.submitted_at).toLocaleTimeString()}</td>
                    <td className="py-2 pr-3">{t.is_first_finisher ? 'YES' : `#${t.submission_order ?? '—'}`}</td>
                    <td className="py-2 pr-3">{t.ai_flag_status}</td>
                    <td className="py-2 max-w-xs truncate">{t.judge_notes || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Submission Cards */}
      {visibleEntries.length === 0 ? (
        <div className="command-surface rounded-2xl p-8 text-center text-sm text-slate-300">
          No locked Round 1 submissions match this filter yet.
        </div>
      ) : (
        visibleEntries.map((entry) => (
          <R1OverhaulJudgeCard
            key={entry.submission_id}
            entry={entry}
            referenceAssetId={data.referenceAssetId}
            bonusConfig={{
              enabled: Boolean(data.config?.bonusPointsEnabled),
              maxBonusPoints: Number(data.config?.maxBonusPoints ?? 10),
            }}
            dimensions={dims}
            onOpenFullRes={() => setFullResEntry(entry)}
            onSaved={onRefresh}
            onStatusMsg={onStatusMsg}
          />
        ))
      )}

      {/* Full Resolution Comparison Modal */}
      {fullResEntry && fullResEntry.output_asset_id && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          onClick={() => setFullResEntry(null)}
        >
          <div
            className="command-surface max-w-5xl w-full rounded-2xl p-5 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <div className="font-mono text-xs">
                <span className="font-bold text-avengergold">
                  {fullResEntry.blind_alias || 'SUBMISSION'} • FULL RESOLUTION INSPECTION
                </span>
                {fullResEntry.team_name && (
                  <span className="ml-2 text-slate-300">
                    ({fullResEntry.team_name} — {fullResEntry.participant_name})
                  </span>
                )}
              </div>
              <button type="button" onClick={() => setFullResEntry(null)} className="text-slate-300 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className={`grid gap-4 ${data.referenceAssetId ? 'md:grid-cols-2' : 'grid-cols-1'}`}>
              {data.referenceAssetId && (
                <div>
                  <p className="mb-1 font-mono text-[11px] uppercase text-arcblue">Reference Scene</p>
                  <img
                    src={`/api/v1/media/private/${data.referenceAssetId}`}
                    alt="Reference"
                    className="max-h-[65vh] w-full rounded-xl bg-black object-contain border border-slateborder"
                  />
                </div>
              )}
              <div>
                <p className="mb-1 font-mono text-[11px] uppercase text-latveria">Squad Final Submission</p>
                <img
                  src={`/api/v1/media/private/${fullResEntry.output_asset_id}`}
                  alt="Submitted Artwork"
                  className="max-h-[65vh] w-full rounded-xl bg-black object-contain border border-slateborder"
                />
              </div>
            </div>
            <div className="command-inset rounded-xl p-3 text-xs text-slate-200 whitespace-pre-wrap">
              <strong>Associated Prompt:</strong> {fullResEntry.prompt_text}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

const R1OverhaulJudgeCard: React.FC<{
  entry: R1JudgeEntry;
  referenceAssetId: string | null;
  bonusConfig: { enabled: boolean; maxBonusPoints: number };
  dimensions: Array<{ key: string; label: string; description: string; maxPoints: number }>;
  onOpenFullRes: () => void;
  onSaved: () => Promise<void>;
  onStatusMsg: (msg: string) => void;
}> = ({ entry, referenceAssetId, bonusConfig, dimensions, onOpenFullRes, onSaved, onStatusMsg }) => {
  const entrySlots = entry.slots ?? [];
  const [activeSlotTab, setActiveSlotTab] = useState<number>(entrySlots.length > 0 ? entrySlots[0].slot_number : 0);
  const currentSlot = entrySlots.find((s) => s.slot_number === activeSlotTab) ?? null;

  const getInitialScores = (slotObj: typeof currentSlot) => {
    if (slotObj?.my_score) {
      return {
        scoreSubject: slotObj.my_score.score_subject,
        scoreComposition: slotObj.my_score.score_composition,
        scoreSpatial: slotObj.my_score.score_spatial,
        scoreColorLighting: slotObj.my_score.score_color_lighting,
        scoreBackground: slotObj.my_score.score_background,
        scoreFineDetails: slotObj.my_score.score_fine_details,
      };
    }
    if (entrySlots.length === 0) {
      return {
        scoreSubject: entry.score_subject ?? 0,
        scoreComposition: entry.score_composition ?? 0,
        scoreSpatial: entry.score_spatial ?? 0,
        scoreColorLighting: entry.score_color_lighting ?? 0,
        scoreBackground: entry.score_background ?? 0,
        scoreFineDetails: entry.score_fine_details ?? 0,
      };
    }
    return {
      scoreSubject: 0,
      scoreComposition: 0,
      scoreSpatial: 0,
      scoreColorLighting: 0,
      scoreBackground: 0,
      scoreFineDetails: 0,
    };
  };

  const [scores, setScores] = useState(() => getInitialScores(currentSlot));
  const [notes, setNotes] = useState(
    currentSlot?.my_score?.judge_notes ?? (entrySlots.length === 0 ? entry.judge_notes ?? '' : '')
  );
  const [saving, setSaving] = useState(false);

  const selectJudgeSlot = (slotNum: number) => {
    setActiveSlotTab(slotNum);
    const nextSlot = entrySlots.find((s) => s.slot_number === slotNum) ?? null;
    setScores(getInitialScores(nextSlot));
    setNotes(nextSlot?.my_score?.judge_notes ?? '');
  };

  const currentSlotLocked = currentSlot ? Boolean(currentSlot.my_score?.is_locked) : entry.is_locked;
  const displayAssetId = currentSlot ? currentSlot.output_asset_id : entry.output_asset_id;
  const displayRefAssetId = currentSlot?.reference_asset_id ?? referenceAssetId;
  const displayPromptText = currentSlot ? currentSlot.prompt_text : entry.prompt_text;

  // Bonus Point Form State
  const [bonusPoints, setBonusPoints] = useState(5);
  const [bonusReason, setBonusReason] = useState<
    'EXCEPTIONAL_CREATIVITY' | 'FIRST_FINISHER_EXCELLENCE' | 'TIE_BREAKER_RESOLUTION' | 'CHALLENGE_MASTERY' | 'TECHNICAL_EXECUTION'
  >('EXCEPTIONAL_CREATIVITY');
  const [bonusJustification, setBonusJustification] = useState('');
  const [bonusConfirmed, setBonusConfirmed] = useState(false);
  const [bonusBusy, setBonusBusy] = useState(false);

  const totalPreview =
    scores.scoreSubject +
    scores.scoreComposition +
    scores.scoreSpatial +
    scores.scoreColorLighting +
    scores.scoreBackground +
    scores.scoreFineDetails;

  const saveRubric = async (lockScore: boolean) => {
    setSaving(true);
    try {
      await apiRequest('/round1/judge/scores', {
        method: 'POST',
        body: JSON.stringify({
          submissionId: entry.submission_id,
          slotNumber: currentSlot ? currentSlot.slot_number : 0,
          ...scores,
          judgeNotes: notes,
          lockScore,
        }),
      });
      await onSaved();
      const slotMsg = currentSlot ? ` Slot #${currentSlot.slot_number}` : '';
      onStatusMsg(`${entry.blind_alias || 'Entry'}${slotMsg} score ${lockScore ? 'finalized & locked' : 'saved as draft'}.`);
    } catch (err) {
      onStatusMsg(err instanceof ApiError ? err.message : 'Unable to save evaluation.');
    } finally {
      setSaving(false);
    }
  };

  const awardBonus = async (e: React.FormEvent) => {
    e.preventDefault();
    setBonusBusy(true);
    try {
      await apiRequest('/round1/judge/bonus', {
        method: 'POST',
        body: JSON.stringify({
          submissionId: entry.submission_id,
          points: Number(bonusPoints),
          reasonCode: bonusReason,
          justification: bonusJustification.trim(),
          confirmAward: bonusConfirmed,
        }),
      });
      setBonusJustification('');
      setBonusConfirmed(false);
      await onSaved();
      onStatusMsg(`Bonus +${bonusPoints} pts audited and awarded to ${entry.blind_alias || 'submission'}.`);
    } catch (err) {
      onStatusMsg(err instanceof ApiError ? err.message : 'Bonus award failed.');
    } finally {
      setBonusBusy(false);
    }
  };

  const fieldKeys: Array<keyof typeof scores> = [
    'scoreSubject',
    'scoreComposition',
    'scoreSpatial',
    'scoreColorLighting',
    'scoreBackground',
    'scoreFineDetails',
  ];

  return (
    <article
      className={`command-surface rounded-2xl border p-5 space-y-4 ${
        entry.is_first_finisher
          ? 'border-avengergold/80'
          : entry.ai_flag_status === 'EXCEPTIONAL'
          ? 'border-latveria/65'
          : 'border-slateborder'
      }`}
    >
      {/* Top Metadata Strip (Part 7A & 7B) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm font-bold text-white">
            {entry.blind_alias || 'ENTRY'}
          </span>
          {entry.team_name ? (
            <span className="rounded border border-slateborder bg-[#070A14] px-2 py-0.5 font-mono text-xs text-arcblue">
              {entry.team_name} ({entry.participant_name})
            </span>
          ) : (
            <span className="rounded border border-slateborder bg-[#070A14] px-2 py-0.5 font-mono text-[11px] text-slate-400">
              Blind Mode Active
            </span>
          )}
          {entry.is_first_finisher && (
            <span className="inline-flex items-center gap-1 rounded-md border border-avengergold bg-avengergold/20 px-2.5 py-0.5 font-mono text-xs font-extrabold text-avengergold">
              <Crown className="h-3.5 w-3.5" />
              {entry.first_finisher_tie_group ? 'FIRST FINISHER (TIE)' : 'FIRST FINISHER'}
            </span>
          )}
          {entry.ai_flag_status === 'EXCEPTIONAL' && (
            <span className="inline-flex items-center gap-1 rounded-md border border-latveria/70 bg-latveria/20 px-2.5 py-0.5 font-mono text-xs font-bold text-[#ECFDF5]">
              <Sparkles className="h-3.5 w-3.5" /> AI EXCEPTIONAL FLAG
            </span>
          )}
          {entry.is_score_tied && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/70 bg-amber-500/20 px-2 py-0.5 font-mono text-xs font-bold text-amber-200">
              <Scale className="h-3 w-3" /> SCORE TIED
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-slate-300">
          <span>Order: #{entry.submission_order ?? '—'}</span>
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5 text-slate-400" /> {formatDurationMs(entry.time_taken_ms)}
          </span>
          <span>
            Generations: {entry.generation_count_used}/{entry.max_generations_allowance ?? '—'}
          </span>
          <span>Submitted: {new Date(entry.submitted_at).toLocaleTimeString()}</span>
        </div>
      </div>

      {/* 6-Slot Selector Tabs for Per-Slot Grading */}
      {entrySlots.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
            <span className="text-arcblue font-bold uppercase">
              SELECT REFERENCE SLOT (1–{entrySlots.length}) TO EVALUATE INDIVIDUALLY • ROUND 1 AVG:{' '}
              <strong className="text-avengergold">{entry.average_rubric_score ?? 0} / 100</strong> ({entry.scored_slots_count ?? 0}/{entrySlots.length} scored)
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 font-mono text-xs">
            {entrySlots.map((s) => {
              const isSelected = s.slot_number === activeSlotTab;
              return (
                <button
                  key={s.slot_number}
                  type="button"
                  onClick={() => selectJudgeSlot(s.slot_number)}
                  className={`rounded-xl border p-2 text-left transition ${
                    isSelected
                      ? 'border-avengergold bg-avengergold/20 text-white'
                      : 'border-slateborder bg-[#070A14] text-slate-300 hover:border-slate-400'
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px]">
                    <span className="font-bold">SLOT 0{s.slot_number}</span>
                    <span
                      className={
                        s.submission_status === 'SUBMITTED'
                          ? 'text-latveria'
                          : s.submission_status === 'AUTO_SAVED'
                          ? 'text-arcblue'
                          : 'text-crimson'
                      }
                    >
                      {s.submission_status === 'AUTO_SAVED' ? 'AUTO' : s.submission_status}
                    </span>
                  </div>
                  <div className="mt-1 text-xs font-bold text-avengergold">
                    {s.my_score ? `${s.my_score.total_score}/100` : s.submission_status === 'MISSING' ? '0/100' : 'UNGRADED'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Image + Prompt + AI Observations */}
      <div className="grid gap-4 md:grid-cols-12">
        <div className="md:col-span-5 space-y-2">
          {displayRefAssetId && (
            <div className="rounded-xl border border-arcblue/35 bg-black p-2">
              <p className="mb-1 font-mono text-[10px] uppercase text-arcblue">
                Reference #{currentSlot?.slot_number ?? 1}
              </p>
              <img
                src={`/api/v1/media/private/${displayRefAssetId}`}
                alt="Reference Scene"
                className="max-h-36 w-full rounded object-contain"
              />
            </div>
          )}
          {displayAssetId ? (
            <div className="relative rounded-xl border border-slateborder bg-black p-2">
              <img
                src={`/api/v1/media/private/${displayAssetId}`}
                alt={entry.blind_alias || 'Submission'}
                className="max-h-72 w-full rounded-lg object-contain cursor-pointer"
                onClick={onOpenFullRes}
              />
              <button
                type="button"
                onClick={onOpenFullRes}
                className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-arcblue/50 bg-arcblue/15 px-3 py-1.5 font-mono text-xs font-bold text-[#E0F2FE] hover:bg-arcblue hover:text-[#04060B]"
              >
                <Maximize2 className="h-3.5 w-3.5" /> Inspect Full-Resolution Image
              </button>
            </div>
          ) : (
            <div className="flex h-56 items-center justify-center rounded-xl border border-dashed border-slateborder text-xs text-slate-400">
              No image submitted for Slot #{currentSlot?.slot_number ?? 1}
            </div>
          )}
        </div>

        <div className="md:col-span-7 space-y-3">
          <div className="command-inset rounded-xl p-3 space-y-1">
            <p className="font-mono text-[11px] font-bold uppercase text-slate-400">
              Submitted Prompt {currentSlot ? `(Slot #${currentSlot.slot_number} • ${currentSlot.submission_status})` : `(Gen #${entry.generation_number_used ?? '—'})`}
            </p>
            <p className="text-xs sm:text-sm text-slate-100 whitespace-pre-wrap">{displayPromptText || 'No prompt submitted for this slot.'}</p>
          </div>

          {/* AI-Assisted Observation Box (Part 7C) */}
          {entry.ai_flag_json && (
            <div
              className={`rounded-xl border p-3 text-xs space-y-1.5 ${
                entry.ai_flag_status === 'EXCEPTIONAL'
                  ? 'border-latveria/55 bg-latveria/10 text-emerald-100'
                  : 'border-slateborder bg-[#070A14] text-slate-300'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                <span className="font-bold uppercase">
                  AI Advisory Observation ({entry.ai_flag_status})
                  {entry.ai_flag_json.primaryDimension ? ` • ${entry.ai_flag_json.primaryDimension}` : ''}
                </span>
                <span className="rounded bg-black/50 px-2 py-0.5 text-[10px]">
                  Recommendation Only • 0 Auto Points
                </span>
              </div>
              {entry.ai_flag_json.summary && <p>{entry.ai_flag_json.summary}</p>}
              {Array.isArray(entry.ai_flag_json.reasons) && entry.ai_flag_json.reasons.length > 0 && (
                <ul className="list-disc pl-4 space-y-0.5 text-[11px] opacity-90">
                  {entry.ai_flag_json.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Rubric Evaluation Form (Part 7E) */}
      <div className="command-inset rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-mono text-xs font-bold uppercase text-white">
            Judge Rubric Evaluation {currentSlot ? `— Slot #${currentSlot.slot_number}` : ''}
          </h4>
          <div className="flex items-center gap-3 font-mono text-xs">
            <span>
              Slot Score: <strong className="text-avengergold">{totalPreview} / 100</strong>
            </span>
            {entry.bonus_total > 0 && (
              <span className="text-latveria font-bold">
                + Bonus: {entry.bonus_total} (Effective Round Total: {entry.effective_total_score})
              </span>
            )}
            {currentSlotLocked && (
              <span className="inline-flex items-center gap-1 rounded bg-latveria/20 px-2 py-0.5 text-[#ECFDF5] font-bold">
                <Lock className="h-3 w-3" /> LOCKED
              </span>
            )}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 text-xs">
          {dimensions.map((dim, idx) => {
            const key = fieldKeys[idx];
            return (
              <div key={dim.key} className="rounded-lg border border-slateborder bg-[#070A14] p-2.5 space-y-1">
                <div className="flex items-center justify-between font-mono text-[11px]">
                  <span className="font-bold text-slate-200">{dim.label}</span>
                  <span className="text-avengergold">/{dim.maxPoints}</span>
                </div>
                <p className="text-[10px] text-slate-400">{dim.description}</p>
                <input
                  type="number"
                  min={0}
                  max={dim.maxPoints}
                  step={0.5}
                  disabled={currentSlotLocked || saving}
                  value={scores[key]}
                  onChange={(e) =>
                    setScores((prev) => ({
                      ...prev,
                      [key]: Math.min(dim.maxPoints, Math.max(0, Number(e.target.value) || 0)),
                    }))
                  }
                  className="mt-1 w-full rounded border border-slateborder bg-[#0B1021] px-2 py-1 font-mono text-sm text-white"
                />
              </div>
            );
          })}
        </div>

        <div className="grid gap-3 md:grid-cols-12 items-end">
          <div className="md:col-span-8">
            <label className="block font-mono text-[11px] text-slate-400 mb-1">Judge Written Comments</label>
            <input
              type="text"
              disabled={currentSlotLocked || saving}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Concise qualitative rationale for composition, execution, or tie-break comparison..."
              className="w-full rounded-lg border border-slateborder bg-[#070A14] px-3 py-2 text-xs text-white"
            />
          </div>
          {!currentSlotLocked && (
            <div className="md:col-span-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveRubric(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slateborder bg-[#070A14] px-3.5 py-2 font-mono text-xs font-bold text-slate-100 hover:border-white disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> Save Draft
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void saveRubric(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-latveria px-3.5 py-2 font-mono text-xs font-bold text-[#04060B] hover:bg-emerald-400 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Finalize &amp; Lock
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Audited Bonus Points Panel (Part 7D) */}
      <div className="command-inset rounded-xl p-4 space-y-3 border border-amber-400/30">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 font-mono text-xs font-bold uppercase text-avengergold">
            <Award className="h-4 w-4" /> Audited Bonus Points Award
          </span>
          <span className="font-mono text-[11px] text-slate-300">
            {bonusConfig.enabled
              ? `Enabled by Super Admin (Cap: ${bonusConfig.maxBonusPoints} pts total)`
              : 'Disabled by Competition Rules (Super Admin can enable in CMS)'}
          </span>
        </div>

        {bonusConfig.enabled ? (
          <form onSubmit={(e) => void awardBonus(e)} className="grid gap-2.5 sm:grid-cols-12 items-end text-xs">
            <div className="sm:col-span-2">
              <label className="block font-mono text-[10px] text-slate-400 mb-1">Bonus Pts</label>
              <input
                type="number"
                min={0.5}
                max={bonusConfig.maxBonusPoints}
                step={0.5}
                value={bonusPoints}
                onChange={(e) => setBonusPoints(Number(e.target.value))}
                className="w-full rounded border border-slateborder bg-[#070A14] px-2.5 py-1.5 font-mono text-white"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="block font-mono text-[10px] text-slate-400 mb-1">Reason Category</label>
              <select
                value={bonusReason}
                onChange={(e) => setBonusReason(e.target.value as any)}
                className="w-full rounded border border-slateborder bg-[#070A14] px-2 py-1.5 text-white"
              >
                <option value="EXCEPTIONAL_CREATIVITY">Exceptional Creativity</option>
                <option value="FIRST_FINISHER_EXCELLENCE">First Finisher Excellence</option>
                <option value="TIE_BREAKER_RESOLUTION">Tie-Breaker Resolution</option>
                <option value="CHALLENGE_MASTERY">Challenge Mastery</option>
                <option value="TECHNICAL_EXECUTION">Technical Execution</option>
              </select>
            </div>
            <div className="sm:col-span-4">
              <label className="block font-mono text-[10px] text-slate-400 mb-1">Written Justification (min 10 chars)</label>
              <input
                type="text"
                value={bonusJustification}
                onChange={(e) => setBonusJustification(e.target.value)}
                placeholder="Required audit justification..."
                className="w-full rounded border border-slateborder bg-[#070A14] px-2.5 py-1.5 text-white"
              />
            </div>
            <div className="sm:col-span-3 flex flex-col gap-1.5">
              <label className="flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bonusConfirmed}
                  onChange={(e) => setBonusConfirmed(e.target.checked)}
                  className="accent-avengergold"
                />
                Confirm audited award
              </label>
              <button
                type="submit"
                disabled={bonusBusy || !bonusConfirmed || bonusJustification.trim().length < 10}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-avengergold px-3 py-1.5 font-mono text-xs font-bold text-[#04060B] disabled:opacity-50"
              >
                <Trophy className="h-3.5 w-3.5" /> Award Bonus
              </button>
            </div>
          </form>
        ) : (
          <p className="text-[11px] text-slate-400 flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
            Hidden/arbitrary bonus points are prohibited. A Super Admin must explicitly enable Bonus Points in Round 1 CMS before awards can be granted.
          </p>
        )}

        {entry.bonus_awards.length > 0 && (
          <div className="space-y-1 border-t border-slateborder/50 pt-2">
            <p className="font-mono text-[10px] uppercase text-slate-400">Bonus Audit Records:</p>
            {entry.bonus_awards.map((b) => (
              <div key={b.id} className="flex flex-wrap justify-between gap-2 text-[11px] font-mono text-slate-200">
                <span>
                  <strong className="text-latveria">+{b.points} pts</strong> • {b.reason_code} — &ldquo;{b.justification}&rdquo;
                </span>
                <span className="text-slate-400">
                  by {b.judge_name} • {new Date(b.created_at).toLocaleTimeString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </article>
  );
};
