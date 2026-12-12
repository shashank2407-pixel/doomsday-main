import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Eye, FileText, History, Lock, Sparkles } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

export const Round3JudgeConsole: React.FC<{ onNotice?: (m: string) => void; onError?: (e: string) => void }> = ({
  onNotice,
  onError,
}) => {
  const [list, setList] = useState<any[]>([]);
  const [dossierSummary, setDossierSummary] = useState<{ totalImages: number; maxClassificationScore: number; submissions: any[] } | null>(null);
  const [viewMode, setViewMode] = useState<'BUREAU' | 'TRIAGE'>('BUREAU');
  const [queueFilter, setQueueFilter] = useState<'ALL' | 'NOT_EVALUATED' | 'EVALUATED'>('ALL');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<any | null>(null);
  const [case1Marks, setCase1Marks] = useState<number>(0);
  const [comments, setComments] = useState('');
  const [overrideReason, setOverrideReason] = useState('');
  const [editingEvaluated, setEditingEvaluated] = useState(false);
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
      const existingMarks = sub.judgeScores?.c1_explanation;
      const aiCrit = Array.isArray(sub.aiProvisional?.criteria)
        ? sub.aiProvisional.criteria.find((c: any) => c.criterionId === 'c1_explanation')
        : null;
      if (existingMarks !== undefined && existingMarks !== null) {
        setCase1Marks(Number(existingMarks));
      } else if (aiCrit?.suggestedScore !== undefined && aiCrit?.suggestedScore !== null) {
        setCase1Marks(Number(aiCrit.suggestedScore));
      } else {
        setCase1Marks(0);
      }
      setComments(sub.judgeComments ?? '');
      setOverrideReason('');
      setEditingEvaluated(false);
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
  const cleanCase1Marks = Math.max(0, Math.min(25, Number.isFinite(case1Marks) ? case1Marks : 0));
  const projectedGrand = Math.min(100, Math.round((detTotal + cleanCase1Marks) * 100) / 100);

  const handleSave = async () => {
    if (!detail || saving) return;
    if (detail.submission.finalizedAt && overrideReason.trim().length < 5) {
      onError?.('Provide an update reason (minimum 5 characters) before saving revised Case 1 marks.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/round3/judge/bureau/submissions/${detail.submission.submissionId}/score`, {
        method: 'POST',
        body: JSON.stringify({
          expectedJudgeVersion: detail.submission.judgeVersion,
          freeTextScores: { c1_explanation: cleanCase1Marks },
          judgeComments: comments,
          overrideReason: detail.submission.finalizedAt ? overrideReason : undefined,
        }),
      });
      onNotice?.(
        `Saved Case 1 Technical Explanation score (${cleanCase1Marks}/25 • Total ${projectedGrand}/100) for ${detail.submission.teamCode}.`
      );
      await Promise.all([loadList(), loadDetail(detail.submission.submissionId)]);
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed to save judge score.');
    } finally {
      setSaving(false);
    }
  };

  const pendingCount = list.filter((s) => !s.finalizedAt).length;
  const evaluatedCount = list.filter((s) => Boolean(s.finalizedAt)).length;
  const filteredList = list.filter((s) => {
    if (queueFilter === 'NOT_EVALUATED') return !s.finalizedAt;
    if (queueFilter === 'EVALUATED') return Boolean(s.finalizedAt);
    return true;
  });

  const sub = detail?.submission;
  const aiCrit = Array.isArray(sub?.aiProvisional?.criteria)
    ? sub.aiProvisional.criteria.find((c: any) => c.criterionId === 'c1_explanation')
    : null;
  const fullExplanationText = String(
    sub?.case1TechnicalExplanation ||
      sub?.snapshot?.case1?.technicalExplanation ||
      sub?.snapshot?.case1?.explanation ||
      aiCrit?.relevantParticipantText ||
      ''
  ).trim();
  const isAlreadyEvaluated = Boolean(sub?.finalizedAt);
  const marksLockedReadOnly = isAlreadyEvaluated && !editingEvaluated;

  return (
    <div className="space-y-4">
      <div className="command-surface rounded-2xl border border-purple-400/50 p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-lg font-bold uppercase text-purple-200">
            Round 3 — Avengers Intelligence Bureau Judge Evaluation Desk
          </h2>
          <p className="text-xs text-slate-300 mt-1">
            Review each team&apos;s submitted <strong>Case 1 Technical Explanation (0–25 marks)</strong> alongside forensic evidence. The 6-Image Triage &amp; Cases 2–4 (75 marks) are auto-scored.
          </p>
        </div>
        <div className="flex rounded-lg border border-slateborder bg-[#070A14] p-1 font-mono text-xs">
          <button
            type="button"
            onClick={() => setViewMode('BUREAU')}
            className={`rounded px-3 py-1 font-bold ${viewMode === 'BUREAU' ? 'bg-purple-500 text-white' : 'text-slate-300'}`}
          >
            Case 1 Technical Judging ({pendingCount} Pending)
          </button>
          <button
            type="button"
            onClick={() => setViewMode('TRIAGE')}
            className={`rounded px-3 py-1 font-bold ${viewMode === 'TRIAGE' ? 'bg-avengergold text-obsidian' : 'text-slate-300'}`}
          >
            6-Image Triage ({dossierSummary?.submissions.length ?? 0})
          </button>
        </div>
      </div>

      {viewMode === 'TRIAGE' && (
        <div className="command-surface rounded-2xl border border-avengergold/45 p-5 space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono font-bold text-avengergold">
              6-IMAGE AUTHENTIC vs COMPROMISED TRIAGE ({dossierSummary?.totalImages ?? 6} Active Records • Max {dossierSummary?.maxClassificationScore ?? 30} Pts)
            </span>
          </div>
          {!dossierSummary || dossierSummary.submissions.length === 0 ? (
            <p className="text-slate-300">No squads have saved 6-image triage classifications yet.</p>
          ) : (
            <div className="space-y-3">
              {dossierSummary.submissions.map((tSub) => (
                <details key={tSub.submissionId} className="rounded-xl border border-slateborder bg-[#070A14] p-3.5 space-y-2">
                  <summary className="cursor-pointer flex flex-wrap items-center justify-between gap-2 font-mono font-bold">
                    <span className="text-white">{tSub.teamCode} — {tSub.teamName} ({tSub.status})</span>
                    <span className="text-latveria">
                      {tSub.correctCount}/{tSub.answeredCount} Accurate ({tSub.earnedClassificationPts}/{dossierSummary.maxClassificationScore} pts)
                    </span>
                  </summary>
                  <div className="pt-2 grid gap-2 sm:grid-cols-2">
                    {tSub.items.map((it: any) => (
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

      {viewMode === 'BUREAU' && (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Left Team Queue */}
          <div className="lg:col-span-4 command-surface rounded-2xl border border-slateborder p-4 space-y-3 max-h-[820px] overflow-y-auto">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-xs font-bold text-slate-300">TEAMS ({list.length})</p>
              <div className="flex gap-1 font-mono text-[10px]">
                {([
                  { key: 'ALL', label: `All (${list.length})` },
                  { key: 'NOT_EVALUATED', label: `Pending (${pendingCount})` },
                  { key: 'EVALUATED', label: `Graded (${evaluatedCount})` },
                ] as const).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setQueueFilter(f.key)}
                    className={`rounded border px-2 py-0.5 font-bold ${
                      queueFilter === f.key ? 'border-avengergold bg-avengergold/20 text-avengergold' : 'border-slateborder text-slate-400'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredList.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">No submissions matching filter.</p>
            ) : (
              filteredList.map((s) => (
                <button
                  key={s.submissionId}
                  type="button"
                  onClick={() => setSelectedId(s.submissionId)}
                  className={`w-full rounded-xl border p-3 text-left text-xs transition space-y-1 ${
                    selectedId === s.submissionId ? 'border-avengergold bg-avengergold/15' : 'border-slateborder bg-[#070A14] hover:border-slate-500'
                  }`}
                >
                  <div className="flex justify-between items-center font-mono font-bold">
                    <span className="text-white">{s.teamCode} — {s.teamName}</span>
                    <span className={s.finalizedAt ? 'text-latveria' : 'text-amber-300'}>
                      {s.finalizedAt ? 'EVALUATED ✓' : 'NOT EVALUATED'}
                    </span>
                  </div>
                  <div className="flex justify-between font-mono text-[10px] text-slate-300">
                    <span>Auto Cases 2–4: {s.deterministicScore}/75</span>
                    <strong className="text-avengergold">
                      {s.case1JudgeScore !== null ? `C1: ${s.case1JudgeScore}/25 • Total ${s.finalTotalScore}/100` : 'C1 Marks: — / 25'}
                    </strong>
                  </div>
                  {s.explanationPreview ? (
                    <p className="text-[11px] text-slate-400 line-clamp-2">{s.explanationPreview}</p>
                  ) : (
                    <p className="text-[11px] italic text-crimson/80">No Case 1 explanation text submitted.</p>
                  )}
                </button>
              ))
            )}
          </div>

          {/* Right Inspection & 25-Mark Evaluation Panel */}
          <div className="lg:col-span-8 space-y-4">
            {!sub ? (
              <div className="command-surface rounded-2xl border border-slateborder p-10 text-center text-xs text-slate-300">
                Select a participating team on the left to inspect their complete Case 1 Technical Explanation, supporting forensic stills, submitted answers, and assign marks out of 25.
              </div>
            ) : (
              <div className="space-y-4 text-xs">
                {/* Team & Submission Header */}
                <div className="command-surface rounded-2xl border border-slateborder p-5 flex flex-wrap justify-between gap-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono">
                      <span className="font-bold text-avengergold text-sm">{sub.teamCode} — {sub.teamName}</span>
                      <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${
                        isAlreadyEvaluated
                          ? 'border-latveria/60 bg-latveria/15 text-emerald-200'
                          : 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                      }`}>
                        {isAlreadyEvaluated ? `EVALUATED (${sub.judgeScores?.c1_explanation ?? cleanCase1Marks}/25)` : 'NOT YET EVALUATED'}
                      </span>
                    </div>
                    <p className="font-mono text-[11px] text-slate-300">
                      Submitter: {sub.submitterName} • Receipt: {sub.receiptCode} ({sub.submissionType}) • Received: {new Date(sub.serverReceivedAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="text-right font-mono">
                    <p className="text-[10px] text-slate-400">AUTO CASES 2–4 ({detTotal}/75) + CASE 1 ({cleanCase1Marks}/25)</p>
                    <p className="text-xl font-black text-latveria">{projectedGrand} / 100</p>
                  </div>
                </div>

                {sub.snapshot?.incompleteFields?.length > 0 && (
                  <div className="rounded-xl border border-amber-400/60 bg-amber-500/10 p-3 font-mono text-amber-100">
                    Incomplete Fields at Submission: {sub.snapshot.incompleteFields.join(', ')}
                  </div>
                )}

                {/* Dedicated Case 1 Evidence + Technical Explanation + 25-Mark Allocation */}
                <div className="command-surface rounded-2xl border-2 border-purple-400/55 p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-mono text-sm font-bold text-purple-200">
                      <FileText className="h-4 w-4 text-avengergold" /> CASE 1 — TECHNICAL EXPLANATION EVALUATION (0–25 MARKS)
                    </span>
                    <span className="font-mono text-[11px] text-slate-300">
                      Provisional AI Status: {sub.aiGradingStatus}
                    </span>
                  </div>

                  {/* Case 1 Visual Reference Stills for Judge Verification */}
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    {(['EV-1A', 'EV-1B', 'EV-1DIFF'] as const).map((code) => (
                      <div key={code} className="rounded-lg border border-slateborder bg-[#070A14] p-2 space-y-1">
                        <p className="font-mono text-[10px] font-bold text-arcblue flex items-center gap-1">
                          <Eye className="h-3 w-3" /> {code === 'EV-1A' ? 'EV-1A (Baseline)' : code === 'EV-1B' ? 'EV-1B (Suspect)' : 'EV-1DIFF (Pixel Delta)'}
                        </p>
                        <img
                          src={`/api/v1/round3/bureau/assets/${code}`}
                          alt={code}
                          className="h-28 w-full rounded object-contain bg-black"
                        />
                      </div>
                    ))}
                  </div>

                  {/* Reference Rubric Guide */}
                  {sub.case1IdealExplanation && (
                    <div className="rounded-xl border border-arcblue/40 bg-arcblue/10 p-3 space-y-2">
                      <p className="font-mono text-[10px] font-bold uppercase text-arcblue">Reference Evaluation Criteria (25 Marks)</p>
                      <p className="text-slate-200 leading-relaxed">{sub.case1IdealExplanation}</p>
                      {sub.case1JudgeRubric && (
                        <details className="rounded border border-slateborder/70 bg-[#070A14] p-2.5 text-[11px] space-y-2">
                          <summary className="cursor-pointer font-mono font-bold text-avengergold">
                            Open Detailed Case 1 Judge Rubric (Expected Observations, Levels &amp; Examples)
                          </summary>
                          <div className="pt-2 space-y-2 text-slate-200">
                            <div>
                              <p className="font-mono text-[10px] font-bold text-latveria">Expected Visual Observations:</p>
                              <ul className="list-disc pl-4 space-y-0.5">
                                {(sub.case1JudgeRubric.expectedObservations ?? []).map((obs: string, idx: number) => (
                                  <li key={idx}>{obs}</li>
                                ))}
                              </ul>
                            </div>
                            <div className="grid gap-2 md:grid-cols-3">
                              <div className="rounded border border-slateborder p-2"><strong className="text-amber-300">Minimum:</strong> {sub.case1JudgeRubric.minimumReasoning}</div>
                              <div className="rounded border border-slateborder p-2"><strong className="text-sky-300">Strong:</strong> {sub.case1JudgeRubric.strongReasoning}</div>
                              <div className="rounded border border-slateborder p-2"><strong className="text-latveria">Excellent:</strong> {sub.case1JudgeRubric.excellentReasoning}</div>
                            </div>
                            <div>
                              <p className="font-mono text-[10px] font-bold text-crimson">Common Mistakes:</p>
                              <ul className="list-disc pl-4 space-y-0.5 text-red-100/90">
                                {(sub.case1JudgeRubric.commonMistakes ?? []).map((m: string, idx: number) => (
                                  <li key={idx}>{m}</li>
                                ))}
                              </ul>
                            </div>
                            <div className="grid gap-2 md:grid-cols-3 text-[10px]">
                              <div className="rounded border border-latveria/40 bg-latveria/5 p-2"><strong className="text-latveria">Full Credit:</strong> {sub.case1JudgeRubric.fullCreditExample}</div>
                              <div className="rounded border border-amber-400/40 bg-amber-500/5 p-2"><strong className="text-amber-300">Partial Credit:</strong> {sub.case1JudgeRubric.partialCreditExample}</div>
                              <div className="rounded border border-crimson/40 bg-crimson/5 p-2"><strong className="text-crimson">Zero Credit:</strong> {sub.case1JudgeRubric.zeroCreditExample}</div>
                            </div>
                          </div>
                        </details>
                      )}
                    </div>
                  )}

                  {/* Complete Submitted Technical Explanation */}
                  <div className="rounded-xl border border-avengergold/45 bg-[#070A14] p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                      <span className="font-bold text-avengergold">TEAM&apos;S SUBMITTED CASE 1 RESPONSE</span>
                      <div className="flex items-center gap-3">
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${
                          sub.case1CompromisedImage === 'EV-1B'
                            ? 'border-latveria/60 bg-latveria/15 text-emerald-200'
                            : 'border-slateborder text-slate-300'
                        }`}>
                          Q1.1 Pick: {sub.case1CompromisedImage || 'Not selected'}
                        </span>
                        <span className="text-slate-400">{fullExplanationText.length} characters</span>
                      </div>
                    </div>
                    <div className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded border border-slateborder/60 bg-obsidian p-3 text-sm leading-relaxed text-white">
                      {fullExplanationText || '(Team did not submit any Case 1 technical explanation text.)'}
                    </div>
                    {aiCrit && (
                      <div className="rounded border border-purple-400/35 bg-purple-950/30 p-2.5 text-[11px] text-purple-100 space-y-0.5">
                        <p className="font-mono font-bold flex items-center gap-1">
                          <Sparkles className="h-3 w-3" /> Provisional AI Rubric Note (Suggested: {aiCrit.suggestedScore}/25)
                        </p>
                        {aiCrit.explanation && <p>{aiCrit.explanation}</p>}
                      </div>
                    )}
                  </div>

                  {/* Dedicated 25-Mark Input Controls */}
                  <div className="rounded-xl border border-latveria/50 bg-[#070A14] p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <label htmlFor="r3-case1-marks" className="block font-mono text-xs font-bold text-white">
                          Award Case 1 Technical Explanation Marks (0 – 25)
                        </label>
                        {isAlreadyEvaluated && (
                          <p className="font-mono text-[11px] text-latveria mt-0.5">
                            Previously saved: {sub.judgeScores?.c1_explanation ?? 0} / 25 marks by {sub.judgeName || 'Judge'}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 font-mono">
                        <input
                          id="r3-case1-marks"
                          type="number"
                          min={0}
                          max={25}
                          step={0.5}
                          disabled={marksLockedReadOnly}
                          value={cleanCase1Marks}
                          onChange={(e) => setCase1Marks(Math.max(0, Math.min(25, Number(e.target.value || 0))))}
                          className="w-24 rounded-lg border border-avengergold bg-slatecard px-3 py-2 text-lg font-black text-white disabled:opacity-60"
                        />
                        <span className="text-sm font-bold text-slate-300">/ 25</span>
                        {isAlreadyEvaluated && !editingEvaluated && (
                          <button
                            type="button"
                            onClick={() => setEditingEvaluated(true)}
                            className="rounded-lg border border-amber-400 px-3 py-2 text-xs font-bold text-amber-200 hover:bg-amber-500/20"
                          >
                            Edit Marks
                          </button>
                        )}
                      </div>
                    </div>

                    {!marksLockedReadOnly && (
                      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                        <span className="text-slate-400">Quick marks:</span>
                        {[0, 5, 10, 15, 20, 25].map((m) => (
                          <button
                            key={m}
                            type="button"
                            onClick={() => setCase1Marks(m)}
                            className={`rounded border px-2 py-0.5 font-bold ${
                              cleanCase1Marks === m ? 'border-avengergold bg-avengergold text-obsidian' : 'border-slateborder text-slate-300'
                            }`}
                          >
                            {m}
                          </button>
                        ))}
                      </div>
                    )}

                    <textarea
                      rows={2}
                      disabled={marksLockedReadOnly}
                      value={comments}
                      onChange={(e) => setComments(e.target.value)}
                      placeholder="Judge evaluation remarks..."
                      className="w-full rounded border border-slateborder bg-obsidian p-2.5 text-white disabled:opacity-60"
                    />

                    {isAlreadyEvaluated && editingEvaluated && (
                      <input
                        type="text"
                        value={overrideReason}
                        onChange={(e) => setOverrideReason(e.target.value)}
                        placeholder="Mandatory reason for updating finalized Case 1 marks (min 5 chars)..."
                        className="w-full rounded border border-amber-400 bg-obsidian p-2.5 text-white"
                      />
                    )}

                    {!marksLockedReadOnly && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSave()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-latveria px-5 py-2.5 font-mono font-black text-obsidian hover:bg-emerald-400 disabled:opacity-50"
                      >
                        <Lock className="h-3.5 w-3.5" />
                        {saving
                          ? 'Saving Evaluation...'
                          : isAlreadyEvaluated
                          ? `Save Revised Marks (${cleanCase1Marks}/25 • Total ${projectedGrand}/100)`
                          : `Save Case 1 Marks (${cleanCase1Marks}/25 • Total ${projectedGrand}/100)`}
                      </button>
                    )}
                  </div>
                </div>

                {/* Automated Cases 2–4 & Team Submitted Answers Reference */}
                <details className="command-surface rounded-2xl border border-slateborder p-4 space-y-3">
                  <summary className="cursor-pointer font-mono font-bold text-sky-300">
                    SUBMITTED ANSWERS &amp; AUTO-SCORED BREAKDOWN — CASES 2–4 ({detTotal} / 75 PTS)
                  </summary>
                  <div className="grid gap-2 sm:grid-cols-3 font-mono text-[11px] pt-2">
                    {[2, 3, 4].map((n) => {
                      const b = sub.deterministicBreakdown?.[`case${n}`] ?? {};
                      return (
                        <div key={n} className="rounded border border-slateborder bg-[#070A14] p-2.5">
                          <p className="text-slate-400">Case {n}</p>
                          <p className="font-bold text-white">{b.subtotalDeterministic ?? 0} / {b.maxDeterministic ?? 25}</p>
                          {n === 3 && <p className="text-[10px] text-sky-300">{b.correctPairs ?? 0}/15 causal pairs</p>}
                        </div>
                      );
                    })}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-3 font-mono text-[11px]">
                    <div className="rounded border border-slateborder bg-[#070A14] p-2.5 space-y-1">
                      <p className="font-bold text-avengergold">Case 2 Answer</p>
                      <p className="text-slate-300">Strongest: {sub.snapshot?.case2?.strongestSupport || '—'}</p>
                      <p className="text-slate-300">Misleading: {sub.snapshot?.case2?.misleadingSource || '—'}</p>
                      <p className="text-slate-300">Conclusion: {sub.snapshot?.case2?.overallConclusion || '—'}</p>
                    </div>
                    <div className="rounded border border-slateborder bg-[#070A14] p-2.5 space-y-1">
                      <p className="font-bold text-avengergold">Case 3 Answer</p>
                      <p className="text-slate-300">Order: {(sub.snapshot?.case3?.orderedEventIds ?? []).join(' → ') || '—'}</p>
                      <p className="text-slate-300">Contradiction: {sub.snapshot?.case3?.inconsistencyChoiceId || '—'}</p>
                    </div>
                    <div className="rounded border border-slateborder bg-[#070A14] p-2.5 space-y-1">
                      <p className="font-bold text-avengergold">Case 4 Answer</p>
                      <p className="text-slate-300">Cited: {(sub.snapshot?.case4?.citedEvidenceIds ?? []).join(', ') || '—'}</p>
                      <p className="text-slate-300">Reconcile: {sub.snapshot?.case4?.reconciliationChoiceId || '—'}</p>
                    </div>
                  </div>
                  {sub.snapshot?.notesText && (
                    <div className="rounded border border-slateborder bg-[#070A14] p-2.5 text-[11px] text-slate-300">
                      <strong className="text-white">Squad Notes:</strong> {sub.snapshot.notesText}
                    </div>
                  )}
                </details>

                {detail.audits?.length > 0 && (
                  <div className="command-surface rounded-2xl border border-slateborder p-4 space-y-1 font-mono text-[11px] text-slate-300">
                    <p className="font-bold flex items-center gap-1"><History className="h-3.5 w-3.5" /> Evaluation Audit Trail</p>
                    {detail.audits.map((a: any) => (
                      <div key={a.id} className="flex items-center gap-1.5">
                        <CheckCircle2 className="h-3 w-3 text-latveria shrink-0" />
                        <span>[{a.action_type}] {a.actor_name}: {a.previous_total_score ?? '—'} → {a.new_total_score} ({a.reason})</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
