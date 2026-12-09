import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Crown,
  Lock,
  Save,
  Settings,
  ShieldAlert,
  Sparkles,
  Unlock,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

interface Round1CmsPanelProps {
  round1: any;
  userRole: string;
  submissions?: any[];
  onUpdated: () => Promise<void>;
  onNotice: (msg: string) => void;
}

const DEFAULT_RUBRIC = [
  { key: 'subject', label: 'Subject & Challenge Interpretation', description: 'Core subjects & brief alignment', maxPoints: 25 },
  { key: 'composition', label: 'Composition & Visual Layout', description: 'Balance, framing & focus', maxPoints: 20 },
  { key: 'spatial', label: 'Spatial Depth & Creativity', description: 'Originality, perspective & depth', maxPoints: 20 },
  { key: 'color_lighting', label: 'Color & Lighting Execution', description: 'Palette, highlights & mood', maxPoints: 15 },
  { key: 'background', label: 'Environment Coherence', description: 'Setting consistency', maxPoints: 10 },
  { key: 'fine_details', label: 'Detail Fidelity & Craft', description: 'Textures, props & clarity', maxPoints: 10 },
];

export const Round1CmsPanel: React.FC<Round1CmsPanelProps> = ({
  round1,
  userRole,
  submissions,
  onUpdated,
  onNotice,
}) => {
  const cfg = round1?.config_json ?? {};
  const isSuperAdmin = userRole === 'SUPER_ADMIN';

  const [maxGenerations, setMaxGenerations] = useState<string>(
    typeof cfg.max_generations === 'number' ? String(cfg.max_generations) : ''
  );
  const [requiredTextModel, setRequiredTextModel] = useState<string>(
    cfg.required_text_model || 'gemini-2.5-flash-lite'
  );
  const [textModelMode, setTextModelMode] = useState<'COMPATIBLE' | 'STRICT'>(
    cfg.text_model_mode === 'STRICT' ? 'STRICT' : 'COMPATIBLE'
  );
  const [requiredImageModel, setRequiredImageModel] = useState<string>(
    cfg.required_image_model || 'gemini-2.5-flash-image'
  );
  const [imageModelMode, setImageModelMode] = useState<'COMPATIBLE' | 'STRICT'>(
    cfg.image_model_mode === 'STRICT' ? 'STRICT' : 'COMPATIBLE'
  );
  const [aiAssistantEnabled, setAiAssistantEnabled] = useState<boolean>(cfg.ai_assistant_enabled ?? true);
  const [firstFinisherEnabled, setFirstFinisherEnabled] = useState<boolean>(cfg.first_finisher_enabled ?? true);
  const [submissionLocked, setSubmissionLocked] = useState<boolean>(cfg.submission_locked ?? false);
  const [blindJudging, setBlindJudging] = useState<boolean>(cfg.blind_judging ?? true);
  const [maxPromptChars, setMaxPromptChars] = useState<number>(Number(cfg.max_prompt_chars ?? 8000));
  const [challengeBrief, setChallengeBrief] = useState<string>(cfg.challenge_brief || '');

  // Super Admin scoring policy controls
  const [bonusPointsEnabled, setBonusPointsEnabled] = useState<boolean>(cfg.bonus_points_enabled ?? false);
  const [maxBonusPoints, setMaxBonusPoints] = useState<number>(Number(cfg.max_bonus_points ?? 10));
  const [rubric, setRubric] = useState<any[]>(
    Array.isArray(cfg.rubric_dimensions) && cfg.rubric_dimensions.length === 6 ? cfg.rubric_dimensions : DEFAULT_RUBRIC
  );

  const [saving, setSaving] = useState(false);
  const [scanningAi, setScanningAi] = useState(false);
  const [resubmitTarget, setResubmitTarget] = useState<any | null>(null);
  const [resubmitReason, setResubmitReason] = useState('');

  useEffect(() => {
    const c = round1?.config_json ?? {};
    setMaxGenerations(typeof c.max_generations === 'number' ? String(c.max_generations) : '');
    setRequiredTextModel(c.required_text_model || 'gemini-2.5-flash-lite');
    setTextModelMode(c.text_model_mode === 'STRICT' ? 'STRICT' : 'COMPATIBLE');
    setRequiredImageModel(c.required_image_model || 'gemini-2.5-flash-image');
    setImageModelMode(c.image_model_mode === 'STRICT' ? 'STRICT' : 'COMPATIBLE');
    setAiAssistantEnabled(c.ai_assistant_enabled ?? true);
    setFirstFinisherEnabled(c.first_finisher_enabled ?? true);
    setSubmissionLocked(c.submission_locked ?? false);
    setBlindJudging(c.blind_judging ?? true);
    setMaxPromptChars(Number(c.max_prompt_chars ?? 8000));
    setChallengeBrief(c.challenge_brief || '');
    setBonusPointsEnabled(c.bonus_points_enabled ?? false);
    setMaxBonusPoints(Number(c.max_bonus_points ?? 10));
    if (Array.isArray(c.rubric_dimensions) && c.rubric_dimensions.length === 6) {
      setRubric(c.rubric_dimensions);
    }
  }, [round1?.version]);

  const rubricSum = rubric.reduce((s, d) => s + Number(d.maxPoints || 0), 0);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedMax = Number(maxGenerations);
    if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 50) {
      onNotice('Error: Please configure a valid Max Image Generations integer (1–50) before saving.');
      return;
    }
    if (isSuperAdmin && Math.abs(rubricSum - 100) > 0.01) {
      onNotice(`Error: Rubric dimension max points must total 100 (currently ${rubricSum}).`);
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, any> = {
        maxGenerations: parsedMax,
        requiredTextModel: requiredTextModel.trim() || 'gemini-2.5-flash-lite',
        textModelMode,
        requiredImageModel: requiredImageModel.trim() || 'gemini-2.5-flash-image',
        imageModelMode,
        aiAssistantEnabled,
        firstFinisherEnabled,
        submissionLocked,
        blindJudging,
        maxPromptChars: Number(maxPromptChars) || 8000,
        challengeBrief,
      };
      if (isSuperAdmin) {
        payload.bonusPointsEnabled = bonusPointsEnabled;
        payload.maxBonusPoints = Number(maxBonusPoints) || 10;
        payload.rubricDimensions = rubric.map((d) => ({ ...d, maxPoints: Number(d.maxPoints) }));
      }
      await apiRequest('/admin/rounds/1/config', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      await onUpdated();
      onNotice(`Round 1 competition configuration saved cleanly (Max ${parsedMax} generations/squad).`);
    } catch (err) {
      onNotice(err instanceof ApiError ? `Save failed: ${err.message}` : 'Failed to save Round 1 settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleScanExceptional = async () => {
    setScanningAi(true);
    try {
      const res = await apiRequest<{ scanned: number; flaggedExceptional: number }>('/admin/round1/analyze-exceptional', {
        method: 'POST',
      });
      await onUpdated();
      onNotice(`AI Exceptional Scan complete: ${res.flaggedExceptional} of ${res.scanned} submissions flagged.`);
    } catch (err) {
      onNotice(err instanceof ApiError ? err.message : 'Scan failed.');
    } finally {
      setScanningAi(false);
    }
  };

  const handleAllowResubmission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resubmitTarget || resubmitReason.trim().length < 5) return;
    try {
      await apiRequest(`/admin/round1/submissions/${resubmitTarget.submission_id}/allow-resubmit`, {
        method: 'POST',
        body: JSON.stringify({ reason: resubmitReason.trim() }),
      });
      onNotice(`Audited resubmission unlocked for ${resubmitTarget.team_code} (${resubmitTarget.team_name}).`);
      setResubmitTarget(null);
      setResubmitReason('');
      await onUpdated();
    } catch (err) {
      onNotice(err instanceof ApiError ? err.message : 'Unable to unlock resubmission.');
    }
  };

  const isAllowanceMissing = typeof cfg.max_generations !== 'number' || cfg.max_generations < 1;

  return (
    <div className="space-y-4">
      <form onSubmit={(e) => void handleSaveConfig(e)} className="command-surface rounded-2xl border border-avengergold/40 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
          <div>
            <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-avengergold">
              ROUND 1 COMPETITION &amp; GEMINI IMAGE SETTINGS
            </p>
            <h3 className="font-display text-lg font-extrabold uppercase text-white flex items-center gap-2">
              <Settings className="h-4 w-4 text-arcblue" /> Generation Allowance, AI Assistant &amp; Rules
            </h3>
          </div>
          {isAllowanceMissing ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-500/20 px-3 py-1 font-mono text-xs font-bold text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5" /> SET MAX GENERATIONS BEFORE OPENING ROUND 1
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-latveria/60 bg-latveria/15 px-3 py-1 font-mono text-xs font-bold text-[#ECFDF5]">
              <CheckCircle2 className="h-3.5 w-3.5" /> CONFIGURED ({cfg.max_generations} GENS / SQUAD)
            </span>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4 text-xs">
          <div>
            <label htmlFor="cms-r1-max-gen" className="block font-mono text-[11px] font-bold text-slate-200 mb-1">
              Max Image Generations / Squad *
            </label>
            <input
              id="cms-r1-max-gen"
              type="number"
              min={1}
              max={50}
              value={maxGenerations}
              onChange={(e) => setMaxGenerations(e.target.value)}
              placeholder="e.g. 5"
              required
              className="command-inset w-full rounded-lg px-3 py-2 font-mono text-sm text-white"
            />
          </div>

          <div>
            <label htmlFor="cms-r1-text-model" className="block font-mono text-[11px] font-bold text-slate-200 mb-1">
              Text / Assistant Gemini Model
            </label>
            <select
              id="cms-r1-text-model"
              value={requiredTextModel}
              onChange={(e) => setRequiredTextModel(e.target.value)}
              className="command-inset w-full rounded-lg px-2.5 py-2 font-mono text-xs text-arcblue mb-1.5"
            >
              <option value="gemini-2.5-flash-lite">gemini-2.5-flash-lite (2.5 Legacy)</option>
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite (Free Tier New Keys)</option>
              <option value="gemini-3.8-flash">gemini-3.8-flash (Latest Flash)</option>
              <option value="gemini-3.1-flash-lite">gemini-3.1-flash-lite</option>
              <option value="gemini-2.5-flash">gemini-2.5-flash</option>
            </select>
            <select
              aria-label="Text model policy mode"
              value={textModelMode}
              onChange={(e) => setTextModelMode(e.target.value as 'COMPATIBLE' | 'STRICT')}
              className="command-inset w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px] text-slate-200"
            >
              <option value="COMPATIBLE">Compatible: Allow 2.5 + 3.5/3.8 Keys (Recommended)</option>
              <option value="STRICT">Strict: Selected Text Model Only</option>
            </select>
          </div>

          <div>
            <label htmlFor="cms-r1-model" className="block font-mono text-[11px] font-bold text-slate-200 mb-1">
              Round 1 Image Gemini Model
            </label>
            <select
              id="cms-r1-model"
              value={requiredImageModel}
              onChange={(e) => setRequiredImageModel(e.target.value)}
              className="command-inset w-full rounded-lg px-2.5 py-2 font-mono text-xs text-arcblue mb-1.5"
            >
              <option value="gemini-2.5-flash-image">gemini-2.5-flash-image (Nano Banana)</option>
              <option value="gemini-3.1-flash-lite-image">gemini-3.1-flash-lite-image (Nano Banana 2 Lite)</option>
              <option value="gemini-nano-banana-2.1">gemini-nano-banana-2.1 (Nano Banana 2.1)</option>
              <option value="gemini-3.1-flash-image">gemini-3.1-flash-image (Nano Banana 2)</option>
            </select>
            <select
              aria-label="Image model policy mode"
              value={imageModelMode}
              onChange={(e) => setImageModelMode(e.target.value as 'COMPATIBLE' | 'STRICT')}
              className="command-inset w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px] text-slate-200"
            >
              <option value="COMPATIBLE">Compatible: Allow 2.5 + 3.1/2.1 Nano Banana (Recommended)</option>
              <option value="STRICT">Strict: Selected Image Model Only</option>
            </select>
          </div>

          <div>
            <label htmlFor="cms-r1-max-chars" className="block font-mono text-[11px] font-bold text-slate-200 mb-1">
              Max Prompt Length (chars)
            </label>
            <input
              id="cms-r1-max-chars"
              type="number"
              min={200}
              max={20000}
              value={maxPromptChars}
              onChange={(e) => setMaxPromptChars(Number(e.target.value))}
              className="command-inset w-full rounded-lg px-3 py-2 font-mono text-sm text-white"
            />
          </div>

          <div className="space-y-2 pt-1 font-mono">
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input type="checkbox" checked={aiAssistantEnabled} onChange={(e) => setAiAssistantEnabled(e.target.checked)} className="accent-arcblue" />
              AI Assistant Enabled
            </label>
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input type="checkbox" checked={firstFinisherEnabled} onChange={(e) => setFirstFinisherEnabled(e.target.checked)} className="accent-avengergold" />
              First-Finisher Badge
            </label>
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input type="checkbox" checked={submissionLocked} onChange={(e) => setSubmissionLocked(e.target.checked)} className="accent-crimson" />
              Manual Lock Submissions
            </label>
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input type="checkbox" checked={blindJudging} onChange={(e) => setBlindJudging(e.target.checked)} className="accent-latveria" />
              Blind Judging Until Reveal
            </label>
          </div>
        </div>

        <div className="text-xs">
          <label className="block font-mono text-[11px] font-bold text-slate-200 mb-1">
            Extended Round 1 Challenge Brief (Visible to Participants &amp; Copilot)
          </label>
          <textarea
            rows={2}
            value={challengeBrief}
            onChange={(e) => setChallengeBrief(e.target.value)}
            placeholder="Optional detailed creative brief context without leaking judge rubric weights..."
            className="command-inset w-full rounded-lg p-2.5 text-slate-100"
          />
        </div>

        {/* Super Admin Only Bonus Points & Rubric Weights */}
        <div className="command-inset rounded-xl p-4 space-y-3 border border-purple-400/30">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 font-mono text-xs font-bold uppercase text-purple-200">
              <Award className="h-4 w-4" /> Scoring Rules &amp; Bonus Points Policy
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              {isSuperAdmin ? 'Super Admin Authority Active' : 'View-Only (Super Admin Only to Modify)'}
            </span>
          </div>

          <div className="grid gap-3 sm:grid-cols-3 text-xs font-mono">
            <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                disabled={!isSuperAdmin}
                checked={bonusPointsEnabled}
                onChange={(e) => setBonusPointsEnabled(e.target.checked)}
                className="accent-avengergold"
              />
              Allow Judge Bonus Points
            </label>
            <div>
              <label className="block text-[10px] text-slate-400 mb-1">Max Bonus Cap (pts)</label>
              <input
                type="number"
                min={1}
                max={50}
                disabled={!isSuperAdmin}
                value={maxBonusPoints}
                onChange={(e) => setMaxBonusPoints(Number(e.target.value))}
                className="w-full rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-white disabled:opacity-50"
              />
            </div>
            <div className="flex items-center justify-end text-[11px]">
              Rubric Sum: <strong className={`ml-1 ${rubricSum === 100 ? 'text-latveria' : 'text-crimson'}`}>{rubricSum} / 100</strong>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6 text-[11px]">
            {rubric.map((dim, idx) => (
              <div key={dim.key} className="rounded border border-slateborder bg-[#070A14] p-2 space-y-1">
                <input
                  type="text"
                  disabled={!isSuperAdmin}
                  value={dim.label}
                  onChange={(e) => {
                    const next = [...rubric];
                    next[idx] = { ...next[idx], label: e.target.value };
                    setRubric(next);
                  }}
                  className="w-full bg-transparent font-bold text-slate-200 focus:outline-none disabled:opacity-60"
                />
                <input
                  type="number"
                  min={1}
                  max={100}
                  disabled={!isSuperAdmin}
                  value={dim.maxPoints}
                  onChange={(e) => {
                    const next = [...rubric];
                    next[idx] = { ...next[idx], maxPoints: Number(e.target.value) };
                    setRubric(next);
                  }}
                  className="w-full rounded border border-slateborder bg-[#0B1021] px-2 py-0.5 font-mono text-avengergold disabled:opacity-60"
                />
              </div>
            ))}
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-xl bg-avengergold px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[#04060B] hover:bg-[#ffd04d] disabled:opacity-60"
          >
            <Save className="h-4 w-4" />
            {saving ? 'Saving Round 1 Config...' : 'Save Round 1 Configuration'}
          </button>
        </div>
      </form>

      {/* Admin Live Operations & Resubmission Overrides */}
      {submissions && (
        <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-display text-base font-extrabold uppercase text-white">
              Round 1 Locked Submissions &amp; Resubmission Overrides ({submissions.length})
            </h4>
            <button
              type="button"
              disabled={scanningAi || submissions.length === 0}
              onClick={() => void handleScanExceptional()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-latveria/60 bg-latveria/15 px-3 py-1.5 font-mono text-xs font-bold text-[#ECFDF5] hover:bg-latveria hover:text-[#04060B] disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {scanningAi ? 'Scanning...' : 'Run AI Exceptional Analysis'}
            </button>
          </div>

          {submissions.length === 0 ? (
            <p className="text-xs text-slate-400">No squads have finalized their Round 1 submissions yet.</p>
          ) : (
            <div className="space-y-2">
              {submissions.map((s) => (
                <div key={s.submission_id} className="command-inset rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono">
                      <span className="font-bold text-avengergold">{s.team_code}</span>
                      <span className="text-white">{s.team_name}</span>
                      <span className="rounded bg-[#070A14] px-2 py-0.5 text-slate-300">
                        Order #{s.submission_order ?? '—'} • {s.blind_alias || 'No Alias'}
                      </span>
                      {s.is_first_finisher && (
                        <span className="inline-flex items-center gap-1 rounded bg-avengergold/20 px-2 py-0.5 font-bold text-avengergold">
                          <Crown className="h-3 w-3" /> FIRST FINISHER
                        </span>
                      )}
                      {s.ai_flag_status === 'EXCEPTIONAL' && (
                        <span className="rounded bg-latveria/20 px-2 py-0.5 font-bold text-[#ECFDF5]">AI EXCEPTIONAL</span>
                      )}
                    </div>
                    <p className="text-slate-300 line-clamp-1">{s.prompt_text}</p>
                    <p className="font-mono text-[11px] text-slate-400">
                      Gens used: {s.generation_count_used ?? 0}/{s.max_generations_allowance ?? '—'} • Resubmissions: {s.resubmission_count ?? 0} • Bonus: +{s.bonus_total ?? 0}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setResubmitTarget(s)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-500/15 px-3 py-1.5 font-mono text-xs font-bold text-amber-200 hover:bg-amber-400 hover:text-[#04060B]"
                  >
                    <Unlock className="h-3.5 w-3.5" /> Allow Resubmit
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Audited Resubmission Modal */}
      {resubmitTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setResubmitTarget(null)}
        >
          <form
            onSubmit={(e) => void handleAllowResubmission(e)}
            className="command-surface max-w-md w-full rounded-2xl border border-amber-400 p-5 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 text-amber-300">
              <ShieldAlert className="h-5 w-5" />
              <h4 className="font-display text-base font-extrabold uppercase">
                Audited Resubmission Override
              </h4>
            </div>
            <p className="text-xs text-slate-200">
              Unlocking <strong>{resubmitTarget.team_code} — {resubmitTarget.team_name}</strong> allows them to modify their Round 1 final selection. A permanent audit log entry is recorded.
            </p>
            <textarea
              required
              minLength={5}
              rows={3}
              value={resubmitReason}
              onChange={(e) => setResubmitReason(e.target.value)}
              placeholder="Mandatory audit reason (min 5 chars)..."
              className="command-inset w-full rounded-lg p-2.5 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setResubmitTarget(null)}
                className="rounded-lg border border-slateborder px-3 py-1.5 font-mono text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={resubmitReason.trim().length < 5}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-4 py-1.5 font-mono text-xs font-bold text-[#04060B] disabled:opacity-50"
              >
                <Lock className="h-3.5 w-3.5" /> Confirm Unlock
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
