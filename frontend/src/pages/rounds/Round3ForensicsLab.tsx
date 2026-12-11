import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { TransformComponent, TransformWrapper } from 'react-zoom-pan-pinch';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Bookmark,
  Bot,
  CheckCircle2,
  Clock,
  Eye,
  FileSearch,
  History,
  Layers,
  Lock,
  Maximize2,
  Minimize2,
  NotebookPen,
  RefreshCw,
  RotateCcw,
  Save,
  Send,
  ShieldAlert,
  ShieldCheck,
  Users,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { ConfirmModal } from '../../components/ConfirmModal';
import { CountdownBadge } from '../../components/CountdownBadge';
import { EventSnapshot } from '../../hooks/useEventStream';

type WorkspaceTab = 'briefing' | 'triage' | 'case1' | 'case2' | 'case3' | 'case4' | 'case5' | 'review';

interface BureauWorkspacePayload {
  round: { id: number; title: string; tagline: string; status: string };
  settings: {
    durationSeconds: number;
    phasePacingSeconds: Record<string, number>;
    aiEnabled: boolean;
    aiAssistanceLevel: number;
    userRateLimitPerMin: number;
    teamRateLimitPerMin: number;
    isTestMode: boolean;
  };
  timer: {
    roundStatus: string;
    closesAtIso: string | null;
    paused: boolean;
    durationSeconds: number;
    remainingSeconds: number;
    isDeadlineExpired: boolean;
    isTestMode: boolean;
  };
  team: {
    id: string;
    teamCode: string;
    teamName: string;
    designatedSubmitterUserId: string | null;
    isDesignatedSubmitter: boolean;
    members: Array<{ userId: string; username: string; displayName: string; isDesignatedSubmitter: boolean }>;
  };
  cases: Array<{
    caseNumber: number;
    code: string;
    title: string;
    category: string;
    suggestedSeconds: number;
    maxPoints: number;
    briefing: string;
    objective: string;
    publicRubric: Array<{ key: string; label: string; maxPoints: number }>;
  }>;
  evidence: Array<{
    id: string;
    evidenceCode: string;
    caseNumber: number;
    evidenceType: string;
    title: string;
    subtitle: string;
    contentBody: string;
    metadata: any;
    visualUrl: string | null;
  }>;
  workspace: {
    submissionStatus: 'IN_PROGRESS' | 'SUBMITTED' | 'AUTO_SUBMITTED_PARTIAL';
    case1: any;
    case1Version: number;
    case2: any;
    case2Version: number;
    case3: any;
    case3Version: number;
    case4: any;
    case4Version: number;
    case5: any;
    case5Version: number;
    notesText: string;
    notesVersion: number;
    bookmarks: string[];
    bookmarksVersion: number;
    lastSavedAt: string | null;
  };
  submission: {
    id: string;
    submissionType: string;
    receiptCode: string;
    serverReceivedAt: string;
    payloadSha256: string;
    incompleteFields: string[];
  } | null;
  privateAiHistory: Array<{
    id: string;
    caseNumber: number;
    turnNumber: number;
    participantPrompt: string;
    assistantReply: string;
    assistanceLevelApplied: number;
    injectionDetected: boolean;
    providerUsed: string;
  }>;
}

export const Round3ForensicsLab: React.FC<{
  round?: any;
  snapshot?: EventSnapshot | null;
}> = ({ round }) => {
  const [data, setData] = useState<BureauWorkspacePayload | null>(null);
  const [tab, setTab] = useState<WorkspaceTab>('briefing');

  // Local editable drafts + optimistic concurrency state per section
  const [c1, setC1] = useState<any>({});
  const [c2, setC2] = useState<any>({});
  const [c3, setC3] = useState<any>({});
  const [c4, setC4] = useState<any>({});
  const [c5, setC5] = useState<any>({});
  const [notes, setNotes] = useState<string>('');
  const [versions, setVersions] = useState<Record<string, number>>({});
  const [dirtySections, setDirtySections] = useState<Record<string, boolean>>({});
  const [conflictState, setConflictState] = useState<{ section: string; latestVersion: number; latestData: any } | null>(null);
  const [saveIndicator, setSaveIndicator] = useState<'IDLE' | 'SAVING' | 'SAVED' | 'FAILED' | 'CONFLICT'>('IDLE');

  // Visual forensics (Case 1) viewer controls
  const [imgMode, setImgMode] = useState<'SIDE_BY_SIDE' | 'OVERLAY' | 'DIFF'>('SIDE_BY_SIDE');
  const [overlayAlpha, setOverlayAlpha] = useState<number>(50);
  const [fullScreenViewer, setFullScreenViewer] = useState<boolean>(false);

  // Side drawers (Shared Notes + Evidence Locker, Private AI Assistant)
  const [showNotesDrawer, setShowNotesDrawer] = useState<boolean>(false);
  const [showAiDrawer, setShowAiDrawer] = useState<boolean>(false);
  const [aiQuestion, setAiQuestion] = useState<string>('');
  const [aiBusy, setAiBusy] = useState<boolean>(false);
  const [aiError, setAiError] = useState<string>('');

  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string>('');
  const [notice, setNotice] = useState<string>('');

  // Restored Original 10-Image AUTHENTIC vs COMPROMISED Triage State (/round3/dossiers)
  const [triageDossiers, setTriageDossiers] = useState<any[]>([]);
  const [triageImages, setTriageImages] = useState<any[]>([]);
  const [triageAnswers, setTriageAnswers] = useState<Record<string, any>>({});
  const [triageSubmission, setTriageSubmission] = useState<any>(null);
  const [selectedTriageId, setSelectedTriageId] = useState<string>('');
  const [triageLockConfirm, setTriageLockConfirm] = useState<boolean>(false);
  const [triageLocking, setTriageLocking] = useState<boolean>(false);
  const [triageFilterDossier, setTriageFilterDossier] = useState<string>('ALL');

  const syncFromServer = useCallback((payload: BureauWorkspacePayload, forceOverwrite = false) => {
    setData(payload);
    const w = payload.workspace;
    setVersions({
      case1: w.case1Version,
      case2: w.case2Version,
      case3: w.case3Version,
      case4: w.case4Version,
      case5: w.case5Version,
      notes: w.notesVersion,
      bookmarks: w.bookmarksVersion,
    });
    setDirtySections((dirty) => {
      if (forceOverwrite || !dirty.case1) setC1(w.case1 ?? {});
      if (forceOverwrite || !dirty.case2) setC2(w.case2 ?? {});
      if (forceOverwrite || !dirty.case3) {
        const defaultOrder = payload.evidence
          .filter((e) => e.caseNumber === 3 && e.evidenceType === 'TIMELINE_EVENT')
          .map((e) => e.evidenceCode);
        setC3({
          ...w.case3,
          orderedEventIds:
            Array.isArray(w.case3?.orderedEventIds) && w.case3.orderedEventIds.length === 6
              ? w.case3.orderedEventIds
              : defaultOrder,
        });
      }
      if (forceOverwrite || !dirty.case4) setC4(w.case4 ?? {});
      if (forceOverwrite || !dirty.case5) setC5(w.case5 ?? {});
      if (forceOverwrite || !dirty.notes) setNotes(w.notesText ?? '');
      return forceOverwrite ? {} : dirty;
    });
  }, []);

  const loadWorkspace = useCallback(async (forceOverwrite = false) => {
    try {
      const [res, dosRes] = await Promise.all([
        apiRequest<BureauWorkspacePayload>('/round3/bureau/workspace'),
        apiRequest<{ submission: any; dossiers: any[]; images: any[]; answers: any[] }>('/round3/dossiers').catch(() => null),
      ]);
      syncFromServer(res, forceOverwrite);
      if (dosRes) {
        setTriageSubmission(dosRes.submission ?? null);
        setTriageDossiers(dosRes.dossiers ?? []);
        setTriageImages(dosRes.images ?? []);
        setSelectedTriageId((prev) => prev || dosRes.images?.[0]?.id || '');
        if (forceOverwrite) {
          const map: Record<string, any> = {};
          for (const a of dosRes.answers ?? []) map[a.image_id] = a;
          setTriageAnswers(map);
        } else {
          setTriageAnswers((prev) => {
            if (!dosRes.submission && (dosRes.answers ?? []).length === 0 && triageSubmission?.status === 'LOCKED') {
              return {};
            }
            const next = { ...prev };
            for (const a of dosRes.answers ?? []) {
              if (!next[a.image_id]?.selected_classification) next[a.image_id] = a;
            }
            return next;
          });
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.code !== 'ROUND_NOT_ACTIVE') {
        setError(err.message);
      }
    }
  }, [syncFromServer]);

  useEffect(() => {
    void loadWorkspace(true);
    const jitterMs = Math.floor(Math.random() * 1500);
    const id = window.setInterval(() => {
      if (!document.hidden) void loadWorkspace(false);
    }, 6000 + jitterMs);
    return () => clearInterval(id);
  }, [loadWorkspace]);

  const isLocked =
    !data ||
    data.workspace.submissionStatus !== 'IN_PROGRESS' ||
    data.timer.isDeadlineExpired;

  const saveSection = async (section: 'case1' | 'case2' | 'case3' | 'case4' | 'case5' | 'notes' | 'bookmarks', payload: any) => {
    if (isLocked) return;
    setError('');
    setSaveIndicator('SAVING');
    try {
      const expectedVersion = versions[section] ?? 1;
      const res = await apiRequest<{ version: number; data: any }>(`/round3/bureau/workspace/${section}`, {
        method: 'PUT',
        body: JSON.stringify({ expectedVersion, data: payload }),
      });
      setVersions((prev) => ({ ...prev, [section]: res.version }));
      setDirtySections((prev) => ({ ...prev, [section]: false }));
      setConflictState((c) => (c?.section === section ? null : c));
      setSaveIndicator('SAVED');
      if (section === 'bookmarks') {
        setData((prev) => (prev ? { ...prev, workspace: { ...prev.workspace, bookmarks: payload, bookmarksVersion: res.version } } : prev));
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && err.code === 'VERSION_CONFLICT') {
        setSaveIndicator('CONFLICT');
        setConflictState({
          section,
          latestVersion: Number(err.details?.latestVersion ?? 1),
          latestData: err.details?.latestData,
        });
        setError(err.message);
      } else {
        setSaveIndicator('FAILED');
        setError(err instanceof ApiError ? err.message : `Failed to save ${section}.`);
      }
    }
  };

  const toggleBookmark = async (evCode: string) => {
    if (!data || isLocked) return;
    const current = data.workspace.bookmarks ?? [];
    const next = current.includes(evCode) ? current.filter((x) => x !== evCode) : [...current, evCode];
    await saveSection('bookmarks', next);
  };

  const acceptServerConflictVersion = () => {
    if (!conflictState) return;
    const { section, latestVersion, latestData } = conflictState;
    setVersions((prev) => ({ ...prev, [section]: latestVersion }));
    if (section === 'case1') setC1(latestData ?? {});
    if (section === 'case2') setC2(latestData ?? {});
    if (section === 'case3') setC3(latestData ?? {});
    if (section === 'case4') setC4(latestData ?? {});
    if (section === 'case5') setC5(latestData ?? {});
    if (section === 'notes') setNotes(String(latestData ?? ''));
    setDirtySections((prev) => ({ ...prev, [section]: false }));
    setConflictState(null);
    setSaveIndicator('SAVED');
    setError('');
  };

  const moveTimelineCard = (index: number, delta: -1 | 1) => {
    const arr = Array.isArray(c3.orderedEventIds) ? [...c3.orderedEventIds] : [];
    const target = index + delta;
    if (target < 0 || target >= arr.length) return;
    [arr[index], arr[target]] = [arr[target], arr[index]];
    setC3((prev: any) => ({ ...prev, orderedEventIds: arr }));
    setDirtySections((prev) => ({ ...prev, case3: true }));
  };

  const handleAskAssistant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiQuestion.trim() || aiBusy || isLocked) return;
    setAiError('');
    setAiBusy(true);
    const activeCaseNum = tab.startsWith('case') ? Number(tab.slice(4)) : 1;
    try {
      await apiRequest('/round3/bureau/assistant/ask', {
        method: 'POST',
        body: JSON.stringify({ caseNumber: activeCaseNum, question: aiQuestion.trim() }),
      });
      setAiQuestion('');
      await loadWorkspace(false);
    } catch (err) {
      setAiError(err instanceof ApiError ? err.message : 'Investigation Assistant unavailable right now — your saved forensic work is intact.');
    } finally {
      setAiBusy(false);
    }
  };

  const saveTriageDraft = async (imageId: string, updated: any) => {
    setTriageAnswers((prev) => ({ ...prev, [imageId]: updated }));
    if (triageSubmission?.status === 'LOCKED' || isLocked || !updated.selected_classification) return;
    setError('');
    setSaveIndicator('SAVING');
    try {
      await apiRequest(`/round3/drafts/${imageId}`, {
        method: 'PUT',
        body: JSON.stringify({
          selectedClassification: updated.selected_classification,
          selectedCategory: updated.selected_category || undefined,
          anomalyDescription: updated.anomaly_description || undefined,
          contradictionExplanation: updated.contradiction_explanation || undefined,
        }),
      });
      setSaveIndicator('SAVED');
    } catch (err) {
      setSaveIndicator('FAILED');
      setError(err instanceof ApiError ? err.message : 'Unable to save image classification draft.');
    }
  };

  const lockTriageSubmission = async () => {
    if (triageLocking || triageSubmission?.status === 'LOCKED') return;
    setError('');
    setTriageLocking(true);
    try {
      for (const [imgId, ans] of Object.entries(triageAnswers)) {
        if (ans?.selected_classification) {
          await apiRequest(`/round3/drafts/${imgId}`, {
            method: 'PUT',
            body: JSON.stringify({
              selectedClassification: ans.selected_classification,
              selectedCategory: ans.selected_category || undefined,
              anomalyDescription: ans.anomaly_description || undefined,
              contradictionExplanation: ans.contradiction_explanation || undefined,
            }),
          });
        }
      }
      const receipt = await apiRequest<{ lockedAt: string; sha256: string }>('/round3/lock', {
        method: 'POST',
        idempotencyKey: crypto.randomUUID(),
      });
      setTriageSubmission({ status: 'LOCKED', locked_at: receipt.lockedAt, payload_sha256: receipt.sha256 });
      setTriageLockConfirm(false);
      setNotice('10-Image Forensic Triage sealed and auto-scored!');
    } catch (err) {
      setTriageLockConfirm(false);
      setError(err instanceof ApiError ? err.message : 'Failed to seal 10-image triage.');
    } finally {
      setTriageLocking(false);
    }
  };

  const handleFinalSubmit = async () => {
    if (submitting || isLocked) return;
    setError('');
    setSubmitting(true);
    try {
      if (triageSubmission?.status !== 'LOCKED' && Object.values(triageAnswers).some((a) => Boolean(a?.selected_classification))) {
        await apiRequest('/round3/lock', { method: 'POST', idempotencyKey: crypto.randomUUID() }).catch(() => {});
      }
      const res = await apiRequest<{ receipt: any }>('/round3/bureau/submit', {
        method: 'POST',
        idempotencyKey: crypto.randomUUID(),
        body: JSON.stringify({ confirmSubmission: true }),
      });
      setConfirmSubmitOpen(false);
      setNotice(`Official Report Locked • Receipt: ${res.receipt.receiptCode}`);
      await loadWorkspace(true);
    } catch (err) {
      setConfirmSubmitOpen(false);
      setError(err instanceof ApiError ? err.message : 'Submission rejected.');
    } finally {
      setSubmitting(false);
    }
  };

  const validEvidenceCodes = useMemo(() => new Set((data?.evidence ?? []).map((e) => e.evidenceCode)), [data?.evidence]);
  const case5RefStatus = useMemo(() => {
    const combined = [
      c5.overallConclusion,
      c5.strongestSupportingEvidence,
      c5.misleadingEvidence,
      c5.crossCaseConnections,
      c5.mostImportantContradiction,
      c5.reconstructedSequence,
      c5.remainingUncertainties,
      c5.confidenceJustification,
    ]
      .map((s) => String(s || '').toUpperCase())
      .join(' ');
    const explicit: string[] = Array.isArray(c5.evidenceReferences)
      ? c5.evidenceReferences.map((x: any) => String(typeof x === 'string' ? x : x?.id || '').trim().toUpperCase()).filter(Boolean)
      : [];
    const matched = new Set<string>();
    const invalid: string[] = [];
    for (const id of explicit) {
      if (validEvidenceCodes.has(id)) matched.add(id);
      else invalid.push(id);
    }
    for (const code of validEvidenceCodes) {
      if (combined.includes(code)) matched.add(code);
    }
    return { validCount: matched.size, validList: Array.from(matched), invalidList: invalid };
  }, [c5, validEvidenceCodes]);

  if (!data) {
    return (
      <div className="command-surface rounded-2xl border border-slateborder p-8 text-center space-y-3">
        <FileSearch className="mx-auto h-9 w-9 text-purple-300" />
        <h2 className="font-display text-lg font-bold uppercase text-white">Round 3 — Avengers Intelligence Bureau</h2>
        <p className="text-xs text-slate-300">
          Waiting for Investigation Bureau opening from Command ({round?.status ?? 'LOCKED'}).
        </p>
      </div>
    );
  }

  const evidenceFor = (num: number) => data.evidence.filter((e) => e.caseNumber === num);
  const caseMeta = (num: number) => data.cases.find((c) => c.caseNumber === num);
  const activeCaseNumForAi = tab.startsWith('case') ? Number(tab.slice(4)) : 1;
  const currentAiHistory = data.privateAiHistory.filter((h) => h.caseNumber === activeCaseNumForAi);
  const triageClassifiedCount = triageImages.filter((i) => Boolean(triageAnswers[i.id]?.selected_classification)).length;
  const visibleTriageImages = triageFilterDossier === 'ALL' ? triageImages : triageImages.filter((i) => i.dossier_id === triageFilterDossier);
  const activeTriageImg = triageImages.find((i) => i.id === selectedTriageId) ?? visibleTriageImages[0] ?? null;
  const activeTriageAns = (activeTriageImg ? triageAnswers[activeTriageImg.id] : null) ?? {
    selected_classification: '',
    selected_category: '',
    anomaly_description: '',
    contradiction_explanation: '',
  };
  const isTriageLocked = triageSubmission?.status === 'LOCKED' || isLocked;

  return (
    <div className="space-y-4">
      {/* Authoritative Bureau Header */}
      <div className="command-surface rounded-2xl border border-purple-400/50 px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[11px] font-bold uppercase tracking-[0.2em] text-purple-300">
              ROUND 03 • THE AVENGERS INTELLIGENCE BUREAU
            </span>
            {data.timer.isTestMode && (
              <span className="rounded border border-amber-400 bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-200">
                TEST MODE ACTIVE
              </span>
            )}
          </div>
          <h2 className="font-display text-xl font-black uppercase text-white">{data.round.title}</h2>
          <p className="text-xs text-slate-300">
            Squad {data.team.teamCode} • Role:{' '}
            <strong className={data.team.isDesignatedSubmitter ? 'text-avengergold' : 'text-sky-200'}>
              {data.team.isDesignatedSubmitter ? 'Designated Team Submitter (Can Final Submit)' : 'Team Collaborator (Shared Drafting)'}
            </strong>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`rounded border px-2.5 py-1 font-mono text-[11px] font-bold ${
              saveIndicator === 'CONFLICT'
                ? 'border-crimson bg-crimson/20 text-red-200'
                : saveIndicator === 'SAVED'
                ? 'border-latveria/60 bg-latveria/15 text-emerald-200'
                : Object.values(dirtySections).some(Boolean)
                ? 'border-amber-400/60 bg-amber-500/15 text-amber-200'
                : 'border-slateborder bg-[#070A14] text-slate-300'
            }`}
          >
            {saveIndicator === 'SAVING'
              ? 'Saving...'
              : saveIndicator === 'CONFLICT'
              ? 'OCC Conflict Detected'
              : Object.values(dirtySections).some(Boolean)
              ? 'Unsaved Local Edits'
              : data.workspace.submissionStatus !== 'IN_PROGRESS'
              ? data.workspace.submissionStatus
              : 'Synced'}
          </span>

          <button
            type="button"
            onClick={() => setShowNotesDrawer((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slateborder bg-[#070A14] px-3 py-1.5 font-mono text-xs text-slate-200 hover:border-avengergold"
          >
            <NotebookPen className="h-3.5 w-3.5 text-avengergold" /> Notes &amp; Locker ({data.workspace.bookmarks.length})
          </button>

          {data.settings.aiEnabled && (
            <button
              type="button"
              onClick={() => setShowAiDrawer((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-arcblue/60 bg-arcblue/15 px-3 py-1.5 font-mono text-xs text-sky-200 hover:bg-arcblue/25"
            >
              <Bot className="h-3.5 w-3.5" /> Private AI Mentor
            </button>
          )}

          <CountdownBadge closesAt={data.timer.closesAtIso} paused={data.timer.paused} />
        </div>
      </div>

      {/* Advisory Phase Navigation (10-Image Triage + 5 Bureau Cases Always Accessible) */}
      <div className="command-surface rounded-xl border border-slateborder p-2.5 flex flex-wrap items-center gap-2">
        {[
          { key: 'briefing' as WorkspaceTab, label: 'Briefing', sub: `Suggested: ${Math.round((data.settings.phasePacingSeconds.briefing ?? 120) / 60)}m` },
          {
            key: 'triage' as WorkspaceTab,
            label: `10-Image Triage (${triageClassifiedCount}/${triageImages.length || 10})`,
            sub: triageSubmission?.status === 'LOCKED' ? 'SEALED ✓' : 'Authentic vs Compromised',
            done: triageImages.length > 0 && triageClassifiedCount === triageImages.length,
          },
          { key: 'case1' as WorkspaceTab, label: 'Case 1 • Overlay', sub: `Suggested: ${Math.round((data.settings.phasePacingSeconds.case1 ?? 360) / 60)}m`, dirty: dirtySections.case1, done: Boolean(c1.verdict && c1.explanation) },
          { key: 'case2' as WorkspaceTab, label: 'Case 2 • Sources', sub: `Suggested: ${Math.round((data.settings.phasePacingSeconds.case2 ?? 300) / 60)}m`, dirty: dirtySections.case2, done: Object.keys(c2.classifications ?? {}).length === 5 },
          { key: 'case3' as WorkspaceTab, label: 'Case 3 • Timeline', sub: `Suggested: ${Math.round((data.settings.phasePacingSeconds.case3 ?? 360) / 60)}m`, dirty: dirtySections.case3, done: Boolean(c3.temporalInconsistency) },
          { key: 'case4' as WorkspaceTab, label: 'Case 4 • Witnesses', sub: `Suggested: ${Math.round((data.settings.phasePacingSeconds.case4 ?? 300) / 60)}m`, dirty: dirtySections.case4, done: Object.keys(c4.classifications ?? {}).length === 4 },
          { key: 'case5' as WorkspaceTab, label: 'Case 5 • Final Report', sub: `Suggested: ${Math.round((data.settings.phasePacingSeconds.case5 ?? 240) / 60)}m`, dirty: dirtySections.case5, done: Boolean(c5.overallConclusion && case5RefStatus.validCount >= 4) },
          { key: 'review' as WorkspaceTab, label: 'Final Review & Lock', sub: `Suggested: ${Math.round((data.settings.phasePacingSeconds.review ?? 120) / 60)}m` },
        ].map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`rounded-lg border px-3 py-1.5 text-left font-mono text-[11px] transition ${
              tab === item.key
                ? 'border-purple-400 bg-purple-500/20 text-white font-bold'
                : item.done
                ? 'border-latveria/55 bg-latveria/10 text-emerald-100'
                : 'border-slateborder bg-[#070A14] text-slate-300 hover:border-slate-500'
            }`}
          >
            <div className="flex items-center gap-1.5">
              {item.done && <CheckCircle2 className="h-3.5 w-3.5 text-latveria" />}
              <span>{item.label}</span>
              {item.dirty && <span className="text-amber-300">*</span>}
            </div>
            <p className="text-[9px] text-slate-400">{item.sub}</p>
          </button>
        ))}
      </div>

      {/* Submission Lock Receipt Banner */}
      {data.submission && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs flex flex-wrap items-center justify-between gap-2 ${
            data.submission.submissionType === 'AUTO_SUBMITTED_PARTIAL'
              ? 'border-amber-400 bg-amber-500/15 text-amber-100'
              : 'border-latveria bg-latveria/15 text-emerald-100'
          }`}
        >
          <span className="font-mono font-bold">
            {data.submission.submissionType === 'AUTO_SUBMITTED_PARTIAL'
              ? 'DEADLINE EXPIRED — AUTO-SUBMITTED PARTIAL SNAPSHOT LOCKED'
              : 'OFFICIAL SUBMISSION LOCKED'}{' '}
            • Receipt: {data.submission.receiptCode} • Server Stamp: {new Date(data.submission.serverReceivedAt).toLocaleString()}
          </span>
          <span className="font-mono text-[10px]">SHA256: {data.submission.payloadSha256.slice(0, 16)}...</span>
        </div>
      )}

      {/* OCC Version Conflict Recovery Alert */}
      {conflictState && (
        <div className="rounded-xl border-2 border-crimson bg-crimson/15 p-4 text-xs text-red-100 space-y-2">
          <div className="flex items-center gap-2 font-mono font-bold text-red-200">
            <AlertTriangle className="h-4 w-4" /> Teammate Edit Conflict on {conflictState.section.toUpperCase()} (Server v{conflictState.latestVersion})
          </div>
          <p>
            Your unsaved edits are preserved locally. Reload teammate work (discarding local unsaved changes) or inspect and overwrite cleanly using your refreshed version counter.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={acceptServerConflictVersion}
              className="rounded border border-arcblue bg-arcblue/20 px-3 py-1 font-mono font-bold text-sky-100"
            >
              Reload Teammate Version (v{conflictState.latestVersion})
            </button>
            <button
              type="button"
              onClick={() => {
                setVersions((v) => ({ ...v, [conflictState.section]: conflictState.latestVersion }));
                setConflictState(null);
                setError('');
              }}
              className="rounded border border-avengergold bg-avengergold/20 px-3 py-1 font-mono font-bold text-amber-100"
            >
              Keep My Local Draft &amp; Re-bind to v{conflictState.latestVersion}
            </button>
          </div>
        </div>
      )}

      {notice && <div className="rounded-lg border border-latveria bg-latveria/15 px-4 py-2 text-xs text-emerald-100">{notice}</div>}
      {error && !conflictState && <div className="rounded-lg border border-crimson bg-crimson/15 px-4 py-2 text-xs text-red-100">{error}</div>}

      {/* MAIN INVESTIGATION WORKSPACE GRID */}
      <div className={`grid gap-4 ${showNotesDrawer || showAiDrawer ? 'lg:grid-cols-12' : ''}`}>
        <div className={`${showNotesDrawer || showAiDrawer ? 'lg:col-span-8' : ''} space-y-4`}>
          {/* BRIEFING TAB */}
          {tab === 'briefing' && (
            <div className="command-surface rounded-2xl border border-slateborder p-6 space-y-4">
              <h3 className="font-display text-lg font-black uppercase text-avengergold">
                Operation Ashwood — Forensic Bureau Dossier
              </h3>
              <p className="text-sm leading-relaxed text-slate-200">
                On <strong>2026-11-18 at 14:15:00 UTC</strong>, Orbital Telemetry Relay <code>AIB-SAT-04</code> suffered a 22-minute Sector-4 blackout. External contractor claims blame a sudden 42N meteoroid impact (`Claim M1`) forcing reactive emergency firmware (`Claim M3`), asserting Reactor Bay B remained unchanged (`Claim M2`).
              </p>
              <div className="grid gap-3 sm:grid-cols-3 text-xs font-mono">
                <div className="rounded-xl border border-slateborder bg-[#070A14] p-3">
                  <p className="text-purple-300 font-bold">FREE CASE NAVIGATION</p>
                  <p className="text-slate-300 mt-1">All 5 cases stay unlocked throughout the full 30-minute window. Suggested timings are advisory only.</p>
                </div>
                <div className="rounded-xl border border-slateborder bg-[#070A14] p-3">
                  <p className="text-avengergold font-bold">COLLABORATION &amp; SUBMITTER</p>
                  <p className="text-slate-300 mt-1">Case answers, notes, bookmarks, and report drafts sync across teammates with conflict protection. Only the Designated Submitter can lock Final Submit.</p>
                </div>
                <div className="rounded-xl border border-slateborder bg-[#070A14] p-3">
                  <p className="text-crimson font-bold">STRICT SERVER CUTOFF</p>
                  <p className="text-slate-300 mt-1">No grace period (`server_received_at &lt;= round_closes_at`). Saved work auto-locks as partial snapshot if unsubmitted at expiry.</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-3">
                <button
                  type="button"
                  onClick={() => setTab('triage')}
                  className="rounded-lg bg-avengergold px-5 py-2.5 font-mono text-xs font-black uppercase text-obsidian hover:bg-amber-300"
                >
                  Begin Part I • 10-Image Triage ({triageClassifiedCount}/{triageImages.length || 10})
                </button>
                <button
                  type="button"
                  onClick={() => setTab('case1')}
                  className="rounded-lg bg-purple-600 px-5 py-2.5 font-mono text-xs font-bold uppercase text-white hover:bg-purple-500"
                >
                  Open Case 1 • Visual Overlay Lab
                </button>
              </div>
            </div>
          )}

          {/* PART I — RESTORED 10-IMAGE AUTHENTIC VS COMPROMISED CLASSIFICATION */}
          {tab === 'triage' && (
            <div className="space-y-4">
              <div className="command-surface rounded-2xl border border-purple-400/50 p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-[11px] font-bold uppercase text-avengergold">
                    PART I • ARCHIVE TRIAGE ({triageClassifiedCount} / {triageImages.length} CLASSIFIED)
                  </p>
                  <h3 className="font-display text-lg font-bold text-white">
                    Inspect All {triageImages.length} Images — Classify AUTHENTIC vs COMPROMISED
                  </h3>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={triageFilterDossier}
                    onChange={(e) => setTriageFilterDossier(e.target.value)}
                    className="rounded border border-slateborder bg-[#070A14] px-2.5 py-1.5 font-mono text-xs text-white"
                  >
                    <option value="ALL">All Archives ({triageImages.length})</option>
                    {triageDossiers.map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.code} — {d.title}
                      </option>
                    ))}
                  </select>
                  {triageSubmission?.status === 'LOCKED' ? (
                    <span className="inline-flex items-center gap-1 rounded border border-latveria bg-latveria/20 px-3 py-1.5 font-mono text-xs font-bold text-emerald-100">
                      <Lock className="h-3.5 w-3.5" /> 10-Image Triage Sealed
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={triageClassifiedCount === 0 || isTriageLocked}
                      onClick={() => setTriageLockConfirm(true)}
                      className="inline-flex items-center gap-1.5 rounded bg-latveria px-3.5 py-1.5 font-mono text-xs font-black text-obsidian hover:bg-emerald-400 disabled:opacity-45"
                    >
                      <Lock className="h-3.5 w-3.5" /> Lock Triage ({triageClassifiedCount}/{triageImages.length})
                    </button>
                  )}
                </div>
              </div>

              {triageImages.length === 0 ? (
                <div className="command-surface rounded-2xl border border-slateborder p-8 text-center text-xs text-slate-300">
                  No 10-image dossier records are currently loaded. Ask an Admin to sync the Round 3 10-Image Archive in CMS.
                </div>
              ) : (
                <>
                  {/* 10-Image Filmstrip Selector Grid */}
                  <div className="command-surface rounded-2xl border border-slateborder p-3 grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {visibleTriageImages.map((img) => {
                      const cls = triageAnswers[img.id]?.selected_classification;
                      const isActive = activeTriageImg?.id === img.id;
                      return (
                        <button
                          key={img.id}
                          type="button"
                          onClick={() => setSelectedTriageId(img.id)}
                          className={`rounded-xl border p-2 text-left font-mono text-[11px] transition ${
                            isActive
                              ? 'border-avengergold bg-avengergold/15 text-white ring-1 ring-avengergold'
                              : cls === 'AUTHENTIC'
                              ? 'border-latveria/60 bg-latveria/10 text-emerald-100'
                              : cls === 'COMPROMISED'
                              ? 'border-crimson/60 bg-crimson/15 text-red-100'
                              : 'border-slateborder bg-[#070A14] text-slate-300 hover:border-slate-500'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1 font-bold">
                            <span>{img.display_code}</span>
                            <span>
                              {cls === 'AUTHENTIC' ? 'AUTH ✓' : cls === 'COMPROMISED' ? 'COMP !' : 'PENDING'}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Active Image Zoom/Pan Inspector & Classification Controls */}
                  {activeTriageImg && (
                    <div className="grid gap-4 lg:grid-cols-12">
                      <div className="command-surface rounded-2xl border border-slateborder p-4 space-y-3 lg:col-span-8">
                        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
                          <span className="font-bold text-avengergold">
                            EVIDENCE {activeTriageImg.display_code}
                          </span>
                          <span className="text-slate-400">Zoom, pan &amp; check clocks, reflections, geometry &amp; seals</span>
                        </div>
                        <TransformWrapper key={activeTriageImg.id}>
                          {({ zoomIn, zoomOut, resetTransform }) => (
                            <div className="space-y-2">
                              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                                <button type="button" onClick={() => zoomIn()} className="inline-flex items-center gap-1 rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200"><ZoomIn className="h-3.5 w-3.5" /> Zoom In</button>
                                <button type="button" onClick={() => zoomOut()} className="inline-flex items-center gap-1 rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200"><ZoomOut className="h-3.5 w-3.5" /> Zoom Out</button>
                                <button type="button" onClick={() => resetTransform()} className="inline-flex items-center gap-1 rounded border border-slateborder bg-[#070A14] px-2.5 py-1 text-slate-200"><RotateCcw className="h-3.5 w-3.5" /> Reset</button>
                              </div>
                              <TransformComponent wrapperStyle={{ width: '100%' }}>
                                <img
                                  src={`/api/v1/media/private/${activeTriageImg.competition_asset_id}`}
                                  alt={activeTriageImg.display_code}
                                  className="w-full rounded-lg border border-slateborder bg-black"
                                />
                              </TransformComponent>
                            </div>
                          )}
                        </TransformWrapper>
                      </div>

                      <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-4 lg:col-span-4 text-xs">
                        <div className="border-b border-slateborder pb-2.5">
                          <p className="font-mono text-[10px] font-bold uppercase tracking-widest text-purple-300">
                            CLASSIFICATION VERDICT ({activeTriageImg.display_code})
                          </p>
                          <h4 className="font-display text-base font-bold text-white">Authentic or Compromised?</h4>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          {(['AUTHENTIC', 'COMPROMISED'] as const).map((cls) => {
                            const selected = activeTriageAns.selected_classification === cls;
                            return (
                              <button
                                key={cls}
                                type="button"
                                disabled={isTriageLocked}
                                onClick={() => void saveTriageDraft(activeTriageImg.id, { ...activeTriageAns, selected_classification: cls })}
                                className={`flex items-center justify-center gap-1.5 rounded-xl border px-3 py-3 font-mono font-bold transition disabled:opacity-55 ${
                                  selected
                                    ? cls === 'AUTHENTIC'
                                      ? 'border-latveria bg-latveria/20 text-[#ECFDF5]'
                                      : 'border-crimson bg-crimson/25 text-[#FFE4E6]'
                                    : 'border-slateborder bg-[#070A14] text-slate-200 hover:border-slate-400'
                                }`}
                              >
                                {cls === 'AUTHENTIC' ? <ShieldCheck className="h-4 w-4" /> : <ShieldAlert className="h-4 w-4" />}
                                {cls}
                              </button>
                            );
                          })}
                        </div>

                        {activeTriageAns.selected_classification === 'COMPROMISED' && (
                          <div className="space-y-3">
                            <label className="block space-y-1">
                              <span className="font-mono text-[10px] uppercase text-slate-300">Anomaly Observed (Optional Note)</span>
                              <textarea
                                rows={3}
                                disabled={isTriageLocked}
                                maxLength={300}
                                value={activeTriageAns.anomaly_description ?? ''}
                                onChange={(e) =>
                                  setTriageAnswers((p) => ({
                                    ...p,
                                    [activeTriageImg.id]: { ...activeTriageAns, anomaly_description: e.target.value },
                                  }))
                                }
                                onBlur={() => void saveTriageDraft(activeTriageImg.id, activeTriageAns)}
                                placeholder="Describe what looks altered or inconsistent..."
                                className="w-full rounded-lg border border-slateborder bg-[#070A14] p-2.5 text-white"
                              />
                            </label>
                            {activeTriageImg.requires_explanation && (
                              <label className="block space-y-1">
                                <span className="font-mono text-[10px] uppercase text-slate-300">Why It Is Impossible / Tampered</span>
                                <textarea
                                  rows={2}
                                  disabled={isTriageLocked}
                                  maxLength={400}
                                  value={activeTriageAns.contradiction_explanation ?? ''}
                                  onChange={(e) =>
                                    setTriageAnswers((p) => ({
                                      ...p,
                                      [activeTriageImg.id]: { ...activeTriageAns, contradiction_explanation: e.target.value },
                                    }))
                                  }
                                  onBlur={() => void saveTriageDraft(activeTriageImg.id, activeTriageAns)}
                                  placeholder="Explain the contradiction (clock, lighting, geometry)..."
                                  className="w-full rounded-lg border border-slateborder bg-[#070A14] p-2.5 text-white"
                                />
                              </label>
                            )}
                          </div>
                        )}

                        <div className="flex justify-between gap-2 pt-2 border-t border-slateborder">
                          <button
                            type="button"
                            onClick={() => {
                              const idx = visibleTriageImages.findIndex((i) => i.id === activeTriageImg.id);
                              if (idx > 0) setSelectedTriageId(visibleTriageImages[idx - 1].id);
                            }}
                            disabled={visibleTriageImages.findIndex((i) => i.id === activeTriageImg.id) <= 0}
                            className="rounded border border-slateborder px-3 py-1.5 font-mono text-slate-200 disabled:opacity-40"
                          >
                            Prev
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const idx = visibleTriageImages.findIndex((i) => i.id === activeTriageImg.id);
                              if (idx < visibleTriageImages.length - 1) setSelectedTriageId(visibleTriageImages[idx + 1].id);
                              else setTab('case1');
                            }}
                            className="rounded bg-avengergold px-3.5 py-1.5 font-mono font-bold text-obsidian"
                          >
                            {visibleTriageImages.findIndex((i) => i.id === activeTriageImg.id) < visibleTriageImages.length - 1
                              ? 'Next Image'
                              : 'Proceed to Case 1 Overlay'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* CASE 1 — VISUAL FORENSICS */}
          {tab === 'case1' && (
            <div className="space-y-4">
              <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-mono text-[11px] font-bold text-purple-300">CASE 1 • VISUAL FORENSICS ({caseMeta(1)?.maxPoints ?? 15} PTS)</p>
                    <h3 className="font-display text-lg font-bold text-white">{caseMeta(1)?.title}</h3>
                  </div>
                  <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                    {(['SIDE_BY_SIDE', 'OVERLAY', 'DIFF'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setImgMode(m)}
                        className={`rounded border px-2.5 py-1 ${imgMode === m ? 'border-avengergold bg-avengergold text-obsidian font-bold' : 'border-slateborder bg-[#070A14] text-slate-300'}`}
                      >
                        {m.replace(/_/g, ' ')}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setFullScreenViewer((f) => !f)}
                      className="rounded border border-arcblue/60 px-2.5 py-1 text-sky-200 inline-flex items-center gap-1"
                    >
                      {fullScreenViewer ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                      {fullScreenViewer ? 'Exit Zoom Box' : 'Expand'}
                    </button>
                  </div>
                </div>
                <p className="text-xs text-slate-300">{caseMeta(1)?.briefing}</p>

                {/* Programmatic Visual Forensics Canvas */}
                <div className={`${fullScreenViewer ? 'fixed inset-4 z-50 bg-obsidian border-2 border-avengergold p-5 overflow-auto rounded-2xl' : 'rounded-xl border border-slateborder bg-[#050811] p-3'} space-y-3`}>
                  {fullScreenViewer && (
                    <div className="flex justify-between items-center font-mono text-xs">
                      <span className="text-avengergold font-bold">FULLSCREEN FORENSIC INSPECTOR</span>
                      <button type="button" onClick={() => setFullScreenViewer(false)} className="rounded bg-crimson px-3 py-1 text-white font-bold">Close</button>
                    </div>
                  )}

                  {imgMode === 'OVERLAY' && (
                    <div className="space-y-2">
                      <label className="flex items-center gap-3 font-mono text-xs text-slate-200">
                        Overlay Blend (EV-1A vs EV-1B): {overlayAlpha}%
                        <input type="range" min={0} max={100} value={overlayAlpha} onChange={(e) => setOverlayAlpha(Number(e.target.value))} className="flex-1" />
                      </label>
                      <TransformWrapper>
                        <TransformComponent wrapperStyle={{ width: '100%' }}>
                          <div className="relative w-full max-w-[960px] mx-auto">
                            <img src="/api/v1/round3/bureau/assets/EV-1A" alt="EV-1A Baseline" className="w-full rounded border border-slateborder" />
                            <img src="/api/v1/round3/bureau/assets/EV-1B" alt="EV-1B Suspect" style={{ opacity: overlayAlpha / 100 }} className="absolute inset-0 w-full rounded" />
                          </div>
                        </TransformComponent>
                      </TransformWrapper>
                    </div>
                  )}

                  {imgMode === 'DIFF' && (
                    <div className="space-y-2">
                      <p className="font-mono text-[11px] text-purple-300">Server-Computed Pixel Delta |EV-1A - EV-1B| (magenta/pink = altered pixels):</p>
                      <TransformWrapper>
                        <TransformComponent wrapperStyle={{ width: '100%' }}>
                          <img src="/api/v1/round3/bureau/assets/EV-1DIFF" alt="EV-1DIFF" className="w-full max-w-[960px] mx-auto rounded border border-purple-400/50" />
                        </TransformComponent>
                      </TransformWrapper>
                    </div>
                  )}

                  {imgMode === 'SIDE_BY_SIDE' && (
                    <div className="grid gap-3 md:grid-cols-2">
                      {evidenceFor(1).filter((e) => e.evidenceType === 'IMAGE').map((ev) => (
                        <div key={ev.id} className="space-y-1.5 rounded border border-slateborder bg-[#070A14] p-2.5">
                          <div className="flex items-center justify-between font-mono text-[11px]">
                            <span className="font-bold text-avengergold">{ev.evidenceCode} • {ev.title}</span>
                            <button type="button" onClick={() => void toggleBookmark(ev.evidenceCode)} className="text-slate-300 hover:text-avengergold">
                              <Bookmark className={`h-3.5 w-3.5 ${data.workspace.bookmarks.includes(ev.evidenceCode) ? 'fill-amber-400 text-amber-400' : ''}`} />
                            </button>
                          </div>
                          <p className="font-mono text-[10px] text-slate-400">{ev.subtitle}</p>
                          <TransformWrapper>
                            {({ zoomIn, zoomOut, resetTransform }) => (
                              <div className="space-y-1">
                                <div className="flex gap-1 font-mono text-[10px]">
                                  <button type="button" onClick={() => zoomIn()} className="rounded border border-slateborder px-2 py-0.5 text-slate-300"><ZoomIn className="h-3 w-3" /></button>
                                  <button type="button" onClick={() => zoomOut()} className="rounded border border-slateborder px-2 py-0.5 text-slate-300"><ZoomOut className="h-3 w-3" /></button>
                                  <button type="button" onClick={() => resetTransform()} className="rounded border border-slateborder px-2 py-0.5 text-slate-300"><RotateCcw className="h-3 w-3" /></button>
                                </div>
                                <TransformComponent wrapperStyle={{ width: '100%' }}>
                                  <img src={ev.visualUrl || ''} alt={ev.evidenceCode} className="w-full rounded border border-slateborder" />
                                </TransformComponent>
                              </div>
                            )}
                          </TransformWrapper>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Structured Case 1 Response Form */}
                <div className="space-y-3 pt-2 text-xs">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="font-mono text-slate-300">Alteration Verdict (6 pts)</span>
                      <select
                        disabled={isLocked}
                        value={c1.verdict || ''}
                        onChange={(e) => {
                          setC1((p: any) => ({ ...p, verdict: e.target.value }));
                          setDirtySections((d) => ({ ...d, case1: true }));
                        }}
                        className="w-full rounded border border-slateborder bg-[#070A14] p-2 text-white"
                      >
                        <option value="">Select finding...</option>
                        <option value="ALTERED">ALTERED — EV-1B Contains Deliberate Modifications</option>
                        <option value="AUTHENTIC">AUTHENTIC — No Deliberate Alterations Present</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono text-slate-300">Altered Location &amp; Exact Properties (4 pts)</span>
                      <input
                        disabled={isLocked}
                        value={c1.alteredProperty || ''}
                        onChange={(e) => {
                          setC1((p: any) => ({ ...p, alteredProperty: e.target.value }));
                          setDirtySections((d) => ({ ...d, case1: true }));
                        }}
                        placeholder="e.g. NE quadrant Valve V-B3 rotated +45 deg, arc gap +18px, footer CHK-9B42"
                        className="w-full rounded border border-slateborder bg-[#070A14] p-2 text-white"
                      />
                    </label>
                  </div>
                  <label className="block space-y-1">
                    <span className="font-mono text-slate-300">Technical Explanation of Alteration (3 pts)</span>
                    <textarea
                      rows={2}
                      disabled={isLocked}
                      value={c1.explanation || ''}
                      onChange={(e) => {
                        setC1((p: any) => ({ ...p, explanation: e.target.value }));
                        setDirtySections((d) => ({ ...d, case1: true }));
                      }}
                      className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-mono text-slate-300">Distinguishing Alteration vs Crop / Scale / Compression (2 pts)</span>
                    <textarea
                      rows={2}
                      disabled={isLocked}
                      value={c1.renderingDistinction || ''}
                      onChange={(e) => {
                        setC1((p: any) => ({ ...p, renderingDistinction: e.target.value }));
                        setDirtySections((d) => ({ ...d, case1: true }));
                      }}
                      className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white"
                    />
                  </label>
                  {!isLocked && (
                    <button type="button" onClick={() => void saveSection('case1', c1)} className="inline-flex items-center gap-1.5 rounded bg-latveria px-4 py-2 font-mono font-bold text-obsidian">
                      <Save className="h-3.5 w-3.5" /> Save Case 1 (v{versions.case1 ?? 1})
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* CASE 2 — SOURCE VERIFICATION */}
          {tab === 'case2' && (
            <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-4 text-xs">
              <div>
                <p className="font-mono text-[11px] font-bold text-purple-300">CASE 2 • SOURCE VERIFICATION ({caseMeta(2)?.maxPoints ?? 15} PTS)</p>
                <h3 className="font-display text-lg font-bold text-white">{caseMeta(2)?.title}</h3>
                <p className="text-slate-300 mt-1">{caseMeta(2)?.briefing}</p>
              </div>

              <div className="space-y-3">
                {evidenceFor(2).map((src) => (
                  <div key={src.id} className="rounded-xl border border-slateborder bg-[#070A14] p-3.5 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono font-bold text-avengergold">{src.evidenceCode} • {src.title}</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] text-slate-400">{src.subtitle}</span>
                        <button type="button" onClick={() => void toggleBookmark(src.evidenceCode)} className="text-slate-300 hover:text-avengergold">
                          <Bookmark className={`h-3.5 w-3.5 ${data.workspace.bookmarks.includes(src.evidenceCode) ? 'fill-amber-400 text-amber-400' : ''}`} />
                        </button>
                      </div>
                    </div>
                    <p className="text-slate-200 leading-relaxed">{src.contentBody}</p>
                    <div className="grid gap-2 sm:grid-cols-2 pt-1">
                      <select
                        disabled={isLocked}
                        value={c2.classifications?.[src.evidenceCode] || ''}
                        onChange={(e) => {
                          setC2((p: any) => ({ ...p, classifications: { ...(p.classifications ?? {}), [src.evidenceCode]: e.target.value } }));
                          setDirtySections((d) => ({ ...d, case2: true }));
                        }}
                        className="rounded border border-slateborder bg-slatecard p-2 text-white font-mono text-[11px]"
                      >
                        <option value="">Classify Source...</option>
                        <option value="AUTHENTIC_RELEVANT">AUTHENTIC_RELEVANT</option>
                        <option value="AUTHENTIC_IRRELEVANT">AUTHENTIC_IRRELEVANT</option>
                        <option value="ALTERED_OR_FABRICATED">ALTERED_OR_FABRICATED</option>
                        <option value="INSUFFICIENT_TO_VERIFY">INSUFFICIENT_TO_VERIFY</option>
                      </select>
                      <input
                        disabled={isLocked}
                        value={c2.justifications?.[src.evidenceCode] || ''}
                        onChange={(e) => {
                          setC2((p: any) => ({ ...p, justifications: { ...(p.justifications ?? {}), [src.evidenceCode]: e.target.value } }));
                          setDirtySections((d) => ({ ...d, case2: true }));
                        }}
                        placeholder={`Short justification for ${src.evidenceCode}...`}
                        className="rounded border border-slateborder bg-slatecard p-2 text-white"
                      />
                    </div>
                  </div>
                ))}
              </div>

              <div className="grid gap-3 sm:grid-cols-3 pt-2 border-t border-slateborder">
                <label className="space-y-1">
                  <span className="font-mono text-slate-300">Strongest Support Source (2 pts)</span>
                  <select
                    disabled={isLocked}
                    value={c2.strongestSupport || ''}
                    onChange={(e) => {
                      setC2((p: any) => ({ ...p, strongestSupport: e.target.value }));
                      setDirtySections((d) => ({ ...d, case2: true }));
                    }}
                    className="w-full rounded border border-slateborder bg-[#070A14] p-2 text-white"
                  >
                    <option value="">Select source...</option>
                    {evidenceFor(2).map((s) => <option key={s.id} value={s.evidenceCode}>{s.evidenceCode}</option>)}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-mono text-slate-300">Misleading / Fabricated Source (2 pts)</span>
                  <select
                    disabled={isLocked}
                    value={c2.misleadingSource || ''}
                    onChange={(e) => {
                      setC2((p: any) => ({ ...p, misleadingSource: e.target.value }));
                      setDirtySections((d) => ({ ...d, case2: true }));
                    }}
                    className="w-full rounded border border-slateborder bg-[#070A14] p-2 text-white"
                  >
                    <option value="">Select source...</option>
                    {evidenceFor(2).map((s) => <option key={s.id} value={s.evidenceCode}>{s.evidenceCode}</option>)}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-mono text-slate-300">Overall External Claim Status (3 pts)</span>
                  <select
                    disabled={isLocked}
                    value={c2.overallConclusion || ''}
                    onChange={(e) => {
                      setC2((p: any) => ({ ...p, overallConclusion: e.target.value }));
                      setDirtySections((d) => ({ ...d, case2: true }));
                    }}
                    className="w-full rounded border border-slateborder bg-[#070A14] p-2 text-white"
                  >
                    <option value="">Select verdict...</option>
                    <option value="CONTRADICTED">CONTRADICTED</option>
                    <option value="ESTABLISHED">ESTABLISHED</option>
                    <option value="UNVERIFIED">UNVERIFIED</option>
                  </select>
                </label>
              </div>
              <textarea
                rows={3}
                disabled={isLocked}
                value={c2.justification || ''}
                onChange={(e) => {
                  setC2((p: any) => ({ ...p, justification: e.target.value }));
                  setDirtySections((d) => ({ ...d, case2: true }));
                }}
                placeholder="Overall source verification justification (3 pts)..."
                className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white"
              />
              {!isLocked && (
                <button type="button" onClick={() => void saveSection('case2', c2)} className="inline-flex items-center gap-1.5 rounded bg-latveria px-4 py-2 font-mono font-bold text-obsidian">
                  <Save className="h-3.5 w-3.5" /> Save Case 2 (v{versions.case2 ?? 1})
                </button>
              )}
            </div>
          )}

          {/* CASE 3 — TIMELINE RECONSTRUCTION */}
          {tab === 'case3' && (
            <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-4 text-xs">
              <div>
                <p className="font-mono text-[11px] font-bold text-purple-300">CASE 3 • TIMELINE RECONSTRUCTION ({caseMeta(3)?.maxPoints ?? 20} PTS)</p>
                <h3 className="font-display text-lg font-bold text-white">{caseMeta(3)?.title}</h3>
                <p className="text-slate-300 mt-1">{caseMeta(3)?.briefing}</p>
              </div>

              <div className="space-y-2">
                <p className="font-mono font-bold text-avengergold">Arrange Events Chronologically (Earliest #1 → Latest #6):</p>
                {(Array.isArray(c3.orderedEventIds) ? c3.orderedEventIds : []).map((code: string, idx: number) => {
                  const ev = evidenceFor(3).find((x) => x.evidenceCode === code);
                  if (!ev) return null;
                  return (
                    <div key={code} className="rounded-xl border border-slateborder bg-[#070A14] p-3 flex items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2 font-mono">
                          <span className="rounded bg-purple-600/30 px-2 py-0.5 font-bold text-purple-200">#{idx + 1}</span>
                          <span className="font-bold text-avengergold">{ev.evidenceCode}</span>
                          <span className="text-white font-bold">{ev.title}</span>
                        </div>
                        <p className="text-slate-300">{ev.contentBody}</p>
                        <p className="font-mono text-[10px] text-sky-300">
                          Displayed Time: {ev.metadata?.occurredAtDisplay} | Tz: {ev.metadata?.timezone} | Source: {ev.metadata?.sourceSystem} | Meaning: {ev.metadata?.timestampMeaning}
                        </p>
                      </div>
                      {!isLocked && (
                        <div className="flex flex-col gap-1 shrink-0">
                          <button type="button" disabled={idx === 0} onClick={() => moveTimelineCard(idx, -1)} className="rounded border border-slateborder p-1 text-slate-200 hover:border-avengergold disabled:opacity-35"><ArrowUp className="h-3.5 w-3.5" /></button>
                          <button type="button" disabled={idx === 5} onClick={() => moveTimelineCard(idx, 1)} className="rounded border border-slateborder p-1 text-slate-200 hover:border-avengergold disabled:opacity-35"><ArrowDown className="h-3.5 w-3.5" /></button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <label className="block space-y-1">
                <span className="font-mono text-slate-300">Temporal Inconsistency Identification (5 pts)</span>
                <textarea rows={2} disabled={isLocked} value={c3.temporalInconsistency || ''} onChange={(e) => { setC3((p: any) => ({ ...p, temporalInconsistency: e.target.value })); setDirtySections((d) => ({ ...d, case3: true })); }} placeholder="Which event cites/triggers something before it existed when normalized to UTC?" className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white" />
              </label>
              <label className="block space-y-1">
                <span className="font-mono text-slate-300">Timestamp Semantics Explanation (3 pts)</span>
                <textarea rows={2} disabled={isLocked} value={c3.timestampSemantics || ''} onChange={(e) => { setC3((p: any) => ({ ...p, timestampSemantics: e.target.value })); setDirtySections((d) => ({ ...d, case3: true })); }} placeholder="Explain timezone offsets vs occurred_at vs record_created_at / ingestion meanings..." className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white" />
              </label>
              <label className="block space-y-1">
                <span className="font-mono text-slate-300">Chronological Reasoning (4 pts)</span>
                <textarea rows={2} disabled={isLocked} value={c3.reasoning || ''} onChange={(e) => { setC3((p: any) => ({ ...p, reasoning: e.target.value })); setDirtySections((d) => ({ ...d, case3: true })); }} className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white" />
              </label>
              {!isLocked && (
                <button type="button" onClick={() => void saveSection('case3', c3)} className="inline-flex items-center gap-1.5 rounded bg-latveria px-4 py-2 font-mono font-bold text-obsidian">
                  <Save className="h-3.5 w-3.5" /> Save Case 3 (v{versions.case3 ?? 1})
                </button>
              )}
            </div>
          )}

          {/* CASE 4 — CONTRADICTORY EVIDENCE */}
          {tab === 'case4' && (
            <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-4 text-xs">
              <div>
                <p className="font-mono text-[11px] font-bold text-purple-300">CASE 4 • CONTRADICTORY EVIDENCE ({caseMeta(4)?.maxPoints ?? 20} PTS)</p>
                <h3 className="font-display text-lg font-bold text-white">{caseMeta(4)?.title}</h3>
                <p className="text-slate-300 mt-1">{caseMeta(4)?.briefing}</p>
              </div>
              <div className="space-y-3">
                {evidenceFor(4).map((w) => (
                  <div key={w.id} className="rounded-xl border border-slateborder bg-[#070A14] p-3.5 space-y-2">
                    <div className="flex justify-between font-mono">
                      <span className="font-bold text-avengergold">{w.evidenceCode} • {w.title}</span>
                      <span className="text-slate-400">{w.subtitle}</span>
                    </div>
                    <p className="text-slate-100">{w.contentBody}</p>
                    <select
                      disabled={isLocked}
                      value={c4.classifications?.[w.evidenceCode] || ''}
                      onChange={(e) => {
                        setC4((p: any) => ({ ...p, classifications: { ...(p.classifications ?? {}), [w.evidenceCode]: e.target.value } }));
                        setDirtySections((d) => ({ ...d, case4: true }));
                      }}
                      className="rounded border border-slateborder bg-slatecard p-2 text-white font-mono text-[11px]"
                    >
                      <option value="">Classify Statement...</option>
                      <option value="SUPPORTED">SUPPORTED</option>
                      <option value="CONTRADICTED">CONTRADICTED</option>
                      <option value="INSUFFICIENT_EVIDENCE">INSUFFICIENT_EVIDENCE</option>
                      <option value="NOT_RELEVANT">NOT_RELEVANT</option>
                    </select>
                  </div>
                ))}
              </div>
              <div className="space-y-1">
                <span className="font-mono text-slate-300">Cite Supporting Evidence IDs (3 pts):</span>
                <div className="flex flex-wrap gap-1.5">
                  {data.evidence.filter((e) => e.caseNumber <= 3).map((ev) => {
                    const selected = Array.isArray(c4.citedEvidenceIds) && c4.citedEvidenceIds.includes(ev.evidenceCode);
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        disabled={isLocked}
                        onClick={() => {
                          const prev: string[] = Array.isArray(c4.citedEvidenceIds) ? c4.citedEvidenceIds : [];
                          const next = selected ? prev.filter((x) => x !== ev.evidenceCode) : [...prev, ev.evidenceCode];
                          setC4((p: any) => ({ ...p, citedEvidenceIds: next }));
                          setDirtySections((d) => ({ ...d, case4: true }));
                        }}
                        className={`rounded border px-2 py-0.5 font-mono text-[10px] ${selected ? 'border-avengergold bg-avengergold text-obsidian font-bold' : 'border-slateborder bg-[#070A14] text-slate-300'}`}
                      >
                        {ev.evidenceCode}
                      </button>
                    );
                  })}
                </div>
              </div>
              <textarea rows={2} disabled={isLocked} value={c4.coexistenceAnalysis || ''} onChange={(e) => { setC4((p: any) => ({ ...p, coexistenceAnalysis: e.target.value })); setDirtySections((d) => ({ ...d, case4: true })); }} placeholder="Explain whether the observations can coexist or which contradiction holds (5 pts)..." className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white" />
              <textarea rows={2} disabled={isLocked} value={c4.reasoning || ''} onChange={(e) => { setC4((p: any) => ({ ...p, reasoning: e.target.value })); setDirtySections((d) => ({ ...d, case4: true })); }} placeholder="Analytical justification & explicit uncertainties (4 pts)..." className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white" />
              {!isLocked && (
                <button type="button" onClick={() => void saveSection('case4', c4)} className="inline-flex items-center gap-1.5 rounded bg-latveria px-4 py-2 font-mono font-bold text-obsidian">
                  <Save className="h-3.5 w-3.5" /> Save Case 4 (v{versions.case4 ?? 1})
                </button>
              )}
            </div>
          )}

          {/* CASE 5 — FINAL INVESTIGATION REPORT */}
          {tab === 'case5' && (
            <div className="command-surface rounded-2xl border border-slateborder p-5 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-mono text-[11px] font-bold text-purple-300">CASE 5 • FINAL INVESTIGATION REPORT ({caseMeta(5)?.maxPoints ?? 30} PTS)</p>
                  <h3 className="font-display text-lg font-bold text-white">{caseMeta(5)?.title}</h3>
                </div>
                <span className={`rounded border px-2.5 py-1 font-mono text-[11px] font-bold ${case5RefStatus.validCount >= 4 ? 'border-latveria bg-latveria/15 text-emerald-200' : 'border-amber-400 bg-amber-500/15 text-amber-200'}`}>
                  Distinct Valid Refs: {case5RefStatus.validCount} / 4 Min
                </span>
              </div>
              {case5RefStatus.invalidList.length > 0 && (
                <div className="rounded border border-crimson bg-crimson/15 px-3 py-1.5 font-mono text-[11px] text-red-200">
                  Unrecognized Evidence ID(s): {case5RefStatus.invalidList.join(', ')} (will earn 0 ref credit)
                </div>
              )}

              {[
                ['overallConclusion', '1. Overall Forensic Conclusion (6 pts)'],
                ['strongestSupportingEvidence', '2. Strongest Supporting Evidence'],
                ['misleadingEvidence', '3. Misleading or Unreliable Evidence'],
                ['crossCaseConnections', '4. Cross-Case Connections (Cases 1–4) (6 pts)'],
                ['mostImportantContradiction', '5. Most Important Contradiction'],
                ['reconstructedSequence', '6. Reconstructed Sequence Summary'],
                ['remainingUncertainties', '7. Remaining Uncertainties & Evidence Gaps (4 pts)'],
                ['confidenceJustification', '8. Confidence Assessment Justification (4 pts)'],
              ].map(([field, label]) => (
                <label key={field} className="block space-y-1">
                  <span className="font-mono text-slate-300">{label}</span>
                  <textarea
                    rows={field === 'overallConclusion' || field === 'crossCaseConnections' ? 3 : 2}
                    disabled={isLocked}
                    value={c5[field] || ''}
                    onChange={(e) => {
                      setC5((p: any) => ({ ...p, [field]: e.target.value }));
                      setDirtySections((d) => ({ ...d, case5: true }));
                    }}
                    className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white"
                  />
                </label>
              ))}

              <label className="block space-y-1">
                <span className="font-mono text-slate-300">Confidence Level</span>
                <select
                  disabled={isLocked}
                  value={c5.confidenceLevel || ''}
                  onChange={(e) => {
                    setC5((p: any) => ({ ...p, confidenceLevel: e.target.value }));
                    setDirtySections((d) => ({ ...d, case5: true }));
                  }}
                  className="w-full rounded border border-slateborder bg-[#070A14] p-2 text-white"
                >
                  <option value="">Select calibrated confidence...</option>
                  <option value="HIGH">HIGH — Direct physical/cryptographic proof across subsystems</option>
                  <option value="MODERATE">MODERATE — Sequence proven, insider attribution incomplete</option>
                  <option value="LOW">LOW — Insufficient core proof</option>
                </select>
              </label>

              {!isLocked && (
                <button type="button" onClick={() => void saveSection('case5', c5)} className="inline-flex items-center gap-1.5 rounded bg-latveria px-4 py-2 font-mono font-bold text-obsidian">
                  <Save className="h-3.5 w-3.5" /> Save Final Report Draft (v{versions.case5 ?? 1})
                </button>
              )}
            </div>
          )}

          {/* FINAL REVIEW & LOCK */}
          {tab === 'review' && (
            <div className="command-surface rounded-2xl border border-avengergold/50 p-6 space-y-4 text-xs">
              <h3 className="font-display text-lg font-bold uppercase text-avengergold">
                Final Submission Checklist &amp; Lock
              </h3>
              <div className="space-y-2 font-mono">
                {[
                  ['Case 1 Alteration & Explanation', Boolean(c1.verdict && c1.explanation)],
                  ['Case 2 All 5 Source Classifications', Object.keys(c2.classifications ?? {}).length === 5],
                  ['Case 3 Timeline & Inconsistency', Boolean(c3.temporalInconsistency)],
                  ['Case 4 All 4 Witness Classifications', Object.keys(c4.classifications ?? {}).length === 4],
                  ['Case 5 Conclusion & >=4 Valid Evidence IDs', Boolean(c5.overallConclusion && case5RefStatus.validCount >= 4)],
                ].map(([label, ok]) => (
                  <div key={String(label)} className={`flex justify-between rounded border px-3 py-2 ${ok ? 'border-latveria/50 bg-latveria/10 text-emerald-100' : 'border-amber-400/50 bg-amber-500/10 text-amber-100'}`}>
                    <span>{String(label)}</span>
                    <strong>{ok ? 'SAVED / READY' : 'INCOMPLETE'}</strong>
                  </div>
                ))}
              </div>

              {Object.values(dirtySections).some(Boolean) && (
                <p className="rounded border border-amber-400 bg-amber-500/15 px-3 py-2 text-amber-100 font-mono">
                  Note: Save any starred (*) edited case drafts first; only server-confirmed saved state enters the official submission.
                </p>
              )}

              {!isLocked && (
                data.team.isDesignatedSubmitter ? (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setConfirmSubmitOpen(true)}
                    className="inline-flex items-center gap-2 rounded-xl bg-avengergold px-6 py-3 font-mono font-black uppercase text-obsidian hover:bg-amber-300"
                  >
                    <Lock className="h-4 w-4" /> Submit &amp; Lock Official Team Report
                  </button>
                ) : (
                  <div className="rounded-xl border border-slateborder bg-[#070A14] p-4 font-mono text-sky-200">
                    <Users className="inline h-4 w-4 mr-1.5" />
                    You are a Team Collaborator. Only your Designated Team Submitter may lock the final team submission.
                  </div>
                )
              )}
            </div>
          )}
        </div>

        {/* COLLAPSIBLE TEAM NOTES / EVIDENCE LOCKER / PRIVATE AI DRAWERS */}
        {(showNotesDrawer || showAiDrawer) && (
          <div className="lg:col-span-4 space-y-4">
            {showNotesDrawer && (
              <div className="command-surface rounded-2xl border border-slateborder p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between font-mono font-bold text-avengergold">
                  <span>TEAM SHARED NOTES &amp; LOCKER (v{versions.notes ?? 1})</span>
                  <button type="button" onClick={() => setShowNotesDrawer(false)} className="text-slate-400 hover:text-white">Hide</button>
                </div>
                <textarea
                  rows={6}
                  disabled={isLocked}
                  value={notes}
                  onChange={(e) => { setNotes(e.target.value); setDirtySections((d) => ({ ...d, notes: true })); }}
                  placeholder="Shared scratchpad across teammates (optimistic concurrency guarded)..."
                  className="w-full rounded border border-slateborder bg-[#070A14] p-2.5 text-white"
                />
                {!isLocked && (
                  <button type="button" onClick={() => void saveSection('notes', notes)} className="inline-flex items-center gap-1 rounded bg-avengergold px-3 py-1.5 font-mono font-bold text-obsidian">
                    <Save className="h-3 w-3" /> Save Shared Notes
                  </button>
                )}
                <div className="border-t border-slateborder pt-2">
                  <p className="font-mono text-[10px] text-slate-400">Bookmarked Evidence ({data.workspace.bookmarks.length}):</p>
                  <div className="flex flex-wrap gap-1 mt-1">
                    {data.workspace.bookmarks.map((b) => (
                      <span key={b} className="rounded border border-avengergold/50 bg-avengergold/10 px-2 py-0.5 font-mono text-[10px] text-avengergold">{b}</span>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {showAiDrawer && data.settings.aiEnabled && (
              <div className="command-surface rounded-2xl border border-arcblue/50 p-4 space-y-3 text-xs">
                <div className="flex items-center justify-between font-mono font-bold text-sky-300">
                  <span>PRIVATE AI MENTOR (USER-SCOPED)</span>
                  <button type="button" onClick={() => setShowAiDrawer(false)} className="text-slate-400 hover:text-white">Hide</button>
                </div>
                <p className="text-[11px] text-slate-300">
                  Private to your user login (teammates cannot view this chat). Explains methodology without revealing answers. Limits: {data.settings.userRateLimitPerMin}/min user • {data.settings.teamRateLimitPerMin}/min team.
                </p>
                {aiError && <div className="rounded border border-crimson bg-crimson/15 px-2.5 py-1.5 text-red-100">{aiError}</div>}
                <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
                  {currentAiHistory.map((h) => (
                    <div key={h.id} className="space-y-1">
                      <div className="rounded border border-arcblue/40 bg-arcblue/10 p-2 text-slate-100"><strong>You:</strong> {h.participantPrompt}</div>
                      <div className={`rounded border p-2 ${h.injectionDetected ? 'border-crimson bg-crimson/15 text-red-100' : 'border-slateborder bg-[#070A14] text-slate-200'}`}>
                        <strong>AIB Mentor:</strong> {h.assistantReply}
                      </div>
                    </div>
                  ))}
                </div>
                {!isLocked && (
                  <form onSubmit={handleAskAssistant} className="flex gap-1.5">
                    <input
                      value={aiQuestion}
                      onChange={(e) => setAiQuestion(e.target.value)}
                      placeholder="Ask about forensic method or test your assumption..."
                      className="flex-1 rounded border border-slateborder bg-[#070A14] px-2.5 py-1.5 text-white"
                    />
                    <button type="submit" disabled={aiBusy || !aiQuestion.trim()} className="rounded bg-arcblue px-3 py-1.5 font-mono font-bold text-obsidian disabled:opacity-45">
                      <Send className="h-3.5 w-3.5" />
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      <ConfirmModal
        open={confirmSubmitOpen}
        title="Lock Official Round 3 Investigation Report?"
        description="Once locked, teammates can no longer edit cases, notes, or bookmarks. Your team's saved state becomes an immutable official snapshot evaluated asynchronously by Judges."
        confirmLabel="Lock & Submit Final Report"
        busy={submitting}
        onConfirm={() => void handleFinalSubmit()}
        onCancel={() => setConfirmSubmitOpen(false)}
      />

      <ConfirmModal
        open={triageLockConfirm}
        tone="gold"
        busy={triageLocking}
        title="Seal All 10-Image Triage Classifications?"
        description={`You classified ${triageClassifiedCount} of ${triageImages.length} archive images. Once sealed, classifications are locked and scored automatically for Judges.`}
        confirmLabel="Confirm & Lock Triage"
        onConfirm={() => void lockTriageSubmission()}
        onCancel={() => setTriageLockConfirm(false)}
      />
    </div>
  );
};
