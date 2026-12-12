import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Eye,
  FileImage,
  History,
  KeyRound,
  Save,
  Upload,
  Users,
  Zap,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

type CmsTab = 'controls' | 'story' | 'characters' | 'cases_evidence' | 'media' | 'answer_key' | 'preview';

export const Round3CmsPanel: React.FC<{ onNotice: (m: string) => void; onError: (e: string) => void }> = ({
  onNotice,
  onError,
}) => {
  const [cms, setCms] = useState<any | null>(null);
  const [subTab, setSubTab] = useState<CmsTab>('controls');

  // Top-level round settings
  const [title, setTitle] = useState('');
  const [tagline, setTagline] = useState('');
  const [durationSeconds, setDurationSeconds] = useState(1800);
  const [aiEnabled, setAiEnabled] = useState(true);
  const [aiLevel, setAiLevel] = useState<1 | 2 | 3 | 4>(2);
  const [userLimit, setUserLimit] = useState(8);
  const [teamLimit, setTeamLimit] = useState(18);
  const [published, setPublished] = useState(true);
  const [testDuration, setTestDuration] = useState(30);
  const [saving, setSaving] = useState(false);

  // Full Operation False Horizon draft state
  const [draftDoc, setDraftDoc] = useState<any | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [publishSummary, setPublishSummary] = useState('');
  const [previewData, setPreviewData] = useState<any | null>(null);

  // Editable case/evidence selection
  const [selectedCaseNum, setSelectedCaseNum] = useState<number>(1);
  const [caseEdit, setCaseEdit] = useState<any>(null);
  const [selectedEvidenceCode, setSelectedEvidenceCode] = useState<string>('EV-1A');
  const [evEdit, setEvEdit] = useState<any>(null);

  // Media replacement state
  const [mediaEdits, setMediaEdits] = useState<Record<string, { title: string; description: string; authenticityStatus: string; participantVisible: boolean }>>({});

  const load = useCallback(async () => {
    try {
      const res = await apiRequest<any>('/admin/round3/bureau/cms');
      setCms(res);
      setTitle(res.round.title);
      setTagline(res.round.tagline);
      setDurationSeconds(res.settings.durationSeconds);
      setAiEnabled(res.settings.aiEnabled);
      setAiLevel(res.settings.aiAssistanceLevel);
      setUserLimit(res.settings.userRateLimitPerMin);
      setTeamLimit(res.settings.teamRateLimitPerMin);
      setPublished(res.settings.published);
      setTestDuration(res.settings.testMode?.acceleratedDurationSeconds ?? 30);
      if (res.draftDocument) {
        setDraftDoc(structuredClone(res.draftDocument));
        setDraftDirty(false);
      }
      const mMap: Record<string, any> = {};
      for (const m of res.mediaManifest ?? []) {
        mMap[m.asset_key] = {
          title: m.title,
          description: m.description,
          authenticityStatus: m.authenticity_status,
          participantVisible: m.participant_visible !== false,
        };
      }
      setMediaEdits(mMap);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to load Round 3 Bureau CMS.');
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!cms?.cases) return;
    const found = cms.cases.find((c: any) => Number(c.case_number) === selectedCaseNum);
    if (found) {
      setCaseEdit({
        title: found.title,
        category: found.category,
        suggestedSeconds: Number(found.suggested_seconds ?? 300),
        briefing: found.briefing_md,
        objective: found.objective,
        answerKeyText: JSON.stringify(found.answer_key_json ?? {}, null, 2),
      });
    }
  }, [cms, selectedCaseNum]);

  useEffect(() => {
    if (!cms?.evidence) return;
    const found = cms.evidence.find((e: any) => e.evidence_code === selectedEvidenceCode) ?? cms.evidence[0];
    if (found) {
      setEvEdit({
        evidenceCode: found.evidence_code,
        title: found.title,
        subtitle: found.subtitle,
        contentBody: found.content_body,
        metadataText: JSON.stringify(found.metadata_json ?? {}, null, 2),
        displayOrder: Number(found.display_order ?? 1),
        isActive: found.is_active !== false,
      });
    }
  }, [cms, selectedEvidenceCode]);

  if (!cms) return null;

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const res = await apiRequest<any>('/admin/round3/bureau/cms', {
        method: 'PUT',
        body: JSON.stringify({
          title,
          tagline,
          durationSeconds,
          aiEnabled,
          aiAssistanceLevel: aiLevel,
          userRateLimitPerMin: userLimit,
          teamRateLimitPerMin: teamLimit,
          published,
        }),
      });
      setCms(res);
      onNotice('Round 3 settings & AI rate limits validated and saved.');
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Round 3 CMS save rejected.');
    } finally {
      setSaving(false);
    }
  };

  const saveDraftStoryDoc = async () => {
    if (!draftDoc) return;
    setSaving(true);
    try {
      const res = await apiRequest<any>('/admin/round3/bureau/cms/story', {
        method: 'PUT',
        body: JSON.stringify({ draftDocument: draftDoc }),
      });
      setCms(res);
      setDraftDirty(false);
      onNotice('Saved Operation False Horizon draft (use Preview or Publish Revision to push live).');
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Failed saving story draft.');
    } finally {
      setSaving(false);
    }
  };

  const publishLive = async () => {
    setSaving(true);
    try {
      if (draftDirty && draftDoc) {
        await apiRequest('/admin/round3/bureau/cms/story', {
          method: 'PUT',
          body: JSON.stringify({ draftDocument: draftDoc }),
        });
      }
      const res = await apiRequest<any>('/admin/round3/bureau/cms/publish', {
        method: 'POST',
        body: JSON.stringify({ changeSummary: publishSummary.trim() || undefined }),
      });
      setCms(res);
      setPublishSummary('');
      setDraftDirty(false);
      onNotice(`Published Operation False Horizon live revision v${res.currentVersion}.`);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Publish rejected.');
    } finally {
      setSaving(false);
    }
  };

  const loadPreview = async () => {
    try {
      if (draftDirty && draftDoc) {
        await apiRequest('/admin/round3/bureau/cms/story', {
          method: 'PUT',
          body: JSON.stringify({ draftDocument: draftDoc }),
        });
        setDraftDirty(false);
      }
      const prev = await apiRequest<any>('/admin/round3/bureau/cms/preview');
      setPreviewData(prev);
      setSubTab('preview');
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to generate participant preview.');
    }
  };

  const restoreVersion = async (versionId: string, alsoPublish: boolean) => {
    setSaving(true);
    try {
      const res = await apiRequest<any>(`/admin/round3/bureau/cms/versions/${versionId}/restore`, {
        method: 'POST',
        body: JSON.stringify({ alsoPublish }),
      });
      setCms(res);
      onNotice(alsoPublish ? 'Version restored & published live.' : 'Version loaded into Draft for review.');
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Version restore failed.');
    } finally {
      setSaving(false);
    }
  };

  const saveCaseRow = async () => {
    if (!caseEdit) return;
    let parsedKey: any;
    try {
      parsedKey = JSON.parse(caseEdit.answerKeyText);
    } catch {
      onError('Answer Key JSON syntax is invalid.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/admin/round3/bureau/cms/cases/${selectedCaseNum}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: caseEdit.title,
          category: caseEdit.category,
          suggestedSeconds: Number(caseEdit.suggestedSeconds),
          briefing: caseEdit.briefing,
          objective: caseEdit.objective,
          answerKey: parsedKey,
        }),
      });
      await load();
      onNotice(`Updated Case ${selectedCaseNum} (${caseEdit.title}).`);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Case update failed.');
    } finally {
      setSaving(false);
    }
  };

  const saveEvidenceRow = async () => {
    if (!evEdit) return;
    let parsedMeta: any;
    try {
      parsedMeta = JSON.parse(evEdit.metadataText);
    } catch {
      onError('Evidence metadata JSON syntax is invalid.');
      return;
    }
    setSaving(true);
    try {
      await apiRequest(`/admin/round3/bureau/cms/evidence/${encodeURIComponent(evEdit.evidenceCode)}`, {
        method: 'PUT',
        body: JSON.stringify({
          title: evEdit.title,
          subtitle: evEdit.subtitle,
          contentBody: evEdit.contentBody,
          metadata: parsedMeta,
          displayOrder: Number(evEdit.displayOrder),
          isActive: Boolean(evEdit.isActive),
        }),
      });
      await load();
      onNotice(`Updated evidence record ${evEdit.evidenceCode}.`);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Evidence update failed.');
    } finally {
      setSaving(false);
    }
  };

  const uploadMediaUpdate = async (assetKey: string, file?: File) => {
    const meta = mediaEdits[assetKey];
    const form = new FormData();
    if (file) form.append('file', file);
    if (meta) {
      form.append('title', meta.title);
      form.append('description', meta.description);
      form.append('authenticityStatus', meta.authenticityStatus);
      form.append('participantVisible', String(meta.participantVisible));
    }
    setSaving(true);
    try {
      await apiRequest(`/admin/round3/bureau/cms/media/${encodeURIComponent(assetKey)}/replace`, {
        method: 'POST',
        body: form,
      });
      await load();
      onNotice(`Updated media asset manifest for ${assetKey}.`);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Media replacement failed.');
    } finally {
      setSaving(false);
    }
  };

  const toggleTestMode = async (enabled: boolean, resetWorkspaces = false) => {
    try {
      await apiRequest('/admin/round3/bureau/test-mode', {
        method: 'POST',
        body: JSON.stringify({ enabled, acceleratedDurationSeconds: testDuration, resetExistingWorkspaces: resetWorkspaces }),
      });
      onNotice(enabled ? `Accelerated Test Mode ENABLED (${testDuration}s round window).` : 'Restored standard 30-minute Round 3 production mode.');
      await load();
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Failed to switch Round 3 test mode.');
    }
  };

  const mutateDraft = (updater: (d: any) => void) => {
    setDraftDoc((prev: any) => {
      const next = structuredClone(prev);
      updater(next);
      return next;
    });
    setDraftDirty(true);
  };

  return (
    <div className="rounded-lg border border-purple-400/55 bg-slatecard p-5 space-y-4 text-xs">
      {/* Header & Publish Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-sm font-bold text-purple-300">
            Round 3 — Operation False Horizon CMS Suite (Live Revision v{cms.currentVersion ?? 1})
          </h3>
          <p className="text-slate-300">
            Data-driven story bible, character dossiers, dialogue, evidence records, media manifest, private keys &amp; versioning. Protected 6-Image Triage remains separate.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {draftDirty && (
            <span className="rounded border border-amber-400 bg-amber-500/20 px-2.5 py-1 font-mono text-[10px] font-bold text-amber-200">
              Unsaved Draft Edits
            </span>
          )}
          <button
            type="button"
            disabled={saving || !draftDoc}
            onClick={() => void saveDraftStoryDoc()}
            className="inline-flex items-center gap-1 rounded border border-arcblue bg-arcblue/20 px-3 py-1.5 font-mono font-bold text-sky-100"
          >
            <Save className="h-3.5 w-3.5" /> Save Draft
          </button>
          <button
            type="button"
            onClick={() => void loadPreview()}
            className="inline-flex items-center gap-1 rounded border border-purple-400/60 bg-purple-500/20 px-3 py-1.5 font-mono font-bold text-purple-100"
          >
            <Eye className="h-3.5 w-3.5" /> Participant Preview
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void publishLive()}
            className="inline-flex items-center gap-1 rounded bg-latveria px-3.5 py-1.5 font-mono font-bold text-obsidian hover:bg-emerald-300"
          >
            Publish Live (v{(cms.currentVersion ?? 1) + 1})
          </button>
        </div>
      </div>

      {/* CMS Workspace Sub-Navigation */}
      <div className="flex flex-wrap gap-1.5 border-b border-slateborder pb-3 font-mono text-[11px]">
        {([
          { id: 'controls', label: 'Controls & Limits', icon: Zap },
          { id: 'story', label: 'Story & Transmissions', icon: BookOpen },
          { id: 'characters', label: 'Characters & Dialogues', icon: Users },
          { id: 'cases_evidence', label: 'Cases, Evidence & Timeline', icon: AlertTriangle },
          { id: 'media', label: 'Media Manifest', icon: FileImage },
          { id: 'answer_key', label: 'Private Answer Key & Rubric', icon: KeyRound },
          { id: 'preview', label: 'Preview & Versions', icon: History },
        ] as const).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-bold ${
                subTab === t.id
                  ? 'border-avengergold bg-avengergold text-obsidian'
                  : 'border-slateborder bg-obsidian text-slate-300 hover:border-avengergold/60'
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: EXISTING CONTROLS & RATE LIMITS */}
      {subTab === 'controls' && (
        <form onSubmit={handleSaveSettings} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 rounded border border-slateborder bg-obsidian p-3.5">
            <label className="space-y-1 sm:col-span-2">
              <span className="font-mono text-[10px] text-slate-400">Title</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Round Duration (sec)</span>
              <input type="number" min={30} max={7200} value={durationSeconds} onChange={(e) => setDurationSeconds(Number(e.target.value || 1800))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">AI Assistance Level</span>
              <select value={aiLevel} onChange={(e) => setAiLevel(Number(e.target.value) as any)} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white">
                <option value={1}>Level 1 • Clarification</option>
                <option value={2}>Level 2 • Method Guidance</option>
                <option value={3}>Level 3 • Reasoning Challenge</option>
                <option value={4}>Level 4 • Strict Lockout</option>
              </select>
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="font-mono text-[10px] text-slate-400">Tagline</span>
              <input value={tagline} onChange={(e) => setTagline(e.target.value)} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Per-User AI Limit / min</span>
              <input type="number" min={1} max={60} value={userLimit} onChange={(e) => setUserLimit(Number(e.target.value || 8))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Aggregate Team AI Limit / min</span>
              <input type="number" min={1} max={200} value={teamLimit} onChange={(e) => setTeamLimit(Number(e.target.value || 18))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 font-mono text-[11px]">
            <div className="flex flex-wrap gap-4">
              <label className="flex items-center gap-1.5"><input type="checkbox" checked={aiEnabled} onChange={(e) => setAiEnabled(e.target.checked)} /> Enable Restricted AI Mentor</label>
              <label className="flex items-center gap-1.5 font-bold text-avengergold"><input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} /> Published for Competition</label>
            </div>
            <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded bg-avengergold px-4 py-1.5 font-mono font-bold text-obsidian">
              <Save className="h-3.5 w-3.5" /> Save Round 3 Settings
            </button>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 font-mono text-[10px]">
            {(cms.validation?.checks ?? []).map((c: any) => (
              <div key={c.name} className={`rounded border px-2.5 py-2 ${c.ok ? 'border-latveria/50 bg-latveria/10 text-emerald-100' : 'border-crimson bg-crimson/15 text-red-100'}`}>
                <div className="flex items-center gap-1 font-bold">
                  {c.ok ? <CheckCircle2 className="h-3 w-3 text-latveria" /> : <AlertTriangle className="h-3 w-3 text-crimson" />}
                  <span>{c.name}</span>
                </div>
                <p className="text-slate-300 mt-0.5">{c.detail}</p>
              </div>
            ))}
          </div>

          <div className="rounded border border-amber-400/50 bg-amber-500/10 p-3 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
            <div className="flex items-center gap-2">
              <Zap className="h-4 w-4 text-amber-300" />
              <span>Accelerated Testing Mode: {cms.settings?.testMode?.enabled ? `ACTIVE (${cms.settings.testMode.acceleratedDurationSeconds}s)` : 'OFF (30m Production)'}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input type="number" min={5} max={600} value={testDuration} onChange={(e) => setTestDuration(Number(e.target.value || 30))} className="w-20 rounded border border-slateborder bg-obsidian px-2 py-1 text-white" />
              <button type="button" onClick={() => void toggleTestMode(true, false)} className="rounded bg-amber-500 px-2.5 py-1 font-bold text-obsidian">Enable Test Mode</button>
              <button type="button" onClick={() => void toggleTestMode(false, true)} className="rounded border border-slateborder bg-obsidian px-2.5 py-1 text-slate-200">Disable &amp; Clear Test Runs</button>
              <button
                type="button"
                onClick={async () => {
                  if (!window.confirm('Clear all Round 3 submissions and reopen a fresh 30-minute Round 3 session for all squads?')) return;
                  try {
                    await apiRequest('/admin/round3/bureau/reset-session', { method: 'POST', body: JSON.stringify({ reopenActive: true }) });
                    onNotice('Round 3 reset & unlocked for all squads with a fresh 30-minute timer.');
                    await load();
                  } catch (err) {
                    onError(err instanceof ApiError ? err.message : 'Failed to reset Round 3 session.');
                  }
                }}
                className="rounded bg-latveria px-2.5 py-1 font-bold text-obsidian hover:bg-emerald-300"
              >
                Reset &amp; Unlock R3 Session (30m)
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    const res = await apiRequest<{ imageCount: number }>('/admin/round3/restore-default-archive', { method: 'POST' });
                    onNotice(`Protected 6-Image Triage archive verified (${res.imageCount} records).`);
                  } catch (err) {
                    onError(err instanceof ApiError ? err.message : 'Failed to sync triage archive.');
                  }
                }}
                className="rounded border border-purple-400/70 bg-purple-500/20 px-2.5 py-1 font-bold text-purple-100 hover:bg-purple-500/35"
              >
                Verify 6-Image Triage Archive
              </button>
            </div>
          </div>
        </form>
      )}

      {/* TAB 2: STORY SETTINGS, TRANSMISSIONS & BRIEFING */}
      {subTab === 'story' && draftDoc?.story && (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-3 rounded border border-slateborder bg-obsidian p-3.5">
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Investigation Title</span>
              <input value={draftDoc.story.investigationTitle ?? ''} onChange={(e) => mutateDraft((d) => { d.story.investigationTitle = e.target.value; })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Classification</span>
              <input value={draftDoc.story.classification ?? ''} onChange={(e) => mutateDraft((d) => { d.story.classification = e.target.value; })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[10px] text-slate-400">Sector Label</span>
              <input value={draftDoc.story.sectorLabel ?? ''} onChange={(e) => mutateDraft((d) => { d.story.sectorLabel = e.target.value; })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            </label>
          </div>

          <div className="rounded border border-slateborder bg-obsidian p-3.5 space-y-2.5">
            <p className="font-mono font-bold text-avengergold">Opening Transmission (Chapter 0)</p>
            <input value={draftDoc.story.openingTransmission?.title ?? ''} onChange={(e) => mutateDraft((d) => { d.story.openingTransmission.title = e.target.value; })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white font-mono" />
            <textarea
              rows={5}
              value={(draftDoc.story.openingTransmission?.lines ?? []).join('\n')}
              onChange={(e) => mutateDraft((d) => { d.story.openingTransmission.lines = e.target.value.split('\n'); })}
              className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
            />
            <textarea
              rows={2}
              value={draftDoc.story.openingTransmission?.missionObjective ?? ''}
              onChange={(e) => mutateDraft((d) => { d.story.openingTransmission.missionObjective = e.target.value; })}
              className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
            />
          </div>

          <div className="rounded border border-slateborder bg-obsidian p-3.5 space-y-2.5">
            <p className="font-mono font-bold text-purple-300">Mission Briefing &amp; Case Transitions</p>
            <textarea rows={2} value={draftDoc.story.briefing?.situation ?? ''} onChange={(e) => mutateDraft((d) => { d.story.briefing.situation = e.target.value; })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            {(['1', '2', '3', '4'] as const).map((n) => (
              <div key={n} className="grid gap-2 md:grid-cols-2 border border-slateborder/60 rounded p-2.5">
                <label className="space-y-1">
                  <span className="font-mono text-[10px] text-avengergold">Case {n} Intro Narrative</span>
                  <textarea rows={2} value={draftDoc.story.caseIntroductions?.[n]?.narrativeIntro ?? ''} onChange={(e) => mutateDraft((d) => { d.story.caseIntroductions[n].narrativeIntro = e.target.value; })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
                </label>
                <label className="space-y-1">
                  <span className="font-mono text-[10px] text-latveria">Transition After Case {n}</span>
                  <textarea rows={2} value={draftDoc.story.narrativeTransitions?.[`afterCase${n}`] ?? ''} onChange={(e) => mutateDraft((d) => { d.story.narrativeTransitions[`afterCase${n}`] = e.target.value; })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
                </label>
              </div>
            ))}
          </div>

          <div className="rounded border border-slateborder bg-obsidian p-3.5 space-y-2">
            <p className="font-mono font-bold text-purple-300">Closing Transmission — &ldquo;The Horizon&rdquo; (Director Elena Voss)</p>
            <textarea rows={4} value={(draftDoc.story.closingTransmission?.lines ?? []).join('\n')} onChange={(e) => mutateDraft((d) => { d.story.closingTransmission.lines = e.target.value.split('\n'); })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
            <input value={draftDoc.story.closingTransmission?.nextPhaseHook ?? ''} onChange={(e) => mutateDraft((d) => { d.story.closingTransmission.nextPhaseHook = e.target.value; })} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
          </div>
        </div>
      )}

      {/* TAB 3: CHARACTER DATABASE & DIALOGUE SCENES */}
      {subTab === 'characters' && draftDoc && (
        <div className="space-y-4">
          <div className="grid gap-3 md:grid-cols-2">
            {(draftDoc.characters ?? []).map((ch: any, idx: number) => (
              <div key={ch.id} className="rounded border border-slateborder bg-obsidian p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="font-mono text-avengergold">{ch.name} ({ch.id})</strong>
                  <div className="flex items-center gap-3 font-mono text-[10px]">
                    <label className="flex items-center gap-1">
                      <input type="checkbox" checked={Boolean(ch.participantVisible)} onChange={(e) => mutateDraft((d) => { d.characters[idx].participantVisible = e.target.checked; })} />
                      Visible
                    </label>
                    <label className="flex items-center gap-1 text-crimson">
                      <input type="checkbox" checked={Boolean(ch.isSpoilerHidden)} onChange={(e) => mutateDraft((d) => { d.characters[idx].isSpoilerHidden = e.target.checked; })} />
                      Spoiler Hidden
                    </label>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input value={ch.position} onChange={(e) => mutateDraft((d) => { d.characters[idx].position = e.target.value; })} className="rounded border border-slateborder bg-slatecard p-1.5 text-white" />
                  <input value={ch.department} onChange={(e) => mutateDraft((d) => { d.characters[idx].department = e.target.value; })} className="rounded border border-slateborder bg-slatecard p-1.5 text-white" />
                </div>
                <textarea rows={2} value={ch.storyRole} onChange={(e) => mutateDraft((d) => { d.characters[idx].storyRole = e.target.value; })} placeholder="Public Story Role" className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white" />
                <textarea rows={2} value={ch.withheldInfo} onChange={(e) => mutateDraft((d) => { d.characters[idx].withheldInfo = e.target.value; })} placeholder="Private Withheld Secret (Admin Only)" className="w-full rounded border border-crimson/40 bg-[#14080E] p-1.5 text-red-100" />
              </div>
            ))}
          </div>

          <div className="rounded border border-slateborder bg-obsidian p-3.5 space-y-3">
            <p className="font-mono font-bold text-purple-300">Bureau Comms / Dialogue Scenes (Briefing &amp; Cases 1–4)</p>
            {Object.entries(draftDoc.dialogues ?? {}).map(([sceneKey, lines]: [string, any]) => (
              <div key={sceneKey} className="rounded border border-slateborder/60 p-2.5 space-y-2">
                <p className="font-mono font-bold uppercase text-sky-300">{sceneKey}</p>
                {(lines ?? []).map((ln: any, lIdx: number) => (
                  <div key={lIdx} className="grid gap-2 md:grid-cols-4 items-center">
                    <input value={ln.speakerName} onChange={(e) => mutateDraft((d) => { d.dialogues[sceneKey][lIdx].speakerName = e.target.value; })} className="rounded border border-slateborder bg-slatecard p-1.5 text-avengergold font-mono" />
                    <input value={ln.line} onChange={(e) => mutateDraft((d) => { d.dialogues[sceneKey][lIdx].line = e.target.value; })} className="md:col-span-3 rounded border border-slateborder bg-slatecard p-1.5 text-white" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: CASES, EVIDENCE & MASTER TIMELINE */}
      {subTab === 'cases_evidence' && (
        <div className="space-y-4">
          {caseEdit && (
            <div className="rounded border border-slateborder bg-obsidian p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-1.5 font-mono">
                  {[1, 2, 3, 4].map((num) => (
                    <button key={num} type="button" onClick={() => setSelectedCaseNum(num)} className={`rounded border px-3 py-1 font-bold ${selectedCaseNum === num ? 'border-avengergold bg-avengergold text-obsidian' : 'border-slateborder text-slate-300'}`}>
                      Case 0{num}
                    </button>
                  ))}
                </div>
                <button type="button" onClick={() => void saveCaseRow()} className="inline-flex items-center gap-1 rounded bg-latveria px-3 py-1.5 font-mono font-bold text-obsidian">
                  <Save className="h-3.5 w-3.5" /> Save Case 0{selectedCaseNum}
                </button>
              </div>
              <div className="grid gap-2 md:grid-cols-3">
                <input value={caseEdit.title} onChange={(e) => setCaseEdit((p: any) => ({ ...p, title: e.target.value }))} className="rounded border border-slateborder bg-slatecard p-2 text-white" />
                <input value={caseEdit.category} onChange={(e) => setCaseEdit((p: any) => ({ ...p, category: e.target.value }))} className="rounded border border-slateborder bg-slatecard p-2 text-white" />
                <input type="number" value={caseEdit.suggestedSeconds} onChange={(e) => setCaseEdit((p: any) => ({ ...p, suggestedSeconds: Number(e.target.value) }))} className="rounded border border-slateborder bg-slatecard p-2 text-white" />
              </div>
              <textarea rows={3} value={caseEdit.briefing} onChange={(e) => setCaseEdit((p: any) => ({ ...p, briefing: e.target.value }))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
              <textarea rows={4} value={caseEdit.answerKeyText} onChange={(e) => setCaseEdit((p: any) => ({ ...p, answerKeyText: e.target.value }))} className="w-full rounded border border-crimson/45 bg-[#12070E] p-2 font-mono text-[11px] text-amber-100" />
            </div>
          )}

          {evEdit && (
            <div className="rounded border border-slateborder bg-obsidian p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <select value={evEdit.evidenceCode} onChange={(e) => setSelectedEvidenceCode(e.target.value)} className="rounded border border-slateborder bg-slatecard p-2 font-mono text-avengergold font-bold">
                  {(cms.evidence ?? []).map((e: any) => (
                    <option key={e.evidence_code} value={e.evidence_code}>{e.evidence_code} (Case {e.case_number}) — {e.title}</option>
                  ))}
                </select>
                <button type="button" onClick={() => void saveEvidenceRow()} className="inline-flex items-center gap-1 rounded bg-avengergold px-3 py-1.5 font-mono font-bold text-obsidian">
                  <Save className="h-3.5 w-3.5" /> Save Evidence {evEdit.evidenceCode}
                </button>
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                <input value={evEdit.title} onChange={(e) => setEvEdit((p: any) => ({ ...p, title: e.target.value }))} className="rounded border border-slateborder bg-slatecard p-2 text-white" />
                <input value={evEdit.subtitle} onChange={(e) => setEvEdit((p: any) => ({ ...p, subtitle: e.target.value }))} className="rounded border border-slateborder bg-slatecard p-2 text-white" />
              </div>
              <textarea rows={3} value={evEdit.contentBody} onChange={(e) => setEvEdit((p: any) => ({ ...p, contentBody: e.target.value }))} className="w-full rounded border border-slateborder bg-slatecard p-2 text-white" />
              <textarea rows={3} value={evEdit.metadataText} onChange={(e) => setEvEdit((p: any) => ({ ...p, metadataText: e.target.value }))} className="w-full rounded border border-slateborder bg-slatecard p-2 font-mono text-[11px] text-sky-100" />
            </div>
          )}

          {draftDoc?.masterTimeline && (
            <div className="rounded border border-slateborder bg-obsidian p-4 space-y-2">
              <p className="font-mono font-bold text-sky-300">Private Master Timeline (18 Nov 2026 • Blackout 22m)</p>
              <div className="overflow-x-auto">
                <table className="w-full text-left font-mono text-[11px]">
                  <thead className="border-b border-slateborder text-slate-400">
                    <tr><th className="py-1.5">ID</th><th>UTC</th><th>Display Time</th><th>System</th><th>Intentional Contradiction Note</th></tr>
                  </thead>
                  <tbody>
                    {draftDoc.masterTimeline.map((row: any) => (
                      <tr key={row.eventId} className="border-b border-slateborder/40 text-slate-200">
                        <td className="py-1.5 font-bold text-avengergold">{row.eventId}</td>
                        <td>{row.utcTimestamp}</td>
                        <td>{row.displayedTimestamp}</td>
                        <td>{row.sourceSystem}</td>
                        <td className="text-amber-200">{row.intentionalContradictions}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 5: MEDIA MANIFEST & ASSET REPLACEMENT */}
      {subTab === 'media' && (
        <div className="grid gap-3 md:grid-cols-2">
          {(cms.mediaManifest ?? []).map((m: any) => {
            const ed = mediaEdits[m.asset_key] ?? { title: m.title, description: m.description, authenticityStatus: m.authenticity_status, participantVisible: m.participant_visible !== false };
            return (
              <div key={m.asset_key} className="rounded border border-slateborder bg-obsidian p-3.5 space-y-2.5">
                <div className="flex items-center justify-between font-mono">
                  <span className="font-bold text-avengergold">{m.asset_key} (v{m.current_version})</span>
                  <span className="rounded border border-slateborder px-2 py-0.5 text-[10px] text-sky-200">Case {m.case_number} • {m.file_type}</span>
                </div>
                <img src={`${m.previewUrl}?v=${m.current_version}`} alt={m.asset_key} className="h-40 w-full rounded border border-slateborder object-contain bg-black" />
                <input
                  value={ed.title}
                  onChange={(e) => setMediaEdits((p) => ({ ...p, [m.asset_key]: { ...ed, title: e.target.value } }))}
                  className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white"
                />
                <textarea
                  rows={2}
                  value={ed.description}
                  onChange={(e) => setMediaEdits((p) => ({ ...p, [m.asset_key]: { ...ed, description: e.target.value } }))}
                  className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white"
                />
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px]">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={ed.participantVisible}
                      onChange={(e) => setMediaEdits((p) => ({ ...p, [m.asset_key]: { ...ed, participantVisible: e.target.checked } }))}
                    />
                    Visible to Participants
                  </label>
                  <button type="button" onClick={() => void uploadMediaUpdate(m.asset_key)} className="rounded border border-latveria bg-latveria/20 px-2.5 py-1 font-bold text-emerald-100">
                    Save Metadata
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1 rounded bg-avengergold px-2.5 py-1 font-bold text-obsidian">
                    <Upload className="h-3 w-3" /> Replace File
                    <input type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadMediaUpdate(m.asset_key, f); }} />
                  </label>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* TAB 6: PRIVATE ANSWER KEY & JUDGE RUBRIC (ADMIN ONLY) */}
      {subTab === 'answer_key' && draftDoc && (
        <div className="space-y-4">
          <div className="rounded border border-crimson/55 bg-[#12070E] p-4 space-y-2.5">
            <p className="font-mono font-bold text-crimson">PRIVATE ANSWER KEYS (NEVER SENT TO PARTICIPANTS)</p>
            <div className="grid gap-3 md:grid-cols-2">
              {Object.entries(draftDoc.privateAnswerKeyMeta ?? {}).map(([k, val]: [string, any]) => (
                <div key={k} className="rounded border border-slateborder bg-obsidian p-3 space-y-1.5">
                  <p className="font-mono font-bold text-avengergold">{val.title}</p>
                  <p className="text-emerald-200 font-mono text-[11px]">{val.correctAnswer}</p>
                  <textarea
                    rows={3}
                    value={val.reasoning ?? ''}
                    onChange={(e) => mutateDraft((d) => { d.privateAnswerKeyMeta[k].reasoning = e.target.value; })}
                    className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-slate-200"
                  />
                  <p className="font-mono text-[10px] text-slate-400">Refs: {(val.evidenceReferences ?? []).join(', ')} • {val.relevantTimestamps}</p>
                </div>
              ))}
            </div>
          </div>

          {draftDoc.case1JudgeRubric && (
            <div className="rounded border border-arcblue/50 bg-obsidian p-4 space-y-2.5">
              <p className="font-mono font-bold text-sky-300">Case 1 Private Judge Rubric (0–25 Marks)</p>
              <label className="block space-y-1">
                <span className="font-mono text-[10px] text-slate-400">Expected Observations (1 per line)</span>
                <textarea
                  rows={5}
                  value={(draftDoc.case1JudgeRubric.expectedObservations ?? []).join('\n')}
                  onChange={(e) => mutateDraft((d) => { d.case1JudgeRubric.expectedObservations = e.target.value.split('\n'); })}
                  className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
                />
              </label>
              <div className="grid gap-2 md:grid-cols-3">
                <textarea rows={3} value={draftDoc.case1JudgeRubric.minimumReasoning ?? ''} onChange={(e) => mutateDraft((d) => { d.case1JudgeRubric.minimumReasoning = e.target.value; })} placeholder="Minimum reasoning" className="rounded border border-slateborder bg-slatecard p-2 text-white" />
                <textarea rows={3} value={draftDoc.case1JudgeRubric.strongReasoning ?? ''} onChange={(e) => mutateDraft((d) => { d.case1JudgeRubric.strongReasoning = e.target.value; })} placeholder="Strong reasoning" className="rounded border border-slateborder bg-slatecard p-2 text-white" />
                <textarea rows={3} value={draftDoc.case1JudgeRubric.excellentReasoning ?? ''} onChange={(e) => mutateDraft((d) => { d.case1JudgeRubric.excellentReasoning = e.target.value; })} placeholder="Excellent reasoning" className="rounded border border-slateborder bg-slatecard p-2 text-white" />
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 7: SANITIZED PARTICIPANT PREVIEW & VERSION HISTORY */}
      {subTab === 'preview' && (
        <div className="space-y-4">
          <div className="rounded border border-latveria/50 bg-obsidian p-4 flex flex-wrap items-center gap-3">
            <input
              value={publishSummary}
              onChange={(e) => setPublishSummary(e.target.value)}
              placeholder="Optional changelog note for this revision..."
              className="flex-1 min-w-[220px] rounded border border-slateborder bg-slatecard p-2 text-white"
            />
            <button type="button" onClick={() => void publishLive()} className="rounded bg-latveria px-4 py-2 font-mono font-bold text-obsidian">
              Publish Draft Live (Creates Snapshot v{(cms.currentVersion ?? 1) + 1})
            </button>
          </div>

          {previewData && (
            <div className="rounded border border-purple-400/50 bg-obsidian p-4 space-y-2">
              <p className="font-mono font-bold text-purple-300">
                Sanitized Participant Preview ({previewData.narrative?.characters?.length ?? 0} visible characters • Zero Answer Keys)
              </p>
              <p className="font-bold text-avengergold">{previewData.narrative?.story?.openingTransmission?.title}</p>
              <p className="text-slate-200">{previewData.narrative?.story?.openingTransmission?.lines?.join(' ')}</p>
              <p className="font-mono text-[11px] text-sky-300">
                Cases Preview: {(previewData.cases ?? []).map((c: any) => `${c.code}: ${c.title}`).join(' • ')}
              </p>
            </div>
          )}

          <div className="rounded border border-slateborder bg-obsidian p-4 space-y-2">
            <p className="font-mono font-bold text-slate-300">CMS Version History ({(cms.versionHistory ?? []).length})</p>
            {(cms.versionHistory ?? []).map((v: any) => (
              <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slateborder/60 p-2.5 font-mono text-[11px]">
                <div>
                  <strong className="text-avengergold">v{v.version_number}</strong> — {v.change_summary || 'Snapshot'}
                  <span className="ml-2 text-slate-400">({new Date(v.created_at).toLocaleString()})</span>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => void restoreVersion(v.id, false)} className="rounded border border-arcblue px-2.5 py-1 text-sky-200">
                    Load to Draft
                  </button>
                  <button type="button" onClick={() => void restoreVersion(v.id, true)} className="rounded border border-latveria px-2.5 py-1 text-emerald-200">
                    Restore &amp; Publish
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
