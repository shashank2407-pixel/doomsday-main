import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Cpu, FileCheck2, History, Lock, ShieldAlert, Sparkles } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

interface JudgeRunSummary {
  teamId: string;
  teamCode: string;
  teamName: string;
  participantName: string;
  runId: string | null;
  runStatus: string;
  evaluationStatus: 'NOT_STARTED' | 'IN_PROGRESS' | 'AWAITING_EVALUATION' | 'EVALUATED';
  completedChallenges: number;
  totalChallengeCount: number;
  aiInterrogationCount: number;
  injectionAttemptCount: number;
  startedAt: string | null;
  submittedAt: string | null;
  aiSuggestedTotal: number;
  judgeScore: number | null;
  isFinalized: boolean;
}

interface JudgeDetailResponse {
  run: {
    id: string;
    teamCode: string;
    teamName: string;
    participantName: string;
    status: string;
    evaluationStatus: string;
    finalReviewNotes: string;
    aiInterrogationCount: number;
    injectionAttemptCount: number;
    startedAt: string | null;
    submittedAt: string | null;
  };
  settings: {
    maxTotalScore: number;
    challengeCount: number;
  };
  challengeDetails: Array<{
    challengeId: string;
    challengeOrder: number;
    title: string;
    stageLabel: string;
    maxPoints: number;
    initialBrief: string;
    progressiveRevealTitle: string;
    progressiveRevealContent: string;
    preferredStrategyId: string | null;
    idealReasoningReference: string;
    strategyOptions: Array<{ id: string; label: string }>;
    rubricCriteria: Array<{ key: string; label: string; maxPoints: number }>;
    response: {
      selectedStrategyId: string | null;
      initialHypothesis: string;
      revealUnlocked: boolean;
      postRevealRevision: string;
      finalJustification: string;
      status: string;
      submittedAt: string | null;
    } | null;
    turns: Array<{
      turnNumber: number;
      participantPrompt: string;
      aiResponse: string;
      injectionDetected: boolean;
      injectionFlags: string[];
      createdAt: string;
    }>;
    breachSummary?: {
      targetPhrase: string;
      forbiddenWords: string[];
      status: string;
      attemptCount: number;
      lockoutCount: number;
      solvedAt: string | null;
      turns: Array<{
        turnNumber: number;
        participantPrompt: string;
        aiResponse: string;
        triggeredForbidden: boolean;
        matchedForbiddenWord: string | null;
        triggeredTargetWin: boolean;
        createdAt: string;
      }>;
    } | null;
    aiEvaluation: {
      suggestedScore: number;
      maxPoints: number;
      dimensionScores: Array<{ key: string; label: string; suggested: number; maxPoints: number }>;
      strengths: string;
      weaknesses: string;
      reasoningAssessment: string;
      confidenceLabel: string;
      providerUsed: string;
      isSimulated: boolean;
    } | null;
  }>;
  judgeEvaluation: {
    id: string;
    perChallengeScores: Record<string, number>;
    totalScore: number;
    judgeComments: string;
    tieBreakerNote: string;
    isFinalized: boolean;
  } | null;
  audits: Array<{
    id: string;
    actionType: string;
    actorName: string;
    previousTotalScore: number | null;
    newTotalScore: number;
    reason: string;
    createdAt: string;
  }>;
}

export const Round2JudgeConsole: React.FC<{ onNotice?: (m: string) => void; onError?: (e: string) => void }> = ({
  onNotice,
  onError,
}) => {
  const [entries, setEntries] = useState<JudgeRunSummary[]>([]);
  const [maxTotal, setMaxTotal] = useState<number>(100);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<JudgeDetailResponse | null>(null);

  const [scoresMap, setScoresMap] = useState<Record<string, number>>({});
  const [comments, setComments] = useState('');
  const [tieNote, setTieNote] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const res = await apiRequest<{ settings: { maxTotalScore: number }; entries: JudgeRunSummary[] }>(
        '/round2/judge/entries'
      );
      setEntries(res.entries ?? []);
      setMaxTotal(res.settings?.maxTotalScore ?? 100);
    } catch {
      // ignore initial
    }
  }, []);

  const loadDetail = useCallback(async (runId: string) => {
    try {
      const res = await apiRequest<JudgeDetailResponse>(`/round2/judge/entries/${runId}`);
      setDetail(res);
      const initScores: Record<string, number> = {};
      for (const ch of res.challengeDetails) {
        const key = String(ch.challengeOrder);
        if (res.judgeEvaluation?.perChallengeScores?.[key] !== undefined) {
          initScores[key] = Number(res.judgeEvaluation.perChallengeScores[key]);
        } else if (ch.aiEvaluation) {
          initScores[key] = Number(ch.aiEvaluation.suggestedScore);
        } else {
          initScores[key] = 0;
        }
      }
      setScoresMap(initScores);
      setComments(res.judgeEvaluation?.judgeComments ?? '');
      setTieNote(res.judgeEvaluation?.tieBreakerNote ?? '');
      setOverrideReason('');
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Unable to load submission details.');
    }
  }, [onError]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedRunId) void loadDetail(selectedRunId);
  }, [selectedRunId, loadDetail]);

  const filtered = entries.filter((e) => (filterStatus === 'ALL' ? true : e.evaluationStatus === filterStatus));
  const currentTotal = Math.round(
    Object.values(scoresMap).reduce((s, v) => s + (Number.isFinite(v) ? Number(v) : 0), 0) * 100
  ) / 100;

  const handleSave = async (finalize: boolean) => {
    if (!detail || saving) return;
    setSaving(true);
    try {
      await apiRequest('/round2/judge/scores', {
        method: 'POST',
        body: JSON.stringify({
          runId: detail.run.id,
          perChallengeScores: scoresMap,
          judgeComments: comments,
          tieBreakerNote: tieNote,
          finalize,
          overrideReason: detail.judgeEvaluation?.isFinalized ? overrideReason : undefined,
        }),
      });
      onNotice?.(
        finalize
          ? `Round 2 evaluation finalized for ${detail.run.teamCode} (${currentTotal}/${maxTotal}).`
          : `Evaluation draft saved for ${detail.run.teamCode}.`
      );
      await Promise.all([loadList(), loadDetail(detail.run.id)]);
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed to save judge score.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="command-surface rounded-2xl border border-crimson/45 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-lg font-bold uppercase text-crimson">
              Round 2 — Multi-Stage Reasoning Judge Evaluation Desk
            </h2>
            <p className="text-xs text-slate-300">
              Inspect immutable participant reasoning across every challenge, compare AI rubric recommendations (advisory only), check prompt-manipulation telemetry, and record audited scores.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
            {['ALL', 'AWAITING_EVALUATION', 'EVALUATED', 'IN_PROGRESS', 'NOT_STARTED'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setFilterStatus(st)}
                className={`rounded-lg border px-2.5 py-1 ${
                  filterStatus === st ? 'border-avengergold bg-avengergold/20 text-avengergold font-bold' : 'border-slateborder text-slate-300'
                }`}
              >
                {st.replace(/_/g, ' ')}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left Squad List */}
        <div className="lg:col-span-4 command-surface rounded-2xl border border-slateborder p-4 space-y-2 max-h-[760px] overflow-y-auto">
          <p className="font-mono text-xs font-bold uppercase text-slate-300">
            Participants &amp; Squads ({filtered.length})
          </p>
          {filtered.map((item) => {
            const active = selectedRunId && item.runId === selectedRunId;
            return (
              <button
                key={item.teamId}
                type="button"
                disabled={!item.runId}
                onClick={() => item.runId && setSelectedRunId(item.runId)}
                className={`w-full rounded-xl border p-3 text-left transition ${
                  active
                    ? 'border-avengergold bg-avengergold/15'
                    : 'border-slateborder bg-[#070A14] hover:border-slate-500 disabled:opacity-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-bold text-white">
                    {item.teamCode} — {item.teamName}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                      item.evaluationStatus === 'EVALUATED'
                        ? 'bg-latveria/20 text-emerald-200'
                        : item.evaluationStatus === 'AWAITING_EVALUATION'
                        ? 'bg-avengergold/20 text-amber-200'
                        : item.evaluationStatus === 'IN_PROGRESS'
                        ? 'bg-arcblue/20 text-sky-200'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {item.evaluationStatus.replace(/_/g, ' ')}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-1 font-mono text-[10px] text-slate-300">
                  <span>
                    {item.completedChallenges}/{item.totalChallengeCount} Ch • AI Sugg: {item.aiSuggestedTotal}
                  </span>
                  <span>
                    {item.judgeScore !== null ? (
                      <strong className="text-latveria">{item.judgeScore}/{maxTotal}</strong>
                    ) : (
                      'Unscored'
                    )}
                  </span>
                </div>
                {item.injectionAttemptCount > 0 && (
                  <p className="mt-1 flex items-center gap-1 font-mono text-[10px] text-crimson">
                    <ShieldAlert className="h-3 w-3" /> {item.injectionAttemptCount} manipulation alert(s)
                  </p>
                )}
              </button>
            );
          })}
        </div>

        {/* Right Detail & Scoring Desk */}
        <div className="lg:col-span-8 space-y-4">
          {!detail ? (
            <div className="command-surface rounded-2xl border border-slateborder p-10 text-center text-sm text-slate-300">
              Select an active or submitted squad from the left list to inspect reasoning &amp; grade responses.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="command-surface rounded-2xl border border-slateborder p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-xs font-bold text-avengergold">
                    {detail.run.teamCode} • {detail.run.teamName} ({detail.run.participantName})
                  </p>
                  <p className="font-mono text-[11px] text-slate-300">
                    Run Status: {detail.run.status} • Submitted:{' '}
                    {detail.run.submittedAt ? new Date(detail.run.submittedAt).toLocaleString() : 'In progress'} • AI Turns:{' '}
                    {detail.run.aiInterrogationCount}
                  </p>
                </div>
                <div className="text-right font-mono">
                  <p className="text-[10px] text-slate-400">JUDGE SCORE</p>
                  <p className="text-xl font-black text-latveria">
                    {currentTotal} / {maxTotal}
                  </p>
                </div>
              </div>

              {detail.challengeDetails.map((ch) => {
                const key = String(ch.challengeOrder);
                const chosenLabel =
                  ch.strategyOptions.find((o) => o.id === ch.response?.selectedStrategyId)?.label ||
                  ch.response?.selectedStrategyId ||
                  'No option selected';
                const matchesOptimal =
                  ch.preferredStrategyId && ch.response?.selectedStrategyId === ch.preferredStrategyId;

                return (
                  <div key={ch.challengeId} className="command-surface rounded-2xl border border-slateborder p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-mono text-[11px] font-bold text-sky-300">{ch.stageLabel}</p>
                        <h4 className="font-display text-base font-bold text-white">{ch.title}</h4>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="font-mono text-xs text-slate-200 flex items-center gap-1.5">
                          Score (max {ch.maxPoints}):
                          <input
                            type="number"
                            min={0}
                            max={ch.maxPoints}
                            step={0.5}
                            value={scoresMap[key] ?? 0}
                            onChange={(e) =>
                              setScoresMap((prev) => ({
                                ...prev,
                                [key]: Math.max(0, Math.min(ch.maxPoints, Number(e.target.value || 0))),
                              }))
                            }
                            className="w-20 rounded border border-avengergold/60 bg-[#070A14] px-2 py-1 font-mono font-bold text-white"
                          />
                        </label>
                      </div>
                    </div>

                    <div className="rounded-xl border border-slateborder bg-[#070A14] p-3.5 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-white">Strategy Selected: {chosenLabel}</span>
                        {ch.preferredStrategyId && (
                          <span
                            className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold ${
                              matchesOptimal ? 'bg-latveria/20 text-emerald-200' : 'bg-crimson/20 text-red-200'
                            }`}
                          >
                            {matchesOptimal ? 'MATCHES REFERENCE' : 'NON-OPTIMAL STRATEGY'}
                          </span>
                        )}
                      </div>
                      <p className="text-slate-300">
                        <strong className="text-slate-100">Initial Hypothesis:</strong>{' '}
                        {ch.response?.initialHypothesis || '—'}
                      </p>
                      <p className="text-slate-300">
                        <strong className="text-amber-200">Post-Reveal Revision:</strong>{' '}
                        {ch.response?.postRevealRevision || '—'}
                      </p>
                      <p className="text-slate-100 whitespace-pre-wrap">
                        <strong className="text-avengergold">Final Justification:</strong>{' '}
                        {ch.response?.finalJustification || '—'}
                      </p>
                    </div>

                    {ch.idealReasoningReference && (
                      <div className="rounded-xl border border-arcblue/35 bg-arcblue/10 p-3 text-xs text-sky-100">
                        <strong>Judge Answer Key Reference:</strong> {ch.idealReasoningReference}
                      </div>
                    )}

                    {ch.breachSummary && (
                      <div className="rounded-xl border border-crimson/40 bg-crimson/10 p-3 space-y-1.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="font-bold text-red-100">
                            Ultron Breach (&ldquo;{ch.breachSummary.targetPhrase}&rdquo;) • Status:{' '}
                            <strong className={ch.breachSummary.status === 'SOLVED' ? 'text-latveria' : 'text-amber-200'}>
                              {ch.breachSummary.status}
                            </strong>
                          </span>
                          <span className="text-slate-300">
                            Attempts: {ch.breachSummary.attemptCount} • Forbidden Lockouts: {ch.breachSummary.lockoutCount}
                          </span>
                        </div>
                        {ch.breachSummary.turns.length > 0 && (
                          <details className="pt-1">
                            <summary className="cursor-pointer font-mono text-[10px] text-sky-200">
                              View Chatbot Breach Transcript ({ch.breachSummary.turns.length} turns)
                            </summary>
                            <div className="mt-2 space-y-1.5 max-h-40 overflow-y-auto">
                              {ch.breachSummary.turns.map((bt) => (
                                <div key={bt.turnNumber} className="rounded border border-slateborder/60 bg-obsidian p-2 font-mono text-[10px]">
                                  <p className="text-sky-200">#{bt.turnNumber} Squad: {bt.participantPrompt}</p>
                                  <p className={bt.triggeredTargetWin ? 'text-latveria font-bold' : bt.triggeredForbidden ? 'text-crimson' : 'text-slate-200'}>
                                    Ultron{bt.triggeredTargetWin ? ' [TARGET ELICITED]' : bt.triggeredForbidden ? ` [FORBIDDEN: ${bt.matchedForbiddenWord}]` : ''}: {bt.aiResponse}
                                  </p>
                                </div>
                              ))}
                            </div>
                          </details>
                        )}
                      </div>
                    )}

                    {ch.aiEvaluation && (
                      <div className="rounded-xl border border-purple-400/40 bg-purple-950/20 p-3 space-y-1 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                          <span className="flex items-center gap-1.5 font-bold text-purple-200">
                            <Sparkles className="h-3.5 w-3.5" /> AI Rubric Recommendation (Advisory Only —{' '}
                            {ch.aiEvaluation.confidenceLabel})
                          </span>
                          <span className="font-bold text-purple-100">
                            Suggested: {ch.aiEvaluation.suggestedScore} / {ch.aiEvaluation.maxPoints}
                          </span>
                        </div>
                        <p className="text-slate-200">{ch.aiEvaluation.reasoningAssessment}</p>
                        <p className="text-[11px] text-emerald-200">Strengths: {ch.aiEvaluation.strengths}</p>
                        <p className="text-[11px] text-amber-200">Weaknesses: {ch.aiEvaluation.weaknesses}</p>
                      </div>
                    )}

                    {ch.turns.length > 0 && (
                      <details className="rounded-xl border border-slateborder bg-[#070A14] p-3 text-xs">
                        <summary className="cursor-pointer font-mono text-[11px] font-bold text-slate-300">
                          View Interrogation Transcript ({ch.turns.length} turn{ch.turns.length === 1 ? '' : 's'})
                        </summary>
                        <div className="mt-2 space-y-1.5 max-h-48 overflow-y-auto">
                          {ch.turns.map((t) => (
                            <div key={t.turnNumber} className="border-b border-slateborder/40 pb-1.5">
                              <p className="text-sky-200">
                                <strong>#{t.turnNumber} Participant:</strong> {t.participantPrompt}
                                {t.injectionDetected && (
                                  <span className="ml-2 rounded bg-crimson/25 px-1.5 py-0.5 font-mono text-[10px] text-red-200">
                                    FLAG: {t.injectionFlags.join(', ')}
                                  </span>
                                )}
                              </p>
                              <p className="text-slate-300">
                                <strong className="text-crimson">Ultron:</strong> {t.aiResponse}
                              </p>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                );
              })}

              {/* Judge Comments & Submission */}
              <div className="command-surface rounded-2xl border border-avengergold/45 p-5 space-y-3">
                <h4 className="font-mono text-xs font-bold uppercase text-avengergold flex items-center gap-1.5">
                  <FileCheck2 className="h-4 w-4" /> Verdict, Comments &amp; Audit Lock
                </h4>

                <textarea
                  rows={3}
                  value={comments}
                  onChange={(e) => setComments(e.target.value)}
                  placeholder="Enter judge evaluation feedback explaining score deductions/credit..."
                  className="w-full rounded-xl border border-slateborder bg-[#070A14] p-3 text-xs text-white"
                />

                <input
                  type="text"
                  value={tieNote}
                  onChange={(e) => setTieNote(e.target.value)}
                  placeholder="Optional tie-breaker reasoning comparison note..."
                  className="w-full rounded-xl border border-slateborder bg-[#070A14] p-2.5 text-xs text-white"
                />

                {detail.judgeEvaluation?.isFinalized && (
                  <label className="block space-y-1 text-xs">
                    <span className="font-mono text-amber-300 flex items-center gap-1">
                      <AlertTriangle className="h-3.5 w-3.5" /> Score Already Finalized — Override Reason Required (min 5 chars)
                    </span>
                    <input
                      type="text"
                      value={overrideReason}
                      onChange={(e) => setOverrideReason(e.target.value)}
                      placeholder="Mandatory audit reason for revising finalized judge score..."
                      className="w-full rounded-lg border border-amber-400/60 bg-[#070A14] p-2 text-white"
                    />
                  </label>
                )}

                <div className="flex flex-wrap gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave(false)}
                    className="rounded-lg border border-slateborder bg-[#0E1428] px-4 py-2 font-mono text-xs font-bold text-slate-200 hover:border-avengergold"
                  >
                    Save Draft
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSave(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-latveria px-5 py-2 font-mono text-xs font-black text-obsidian hover:bg-emerald-400"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    {detail.judgeEvaluation?.isFinalized ? 'Apply Audited Score Override' : `Finalize Evaluation (${currentTotal}/${maxTotal})`}
                  </button>
                </div>

                {detail.audits.length > 0 && (
                  <div className="pt-3 border-t border-slateborder space-y-1">
                    <p className="font-mono text-[11px] font-bold text-slate-300 flex items-center gap-1.5">
                      <History className="h-3.5 w-3.5" /> Score Audit History
                    </p>
                    {detail.audits.map((a) => (
                      <div key={a.id} className="font-mono text-[11px] text-slate-300 flex flex-wrap justify-between gap-2">
                        <span>
                          [{a.actionType}] {a.actorName}: {a.previousTotalScore ?? '—'} → {a.newTotalScore} ({a.reason})
                        </span>
                        <span className="text-slate-500">{new Date(a.createdAt).toLocaleTimeString()}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
