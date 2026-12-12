import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  Cloud,
  Crown,
  Eye,
  EyeOff,
  Lock,
  Save,
  Settings,
  ShieldAlert,
  Sparkles,
  Trash2,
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

  const [maxGenerationsPerSlot, setMaxGenerationsPerSlot] = useState<string>(
    String(cfg.max_generations_per_slot ?? 3)
  );
  const [slotDurationSeconds, setSlotDurationSeconds] = useState<string>(
    String(cfg.slot_duration_seconds ?? 300)
  );
  const [slots, setSlots] = useState<Array<{
    slot_number: number;
    title: string;
    reference_asset_id: string | null;
    observation_seconds: number;
  }>>([]);
  const [slotBusy, setSlotBusy] = useState<number | null>(null);
  const [maxGenerations, setMaxGenerations] = useState<string>(
    typeof cfg.max_generations === 'number' ? String(cfg.max_generations) : ''
  );
  const [imageProvider, setImageProvider] = useState<'cloudflare' | 'gemini' | 'auto'>(
    cfg.image_provider === 'gemini' || cfg.image_provider === 'auto' ? cfg.image_provider : 'cloudflare'
  );
  const [cloudflareImageModel, setCloudflareImageModel] = useState<string>(
    cfg.cloudflare_image_model || '@cf/black-forest-labs/flux-1-schnell'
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

  // Cloudflare Organizer Vault state
  const [cfStatus, setCfStatus] = useState<{
    configured: boolean;
    source: 'VAULT' | 'ENV' | 'NONE';
    accountIdMasked: string | null;
    verifiedModel: string | null;
    verifiedAt: string | null;
  } | null>(null);
  const [cfAccountId, setCfAccountId] = useState('');
  const [cfApiToken, setCfApiToken] = useState('');
  const [showCfToken, setShowCfToken] = useState(false);
  const [savingCf, setSavingCf] = useState(false);

  const loadCfStatus = useCallback(async () => {
    try {
      const [cfData, slotsData] = await Promise.all([
        apiRequest<any>('/admin/round1/cloudflare-status'),
        apiRequest<{ slots: any[] }>('/admin/round1/slots').catch(() => ({ slots: [] })),
      ]);
      setCfStatus(cfData);
      if (Array.isArray(slotsData.slots)) {
        setSlots(slotsData.slots);
      }
    } catch {
      // ignore cleanly
    }
  }, []);

  useEffect(() => {
    void loadCfStatus();
  }, [loadCfStatus]);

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
    setMaxGenerationsPerSlot(String(c.max_generations_per_slot ?? 3));
    setSlotDurationSeconds(String(c.slot_duration_seconds ?? 300));
    setMaxGenerations(typeof c.max_generations === 'number' ? String(c.max_generations) : '');
    setImageProvider(c.image_provider === 'gemini' || c.image_provider === 'auto' ? c.image_provider : 'cloudflare');
    setCloudflareImageModel(c.cloudflare_image_model || '@cf/black-forest-labs/flux-1-schnell');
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
    const parsedPerSlot = Number(maxGenerationsPerSlot) || 3;
    const parsedSlotDur = Number(slotDurationSeconds) || 300;
    if (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > 120) {
      onNotice('Error: Please configure a valid Max Image Generations integer (1–120) before saving.');
      return;
    }
    if (isSuperAdmin && Math.abs(rubricSum - 100) > 0.01) {
      onNotice(`Error: Rubric dimension max points must total 100 (currently ${rubricSum}).`);
      return;
    }

    setSaving(true);
    try {
      const payload: Record<string, any> = {
        slotCount: 6,
        slotDurationSeconds: Math.max(10, Math.min(900, parsedSlotDur)),
        maxGenerationsPerSlot: Math.max(1, Math.min(20, parsedPerSlot)),
        maxGenerations: parsedMax,
        imageProvider,
        cloudflareImageModel: cloudflareImageModel.trim() || '@cf/black-forest-labs/flux-1-schnell',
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

  const handleSaveCloudflare = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cfAccountId.trim() || !cfApiToken.trim()) {
      onNotice('Error: Enter both your Cloudflare Account ID and Workers AI API Token.');
      return;
    }
    setSavingCf(true);
    try {
      const res = await apiRequest<any>('/admin/round1/cloudflare-credentials', {
        method: 'POST',
        body: JSON.stringify({
          accountId: cfAccountId.trim(),
          apiToken: cfApiToken.trim(),
          model: cloudflareImageModel,
        }),
      });
      setCfStatus(res);
      setCfAccountId('');
      setCfApiToken('');
      setShowCfToken(false);
      await onUpdated();
      onNotice(`Cloudflare Workers AI verified (${res.verifiedModel}) and encrypted in vault cleanly! Round 1 image generation is ready.`);
    } catch (err) {
      onNotice(err instanceof ApiError ? `Cloudflare setup failed: ${err.message}` : 'Unable to verify Cloudflare credentials.');
    } finally {
      setSavingCf(false);
    }
  };

  const handleClearCloudflare = async () => {
    setSavingCf(true);
    try {
      const res = await apiRequest<any>('/admin/round1/cloudflare-credentials', { method: 'DELETE' });
      setCfStatus(res);
      onNotice('Cleared Cloudflare vault override. Falling back to Railway environment variables if configured.');
    } catch (err) {
      onNotice(err instanceof ApiError ? err.message : 'Unable to clear Cloudflare credentials.');
    } finally {
      setSavingCf(false);
    }
  };

  const handleSelectCuratedScene = async (sceneId: 'rooftop' | 'lab', title: string) => {
    setSaving(true);
    try {
      await apiRequest('/admin/round1/use-curated-scene', {
        method: 'POST',
        body: JSON.stringify({ sceneId }),
      });
      await onUpdated();
      onNotice(`Round 1 Reference Scene updated to "${title}" cleanly.`);
    } catch (err) {
      onNotice(err instanceof ApiError ? err.message : 'Unable to load curated reference scene.');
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

  const handleSelectSlotCurated = async (slotNumber: number, sceneId: 'rooftop' | 'lab') => {
    setSlotBusy(slotNumber);
    try {
      await apiRequest(`/admin/round1/slots/${slotNumber}/use-curated`, {
        method: 'POST',
        body: JSON.stringify({ sceneId }),
      });
      await loadCfStatus();
      await onUpdated();
      onNotice(`Slot #${slotNumber} reference updated cleanly.`);
    } catch (err) {
      onNotice(err instanceof ApiError ? err.message : `Failed to update Slot #${slotNumber}.`);
    } finally {
      setSlotBusy(null);
    }
  };

  const handleUploadSlotImage = async (slotNumber: number, file: File) => {
    setSlotBusy(slotNumber);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const token = sessionStorage.getItem('doomsday_csrf_token') || '';
      const resp = await fetch(`/api/v1/admin/round1/slots/${slotNumber}/upload`, {
        method: 'POST',
        credentials: 'include',
        headers: token ? { 'x-csrf-token': token } : undefined,
        body: fd,
      });
      if (!resp.ok) {
        const body = await resp.json().catch(() => ({}));
        throw new Error(body.message || `Upload failed (${resp.status})`);
      }
      await loadCfStatus();
      await onUpdated();
      onNotice(`Uploaded custom reference image for Slot #${slotNumber}.`);
    } catch (err: any) {
      onNotice(err?.message || `Failed to upload image for Slot #${slotNumber}.`);
    } finally {
      setSlotBusy(null);
    }
  };

  const handleSaveSlotTitle = async (slotNumber: number, title: string) => {
    setSlotBusy(slotNumber);
    try {
      await apiRequest(`/admin/round1/slots/${slotNumber}`, {
        method: 'PATCH',
        body: JSON.stringify({ title }),
      });
      await loadCfStatus();
      onNotice(`Saved title for Slot #${slotNumber}.`);
    } catch (err) {
      onNotice(err instanceof ApiError ? err.message : `Failed to rename Slot #${slotNumber}.`);
    } finally {
      setSlotBusy(null);
    }
  };

  const isAllowanceMissing = typeof cfg.max_generations !== 'number' || cfg.max_generations < 1;

  return (
    <div className="space-y-4">
      {/* 6 Reference Slots Manager (5 min each = 30 min) */}
      <div className="command-surface rounded-2xl border border-avengergold/45 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-avengergold">
              ROUND 1 STAGE TIMELINE • 6 REFERENCE SLOTS (5 MIN EACH = 30 MIN TOTAL)
            </p>
            <h3 className="font-display text-base font-extrabold uppercase text-white">
              Manage 6 Sequential Reference Images Displayed on /display
            </h3>
          </div>
          <span className="font-mono text-xs text-slate-300">
            Auto-advances every {slotDurationSeconds}s • Max {maxGenerationsPerSlot} gen/slot
          </span>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {slots.map((slot) => (
            <div key={slot.slot_number} className="command-inset rounded-xl border border-slateborder p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between font-mono">
                <span className="font-bold text-avengergold">SLOT 0{slot.slot_number}</span>
                <span className="text-[10px] text-slate-400">
                  Min {(slot.slot_number - 1) * Math.round(Number(slotDurationSeconds || 300) / 60)}–{slot.slot_number * Math.round(Number(slotDurationSeconds || 300) / 60)}
                </span>
              </div>
              {slot.reference_asset_id ? (
                <img
                  src={`/api/v1/media/private/${slot.reference_asset_id}`}
                  alt={slot.title}
                  className="h-28 w-full rounded-lg bg-black object-cover border border-white/10"
                />
              ) : (
                <div className="flex h-28 items-center justify-center rounded-lg border border-dashed border-slateborder text-slate-400">
                  No image assigned
                </div>
              )}
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={slot.title}
                  onChange={(e) =>
                    setSlots((prev) => prev.map((s) => (s.slot_number === slot.slot_number ? { ...s, title: e.target.value } : s)))
                  }
                  className="flex-1 rounded border border-slateborder bg-[#070A14] px-2 py-1 text-white"
                />
                <button
                  type="button"
                  disabled={slotBusy === slot.slot_number}
                  onClick={() => void handleSaveSlotTitle(slot.slot_number, slot.title)}
                  className="rounded border border-slateborder px-2 py-1 font-mono text-[10px] text-slate-200 hover:border-white"
                >
                  Save
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                <label className="cursor-pointer rounded border border-avengergold/60 bg-avengergold/15 px-2 py-1 font-bold text-avengergold hover:bg-avengergold hover:text-black">
                  Upload File
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleUploadSlotImage(slot.slot_number, f);
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={slotBusy === slot.slot_number}
                  onClick={() => void handleSelectSlotCurated(slot.slot_number, 'rooftop')}
                  className="rounded border border-arcblue/50 px-2 py-1 text-[#BAE6FD] hover:bg-arcblue/20"
                >
                  Rooftop
                </button>
                <button
                  type="button"
                  disabled={slotBusy === slot.slot_number}
                  onClick={() => void handleSelectSlotCurated(slot.slot_number, 'lab')}
                  className="rounded border border-arcblue/50 px-2 py-1 text-[#BAE6FD] hover:bg-arcblue/20"
                >
                  Workshop
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="command-surface rounded-2xl border border-arcblue/45 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-arcblue">
              ROUND 1 CURATED CINEMATIC REFERENCE SCENES (1-CLICK READY)
            </p>
            <h3 className="font-display text-base font-extrabold uppercase text-white">
              Recognizable Story Scenes for 15-Second Observation
            </h3>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            {
              id: 'rooftop' as const,
              title: 'Twilight Command Helipad (Default)',
              img: '/competition/r1_scene_rooftop.webp',
              desc: 'Armored crimson-gold sentinel holding cracked Earth hologram, emerald mystic with lantern, Pod 07, and 3 storm drones.',
            },
            {
              id: 'lab' as const,
              title: 'Sunset Orbital Workshop',
              img: '/competition/r1_scene_lab.webp',
              desc: 'Azure ring stabilizer on brass tripod workbench, planetary orbit chalkboard, open red toolbox, blueprints, and coffee mug.',
            },
          ].map((scene) => (
            <div key={scene.id} className="command-inset rounded-xl border border-slateborder p-3 flex gap-3 items-center">
              <img src={scene.img} alt={scene.title} className="h-20 w-32 rounded-lg object-cover border border-slateborder shrink-0" />
              <div className="min-w-0 space-y-1.5 flex-1">
                <p className="font-display text-sm font-bold text-white truncate">{scene.title}</p>
                <p className="text-[11px] text-slate-300 line-clamp-2">{scene.desc}</p>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSelectCuratedScene(scene.id, scene.title)}
                  className="rounded-lg border border-arcblue/60 bg-arcblue/20 px-2.5 py-1 font-mono text-[11px] font-bold text-[#BAE6FD] hover:bg-arcblue hover:text-black disabled:opacity-50"
                >
                  Set Active Reference
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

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
              Total Allowance (6 Slots × Per-Slot) *
            </label>
            <input
              id="cms-r1-max-gen"
              type="number"
              min={1}
              max={120}
              value={maxGenerations}
              onChange={(e) => setMaxGenerations(e.target.value)}
              placeholder="e.g. 18"
              required
              className="command-inset w-full rounded-lg px-3 py-2 font-mono text-sm text-white mb-1.5"
            />
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[10px]">
              <div>
                <span className="text-slate-400">Gen/Slot:</span>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={maxGenerationsPerSlot}
                  onChange={(e) => {
                    setMaxGenerationsPerSlot(e.target.value);
                    const per = Number(e.target.value) || 3;
                    setMaxGenerations(String(per * 6));
                  }}
                  className="command-inset w-full rounded px-2 py-1 text-xs text-avengergold"
                />
              </div>
              <div>
                <span className="text-slate-400">Slot Secs:</span>
                <input
                  type="number"
                  min={10}
                  max={900}
                  value={slotDurationSeconds}
                  onChange={(e) => setSlotDurationSeconds(e.target.value)}
                  className="command-inset w-full rounded px-2 py-1 text-xs text-arcblue"
                />
              </div>
            </div>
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
              Round 1 Image Generation Engine
            </label>
            <select
              id="cms-r1-provider"
              value={imageProvider}
              onChange={(e) => setImageProvider(e.target.value as 'cloudflare' | 'gemini' | 'auto')}
              className="command-inset w-full rounded-lg px-2.5 py-2 font-mono text-xs text-latveria mb-1.5"
            >
              <option value="cloudflare">Cloudflare Workers AI (Free 10k Neurons/day • Recommended)</option>
              <option value="gemini">Google Gemini Nano Banana (Participant Paid Key)</option>
              <option value="auto">Auto: Participant Gemini Key -&gt; Cloudflare Fallback</option>
            </select>
            {imageProvider !== 'gemini' ? (
              <select
                id="cms-r1-model"
                value={cloudflareImageModel}
                onChange={(e) => setCloudflareImageModel(e.target.value)}
                className="command-inset w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px] text-arcblue"
              >
                <option value="@cf/black-forest-labs/flux-1-schnell">@cf/black-forest-labs/flux-1-schnell (Fast Free Tier)</option>
                <option value="@cf/bytedance/stable-diffusion-xl-lightning">@cf/bytedance/stable-diffusion-xl-lightning (4-Step 1024px)</option>
                <option value="@cf/leonardo/lucid-origin">@cf/leonardo/lucid-origin (Artistic Composition)</option>
                <option value="@cf/stabilityai/stable-diffusion-xl-base-1.0">@cf/stabilityai/stable-diffusion-xl-base-1.0 (SDXL Base)</option>
              </select>
            ) : (
              <>
                <select
                  id="cms-r1-model"
                  value={requiredImageModel}
                  onChange={(e) => setRequiredImageModel(e.target.value)}
                  className="command-inset w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px] text-arcblue mb-1"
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
                  className="command-inset w-full rounded-lg px-2.5 py-1 font-mono text-[11px] text-slate-200"
                >
                  <option value="COMPATIBLE">Compatible: Allow 2.5 + 3.1/2.1 Nano Banana</option>
                  <option value="STRICT">Strict: Selected Image Model Only</option>
                </select>
              </>
            )}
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

      {/* Cloudflare Workers AI Organizer Credential Vault */}
      <form onSubmit={(e) => void handleSaveCloudflare(e)} className="command-surface rounded-2xl border border-arcblue/40 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
          <div>
            <p className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-arcblue">
              CLOUDFLARE WORKERS AI IMAGE VAULT • AES-256-GCM ENCRYPTED
            </p>
            <h4 className="font-display text-base font-extrabold uppercase text-white flex items-center gap-2">
              <Cloud className="h-4 w-4 text-arcblue" /> Connect Cloudflare Image Generation (Free 10,000 Neurons/day)
            </h4>
          </div>
          {cfStatus?.configured ? (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-latveria/60 bg-latveria/15 px-3 py-1 font-mono text-xs font-bold text-[#ECFDF5]">
              <CheckCircle2 className="h-3.5 w-3.5" /> CONNECTED ({cfStatus.source} • {cfStatus.accountIdMasked})
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-500/20 px-3 py-1 font-mono text-xs font-bold text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5" /> SETUP NEEDED TO GENERATE ROUND 1 IMAGES
            </span>
          )}
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">
          Using Cloudflare Workers AI lets all student squads generate Round 1 images seamlessly without attaching a credit card or Google Cloud Billing to their free Gemini AI Studio keys.
          In Cloudflare Dashboard (<strong>dash.cloudflare.com -&gt; AI -&gt; Workers AI -&gt; Use REST API</strong>), copy your <strong>Account ID</strong> and create a <strong>Workers AI API Token</strong>.
        </p>

        <div className="grid gap-3 sm:grid-cols-2 text-xs">
          <div>
            <label htmlFor="cf-account-id" className="block font-mono text-[11px] font-bold text-slate-200 mb-1">
              Cloudflare Account ID
            </label>
            <input
              id="cf-account-id"
              type="text"
              autoComplete="off"
              value={cfAccountId}
              onChange={(e) => setCfAccountId(e.target.value)}
              placeholder="e.g. a1b2c3d4e5f60718293a4b5c6d7e8f90"
              className="command-inset w-full rounded-lg px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label htmlFor="cf-api-token" className="block font-mono text-[11px] font-bold text-slate-200 mb-1">
              Workers AI API Token
            </label>
            <div className="relative">
              <input
                id="cf-api-token"
                type={showCfToken ? 'text' : 'password'}
                autoComplete="off"
                value={cfApiToken}
                onChange={(e) => setCfApiToken(e.target.value)}
                placeholder="Paste Cloudflare Workers AI Bearer token"
                className="command-inset w-full rounded-lg py-2 pl-3 pr-9 font-mono text-xs text-white"
              />
              <button
                type="button"
                onClick={() => setShowCfToken((v) => !v)}
                aria-label={showCfToken ? 'Hide token' : 'Show token'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                {showCfToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-mono text-slate-400">
            {cfStatus?.verifiedModel
              ? `Last verified probe: ${cfStatus.verifiedModel}${cfStatus.verifiedAt ? ` • ${new Date(cfStatus.verifiedAt).toLocaleString()}` : ''}`
              : 'Token is encrypted before storage and never returned to browsers, judges, or participants.'}
          </div>
          <div className="flex items-center gap-2">
            {cfStatus?.source === 'VAULT' && (
              <button
                type="button"
                disabled={savingCf}
                onClick={() => void handleClearCloudflare()}
                className="inline-flex items-center gap-1 rounded-lg border border-crimson/50 bg-crimson/15 px-3 py-2 font-mono text-xs font-bold text-red-200 hover:bg-crimson hover:text-white disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" /> Remove Vault Key
              </button>
            )}
            <button
              type="submit"
              disabled={savingCf || !cfAccountId.trim() || !cfApiToken.trim()}
              className="inline-flex items-center gap-2 rounded-xl bg-arcblue px-4 py-2 font-display text-xs font-extrabold uppercase tracking-wider text-[#04060B] hover:bg-sky-300 disabled:opacity-50"
            >
              <Cloud className="h-4 w-4" />
              {savingCf ? 'Probing & Encrypting...' : 'Verify & Save Cloudflare Credentials'}
            </button>
          </div>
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
