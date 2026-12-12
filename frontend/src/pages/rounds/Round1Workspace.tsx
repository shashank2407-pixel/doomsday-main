import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Columns2,
  Copy,
  Eye,
  EyeOff,
  Image as ImageIcon,
  KeyRound,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  MessageSquare,
  PanelRightClose,
  PanelRightOpen,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { useAuth } from '../../hooks/useAuth';

interface GenerationItem {
  id: string;
  slot_number?: number;
  generation_number: number;
  prompt_text: string;
  model_name: string;
  status: 'SUCCEEDED' | 'FAILED';
  full_asset_id: string | null;
  thumbnail_asset_id: string | null;
  error_code: string | null;
  error_message: string | null;
  provider_latency_ms: number | null;
  created_at: string;
  completed_at: string | null;
}

interface SlotSubmissionItem {
  id: string;
  slot_number: number;
  selected_generation_id: string | null;
  final_asset_id: string | null;
  prompt_text: string;
  status: 'SUBMITTED' | 'AUTO_SAVED' | 'MISSING';
  auto_saved: boolean;
  generation_number: number | null;
  submitted_at: string;
}

interface ChatMessage {
  id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  suggested_prompt: string | null;
  referenced_generation_id: string | null;
  model_used: string | null;
  created_at: string;
}

interface WorkspaceResponse {
  round: {
    id: number;
    title: string;
    tagline: string;
    status: string;
    opensAt: string | null;
    closesAt: string | null;
    pausedAt: string | null;
    referenceAssetId: string | null;
  };
  config: {
    slotCount?: number;
    slotDurationSeconds?: number;
    durationSeconds?: number;
    maxGenerationsPerSlot?: number;
    maxGenerations: number | null;
    imageProvider?: 'cloudflare' | 'gemini' | 'auto';
    cloudflareImageModel?: string;
    cloudflareConfigured?: boolean;
    requiredImageModel: string;
    aiAssistantEnabled: boolean;
    firstFinisherEnabled: boolean;
    submissionLocked: boolean;
    minPromptChars: number;
    maxPromptChars: number;
    challengeBrief?: string;
  };
  schedule?: {
    slotCount: number;
    slotDurationSeconds: number;
    totalDurationSeconds: number;
    roundStatus: string;
    activeSlotNumber: number;
    slotElapsedSeconds: number;
    slotRemainingSeconds: number;
    roundRemainingSeconds: number;
    allSlotsExpired: boolean;
    activeSlotTitle: string;
    slots: Array<{
      slot_number: number;
      title: string;
      observation_seconds: number;
      status: 'UPCOMING' | 'ACTIVE' | 'EXPIRED';
    }>;
  };
  slotUsage?: Record<number, { used: number; reserved: number; failed: number; remaining: number; maxPerSlot: number }>;
  slotSubmissions?: SlotSubmissionItem[];
  session: {
    id: string;
    workflowStatus: 'NOT_STARTED' | 'IN_PROGRESS' | 'READY_TO_SUBMIT' | 'SUBMITTED' | 'LOCKED';
    totalAllowance: number | null;
    successfulGenerations: number;
    reservedGenerations: number;
    failedGenerations: number;
    remainingGenerations: number | null;
    textChatTurns: number;
    selectedGenerationId: string | null;
    submittedAt: string | null;
    lockedAt: string | null;
    resubmissionCount: number;
    lastResubmitReason: string | null;
  };
  selectedGeneration: GenerationItem | null;
  finalSubmission: {
    id: string;
    prompt_text: string;
    status: string;
    blind_alias: string | null;
    submitted_at: string;
    submission_order: number | null;
    generation_number_used: number | null;
    generation_count_used: number;
    max_generations_allowance: number | null;
    final_asset_id: string | null;
    is_first_finisher: boolean;
  } | null;
  generations: GenerationItem[];
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
  chatHistory: ChatMessage[];
}

interface Props {
  round: any;
}

const WORKFLOW_BADGE: Record<string, { label: string; style: string }> = {
  NOT_STARTED: { label: 'NOT STARTED', style: 'border-slateborder bg-[#070A14] text-slate-300' },
  IN_PROGRESS: { label: 'IN PROGRESS', style: 'border-arcblue/60 bg-arcblue/15 text-[#BAE6FD]' },
  READY_TO_SUBMIT: { label: 'READY TO SUBMIT', style: 'border-avengergold/60 bg-avengergold/15 text-avengergold' },
  SUBMITTED: { label: 'SUBMITTED', style: 'border-latveria/60 bg-latveria/20 text-[#ECFDF5]' },
  LOCKED: { label: 'FINAL LOCKED', style: 'border-latveria bg-latveria/25 text-[#ECFDF5]' },
};

export const Round1Workspace: React.FC<Props> = ({ round }) => {
  const { user, refreshMe } = useAuth();

  const [workspace, setWorkspace] = useState<WorkspaceResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [gateBlocked, setGateBlocked] = useState<{ code: string; message: string; requiredImageModel?: string } | null>(null);
  const [page, setPage] = useState(1);

  // Prompt & generation state
  const [promptText, setPromptText] = useState('');
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState('');
  const [genNotice, setGenNotice] = useState('');
  const [selectingId, setSelectingId] = useState<string | null>(null);

  // Comparison & Full-Res Modals
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [lightboxGen, setLightboxGen] = useState<GenerationItem | null>(null);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [submittingFinal, setSubmittingFinal] = useState(false);
  const [slotFilterView, setSlotFilterView] = useState<'ACTIVE' | 'ALL' | number>('ALL');
  const [liveSlotSecLeft, setLiveSlotSecLeft] = useState(0);
  const [liveRoundSecLeft, setLiveRoundSecLeft] = useState(0);
  const [submittingSlot, setSubmittingSlot] = useState(false);

  // Integrated AI Assistant (collapsible)
  const [assistantOpen, setAssistantOpen] = useState(true);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState('');
  const [attachSelectedToChat, setAttachSelectedToChat] = useState(true);
  const [copiedPromptId, setCopiedPromptId] = useState<string | null>(null);

  // Inline key verification / replacement when image capability fails
  const [reverifyBusy, setReverifyBusy] = useState(false);
  const [newKeyInput, setNewKeyInput] = useState('');
  const [showNewKey, setShowNewKey] = useState(false);
  const [keyActionMsg, setKeyActionMsg] = useState('');

  const loadWorkspace = useCallback(async (targetPage = page) => {
    try {
      const data = await apiRequest<WorkspaceResponse>(`/round1/workspace?page=${targetPage}&pageSize=8`);
      setWorkspace(data);
      setGateBlocked(null);
      if (data.selectedGeneration && !promptText) {
        setPromptText(data.selectedGeneration.prompt_text);
      }
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'R1_IMAGE_CAPABILITY_UNVERIFIED' || err.code === 'API_ONBOARDING_REQUIRED')) {
        setGateBlocked({
          code: err.code,
          message: err.message,
          requiredImageModel: err.details?.requiredImageModel || 'gemini-2.5-flash-image',
        });
      } else if (err instanceof ApiError) {
        setGenError(err.message);
      }
    } finally {
      setLoading(false);
    }
  }, [page]);

  useEffect(() => {
    void loadWorkspace(page);
  }, [loadWorkspace, page, round?.status, round?.version, user?.imageGenerationVerified]);

  useEffect(() => {
    if (!workspace?.schedule) return;
    const baseSlotLeft = workspace.schedule.slotRemainingSeconds;
    const baseRoundLeft = workspace.schedule.roundRemainingSeconds;
    const mountedAt = Date.now();
    const isActiveRound = workspace.round.status === 'ACTIVE' && !workspace.round.pausedAt;
    let triggeredAdvance = false;

    const tick = () => {
      const elapsed = isActiveRound ? Math.floor((Date.now() - mountedAt) / 1000) : 0;
      const sLeft = Math.max(0, baseSlotLeft - elapsed);
      const rLeft = Math.max(0, baseRoundLeft - elapsed);
      setLiveSlotSecLeft(sLeft);
      setLiveRoundSecLeft(rLeft);
      if (isActiveRound && baseSlotLeft > 0 && sLeft === 0 && !triggeredAdvance) {
        triggeredAdvance = true;
        window.setTimeout(() => {
          void loadWorkspace(1);
        }, 1200);
      }
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [workspace?.schedule?.activeSlotNumber, workspace?.schedule?.slotRemainingSeconds, workspace?.schedule?.roundRemainingSeconds, workspace?.round.status, workspace?.round.pausedAt, loadWorkspace]);

  const handleReverifyExistingKey = async () => {
    setReverifyBusy(true);
    setKeyActionMsg('');
    try {
      const res = await apiRequest('/onboarding/gemini-verify-image', { method: 'POST' });
      await refreshMe();
      setKeyActionMsg(`Verified ${res.verifiedImageModel || 'gemini-2.5-flash-image'}! Entering Round 1...`);
      await loadWorkspace(1);
    } catch (err) {
      setKeyActionMsg(err instanceof ApiError ? err.message : 'Image verification failed.');
    } finally {
      setReverifyBusy(false);
    }
  };

  const handleReplaceImageKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newKeyInput.trim()) return;
    setReverifyBusy(true);
    setKeyActionMsg('');
    try {
      await apiRequest('/onboarding/gemini-key', {
        method: 'POST',
        body: JSON.stringify({ apiKey: newKeyInput.trim(), requireImageCapability: true }),
      });
      setNewKeyInput('');
      setShowNewKey(false);
      await refreshMe();
      setKeyActionMsg('New key verified with image generation output! Entering Round 1...');
      await loadWorkspace(1);
    } catch (err) {
      setKeyActionMsg(err instanceof ApiError ? err.message : 'Key verification failed.');
    } finally {
      setReverifyBusy(false);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!workspace || generating) return;
    setGenError('');
    setGenNotice('');

    const clean = promptText.trim();
    if (clean.length < workspace.config.minPromptChars) {
      setGenError(`Please write at least ${workspace.config.minPromptChars} characters describing the scene.`);
      return;
    }

    setGenerating(true);
    const idempotencyKey = typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const activeSlotNum = workspace.schedule?.activeSlotNumber ?? 1;
    try {
      const res = await apiRequest<{ generation: GenerationItem }>('/round1/generations', {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify({ promptText: clean, slotNumber: activeSlotNum }),
      });
      setGenNotice(
        `Slot #${activeSlotNum} Generation #${res.generation.generation_number} created cleanly. Inspect, refine your prompt, or press Submit Slot #${activeSlotNum}.`
      );
      setPage(1);
      await loadWorkspace(1);
    } catch (err) {
      if (err instanceof ApiError) {
        setGenError(err.message);
        if (err.code === 'R1_IMAGE_CAPABILITY_UNVERIFIED') {
          await refreshMe();
          await loadWorkspace(page);
        }
      } else {
        setGenError('Image generation request failed cleanly without consuming your credit.');
      }
      await loadWorkspace(page);
    } finally {
      setGenerating(false);
    }
  };

  const handleSelectGeneration = async (gen: GenerationItem) => {
    if (!workspace || workspace.session.workflowStatus === 'LOCKED' || gen.status !== 'SUCCEEDED') return;
    setSelectingId(gen.id);
    setGenError('');
    try {
      await apiRequest(`/round1/generations/${gen.id}/select`, { method: 'POST' });
      setGenNotice(`Generation #${gen.generation_number} marked as your active candidate for final review.`);
      await loadWorkspace(page);
    } catch (err) {
      setGenError(err instanceof ApiError ? err.message : 'Could not select generation.');
    } finally {
      setSelectingId(null);
    }
  };

  const toggleCompare = (genId: string) => {
    setCompareIds((prev) =>
      prev.includes(genId) ? prev.filter((id) => id !== genId) : prev.length >= 4 ? [...prev.slice(1), genId] : [...prev, genId]
    );
  };

  const handleFinalSubmit = async () => {
    if (!workspace?.selectedGeneration || submittingFinal) return;
    setSubmittingFinal(true);
    setGenError('');
    try {
      await apiRequest('/round1/final-submit', {
        method: 'POST',
        body: JSON.stringify({
          generationId: workspace.selectedGeneration.id,
          confirmSubmission: true,
        }),
      });
      setConfirmSubmitOpen(false);
      setGenNotice('Official Round 1 Final Submission confirmed and locked for judging!');
      await loadWorkspace(page);
    } catch (err) {
      setGenError(err instanceof ApiError ? err.message : 'Final submission failed.');
    } finally {
      setSubmittingFinal(false);
    }
  };

  const handleSubmitActiveSlot = async (generationId: string) => {
    if (!workspace || submittingSlot) return;
    const activeSlotNum = workspace.schedule?.activeSlotNumber ?? 1;
    setSubmittingSlot(true);
    setGenError('');
    setGenNotice('');
    try {
      await apiRequest(`/round1/slots/${activeSlotNum}/submit`, {
        method: 'POST',
        body: JSON.stringify({ generationId }),
      });
      setGenNotice(`Slot #${activeSlotNum} image officially submitted cleanly!`);
      await loadWorkspace(page);
    } catch (err) {
      setGenError(err instanceof ApiError ? err.message : 'Unable to submit active slot image.');
    } finally {
      setSubmittingSlot(false);
    }
  };

  const handleSendChat = async (overrideMsg?: string) => {
    const text = (overrideMsg ?? chatInput).trim();
    if (!text || chatBusy || !workspace) return;
    setChatError('');
    setChatBusy(true);
    try {
      await apiRequest('/round1/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: text,
          currentPrompt: promptText,
          selectedGenerationId: attachSelectedToChat ? workspace.selectedGeneration?.id ?? null : null,
        }),
      });
      if (!overrideMsg) setChatInput('');
      await loadWorkspace(page);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : 'Assistant request failed. Your image credits were unaffected.');
    } finally {
      setChatBusy(false);
    }
  };

  const applySuggestedPrompt = (msgId: string, suggested: string) => {
    setPromptText(suggested);
    setCopiedPromptId(msgId);
    window.setTimeout(() => setCopiedPromptId(null), 1800);
  };

  if (loading) {
    return (
      <div className="command-surface flex items-center justify-center rounded-2xl p-10 text-sm text-slate-300">
        <Loader2 className="mr-2 h-5 w-5 animate-spin text-arcblue" /> Loading Round 1 Studio...
      </div>
    );
  }

  // Strict Round 1 Image Generation Capability Gate (Part 2)
  if (gateBlocked) {
    return (
      <div className="command-surface rounded-2xl border border-amber-400/50 p-6 sm:p-8 space-y-5 max-w-3xl mx-auto">
        <div className="flex items-start gap-3">
          <KeyRound className="h-7 w-7 shrink-0 text-avengergold mt-0.5" />
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-avengergold">
              ROUND 1 ACCESS LOCKED • GEMINI 2.5 FLASH IMAGE REQUIRED
            </p>
            <h2 className="mt-1 font-display text-2xl font-extrabold uppercase text-white">
              Verify Image Generation Access Before Entering Round 1
            </h2>
            <p className="mt-2 text-sm text-slate-200">{gateBlocked.message}</p>
          </div>
        </div>

        {keyActionMsg && (
          <div className="rounded-xl border border-arcblue/50 bg-arcblue/15 px-4 py-3 text-xs text-slate-100">
            {keyActionMsg}
          </div>
        )}

        <div className="command-inset rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-300">
            Already enabled billing or <code className="text-arcblue">{gateBlocked.requiredImageModel}</code> on your saved key?
          </div>
          <button
            type="button"
            disabled={reverifyBusy}
            onClick={() => void handleReverifyExistingKey()}
            className="inline-flex items-center gap-2 rounded-lg bg-avengergold px-4 py-2 font-mono text-xs font-bold uppercase text-[#04060B] hover:bg-[#ffd04d] disabled:opacity-60"
          >
            {reverifyBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            Re-Verify Existing Key
          </button>
        </div>

        <form onSubmit={(e) => void handleReplaceImageKey(e)} className="space-y-3 border-t border-slateborder pt-4">
          <label htmlFor="r1-replace-key" className="block font-mono text-xs font-bold uppercase text-slate-200">
            Or Replace With Another Gemini 2.5 Key Supporting <code className="text-arcblue">{gateBlocked.requiredImageModel}</code>
          </label>
          <div className="relative flex gap-2">
            <div className="relative flex-1">
              <input
                id="r1-replace-key"
                type={showNewKey ? 'text' : 'password'}
                value={newKeyInput}
                onChange={(e) => setNewKeyInput(e.target.value)}
                placeholder="AIzaSy..."
                className="command-inset w-full rounded-xl py-2.5 pl-3 pr-10 font-mono text-sm text-white"
              />
              <button
                type="button"
                onClick={() => setShowNewKey((v) => !v)}
                aria-label={showNewKey ? 'Hide key' : 'Show key'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
              >
                {showNewKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            <button
              type="submit"
              disabled={reverifyBusy || !newKeyInput.trim()}
              className="rounded-xl bg-latveria px-5 py-2.5 font-mono text-xs font-bold uppercase text-[#04060B] hover:bg-emerald-400 disabled:opacity-50"
            >
              Verify &amp; Unlock
            </button>
          </div>
        </form>
      </div>
    );
  }

  if (!workspace) return null;

  const { session, config, generations, selectedGeneration, finalSubmission } = workspace;
  const isLocked = session.workflowStatus === 'LOCKED' || Boolean(finalSubmission);
  const needsCloudflareSetup = config.imageProvider === 'cloudflare' && config.cloudflareConfigured === false;
  const activeSlotNum = workspace.schedule?.activeSlotNumber ?? 1;
  const slotCount = workspace.schedule?.slotCount ?? config.slotCount ?? 6;
  const slotSubmissions = workspace.slotSubmissions ?? [];
  const activeSlotSubmission = slotSubmissions.find((s) => s.slot_number === activeSlotNum) ?? null;
  const activeSlotUsage = workspace.slotUsage?.[activeSlotNum] ?? {
    used: 0,
    reserved: 0,
    failed: 0,
    remaining: config.maxGenerationsPerSlot ?? 3,
    maxPerSlot: config.maxGenerationsPerSlot ?? 3,
  };
  const activeSlotGens = generations.filter((g) => (g.slot_number ?? 1) === activeSlotNum && g.status === 'SUCCEEDED');
  const activeCandidateForSlot =
    selectedGeneration && (selectedGeneration.slot_number ?? 1) === activeSlotNum && selectedGeneration.status === 'SUCCEEDED'
      ? selectedGeneration
      : activeSlotGens[0] ?? null;

  const canGenerate =
    workspace.round.status === 'ACTIVE' &&
    !isLocked &&
    !config.submissionLocked &&
    !needsCloudflareSetup &&
    !workspace.schedule?.allSlotsExpired &&
    activeSlotSubmission?.status !== 'SUBMITTED' &&
    activeSlotUsage.remaining > 0 &&
    config.maxGenerations !== null &&
    (session.remainingGenerations ?? 0) > 0;

  const workflowMeta = WORKFLOW_BADGE[session.workflowStatus] ?? WORKFLOW_BADGE.IN_PROGRESS;
  const visibleGenerations =
    slotFilterView === 'ALL'
      ? generations
      : slotFilterView === 'ACTIVE'
      ? generations.filter((g) => (g.slot_number ?? 1) === activeSlotNum)
      : generations.filter((g) => (g.slot_number ?? 1) === slotFilterView);
  const succeededList = generations.filter((g) => g.status === 'SUCCEEDED');
  const compareItems = succeededList.filter((g) => compareIds.includes(g.id));

  return (
    <div className="space-y-4">
      {/* Compact Workspace Top Bar (Part 9 Minimal Structure) */}
      <div className="command-surface rounded-2xl p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-avengergold">
              ROUND 1 STUDIO •{' '}
              {config.imageProvider === 'cloudflare'
                ? `CLOUDFLARE • ${config.cloudflareImageModel || config.requiredImageModel}`
                : config.imageProvider === 'auto'
                ? `AUTO • ${config.requiredImageModel}`
                : config.requiredImageModel}
            </span>
            <span className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold uppercase ${workflowMeta.style}`}>
              {workflowMeta.label}
            </span>
            {finalSubmission?.is_first_finisher && (
              <span className="rounded border border-avengergold bg-avengergold/20 px-2 py-0.5 font-mono text-[11px] font-bold text-avengergold">
                FIRST FINISHER
              </span>
            )}
          </div>
          <h2 className="font-display text-xl sm:text-2xl font-extrabold uppercase text-white">
            {workspace.round.title}
          </h2>
          <p className="text-xs text-slate-300">{workspace.round.tagline}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Active 5-Min Reference Slot Meter */}
          <div className="command-inset rounded-xl px-3.5 py-2 text-right font-mono border border-avengergold/40">
            <p className="text-[10px] uppercase tracking-wider text-avengergold">
              Slot #{activeSlotNum} / {slotCount} Window
            </p>
            <p className="text-sm font-bold text-white">
              {workspace.round.status === 'ACTIVE' && !workspace.schedule?.allSlotsExpired ? (
                <>
                  <span className="text-[#FEF08A]">
                    {Math.floor(liveSlotSecLeft / 60)}:{String(liveSlotSecLeft % 60).padStart(2, '0')}
                  </span>{' '}
                  <span className="text-xs text-slate-400">
                    ({Math.floor(liveRoundSecLeft / 60)}m total left)
                  </span>
                </>
              ) : (
                <span className="text-slate-300">{workspace.round.status}</span>
              )}
            </p>
          </div>

          {/* Per-Slot & Total Generation Allowance Meter */}
          <div className="command-inset rounded-xl px-3.5 py-2 text-right font-mono">
            {config.maxGenerations === null ? (
              <span className="text-xs font-bold text-amber-300">Allowance Pending Admin CMS</span>
            ) : (
              <div>
                <p className="text-[10px] uppercase tracking-wider text-slate-400">
                  Slot #{activeSlotNum} Attempts
                </p>
                <p className="text-sm font-bold text-white">
                  <span className={activeSlotUsage.remaining > 0 ? 'text-latveria' : 'text-crimson'}>
                    {activeSlotUsage.remaining} / {activeSlotUsage.maxPerSlot} left
                  </span>{' '}
                  <span className="text-xs text-slate-400">
                    (Total {session.successfulGenerations}/{config.maxGenerations})
                  </span>
                </p>
              </div>
            )}
          </div>

          {config.aiAssistantEnabled && (
            <button
              type="button"
              onClick={() => setAssistantOpen((v) => !v)}
              className="inline-flex items-center gap-2 rounded-xl border border-arcblue/60 bg-arcblue/15 px-3.5 py-2.5 font-mono text-xs font-bold text-[#E0F2FE] hover:bg-arcblue hover:text-[#04060B]"
            >
              {assistantOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
              AI Assistant
            </button>
          )}
        </div>
      </div>

      {/* 6-Slot Timed Reference Progress & Auto-Save Tracker */}
      <div className="command-surface rounded-2xl border border-arcblue/40 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="font-mono text-[11px] font-bold uppercase tracking-[0.18em] text-arcblue">
              6-REFERENCE STAGE TIMELINE (5 MIN PER IMAGE • 30 MIN TOTAL)
            </p>
            <p className="text-xs text-slate-300">
              Watch the stage screen for the current Reference Image. Generate up to {activeSlotUsage.maxPerSlot} images per 5-minute window and press Submit—or your most recent generated image auto-saves when the 5-minute timer expires.
            </p>
          </div>
          <span className="font-mono text-xs font-bold text-avengergold">
            Active: {workspace.schedule?.activeSlotTitle ?? `Reference Scene 0${activeSlotNum}`}
          </span>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
          {Array.from({ length: slotCount }, (_, idx) => idx + 1).map((sNum) => {
            const slotMeta = workspace.schedule?.slots?.find((s) => s.slot_number === sNum);
            const sub = slotSubmissions.find((s) => s.slot_number === sNum);
            const usage = workspace.slotUsage?.[sNum] ?? { used: 0, remaining: activeSlotUsage.maxPerSlot, maxPerSlot: activeSlotUsage.maxPerSlot };
            const isActive = sNum === activeSlotNum && workspace.round.status === 'ACTIVE' && !workspace.schedule?.allSlotsExpired;
            const statusLabel = sub
              ? sub.status === 'SUBMITTED'
                ? 'SUBMITTED ✓'
                : sub.status === 'AUTO_SAVED'
                ? 'AUTO-SAVED ✓'
                : 'MISSED'
              : isActive
              ? `LIVE (${Math.floor(liveSlotSecLeft / 60)}:${String(liveSlotSecLeft % 60).padStart(2, '0')})`
              : slotMeta?.status === 'EXPIRED'
              ? 'CLOSED'
              : 'LOCKED';
            return (
              <div
                key={sNum}
                className={`rounded-xl border p-2.5 font-mono text-xs space-y-1.5 ${
                  isActive
                    ? 'border-avengergold bg-avengergold/10'
                    : sub?.status === 'SUBMITTED' || sub?.status === 'AUTO_SAVED'
                    ? 'border-latveria/55 bg-latveria/10'
                    : 'border-slateborder bg-[#070A14]'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white">REF #{sNum}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      sub?.status === 'SUBMITTED' || sub?.status === 'AUTO_SAVED'
                        ? 'bg-latveria/25 text-[#ECFDF5]'
                        : isActive
                        ? 'bg-avengergold text-[#04060B]'
                        : 'bg-slate-800 text-slate-300'
                    }`}
                  >
                    {statusLabel}
                  </span>
                </div>
                {sub?.final_asset_id ? (
                  <img
                    src={`/api/v1/media/private/${sub.final_asset_id}`}
                    alt={`Slot ${sNum} saved`}
                    className="h-14 w-full rounded object-cover border border-white/10 bg-black"
                  />
                ) : (
                  <div className="h-14 w-full rounded border border-dashed border-slateborder/60 flex items-center justify-center text-[10px] text-slate-400">
                    {usage.used}/{usage.maxPerSlot} gens
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Reference Image (Shown During OBSERVATION or Post-REVEAL) */}
      {workspace.round.referenceAssetId && (
        <div className="command-surface rounded-2xl border border-arcblue/50 p-4 flex flex-col sm:flex-row items-center gap-4">
          <img
            src={`/api/v1/media/private/${workspace.round.referenceAssetId}`}
            alt="Round 1 Reference Scene"
            className="max-h-56 rounded-xl border border-slateborder bg-black object-contain"
          />
          <div className="space-y-1">
            <p className="font-mono text-xs font-bold uppercase tracking-wider text-arcblue">
              {workspace.round.status === 'OBSERVATION' ? 'OBSERVATION BRIEFING — STUDY CLOSELY' : 'OFFICIAL REFERENCE SCENE'}
            </p>
            <p className="text-sm text-slate-200">
              Analyze composition, foreground subjects, lighting direction, color contrast, and background depth before crafting your iterative prompts.
            </p>
          </div>
        </div>
      )}

      {/* Resubmission Override Notice if unlocked by Admin */}
      {!isLocked && session.resubmissionCount > 0 && session.lastResubmitReason && (
        <div className="rounded-xl border border-amber-400/50 bg-amber-500/15 px-4 py-3 text-xs text-amber-100">
          <strong>Admin Resubmission Unlocked (Override #{session.resubmissionCount}):</strong> {session.lastResubmitReason}.
          You may refine prompts or submit a new final selection.
        </div>
      )}

      {config.imageProvider === 'cloudflare' && config.cloudflareConfigured === false && (
        <div role="alert" className="rounded-xl border border-amber-400/60 bg-amber-500/15 px-4 py-3 text-xs text-amber-100">
          <strong>Cloudflare Image Engine Setup Pending:</strong> Round 1 uses Cloudflare Workers AI, and organizer credentials have not been configured yet. An Admin can add them inside the Round 1 CMS Panel.
        </div>
      )}

      {/* Alerts */}
      {genError && (
        <div role="alert" className="flex items-start gap-2.5 rounded-xl border border-crimson bg-crimson/20 px-4 py-3 text-xs sm:text-sm text-[#FFE4E6]">
          <AlertTriangle className="h-4 w-4 shrink-0 text-crimson mt-0.5" />
          <span>{genError}</span>
        </div>
      )}
      {genNotice && (
        <div role="status" className="flex items-start gap-2.5 rounded-xl border border-latveria bg-latveria/20 px-4 py-3 text-xs sm:text-sm text-[#ECFDF5]">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-latveria mt-0.5" />
          <span>{genNotice}</span>
        </div>
      )}

      {/* Main Split: Workspace Left + Collapsible AI Copilot Right */}
      <div className={`grid gap-5 ${assistantOpen && config.aiAssistantEnabled ? 'lg:grid-cols-12' : 'grid-cols-1'}`}>
        <div className={assistantOpen && config.aiAssistantEnabled ? 'lg:col-span-8 space-y-5' : 'space-y-5'}>
          {/* Locked Official Final Receipt */}
          {isLocked && finalSubmission && (
            <div className="command-surface rounded-2xl border-2 border-latveria p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-latveria">
                  <Lock className="h-5 w-5" />
                  <h3 className="font-display text-lg font-extrabold uppercase">
                    Final Submission Locked &amp; Recorded
                  </h3>
                </div>
                <span className="font-mono text-xs text-slate-300">
                  Order #{finalSubmission.submission_order ?? '—'} • Submitted {new Date(finalSubmission.submitted_at).toLocaleTimeString()}
                </span>
              </div>
              <div className="grid gap-4 md:grid-cols-12 items-start">
                {finalSubmission.final_asset_id && (
                  <div className="md:col-span-5 rounded-xl border border-slateborder bg-black p-2">
                    <img
                      src={`/api/v1/media/private/${finalSubmission.final_asset_id}`}
                      alt="Final Submitted Artwork"
                      className="w-full max-h-64 object-contain rounded-lg"
                    />
                  </div>
                )}
                <div className="md:col-span-7 space-y-2 text-xs">
                  <p className="font-mono text-avengergold font-bold">
                    SUBMITTED CANDIDATE: Generation #{finalSubmission.generation_number_used ?? '—'} (
                    {finalSubmission.generation_count_used}/{finalSubmission.max_generations_allowance ?? '—'} credits used)
                  </p>
                  <div className="command-inset rounded-xl p-3 text-sm text-slate-100 whitespace-pre-wrap">
                    {finalSubmission.prompt_text}
                  </div>
                  <p className="text-slate-400">
                    Submissions are permanently locked against edits. Only an audited Administrator override can reopen resubmission.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* Prompt Editor & Active Image Preview */}
          <div className="command-surface rounded-2xl p-5 space-y-4">
            <div className="grid gap-5 md:grid-cols-12 items-start">
              <form onSubmit={handleGenerate} className="md:col-span-7 space-y-3">
                <div className="flex items-center justify-between">
                  <label htmlFor="r1-prompt-editor" className="font-mono text-xs font-bold uppercase tracking-wider text-white">
                    Creative Scene Prompt Editor
                  </label>
                  <span className="font-mono text-[11px] text-slate-400">
                    {promptText.length} / {config.maxPromptChars} chars
                  </span>
                </div>
                <textarea
                  id="r1-prompt-editor"
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  disabled={isLocked || generating}
                  rows={8}
                  placeholder="Describe the scene with rich visual hierarchy: subject pose, camera lens, architectural depth, atmospheric lighting, palette, materials, and fine details..."
                  className="command-inset w-full rounded-xl p-3.5 text-sm leading-relaxed text-white focus:border-avengergold focus:outline-none disabled:opacity-65"
                />

                {!isLocked && (activeSlotUsage.remaining === 0 || activeSlotSubmission?.status === 'SUBMITTED') && (
                  <p className="rounded-lg border border-amber-400/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                    {activeSlotSubmission?.status === 'SUBMITTED'
                      ? `Slot #${activeSlotNum} is already submitted. Wait for the 5-minute display advance to begin the next reference scene.`
                      : `Slot #${activeSlotNum} generation cap (${activeSlotUsage.maxPerSlot}/${activeSlotUsage.maxPerSlot}) reached. Press Submit Slot #${activeSlotNum} Image below or let your latest generation auto-save when this 5-minute window ends.`}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="submit"
                    disabled={!canGenerate || generating || promptText.trim().length < config.minPromptChars}
                    className="inline-flex items-center gap-2 rounded-xl bg-avengergold px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[#04060B] hover:bg-[#ffd04d] disabled:opacity-50"
                  >
                    {generating ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Generating Image...
                      </>
                    ) : (
                      <>
                        <Wand2 className="h-4 w-4" />
                        Generate Image (Slot #{activeSlotNum})
                      </>
                    )}
                  </button>

                  {!isLocked && activeCandidateForSlot && workspace.round.status === 'ACTIVE' && !workspace.schedule?.allSlotsExpired && (
                    <button
                      type="button"
                      disabled={submittingSlot || activeSlotSubmission?.status === 'SUBMITTED'}
                      onClick={() => void handleSubmitActiveSlot(activeCandidateForSlot.id)}
                      className="inline-flex items-center gap-2 rounded-xl bg-latveria px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[#04060B] hover:bg-emerald-400 disabled:opacity-50"
                    >
                      <ShieldCheck className="h-4 w-4" />
                      {activeSlotSubmission?.status === 'SUBMITTED'
                        ? `Slot #${activeSlotNum} Submitted ✓`
                        : `Submit Slot #${activeSlotNum} Image (Gen #${activeCandidateForSlot.generation_number})`}
                    </button>
                  )}

                  {!isLocked && selectedGeneration && activeSlotNum === slotCount && (
                    <button
                      type="button"
                      onClick={() => setConfirmSubmitOpen(true)}
                      className="inline-flex items-center gap-2 rounded-xl border border-avengergold bg-avengergold/15 px-4 py-2.5 font-mono text-xs font-bold uppercase text-avengergold hover:bg-avengergold hover:text-[#04060B]"
                    >
                      <Lock className="h-4 w-4" />
                      Seal All Round 1 Early
                    </button>
                  )}
                </div>
              </form>

              {/* Selected Image Preview Pane */}
              <div className="md:col-span-5 command-inset rounded-xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-mono">
                  <span className="font-bold text-slate-200">
                    {selectedGeneration ? `SELECTED: GEN #${selectedGeneration.generation_number}` : 'ACTIVE PREVIEW'}
                  </span>
                  {selectedGeneration && (
                    <button
                      type="button"
                      onClick={() => setLightboxGen(selectedGeneration)}
                      className="inline-flex items-center gap-1 text-arcblue hover:text-white"
                    >
                      <Maximize2 className="h-3.5 w-3.5" /> Full Res
                    </button>
                  )}
                </div>

                {selectedGeneration?.full_asset_id ? (
                  <div className="space-y-2">
                    <img
                      src={`/api/v1/media/private/${selectedGeneration.full_asset_id}`}
                      alt={`Generation #${selectedGeneration.generation_number}`}
                      className="w-full max-h-60 rounded-lg bg-black object-contain border border-slateborder cursor-pointer"
                      onClick={() => setLightboxGen(selectedGeneration)}
                    />
                    <p className="text-[11px] text-slate-300 line-clamp-2">{selectedGeneration.prompt_text}</p>
                    <button
                      type="button"
                      onClick={() => setPromptText(selectedGeneration.prompt_text)}
                      disabled={isLocked}
                      className="text-[11px] font-mono text-arcblue hover:underline disabled:opacity-50"
                    >
                      Load this prompt back into editor
                    </button>
                  </div>
                ) : (
                  <div className="flex h-48 flex-col items-center justify-center rounded-lg border border-dashed border-slateborder text-center px-4 text-xs text-slate-400">
                    <ImageIcon className="mb-2 h-7 w-7 opacity-60" />
                    Generate your first concept to preview it here. Your prior generations stay preserved in the gallery below.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Generation History Gallery & Comparison */}
          <div className="command-surface rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Layers className="h-4 w-4 text-arcblue" />
                <h3 className="font-display text-base font-bold uppercase text-white">
                  Generation History ({visibleGenerations.length})
                </h3>
                <div className="flex flex-wrap items-center gap-1 font-mono text-[10px]">
                  <button
                    type="button"
                    onClick={() => setSlotFilterView('ALL')}
                    className={`rounded border px-2 py-0.5 ${slotFilterView === 'ALL' ? 'border-avengergold bg-avengergold/20 text-avengergold font-bold' : 'border-slateborder text-slate-300'}`}
                  >
                    ALL SLOTS
                  </button>
                  <button
                    type="button"
                    onClick={() => setSlotFilterView('ACTIVE')}
                    className={`rounded border px-2 py-0.5 ${slotFilterView === 'ACTIVE' ? 'border-arcblue bg-arcblue/20 text-arcblue font-bold' : 'border-slateborder text-slate-300'}`}
                  >
                    ACTIVE (#{activeSlotNum})
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {compareIds.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => setCompareOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-avengergold bg-avengergold/15 px-3 py-1.5 font-mono text-xs font-bold text-avengergold hover:bg-avengergold hover:text-[#04060B]"
                  >
                    <Columns2 className="h-3.5 w-3.5" /> Compare Selected ({compareIds.length})
                  </button>
                )}
                {compareIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setCompareIds([])}
                    className="font-mono text-xs text-slate-400 hover:text-white"
                  >
                    Clear Compare
                  </button>
                )}
              </div>
            </div>

            {visibleGenerations.length === 0 ? (
              <p className="text-xs text-slate-400 py-4 text-center">
                No generation attempts yet. Plan your prompt or use the AI Creative Copilot first!
              </p>
            ) : (
              <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
                {visibleGenerations.map((g) => {
                  const isSel = selectedGeneration?.id === g.id;
                  const isComp = compareIds.includes(g.id);
                  return (
                    <div
                      key={g.id}
                      className={`rounded-xl border p-2.5 space-y-2 transition ${
                        isSel
                          ? 'border-avengergold bg-avengergold/10'
                          : 'border-slateborder bg-[#070A14]'
                      }`}
                    >
                      <div className="flex items-center justify-between font-mono text-[11px]">
                        <span className="font-bold text-white">
                          SLOT #{g.slot_number ?? 1} • GEN #{g.generation_number}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            g.status === 'SUCCEEDED'
                              ? isSel
                                ? 'bg-avengergold text-[#04060B]'
                                : 'bg-latveria/20 text-[#ECFDF5]'
                              : 'bg-crimson/25 text-[#FFE4E6]'
                          }`}
                        >
                          {g.status === 'SUCCEEDED' ? (isSel ? 'SELECTED' : 'SUCCEEDED') : 'FAILED'}
                        </span>
                      </div>

                      {g.status === 'SUCCEEDED' && g.thumbnail_asset_id ? (
                        <img
                          src={`/api/v1/media/private/${g.thumbnail_asset_id}`}
                          alt={`Generation ${g.generation_number}`}
                          className="h-32 w-full rounded-lg bg-black object-cover border border-white/10 cursor-pointer"
                          onClick={() => setLightboxGen(g)}
                        />
                      ) : (
                        <div className="flex h-32 items-center justify-center rounded-lg border border-crimson/40 bg-crimson/10 p-2 text-center text-[11px] text-red-200">
                          {g.error_message || g.error_code || 'Generation failed (no credit used)'}
                        </div>
                      )}

                      <p className="text-[11px] text-slate-300 line-clamp-2" title={g.prompt_text}>
                        {g.prompt_text}
                      </p>
                      <p className="font-mono text-[10px] text-slate-400">
                        {new Date(g.created_at).toLocaleTimeString()}
                      </p>

                      {g.status === 'SUCCEEDED' && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          <button
                            type="button"
                            onClick={() => setLightboxGen(g)}
                            className="rounded border border-slateborder px-2 py-1 font-mono text-[10px] text-slate-200 hover:border-white"
                          >
                            Full View
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleCompare(g.id)}
                            className={`rounded border px-2 py-1 font-mono text-[10px] ${
                              isComp ? 'border-arcblue bg-arcblue/20 text-arcblue font-bold' : 'border-slateborder text-slate-300'
                            }`}
                          >
                            {isComp ? '✓ Compare' : 'Compare'}
                          </button>
                          {!isLocked && (
                            <button
                              type="button"
                              disabled={selectingId === g.id || isSel}
                              onClick={() => void handleSelectGeneration(g)}
                              className="flex-1 rounded bg-avengergold/20 border border-avengergold/50 px-2 py-1 font-mono text-[10px] font-bold text-avengergold hover:bg-avengergold hover:text-[#04060B] disabled:opacity-50"
                            >
                              {isSel ? 'Selected ✓' : 'Select Candidate'}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {workspace.pagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-2 font-mono text-xs text-slate-300">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="rounded border border-slateborder px-3 py-1 disabled:opacity-40"
                >
                  Previous
                </button>
                <span>
                  Page {workspace.pagination.page} of {workspace.pagination.totalPages}
                </span>
                <button
                  type="button"
                  disabled={page >= workspace.pagination.totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="rounded border border-slateborder px-3 py-1 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Collapsible Integrated AI Assistant Panel (Part 4) */}
        {assistantOpen && config.aiAssistantEnabled && (
          <aside className="command-surface rounded-2xl border border-arcblue/45 p-4 flex flex-col lg:col-span-4 h-[640px]">
            <div className="border-b border-slateborder pb-3 space-y-1">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-display text-sm font-extrabold uppercase text-arcblue">
                  <Bot className="h-4 w-4" /> AI Creative Copilot
                </span>
                <span className="rounded bg-latveria/15 px-2 py-0.5 font-mono text-[10px] font-bold text-latveria">
                  0 Image Credits Used
                </span>
              </div>
              <p className="text-[11px] text-slate-300">
                Brainstorm ideas, refine composition &amp; lighting, or critique your selected image ({session.textChatTurns} turns).
              </p>
              {selectedGeneration && (
                <label className="mt-1 flex items-center gap-1.5 text-[11px] text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={attachSelectedToChat}
                    onChange={(e) => setAttachSelectedToChat(e.target.checked)}
                    className="accent-arcblue"
                  />
                  Include Gen #{selectedGeneration.generation_number} image for critique
                </label>
              )}
            </div>

            {/* Quick Copilot Actions */}
            <div className="flex flex-wrap gap-1.5 py-2 border-b border-slateborder/60">
              {[
                { label: 'Improve Prompt', q: 'Refine my current prompt for richer lighting, composition, and depth.' },
                { label: 'Critique Image', q: 'Identify weaknesses in my selected image and suggest specific prompt fixes.' },
                { label: 'Color & Lighting', q: 'Suggest stronger color contrast and dramatic lighting ideas for this brief.' },
              ].map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={chatBusy}
                  onClick={() => void handleSendChat(preset.q)}
                  className="rounded-lg border border-slateborder bg-[#070A14] px-2 py-1 font-mono text-[10px] text-slate-200 hover:border-arcblue hover:text-arcblue"
                >
                  <Sparkles className="mr-1 inline h-3 w-3" />
                  {preset.label}
                </button>
              ))}
            </div>

            {/* Chat Messages */}
            <div className="flex-1 overflow-y-auto space-y-3 py-3 pr-1">
              {workspace.chatHistory.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slateborder p-4 text-center text-xs text-slate-400">
                  <MessageSquare className="mx-auto mb-1.5 h-6 w-6 opacity-60" />
                  Ask for prompt improvements, style ideas, or critique on your latest generated image.
                </div>
              ) : (
                workspace.chatHistory.map((m) => (
                  <div
                    key={m.id}
                    className={`rounded-xl p-3 text-xs leading-relaxed ${
                      m.role === 'USER'
                        ? 'ml-6 bg-arcblue/15 border border-arcblue/40 text-white'
                        : 'mr-3 command-inset text-slate-100'
                    }`}
                  >
                    <p className="mb-1 font-mono text-[10px] uppercase text-slate-400">
                      {m.role === 'USER' ? 'YOU' : 'COPILOT (GEMINI 2.5)'}
                    </p>
                    <p className="whitespace-pre-wrap">{m.content}</p>
                    {m.suggested_prompt && !isLocked && (
                      <button
                        type="button"
                        onClick={() => applySuggestedPrompt(m.id, m.suggested_prompt!)}
                        className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-avengergold px-2.5 py-1 font-mono text-[10px] font-bold text-[#04060B] hover:bg-[#ffd04d]"
                      >
                        {copiedPromptId === m.id ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                        {copiedPromptId === m.id ? 'Copied to Prompt Editor' : 'Copy Suggested Prompt'}
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>

            {chatError && (
              <p className="mb-2 rounded border border-crimson bg-crimson/20 px-2.5 py-1.5 text-[11px] text-[#FFE4E6]">
                {chatError}
              </p>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendChat();
              }}
              className="flex gap-2 pt-2 border-t border-slateborder"
            >
              <input
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                disabled={chatBusy}
                placeholder="Ask assistant to refine prompt or critique..."
                className="command-inset flex-1 rounded-xl px-3 py-2 text-xs text-white focus:border-arcblue focus:outline-none"
              />
              <button
                type="submit"
                disabled={chatBusy || !chatInput.trim()}
                aria-label="Send message to AI Assistant"
                className="rounded-xl bg-arcblue px-3.5 py-2 font-mono text-xs font-bold text-[#04060B] hover:bg-sky-400 disabled:opacity-50"
              >
                {chatBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
              </button>
            </form>
          </aside>
        )}
      </div>

      {/* Full-Resolution Lightbox Modal */}
      {lightboxGen && lightboxGen.full_asset_id && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          onClick={() => setLightboxGen(null)}
        >
          <div
            className="command-surface max-w-4xl w-full rounded-2xl p-5 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <p className="font-mono text-xs font-bold uppercase text-avengergold">
                Generation #{lightboxGen.generation_number} • Full Resolution View
              </p>
              <button type="button" onClick={() => setLightboxGen(null)} className="text-slate-300 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>
            <img
              src={`/api/v1/media/private/${lightboxGen.full_asset_id}`}
              alt={`Generation #${lightboxGen.generation_number}`}
              className="max-h-[70vh] w-full rounded-xl bg-black object-contain"
            />
            <p className="command-inset rounded-xl p-3 text-xs text-slate-200 whitespace-pre-wrap">
              {lightboxGen.prompt_text}
            </p>
          </div>
        </div>
      )}

      {/* Multi-Image Side-by-Side Comparison Modal */}
      {compareOpen && compareItems.length >= 2 && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 overflow-y-auto"
          onClick={() => setCompareOpen(false)}
        >
          <div
            className="command-surface max-w-6xl w-full rounded-2xl p-5 space-y-4 my-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
              <div>
                <h3 className="font-display text-lg font-extrabold uppercase text-white">
                  Side-by-Side Image Comparison
                </h3>
                <p className="text-xs text-slate-300">
                  Assess composition, visual consistency, challenge interpretation, creativity, and detail execution before selecting.
                </p>
              </div>
              <button type="button" onClick={() => setCompareOpen(false)} className="text-slate-300 hover:text-white">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className={`grid gap-4 ${compareItems.length === 2 ? 'md:grid-cols-2' : 'md:grid-cols-3'}`}>
              {compareItems.map((item) => (
                <div key={item.id} className="command-inset rounded-xl p-3 space-y-2.5 flex flex-col">
                  <div className="flex items-center justify-between font-mono text-xs">
                    <span className="font-bold text-avengergold">GENERATION #{item.generation_number}</span>
                    <span className="text-slate-400">{new Date(item.created_at).toLocaleTimeString()}</span>
                  </div>
                  {item.full_asset_id && (
                    <img
                      src={`/api/v1/media/private/${item.full_asset_id}`}
                      alt={`Compare #${item.generation_number}`}
                      className="h-64 w-full rounded-lg bg-black object-contain border border-slateborder"
                    />
                  )}
                  <p className="flex-1 text-xs text-slate-200 whitespace-pre-wrap">{item.prompt_text}</p>
                  {!isLocked && (
                    <button
                      type="button"
                      onClick={async () => {
                        await handleSelectGeneration(item);
                        setCompareOpen(false);
                      }}
                      className="w-full rounded-lg bg-avengergold px-3 py-2 font-mono text-xs font-bold uppercase text-[#04060B] hover:bg-[#ffd04d]"
                    >
                      Select # {item.generation_number} as Candidate
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Explicit Final Submission Confirmation Dialog (Part 5) */}
      {confirmSubmitOpen && selectedGeneration && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
          onClick={() => !submittingFinal && setConfirmSubmitOpen(false)}
        >
          <div
            className="command-surface max-w-2xl w-full rounded-2xl border-2 border-avengergold p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-display text-xl font-extrabold uppercase text-avengergold">
              Confirm Official Round 1 Final Submission
            </h3>
            <p className="text-xs sm:text-sm text-slate-200">
              You are submitting <strong>Generation #{selectedGeneration.generation_number}</strong> for official blind judging.
              Once confirmed, your submission is <strong className="text-white">permanently locked</strong> and cannot be replaced without an administrator override.
            </p>
            {selectedGeneration.full_asset_id && (
              <img
                src={`/api/v1/media/private/${selectedGeneration.full_asset_id}`}
                alt="Final Confirmation Preview"
                className="max-h-64 w-full rounded-xl bg-black object-contain border border-slateborder"
              />
            )}
            <div className="command-inset rounded-xl p-3 text-xs text-slate-200 max-h-36 overflow-y-auto whitespace-pre-wrap">
              {selectedGeneration.prompt_text}
            </div>
            <div className="flex flex-wrap justify-end gap-3 pt-2">
              <button
                type="button"
                disabled={submittingFinal}
                onClick={() => setConfirmSubmitOpen(false)}
                className="rounded-xl border border-slateborder px-4 py-2.5 font-mono text-xs font-bold text-slate-200 hover:bg-slatecard"
              >
                Cancel &amp; Keep Refining
              </button>
              <button
                type="button"
                disabled={submittingFinal}
                onClick={() => void handleFinalSubmit()}
                className="inline-flex items-center gap-2 rounded-xl bg-latveria px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-[#04060B] hover:bg-emerald-400 disabled:opacity-60"
              >
                {submittingFinal ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
                Confirm &amp; Lock Submission
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
