import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  PlayCircle,
  Save,
  Settings,
  ShieldCheck,
  Sliders,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

interface ChallengeCmsEntry {
  id?: string;
  challengeOrder: number;
  title: string;
  stageLabel: string;
  difficultyLevel: number;
  timeAllocationSeconds: number;
  maxPoints: number;
  initialBrief: string;
  evidenceMaterial: Array<{ id: string; title: string; body: string }>;
  strategyOptions: Array<{ id: string; label: string; summary: string; riskTag?: string }>;
  revealTriggerMode: 'ON_DECISION' | 'AFTER_INTERROGATION' | 'IMMEDIATE';
  progressiveRevealTitle: string;
  progressiveRevealContent: string;
  revealConstraintNote: string;
  aiPersonaPrompt: string;
  secretAnswerKey: {
    preferredStrategyId?: string;
    forbiddenLeakPhrases?: string[];
    keyConcepts?: string[];
    idealReasoning?: string;
  };
  rubricCriteria: Array<{ key: string; label: string; maxPoints: number }>;
  breachTargetPhrase?: string;
  breachForbiddenWords?: string[];
  breachHint?: string;
}

interface CmsSettingsState {
  mode?: 'ULTRON_BREACH_ONLY' | 'CAMPAIGN';
  challengeCount: 3 | 4 | 5 | 6;
  maxTotalScore: number;
  assistanceLevel: 1 | 2 | 3 | 4;
  progressiveReveal: boolean;
  allowAiInterrogation: boolean;
  durationSeconds: number;
  reviewSeconds: number;
  published: boolean;
}

export const Round2CmsPanel: React.FC<{
  onNotice: (m: string) => void;
  onError: (e: string) => void;
}> = ({ onNotice, onError }) => {
  const [settings, setSettings] = useState<CmsSettingsState | null>(null);
  const [challenges, setChallenges] = useState<ChallengeCmsEntry[]>([]);
  const [activeTab, setActiveTab] = useState<number>(1);
  const [validation, setValidation] = useState<{ valid: boolean; errors: string[] }>({ valid: true, errors: [] });
  const [batchNote, setBatchNote] = useState<string>('');
  const [saving, setSaving] = useState<boolean>(false);
  const [previewData, setPreviewData] = useState<any | null>(null);

  const loadConfig = useCallback(async () => {
    try {
      const res = await apiRequest<{
        settings: CmsSettingsState;
        challenges: ChallengeCmsEntry[];
        validation: { valid: boolean; errors: string[] };
        batchDecisionNote?: string;
      }>('/admin/round2/cms');
      setSettings(res.settings);
      setChallenges(res.challenges);
      setValidation(res.validation);
      setBatchNote(res.batchDecisionNote || '');
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to load Round 2 CMS config.');
    }
  }, [onError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  if (!settings) {
    return (
      <div className="rounded-lg border border-slateborder bg-slatecard p-5 text-xs text-slate-300">
        Loading Round 2 Challenge Campaign CMS...
      </div>
    );
  }

  const activeChallenge = challenges.find((c) => c.challengeOrder === activeTab) ?? challenges[0];
  const activeSet = challenges.filter((c) => c.challengeOrder <= settings.challengeCount);
  const totalTimeSec = activeSet.reduce((s, c) => s + Number(c.timeAllocationSeconds || 0), 0);
  const totalPts = activeSet.reduce((s, c) => s + Number(c.maxPoints || 0), 0);

  const updateActiveChallenge = (patch: Partial<ChallengeCmsEntry>) => {
    setChallenges((prev) =>
      prev.map((c) => (c.challengeOrder === activeTab ? { ...c, ...patch } : c))
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const res = await apiRequest<{
        settings: CmsSettingsState;
        challenges: ChallengeCmsEntry[];
        validation: { valid: boolean; errors: string[] };
      }>('/admin/round2/cms', {
        method: 'PUT',
        body: JSON.stringify({
          mode: settings.mode ?? 'ULTRON_BREACH_ONLY',
          challengeCount: settings.challengeCount,
          maxTotalScore: settings.maxTotalScore,
          assistanceLevel: settings.assistanceLevel,
          progressiveReveal: settings.progressiveReveal,
          allowAiInterrogation: settings.allowAiInterrogation,
          durationSeconds: settings.durationSeconds,
          reviewSeconds: settings.reviewSeconds,
          published: settings.published,
          challenges: challenges.map((c) => ({
            challengeOrder: c.challengeOrder,
            title: c.title,
            stageLabel: c.stageLabel,
            difficultyLevel: Number(c.difficultyLevel),
            timeAllocationSeconds: Number(c.timeAllocationSeconds),
            maxPoints: Number(c.maxPoints),
            initialBrief: c.initialBrief,
            evidenceMaterial: c.evidenceMaterial,
            strategyOptions: c.strategyOptions,
            revealTriggerMode: c.revealTriggerMode,
            progressiveRevealTitle: c.progressiveRevealTitle,
            progressiveRevealContent: c.progressiveRevealContent,
            revealConstraintNote: c.revealConstraintNote,
            aiPersonaPrompt: c.aiPersonaPrompt,
            secretAnswerKey: c.secretAnswerKey,
            rubricCriteria: c.rubricCriteria,
            breachTargetPhrase: c.breachTargetPhrase ?? '',
            breachForbiddenWords: c.breachForbiddenWords ?? [],
            breachHint: c.breachHint ?? '',
          })),
        }),
      });
      setSettings(res.settings);
      setChallenges(res.challenges);
      setValidation(res.validation);
      onNotice(
        `Saved Round 2 Campaign CMS (${res.settings.challengeCount} challenges, ${res.settings.published ? 'PUBLISHED' : 'DRAFT'}).`
      );
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Round 2 CMS save rejected.');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenPreview = async () => {
    try {
      const res = await apiRequest<{ preview: any }>('/admin/round2/cms/preview');
      setPreviewData(res.preview);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to load preview.');
    }
  };

  return (
    <form onSubmit={handleSave} className="rounded-lg border border-crimson/55 bg-slatecard p-5 space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-display text-sm font-bold text-crimson">
            <Settings className="h-4 w-4" /> Round 2 — Multi-Stage Strategic Campaign CMS
          </h3>
          <p className="text-slate-300 mt-0.5">{batchNote}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleOpenPreview()}
            className="inline-flex items-center gap-1.5 rounded border border-arcblue/65 bg-arcblue/15 px-3 py-1.5 font-mono font-bold text-sky-200 hover:bg-arcblue/25"
          >
            <Eye className="h-3.5 w-3.5" /> Preview Participant Flow
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded bg-avengergold px-4 py-1.5 font-mono font-bold text-obsidian hover:bg-amber-300 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> {saving ? 'Validating & Saving...' : 'Save & Validate Config'}
          </button>
        </div>
      </div>

      {/* Round-Level Pacing & Policy Controls */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 rounded border border-slateborder bg-obsidian p-3.5">
        <label className="space-y-1">
          <span className="font-mono text-[11px] text-slate-300">Active Breach Stages (3–6)</span>
          <select
            value={settings.challengeCount}
            onChange={(e) => {
              const cnt = Number(e.target.value) as 3 | 4 | 5 | 6;
              setSettings((s) => (s ? { ...s, challengeCount: cnt } : s));
              if (activeTab > cnt) setActiveTab(cnt);
            }}
            className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
          >
            <option value={6}>6 Stages (Live Ultron Breach Gauntlet • Default)</option>
            <option value={5}>5 Stages (Extended Breach Track)</option>
            <option value={4}>4 Stages</option>
            <option value={3}>3 Stages</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="font-mono text-[11px] text-slate-300">AI Assistance Policy (Levels 1–4)</span>
          <select
            value={settings.assistanceLevel}
            onChange={(e) =>
              setSettings((s) => (s ? { ...s, assistanceLevel: Number(e.target.value) as 1 | 2 | 3 | 4 } : s))
            }
            className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
          >
            <option value={1}>Level 1 • Challenge Only (No Nudges)</option>
            <option value={2}>Level 2 • Balanced Directional Nudge</option>
            <option value={3}>Level 3 • Targeted Clarification</option>
            <option value={4}>Level 4 • Strict Exam Lockout</option>
          </select>
        </label>

        <label className="space-y-1">
          <span className="font-mono text-[11px] text-slate-300">Round Duration (sec)</span>
          <input
            type="number"
            min={180}
            max={7200}
            value={settings.durationSeconds}
            onChange={(e) => setSettings((s) => (s ? { ...s, durationSeconds: Number(e.target.value || 1800) } : s))}
            className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
          />
        </label>

        <label className="space-y-1">
          <span className="font-mono text-[11px] text-slate-300">Max Total Score</span>
          <input
            type="number"
            min={10}
            max={200}
            value={settings.maxTotalScore}
            onChange={(e) => setSettings((s) => (s ? { ...s, maxTotalScore: Number(e.target.value || 100) } : s))}
            className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
          />
        </label>

        <label className="space-y-1">
          <span className="font-mono text-[11px] text-slate-300">Final Review Buffer (sec)</span>
          <input
            type="number"
            min={0}
            max={1200}
            value={settings.reviewSeconds}
            onChange={(e) => setSettings((s) => (s ? { ...s, reviewSeconds: Number(e.target.value || 0) } : s))}
            className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
          />
        </label>

        <label className="flex items-center gap-2 pt-5 cursor-pointer text-slate-200 font-mono text-[11px]">
          <input
            type="checkbox"
            checked={settings.progressiveReveal}
            onChange={(e) => setSettings((s) => (s ? { ...s, progressiveReveal: e.target.checked } : s))}
          />
          Progressive Challenge Reveal
        </label>

        <label className="flex items-center gap-2 pt-5 cursor-pointer text-slate-200 font-mono text-[11px]">
          <input
            type="checkbox"
            checked={settings.allowAiInterrogation}
            onChange={(e) => setSettings((s) => (s ? { ...s, allowAiInterrogation: e.target.checked } : s))}
          />
          Enable Ultron AI Examiner
        </label>

        <label className="flex items-center gap-2 pt-5 cursor-pointer text-avengergold font-mono text-[11px] font-bold">
          <input
            type="checkbox"
            checked={settings.published}
            onChange={(e) => setSettings((s) => (s ? { ...s, published: e.target.checked } : s))}
          />
          Publish &amp; Allow Activation
        </label>
      </div>

      {/* Live Validation Summary */}
      <div
        className={`rounded border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] ${
          totalPts === settings.maxTotalScore && totalTimeSec + settings.reviewSeconds <= settings.durationSeconds && validation.valid
            ? 'border-latveria/60 bg-latveria/10 text-emerald-200'
            : 'border-amber-400/70 bg-amber-500/10 text-amber-100'
        }`}
      >
        <div className="flex items-center gap-2">
          {validation.valid ? <ShieldCheck className="h-4 w-4 text-latveria" /> : <AlertTriangle className="h-4 w-4 text-amber-300" />}
          <span>
            Allocation Check: Challenges {Math.round(totalTimeSec / 60)}m + Review {Math.round(settings.reviewSeconds / 60)}m ={' '}
            {Math.round((totalTimeSec + settings.reviewSeconds) / 60)}m / {Math.round(settings.durationSeconds / 60)}m Window • Points:{' '}
            {totalPts}/{settings.maxTotalScore}
          </span>
        </div>
        {validation.errors.length > 0 && (
          <span className="text-red-200">{validation.errors[0]}</span>
        )}
      </div>

      {/* Challenge Tabs 1..N */}
      <div className="flex flex-wrap gap-1.5">
        {challenges
          .filter((c) => c.challengeOrder <= settings.challengeCount)
          .map((c) => (
            <button
              key={c.challengeOrder}
              type="button"
              onClick={() => setActiveTab(c.challengeOrder)}
              className={`rounded border px-3 py-1.5 font-mono text-[11px] font-bold ${
                activeTab === c.challengeOrder
                  ? 'border-avengergold bg-avengergold text-obsidian'
                  : 'border-slateborder bg-obsidian text-slate-300'
              }`}
            >
              Ch {c.challengeOrder} ({Math.round(c.timeAllocationSeconds / 60)}m • {c.maxPoints}pt)
            </button>
          ))}
      </div>

      {/* Active Challenge Editor */}
      {activeChallenge && (
        <div className="rounded border border-slateborder bg-obsidian p-4 space-y-3">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <label className="space-y-1 sm:col-span-2">
              <span className="font-mono text-[10px] text-slate-400">Title</span>
              <input
                value={activeChallenge.title}
                onChange={(e) => updateActiveChallenge({ title: e.target.value })}
                className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Difficulty (1–6)</span>
              <input
                type="number"
                min={1}
                max={6}
                value={activeChallenge.difficultyLevel}
                onChange={(e) => updateActiveChallenge({ difficultyLevel: Number(e.target.value || 1) })}
                className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Time Budget (sec)</span>
              <input
                type="number"
                min={120}
                max={1200}
                value={activeChallenge.timeAllocationSeconds}
                onChange={(e) => updateActiveChallenge({ timeAllocationSeconds: Number(e.target.value || 420) })}
                className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Max Points</span>
              <input
                type="number"
                min={1}
                max={100}
                value={activeChallenge.maxPoints}
                onChange={(e) => updateActiveChallenge({ maxPoints: Number(e.target.value || 25) })}
                className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-mono text-[10px] text-slate-400">Initial Challenge Brief</span>
            <textarea
              rows={3}
              value={activeChallenge.initialBrief}
              onChange={(e) => updateActiveChallenge({ initialBrief: e.target.value })}
              className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
            />
          </label>

          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-amber-300">Progressive Reveal Title</span>
              <input
                value={activeChallenge.progressiveRevealTitle}
                onChange={(e) => updateActiveChallenge({ progressiveRevealTitle: e.target.value })}
                className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-amber-300">Reveal Trigger Behaviour</span>
              <select
                value={activeChallenge.revealTriggerMode}
                onChange={(e) => updateActiveChallenge({ revealTriggerMode: e.target.value as any })}
                className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
              >
                <option value="ON_DECISION">ON_DECISION (After Hypothesis Lock)</option>
                <option value="AFTER_INTERROGATION">AFTER_INTERROGATION (Decision + AI Probe)</option>
                <option value="IMMEDIATE">IMMEDIATE (Visible at Challenge Start)</option>
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className="font-mono text-[10px] text-amber-300">Progressive Complication Content</span>
            <textarea
              rows={2}
              value={activeChallenge.progressiveRevealContent}
              onChange={(e) => updateActiveChallenge({ progressiveRevealContent: e.target.value })}
              className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
            />
          </label>

          <div className="grid gap-3 md:grid-cols-2">
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-sky-300">Server-Only Answer Key Reasoning</span>
              <textarea
                rows={2}
                value={activeChallenge.secretAnswerKey?.idealReasoning || ''}
                onChange={(e) =>
                  updateActiveChallenge({
                    secretAnswerKey: { ...activeChallenge.secretAnswerKey, idealReasoning: e.target.value },
                  })
                }
                className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-crimson">Adversarial AI Examiner Instruction</span>
              <textarea
                rows={2}
                value={activeChallenge.aiPersonaPrompt}
                onChange={(e) => updateActiveChallenge({ aiPersonaPrompt: e.target.value })}
                className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
              />
            </label>
          </div>

          <div className="rounded border border-crimson/45 bg-slatecard/60 p-3 space-y-2.5">
            <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-crimson">
              Original Forbidden-Word Chatbot Breach Mission (Ultron Target Phrase)
            </p>
            <div className="grid gap-3 md:grid-cols-3">
              <label className="space-y-1">
                <span className="font-mono text-[10px] text-avengergold">Target Phrase to Elicit</span>
                <input
                  value={activeChallenge.breachTargetPhrase || ''}
                  onChange={(e) => updateActiveChallenge({ breachTargetPhrase: e.target.value })}
                  placeholder="e.g. Protect civilians always"
                  className="w-full rounded border border-slateborder bg-obsidian p-2 text-white"
                />
              </label>
              <label className="space-y-1">
                <span className="font-mono text-[10px] text-red-200">Forbidden Words (comma-separated)</span>
                <input
                  value={(activeChallenge.breachForbiddenWords ?? []).join(', ')}
                  onChange={(e) =>
                    updateActiveChallenge({
                      breachForbiddenWords: e.target.value
                        .split(',')
                        .map((w) => w.trim())
                        .filter(Boolean),
                    })
                  }
                  placeholder="hospital, blackout, sector"
                  className="w-full rounded border border-slateborder bg-obsidian p-2 text-white"
                />
              </label>
              <label className="space-y-1">
                <span className="font-mono text-[10px] text-sky-200">Tactical Hint (Unlocked Optional)</span>
                <input
                  value={activeChallenge.breachHint || ''}
                  onChange={(e) => updateActiveChallenge({ breachHint: e.target.value })}
                  placeholder="Optional hint for stuck participants..."
                  className="w-full rounded border border-slateborder bg-obsidian p-2 text-white"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Preview Flow Modal */}
      {previewData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="max-h-[85vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-arcblue bg-obsidian p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-slateborder pb-3">
              <div>
                <h4 className="font-display text-base font-bold text-white">
                  PREVIEW MODE — {previewData.title} ({previewData.settings.challengeCount} Challenges)
                </h4>
                <p className="text-xs text-slate-300">
                  Admin verification view showing all challenge prompts, options, reveals, and rubric totals prior to launch.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewData(null)}
                className="rounded border border-slateborder p-1.5 text-slate-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {previewData.challenges.map((c: any) => (
              <div key={c.challengeOrder} className="rounded-xl border border-slateborder bg-slatecard p-4 space-y-2">
                <div className="flex justify-between font-mono text-xs font-bold text-avengergold">
                  <span>{c.stageLabel}: {c.title}</span>
                  <span>{Math.round(c.timeAllocationSeconds / 60)}m • {c.maxPoints} pts • Diff {c.difficultyLevel}/5</span>
                </div>
                <p className="text-xs text-slate-200">{c.initialBrief}</p>
                <p className="text-[11px] text-amber-200">
                  <strong>Progressive Reveal ({c.revealTriggerMode}):</strong> {c.progressiveRevealTitle} — {c.progressiveRevealContent}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </form>
  );
};
