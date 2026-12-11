import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileCheck2, History, Lock, Sparkles } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

export const Round3JudgeConsole: React.FC<{ onNotice?: (m: string) => void; onError?: (e: string) => void }> = ({
  onNotice,
  onError,
}) => {
  const [list, setList] = useState<any[]>([]);
  const [dossierSummary, setDossierSummary] = useState<{ totalImages: number; maxClassificationScore: number; submissions: any[] } | null>(null);
  const [viewMode, setViewMode] = useState<'BUREAU' | 'TRIAGE'>('BUREAU');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [freeScores, setFreeScores] = useState<Record<string, number>>({});
  const [comments, setComments] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [saving, setSaving] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const [res, dosRes] = await Promise.all([
        apiRequest<{ submissions: any[] }>('/round3/judge/bureau/submissions'),
        apiRequest<{ totalImages: number; maxClassificationScore: number; submissions: any[] }>('/round3/judge/dossier-summary').catch(() => null),
      ]);
      setList(res.submissions ?? []);
      if (dosRes) setDossierSummary(dosRes);
    } catch {
      // ignore initial
    }
  }, []);

  const loadDetail = useCallback(async (id: string) => {
    try {
      const res = await apiRequest<any>(`/round3/judge/bureau/submissions/${id}`);
      setDetail(res);
      const sub = res.submission;
      const init: Record<string, number> = {};
      if (sub.judgeScores) {
        for (const [k, v] of Object.entries(sub.judgeScores)) init[k] = Number(v);
      } else if (sub.aiProvisional?.criteria) {
        for (const c of sub.aiProvisional.criteria) init[c.criterionId] = Number(c.suggestedScore ?? 0);
      }
      setFreeScores(init);
      setComments(sub.judgeComments ?? '');
      setOverrideReason('');
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Unable to load submission detail.');
    }
  }, [onError]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  const detTotal = Number(detail?.submission?.deterministicScore ?? 0);
  const freeTotal = Math.round(Object.values(freeScores).reduce((s, v) => s + (Number.isFinite(v) ? Number(v) : 0), 0) * 100) / 100;
  const projectedGrand = Math.min(100, Math.round((detTotal + freeTotal) * 100) / 100);

  const handleSave = async () => {
    if (!detail || saving) return;
    setSaving(true);
    try {
      await apiRequest(`/round3/judge/bureau/submissions/${detail.submission.submissionId}/score`, {
        method: 'POST',
        body: JSON.stringify({
          expectedJudgeVersion: detail.submission.judgeVersion,
          freeTextScores: freeScores,
          judgeComments: comments,
          overrideReason: detail.submission.finalizedAt ? overrideReason : undefined,
        }),
      });
      onNotice?.(`Round 3 evaluation saved (${projectedGrand}/100) for ${detail.submission.teamCode}.`);
      await Promise.all([loadList(), loadDetail(detail.submission.submissionId)]);
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed to save judge score.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="command-surface rounded-2xl border border-purple-400/50 p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold uppercase text-purple-200">
            Round 3 — Avengers Intelligence Bureau Judge Evaluation Desk
          </h2>
          <p className="text-xs text-slate-300 mt-1">
            Review both Part I (10-Image Triage classifications, 40 pts auto-graded) and Part II (Cases 1–5 Overlay &amp; Bureau Forensics, 100 pts).
          </p>
        </div>
        <div className="flex rounded-lg border border-slateborder bg-[#070A14] p-1 font-mono text-xs">
          <button
            type="button"
            onClick={() => setViewMode('BUREAU')}
            className={`rounded px-3 py-1 font-bold ${viewMode === 'BUREAU' ? 'bg-purple-500 text-white' : 'text-slate-300'}`}
          >
            Part II: Cases 1–5 Overlay ({list.length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('TRIAGE')}
            className={`rounded px-3 py-1 font-bold ${viewMode === 'TRIAGE' ? 'bg-avengergold text-obsidian' : 'text-slate-300'}`}
          >
            Part I: 10-Image Triage ({dossierSummary?.submissions.length ?? 0})
          </button>
        </div>
      </div>

      {viewMode === 'TRIAGE' && (
        <div className="command-surface rounded-2xl border border-avengergold/45 p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono font-bold text-avengergold">
              PART I — 10-IMAGE AUTHENTIC vs COMPROMISED TRIAGE ({dossierSummary?.totalImages ?? 0} Active Records • Max {dossierSummary?.maxClassificationScore ?? 40} Pts)
            </span>
          </div>
          {!dossierSummary || dossierSummary.submissions.length === 0 ? (
            <p className="text-slate-300">No squads have saved 10-image triage classifications yet.</p>
          ) : (
            <div className="space-y-3">
              {dossierSummary.submissions.map((sub) => (
                <details key={sub.submissionId} className="rounded-xl border border-slateborder bg-[#070A14] p-3.5 space-y-2">
                  <summary className="cursor-pointer flex flex-wrap items-center justify-between gap-2 font-mono font-bold">
                    <span className="text-white">{sub.teamCode} — {sub.teamName} ({sub.status})</span>
                    <span className="text-latveria">
                      {sub.correctCount}/{sub.answeredCount} Accurate ({sub.earnedClassificationPts}/{dossierSummary.maxClassificationScore} pts)
                    </span>
                  </summary>
                  <div className="pt-2 grid gap-2 sm:grid-cols-2">
                    {sub.items.map((it: any) => (
                      <div key={it.imageId} className={`rounded border p-2.5 space-y-1 ${it.isCorrect ? 'border-latveria/50 bg-latveria/10' : 'border-crimson/50 bg-crimson/10'}`}>
                        <div className="flex justify-between font-mono font-bold">
                          <span>{it.displayCode}: Squad picked {it.selectedClassification}</span>
                          <span>Key: {it.correctClassification} ({it.earnedPts}/{it.maxPts})</span>
                        </div>
                        {it.canonicalDescription && <p className="text-slate-300">Judge Note: {it.canonicalDescription}</p>}
                        {it.anomalyDescription && <p className="text-sky-200">Squad Note: {it.anomalyDescription}</p>}
                      </div>
                    ))}
                  </div>
                </details>
              ))}
            </div>
          )}
        </div>
      )}

      {viewMode === 'BUREAU' && <div className="grid gap-4 lg:grid-cols-12">
        <div className="lg:col-span-4 command-surface rounded-2xl border border-slateborder p-4 space-y-2 max-h-[760px] overflow-y-auto">
          <p className="font-mono text-xs font-bold text-slate-300">SUBMISSIONS ({list.length})</p>
          {list.map((s) => (
            <button
              key={s.submissionId}
              type="button"
              onClick={() => setSelectedId(s.submissionId)}
              className={`w-full rounded-xl border p-3 text-left text-xs transition ${
                selectedId === s.submissionId ? 'border-avengergold bg-avengergold/15' : 'border-slateborder bg-[#070A14]'
              }`}
            >
              <div className="flex justify-between font-mono font-bold">
                <span className="text-white">{s.teamCode} — {s.teamName}</span>
                <span className={s.submissionType === 'AUTO_SUBMITTED_PARTIAL' ? 'text-amber-300' : 'text-emerald-300'}>
                  {s.submissionType === 'AUTO_SUBMITTED_PARTIAL' ? 'PARTIAL AUTO' : 'OFFICIAL'}
                </span>
              </div>
              <div className="mt-1 flex justify-between font-mono text-[10px] text-slate-300">
                <span>Layer A: {s.deterministicScore}/52 • AI: {s.aiGradingStatus}</span>
                <strong className="text-avengergold">
                  {s.finalTotalScore !== null ? `${s.finalTotalScore}/100` : 'Unconfirmed'}
                </strong>
              </div>
            </button>
          ))}
        </div>

        <div className="lg:col-span-8 space-y-4">
          {!detail ? (
            <div className="command-surface rounded-2xl border border-slateborder p-10 text-center text-xs text-slate-300">
              Select a submission from the left queue to inspect answers, evidence citations, AI grading status, and confirm scores.
            </div>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="command-surface rounded-2xl border border-slateborder p-5 flex flex-wrap justify-between gap-3">
                <div>
                  <p className="font-mono font-bold text-avengergold">
                    {detail.submission.teamCode} • {detail.submission.receiptCode} ({detail.submission.submissionType})
                  </p>
                  <p className="font-mono text-[11px] text-slate-300">
                    Submitted: {new Date(detail.submission.serverReceivedAt).toLocaleString()} • AI Job: {detail.submission.aiGradingStatus} • Lock Ver: v{detail.submission.judgeVersion}
                  </p>
                </div>
                <div className="text-right font-mono">
                  <p className="text-[10px] text-slate-400">DET ({detTotal}/52) + JUDGE ({freeTotal}/48)</p>
                  <p className="text-xl font-black text-latveria">{projectedGrand} / 100</p>
                </div>
              </div>

              {detail.submission.snapshot?.incompleteFields?.length > 0 && (
                <div className="rounded-xl border border-amber-400/60 bg-amber-500/10 p-3 font-mono text-amber-100">
                  Incomplete Fields Marked at Lock: {detail.submission.snapshot.incompleteFields.join(', ')}
                </div>
              )}

              {/* Layer A Breakdown Summary */}
              <div className="command-surface rounded-2xl border border-slateborder p-4 space-y-2">
                <p className="font-mono font-bold text-sky-300">LAYER A — DETERMINISTIC BREAKDOWN ({detTotal} / 52)</p>
                <div className="grid gap-2 sm:grid-cols-5 font-mono text-[11px]">
                  {[1, 2, 3, 4, 5].map((n) => {
                    const b = detail.submission.deterministicBreakdown?.[`case${n}`] ?? {};
                    return (
                      <div key={n} className="rounded border border-slateborder bg-[#070A14] p-2">
                        <p className="text-slate-400">Case {n}</p>
                        <p className="font-bold text-white">{b.subtotalDeterministic ?? 0} / {b.maxDeterministic ?? 0}</p>
                        {n === 3 && <p className="text-[10px] text-sky-300">{b.correctPairs ?? 0}/15 pairs</p>}
                        {n === 5 && <p className="text-[10px] text-emerald-300">{b.validDistinctRefCount ?? 0} valid refs</p>}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Layer B Criteria (AI Suggestion + Judge Score Controls) */}
              <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-3">
                <div className="flex items-center justify-between font-mono font-bold text-purple-200">
                  <span className="flex items-center gap-1.5"><Sparkles className="h-4 w-4" /> LAYER B — REASONING CRITERIA (PROVISIONAL AI + JUDGE)</span>
                  <span className="text-[11px] text-slate-300">Provider: {detail.submission.aiProvisional?.providerUsed ?? detail.submission.aiGradingStatus}</span>
                </div>

                {(detail.submission.aiProvisional?.criteria ?? [
                  { criterionId: 'c1_explanation', label: 'Case 1: Explanation', maxScore: 3, relevantParticipantText: detail.submission.snapshot?.case1?.explanation || '' },
                  { criterionId: 'c1_rendering', label: 'Case 1: Crop/Scale/Compression', maxScore: 2, relevantParticipantText: detail.submission.snapshot?.case1?.renderingDistinction || '' },
                  { criterionId: 'c2_justification', label: 'Case 2: Justification', maxScore: 3, relevantParticipantText: detail.submission.snapshot?.case2?.justification || '' },
                  { criterionId: 'c3_semantics', label: 'Case 3: Semantics', maxScore: 3, relevantParticipantText: detail.submission.snapshot?.case3?.timestampSemantics || '' },
                  { criterionId: 'c3_reasoning', label: 'Case 3: Reasoning', maxScore: 4, relevantParticipantText: detail.submission.snapshot?.case3?.reasoning || '' },
                  { criterionId: 'c4_coexistence', label: 'Case 4: Coexistence', maxScore: 5, relevantParticipantText: detail.submission.snapshot?.case4?.coexistenceAnalysis || '' },
                  { criterionId: 'c4_reasoning', label: 'Case 4: Reasoning', maxScore: 4, relevantParticipantText: detail.submission.snapshot?.case4?.reasoning || '' },
                  { criterionId: 'c5_conclusion', label: 'Case 5: Conclusion', maxScore: 6, relevantParticipantText: detail.submission.snapshot?.case5?.overallConclusion || '' },
                  { criterionId: 'c5_crossCase', label: 'Case 5: Cross-Case Links', maxScore: 6, relevantParticipantText: detail.submission.snapshot?.case5?.crossCaseConnections || '' },
                  { criterionId: 'c5_uncertainties', label: 'Case 5: Uncertainties', maxScore: 4, relevantParticipantText: detail.submission.snapshot?.case5?.remainingUncertainties || '' },
                  { criterionId: 'c5_consistency', label: 'Case 5: Consistency', maxScore: 4, relevantParticipantText: detail.submission.snapshot?.case5?.reconstructedSequence || '' },
                  { criterionId: 'c5_justification', label: 'Case 5: Confidence Justification', maxScore: 4, relevantParticipantText: detail.submission.snapshot?.case5?.confidenceJustification || '' },
                ]).map((crit: any) => (
                  <div key={crit.criterionId} className="rounded-xl border border-slateborder bg-[#070A14] p-3 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-bold text-white">{crit.label}</span>
                      <div className="flex items-center gap-2 font-mono">
                        {crit.suggestedScore !== undefined && (
                          <span className="text-[11px] text-purple-300">AI Sugg: {crit.suggestedScore}/{crit.maxScore}</span>
                        )}
                        <input
                          type="number"
                          min={0}
                          max={crit.maxScore}
                          step={0.5}
                          value={freeScores[crit.criterionId] ?? 0}
                          onChange={(e) =>
                            setFreeScores((p) => ({
                              ...p,
                              [crit.criterionId]: Math.max(0, Math.min(crit.maxScore, Number(e.target.value || 0))),
                            }))
                          }
                          className="w-20 rounded border border-avengergold/60 bg-slatecard px-2 py-1 font-bold text-white"
                        />
                        <span className="text-slate-400">/ {crit.maxScore}</span>
                      </div>
                    </div>
                    <p className="text-slate-200 whitespace-pre-wrap">{crit.relevantParticipantText || '(empty)'}</p>
                    {crit.explanation && <p className="text-[11px] text-slate-400">AI Note: {crit.explanation}</p>}
                  </div>
                ))}

                <textarea
                  rows={2}
                  value={comments}
                  onChange={(e) => setComments(e.target.value)}
                  placeholder="Judge comments..."
                  className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white"
                />

                {detail.submission.finalizedAt && (
                  <input
                    type="text"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder="Mandatory override reason (min 5 chars)..."
                    className="w-full rounded border border-amber-400 bg-[#070A14] p-2.5 text-white"
                  />
                )}

                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSave()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-latveria px-5 py-2.5 font-mono font-black text-obsidian hover:bg-emerald-400"
                >
                  <Lock className="h-3.5 w-3.5" />
                  {detail.submission.finalizedAt ? 'Override Evaluation' : `Confirm Evaluation (${projectedGrand}/100)`}
                </button>

                {detail.audits?.length > 0 && (
                  <div className="pt-3 border-t border-slateborder space-y-1 font-mono text-[11px] text-slate-300">
                    <p className="font-bold flex items-center gap-1"><History className="h-3.5 w-3.5" /> Audit History</p>
                    {detail.audits.map((a: any) => (
                      <div key={a.id}>[{a.action_type}] {a.actor_name}: {a.previous_total_score ?? '—'} → {a.new_total_score} ({a.reason})</div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>}
    </div>
  );
};
