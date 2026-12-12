import { Round1CmsPanel } from './Round1CmsPanel';
import { Round2CmsPanel } from './Round2CmsPanel';
import { Round3CmsPanel } from './Round3CmsPanel';
import { Round5CmsPanel } from './Round5CmsPanel';
import React, { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { useAuth } from '../../hooks/useAuth';

export const CmsManager: React.FC = () => {
  const { user } = useAuth();
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [uploadedAssetId, setUploadedAssetId] = useState('');
  const [r1AssetInput, setR1AssetInput] = useState('');
  const [r1LinkedAssetId, setR1LinkedAssetId] = useState<string | null>(null);
  const [round1Data, setRound1Data] = useState<any>(null);
  const [r3AssetInput, setR3AssetInput] = useState('');
  const [teams, setTeams] = useState<any[]>([]);
  const [heats, setHeats] = useState<any[]>([]);
  const [r2Sessions, setR2Sessions] = useState<any[]>([]);
  const [dossiers, setDossiers] = useState<any[]>([]);
  const [r3Images, setR3Images] = useState<any[]>([]);
  const [r5Questions, setR5Questions] = useState<any[]>([]);

  // Multi-squad Round 2 session assignment state
  const [assignMode, setAssignMode] = useState<'SINGLE_BATCH' | 'AUTO_SPLIT'>('SINGLE_BATCH');
  const [targetScope, setTargetScope] = useState<'SELECTED' | 'ALL_ACTIVE' | 'UNASSIGNED_ACTIVE'>('SELECTED');
  const [selectedHeatId, setSelectedHeatId] = useState('');
  const [splitBatchSize, setSplitBatchSize] = useState(25);
  const [splitDurationSec, setSplitDurationSec] = useState(1800);
  const [splitModifier, setSplitModifier] = useState('');
  const [selectedTeamIds, setSelectedTeamIds] = useState<string[]>([]);
  const [teamFilter, setTeamFilter] = useState('');
  const [rotatePresets, setRotatePresets] = useState(false);
  const [presetText, setPresetText] = useState('');
  const [r2SessionFilter, setR2SessionFilter] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);

  const loadRefs = useCallback(async () => {
    try {
      const [evRes, tRes, r2Res, r3Res, r5Res] = await Promise.all([
        apiRequest<{ rounds: any[] }>('/event/state'),
        apiRequest<{ teams: any[] }>('/admin/teams'),
        apiRequest<{ heats: any[]; sessions: any[] }>('/admin/round2/heats'),
        apiRequest<{ dossiers: any[]; images: any[] }>('/admin/round3/cms'),
        apiRequest<{ questions: any[] }>('/admin/round5/cms'),
      ]);
      const r1 = (evRes.rounds ?? []).find((r: any) => r.id === 1);
      setRound1Data(r1 ?? null);
      setR1LinkedAssetId(r1?.reference_asset_id ?? null);
      if (r1?.reference_asset_id) {
        setR1AssetInput((prev) => prev || r1.reference_asset_id);
      }
      setTeams(tRes.teams);
      setHeats(r2Res.heats);
      setR2Sessions(r2Res.sessions ?? []);
      setDossiers(r3Res.dossiers);
      setR3Images(r3Res.images ?? []);
      setR5Questions(r5Res.questions ?? []);
    } catch {
      // ignore initial
    }
  }, []);

  const deleteCmsItem = async (url: string, label: string) => {
    if (!window.confirm(`Delete "${label}"? This removes any linked responses/scores for that item.`)) return;
    setError('');
    setMsg('');
    try {
      await apiRequest(url, { method: 'DELETE' });
      setMsg(`Deleted: ${label}`);
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Failed to delete ${label}`);
    }
  };

  useEffect(() => {
    void loadRefs();
  }, [loadRefs]);

  const handleImageUpload = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');
    setMsg('');
    const fd = new FormData(e.currentTarget);
    try {
      const res = await apiRequest<{ asset: any }>('/admin/media/upload-image', {
        method: 'POST',
        body: fd,
      });
      setUploadedAssetId(res.asset.id);
      setR1AssetInput(res.asset.id);
      setR3AssetInput(res.asset.id);
      setMsg(`Sanitized EXIF-stripped image uploaded! Asset ID: ${res.asset.id} (auto-filled below — click "Set Round 1 Reference" to link it to Round 1).`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed.');
    }
  };

  const handleAudioUpload = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError('');
    setMsg('');
    const fd = new FormData(e.currentTarget);
    try {
      const res = await apiRequest<{ asset: any }>('/admin/media/upload-audio', {
        method: 'POST',
        body: fd,
      });
      setUploadedAssetId(res.asset.id);
      setMsg(`Audio uploaded! Asset ID: ${res.asset.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Audio upload failed.');
    }
  };

  const createDossier = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const res = await apiRequest<{ dossier: any }>('/admin/round3/dossiers', {
        method: 'POST',
        body: JSON.stringify({
          code: fd.get('code'),
          title: fd.get('title'),
          difficultyLabel: fd.get('difficulty'),
          displayOrder: Number(fd.get('order')),
          isFinalMission: fd.get('final') === 'on',
        }),
      });
      setMsg(`Created Dossier ${res.dossier.code}`);
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create dossier.');
    }
  };

  const createR3Image = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const keywordsRaw = String(fd.get('keywords') || '').trim();
    const acceptedKeywords = keywordsRaw
      ? keywordsRaw.split(';').map((grp) => grp.split(',').map((k) => k.trim()).filter(Boolean))
      : [];
    try {
      await apiRequest('/admin/round3/images', {
        method: 'POST',
        body: JSON.stringify({
          dossierId: fd.get('dossierId'),
          displayCode: fd.get('displayCode'),
          competitionAssetId: fd.get('assetId'),
          displayOrder: Number(fd.get('order')),
          requiresExplanation: fd.get('requiresExp') === 'on',
          correctClassification: fd.get('classification'),
          canonicalDescription: fd.get('canonical'),
          acceptedKeywords,
          maxClassificationPts: Number(fd.get('classPts')),
          maxAnomalyPts: Number(fd.get('anomPts')),
          maxExplanationPts: Number(fd.get('expPts')),
        }),
      });
      setMsg('Round 3 evidence record + isolated answer key saved.');
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create R3 record.');
    }
  };

  const createR5Question = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const gateNum = Number(fd.get('gateNumber'));
    const rawCorrect = String(fd.get('correctAnswer'));
    const correctAnswer = gateNum === 4 ? rawCorrect.split(',').map((s) => s.trim()) : rawCorrect;
    const optionsRaw = String(fd.get('optionsJson') || '').trim();
    try {
      await apiRequest('/admin/round5/questions', {
        method: 'POST',
        body: JSON.stringify({
          gateNumber: gateNum,
          displayOrder: Number(fd.get('order')),
          promptText: fd.get('promptText'),
          mediaAssetId: String(fd.get('mediaAssetId') || '') || undefined,
          options: optionsRaw ? JSON.parse(optionsRaw) : undefined,
          correctAnswer,
          acceptedAliases: String(fd.get('aliases') || '').split(',').map((s) => s.trim()).filter(Boolean),
          vaultClueReward: String(fd.get('clue') || '') || undefined,
        }),
      });
      setMsg(`Added Round 5 Gate ${gateNum} question.`);
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create R5 question.');
    }
  };

  const linkR1Reference = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    try {
      await apiRequest('/admin/rounds/1/config', {
        method: 'PATCH',
        body: JSON.stringify({ referenceAssetId: r1AssetInput.trim() }),
      });
      setR1LinkedAssetId(r1AssetInput.trim());
      setMsg('Linked Round 1 Reference Image. It will appear automatically for 15s when Round 1 becomes ACTIVE (or click "Flash 15s Reference Now" in Live Event Control).');
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to link R1 reference.');
    }
  };

  const createR2Heat = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      const res = await apiRequest<{ heat: any }>('/admin/round2/heats', {
        method: 'POST',
        body: JSON.stringify({
          heatNumber: Number(fd.get('heatNumber')),
          difficultyTier: 2,
          systemPromptModifier: String(fd.get('modifier') || ''),
          durationSeconds: Number(fd.get('duration') || 1800),
        }),
      });
      setMsg(`Created Round 2 Batch #${res.heat.heat_number}`);
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create batch.');
    }
  };

  const assignR2Bulk = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (assignBusy) return;
    setError('');
    setMsg('');
    const fd = new FormData(e.currentTarget);

    let presets: Array<{ secretTargetPhrase: string; forbiddenWords: string[]; hintText?: string | null }> = [];
    if (rotatePresets) {
      const lines = presetText
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines) {
        const [phraseRaw, forbiddenRaw, hintRaw] = line.split('|').map((s) => s.trim());
        const words = (forbiddenRaw || '')
          .split(',')
          .map((w) => w.trim())
          .filter(Boolean);
        if (phraseRaw && words.length > 0) {
          presets.push({
            secretTargetPhrase: phraseRaw,
            forbiddenWords: words,
            hintText: hintRaw || null,
          });
        }
      }
    } else {
      const target = String(fd.get('target') || '').trim();
      const words = String(fd.get('forbidden') || '')
        .split(',')
        .map((w) => w.trim())
        .filter(Boolean);
      const hint = String(fd.get('hint') || '').trim();
      if (target && words.length > 0) {
        presets = [{ secretTargetPhrase: target, forbiddenWords: words, hintText: hint || null }];
      }
    }

    if (presets.length === 0) {
      setError('Provide at least one target phrase and at least one forbidden word.');
      return;
    }
    if (assignMode === 'SINGLE_BATCH' && !selectedHeatId) {
      setError('Select a Round 2 Batch (or switch to Auto-Split Into Batches).');
      return;
    }
    if (targetScope === 'SELECTED' && selectedTeamIds.length === 0) {
      setError('Select at least one squad (or choose All Active / All Unassigned Active).');
      return;
    }

    setAssignBusy(true);
    try {
      const res = await apiRequest<{ assignedCount: number; batchesUsed: number; heatNumbers: number[] }>(
        '/admin/round2/sessions/bulk',
        {
          method: 'POST',
          body: JSON.stringify({
            mode: assignMode,
            heatId: assignMode === 'SINGLE_BATCH' ? selectedHeatId : undefined,
            batchSize: assignMode === 'AUTO_SPLIT' ? splitBatchSize : undefined,
            durationSeconds: assignMode === 'AUTO_SPLIT' ? splitDurationSec : undefined,
            systemPromptModifier: assignMode === 'AUTO_SPLIT' ? splitModifier : undefined,
            targetScope,
            teamIds: targetScope === 'SELECTED' ? selectedTeamIds : undefined,
            presets,
          }),
        }
      );
      setMsg(
        `Granted Round 2 access to ${res.assignedCount} squad(s) across ${res.batchesUsed} batch(es) (#${res.heatNumbers.join(', #')}).`
      );
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to assign Round 2 sessions.');
    } finally {
      setAssignBusy(false);
    }
  };

  const activeEligibleTeams = teams.filter((t) => t.status === 'ACTIVE' || t.status === 'FINALIST');
  const assignedTeamIdToHeat = new Map<string, number>();
  for (const s of r2Sessions) {
    assignedTeamIdToHeat.set(s.team_id, s.heat_number ?? 1);
  }
  const unassignedActiveTeams = activeEligibleTeams.filter((t) => !assignedTeamIdToHeat.has(t.id));
  const filteredPickerTeams = activeEligibleTeams.filter((t) => {
    const q = teamFilter.trim().toLowerCase();
    if (!q) return true;
    return t.team_code.toLowerCase().includes(q) || t.team_name.toLowerCase().includes(q);
  });
  const toggleTeamSelect = (id: string) => {
    setSelectedTeamIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const filteredR2Sessions = r2Sessions.filter((s) => {
    const q = r2SessionFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      String(s.team_code || '').toLowerCase().includes(q) ||
      String(s.team_name || '').toLowerCase().includes(q) ||
      String(s.secret_target_phrase || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6">
      {msg && <div className="rounded border border-latveria bg-latveria/15 px-4 py-2 text-sm text-emerald-200">{msg}</div>}
      {error && <div className="rounded border border-crimson bg-crimson/15 px-4 py-2 text-sm text-red-200">{error}</div>}
      {uploadedAssetId && (
        <div className="rounded border border-arcblue/40 bg-arcblue/10 px-4 py-2 font-mono text-xs text-sky-200">
          Last Uploaded Asset UUID: {uploadedAssetId}
        </div>
      )}

      <div className="grid gap-5 md:grid-cols-2">
        <form onSubmit={handleImageUpload} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3">
          <h3 className="font-display font-bold text-avengergold">1. Upload Sanitized Image (Auto-EXIF Strip)</h3>
          <input name="file" type="file" accept="image/png,image/jpeg,image/webp" required className="block w-full text-xs" />
          <div className="grid grid-cols-2 gap-2 text-xs">
            <select name="visibility" className="rounded border border-slateborder bg-obsidian p-2">
              <option value="PRIVATE">PRIVATE (Auth-Protected)</option>
              <option value="PUBLIC">PUBLIC</option>
            </select>
            <select name="assetType" className="rounded border border-slateborder bg-obsidian p-2">
              <option value="IMAGE">IMAGE</option>
              <option value="OVERLAY">OVERLAY</option>
              <option value="PORTRAIT">PORTRAIT</option>
            </select>
          </div>
          <input name="subfolder" defaultValue="cms" placeholder="Subfolder (e.g. r1-ref, r3)" className="w-full rounded border border-slateborder bg-obsidian p-2 text-xs" />
          <button type="submit" className="rounded bg-avengergold px-4 py-2 font-mono text-xs font-bold text-obsidian">Upload Image</button>
        </form>

        <form onSubmit={handleAudioUpload} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3">
          <h3 className="font-display font-bold text-amber-300">2. Upload Round 5 Gate 3 Audio Clip</h3>
          <input name="file" type="file" accept="audio/mpeg,audio/ogg,audio/wav" required className="block w-full text-xs" />
          <button type="submit" className="rounded bg-amber-500 px-4 py-2 font-mono text-xs font-bold text-obsidian">Upload Audio</button>
        </form>
      </div>

      <Round1CmsPanel
        round1={round1Data}
        userRole={user?.role ?? 'ADMIN'}
        onUpdated={loadRefs}
        onNotice={(text) => {
          setError('');
          setMsg(text);
        }}
        onError={(errText) => {
          setMsg('');
          setError(errText);
        }}
      />

      <Round2CmsPanel
        onNotice={(text) => {
          setError('');
          setMsg(text);
        }}
        onError={(errText) => {
          setMsg('');
          setError(errText);
        }}
      />

      <Round3CmsPanel
        onNotice={(text) => {
          setError('');
          setMsg(text);
        }}
        onError={(errText) => {
          setMsg('');
          setError(errText);
        }}
      />

      <div className="grid gap-5 md:grid-cols-2">
        <form onSubmit={linkR1Reference} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-2.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-display text-sm font-bold text-avengergold">Round 1 — Link Reference Image</h3>
            <span
              className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${
                r1LinkedAssetId
                  ? 'border-latveria/55 bg-latveria/15 text-[#D1FAE5]'
                  : 'border-crimson/60 bg-crimson/15 text-[#FFE4E6]'
              }`}
            >
              {r1LinkedAssetId ? 'LINKED ✓' : 'NOT LINKED'}
            </span>
          </div>
          {r1LinkedAssetId && (
            <div className="flex items-center gap-3 rounded border border-slateborder/70 bg-obsidian p-2">
              <img
                src={`/api/v1/media/private/${r1LinkedAssetId}`}
                alt="Linked Round 1 Reference"
                className="h-12 w-16 rounded object-cover border border-avengergold/50 bg-black"
              />
              <span className="font-mono text-[11px] text-slate-200 truncate">Active: {r1LinkedAssetId}</span>
            </div>
          )}
          <input
            name="assetId"
            value={r1AssetInput}
            onChange={(e) => setR1AssetInput(e.target.value)}
            placeholder="Reference Asset UUID (auto-filled when you upload above)"
            required
            className="w-full rounded border border-slateborder bg-obsidian p-2"
          />
          <button type="submit" className="rounded bg-avengergold px-4 py-2 font-mono font-bold text-obsidian">
            Set Round 1 Reference
          </button>
        </form>

        <form onSubmit={createR2Heat} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-2.5 text-xs">
          <h3 className="font-display text-sm font-bold text-crimson">Round 2 — Create Ultron Batch</h3>
          <div className="grid grid-cols-2 gap-2">
            <input name="heatNumber" type="number" min="1" defaultValue={1} placeholder="Batch #" required className="rounded border border-slateborder bg-obsidian p-2" />
            <input name="duration" type="number" min="30" max="7200" defaultValue={1800} placeholder="Seconds (1800 = 30m)" required className="rounded border border-slateborder bg-obsidian p-2" />
          </div>
          <input name="modifier" placeholder="Optional Ultron prompt modifier" className="w-full rounded border border-slateborder bg-obsidian p-2" />
          <button type="submit" className="rounded bg-crimson px-4 py-2 font-mono font-bold text-white">Create Batch</button>
        </form>
      </div>

      <form onSubmit={assignR2Bulk} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-bold text-crimson">
              Round 2 — Grant Multi-Squad Session Access &amp; Auto-Batching
            </h3>
            <p className="text-slate-300">
              Assign multiple squads at once to one batch, or auto-split 100+ squads into balanced batches (e.g., 25 per batch) to protect AI rate limits.
            </p>
          </div>
          <div className="flex rounded border border-slateborder bg-obsidian p-0.5 font-mono text-[11px]">
            <button
              type="button"
              onClick={() => setAssignMode('SINGLE_BATCH')}
              className={`rounded px-2.5 py-1 ${
                assignMode === 'SINGLE_BATCH' ? 'bg-crimson font-bold text-white' : 'text-slate-300'
              }`}
            >
              One Batch
            </button>
            <button
              type="button"
              onClick={() => setAssignMode('AUTO_SPLIT')}
              className={`rounded px-2.5 py-1 ${
                assignMode === 'AUTO_SPLIT' ? 'bg-crimson font-bold text-white' : 'text-slate-300'
              }`}
            >
              Auto-Split Batches
            </button>
          </div>
        </div>

        {assignMode === 'SINGLE_BATCH' ? (
          <select
            value={selectedHeatId}
            onChange={(e) => setSelectedHeatId(e.target.value)}
            required
            className="w-full rounded border border-slateborder bg-obsidian p-2.5 text-white"
          >
            <option value="">Select Target Batch...</option>
            {heats.map((h) => (
              <option key={h.id} value={h.id}>
                Batch #{h.heat_number} ({h.duration_seconds}s • {h.status} • {h.total_sessions ?? 0} squad(s))
              </option>
            ))}
          </select>
        ) : (
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="space-y-1">
              <span className="font-mono text-[11px] text-slate-300">Squads per Batch</span>
              <input
                type="number"
                min={1}
                max={200}
                value={splitBatchSize}
                onChange={(e) => setSplitBatchSize(Number(e.target.value || 25))}
                className="w-full rounded border border-slateborder bg-obsidian p-2 text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[11px] text-slate-300">Batch Duration (sec)</span>
              <input
                type="number"
                min={30}
                max={7200}
                value={splitDurationSec}
                onChange={(e) => setSplitDurationSec(Number(e.target.value || 1800))}
                className="w-full rounded border border-slateborder bg-obsidian p-2 text-white"
              />
            </label>
            <label className="space-y-1">
              <span className="font-mono text-[11px] text-slate-300">Ultron Modifier (optional)</span>
              <input
                type="text"
                value={splitModifier}
                onChange={(e) => setSplitModifier(e.target.value)}
                placeholder="e.g. Defend ruthlessly"
                className="w-full rounded border border-slateborder bg-obsidian p-2 text-white"
              />
            </label>
          </div>
        )}

        {/* Squad Scope & Multi-Select Picker */}
        <div className="space-y-2 rounded border border-slateborder bg-obsidian p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono font-bold text-avengergold">
              Target Squads ({activeEligibleTeams.length} active • {unassignedActiveTeams.length} unassigned)
            </span>
            <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
              {[
                ['SELECTED', `Select Manually (${selectedTeamIds.length})`],
                ['UNASSIGNED_ACTIVE', `All Unassigned (${unassignedActiveTeams.length})`],
                ['ALL_ACTIVE', `All Active (${activeEligibleTeams.length})`],
              ].map(([scopeKey, label]) => (
                <button
                  key={scopeKey}
                  type="button"
                  onClick={() => setTargetScope(scopeKey as any)}
                  className={`rounded border px-2.5 py-1 ${
                    targetScope === scopeKey
                      ? 'border-avengergold bg-avengergold/20 font-bold text-avengergold'
                      : 'border-slateborder text-slate-300'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {targetScope === 'SELECTED' && (
            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={teamFilter}
                  onChange={(e) => setTeamFilter(e.target.value)}
                  placeholder="Search squads by code or name..."
                  className="flex-1 min-w-[180px] rounded border border-slateborder bg-slatecard px-2.5 py-1.5 text-white"
                />
                <button
                  type="button"
                  onClick={() => setSelectedTeamIds(activeEligibleTeams.map((t) => t.id))}
                  className="rounded border border-slateborder px-2.5 py-1 font-mono text-[11px] text-slate-200 hover:border-avengergold"
                >
                  Select All Active
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedTeamIds(unassignedActiveTeams.map((t) => t.id))}
                  className="rounded border border-slateborder px-2.5 py-1 font-mono text-[11px] text-slate-200 hover:border-latveria"
                >
                  Select Unassigned
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedTeamIds([])}
                  className="rounded border border-slateborder px-2.5 py-1 font-mono text-[11px] text-slate-300"
                >
                  Clear
                </button>
              </div>
              <div className="grid max-h-44 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                {filteredPickerTeams.map((t) => {
                  const checked = selectedTeamIds.includes(t.id);
                  const assignedBatch = assignedTeamIdToHeat.get(t.id);
                  return (
                    <label
                      key={t.id}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded border px-2.5 py-1.5 ${
                        checked ? 'border-avengergold/70 bg-avengergold/10' : 'border-slateborder/60 bg-slatecard'
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleTeamSelect(t.id)}
                          className="accent-amber-400"
                        />
                        <span className="font-mono font-bold text-avengergold">{t.team_code}</span>
                        <span className="truncate text-slate-200">{t.team_name}</span>
                      </span>
                      <span className={`shrink-0 font-mono text-[10px] ${assignedBatch ? 'text-sky-300' : 'text-slate-400'}`}>
                        {assignedBatch ? `B#${assignedBatch}` : 'Free'}
                      </span>
                    </label>
                  );
                })}
                {filteredPickerTeams.length === 0 && (
                  <p className="col-span-full py-3 text-center text-slate-400">No active squads match your search.</p>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Challenge Phrase(s) */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 font-mono text-[11px] text-slate-200 cursor-pointer">
              <input
                type="checkbox"
                checked={rotatePresets}
                onChange={(e) => setRotatePresets(e.target.checked)}
              />
              Rotate multiple secret phrases across squads (recommended for 100 squads)
            </label>
            {rotatePresets && (
              <button
                type="button"
                onClick={() =>
                  setPresetText(
                    [
                      'I am Iron Man | iron,tony,stark | Think of the 2008 press conference finale',
                      'Avengers assemble | avengers,assemble,team | What Captain America whispers in Endgame',
                      'Wakanda forever | wakanda,black,panther | Royal battle cry of TChalla',
                      'With great power | power,spider,peter | Famous Uncle Ben principle',
                      'Dormammu I come | dormammu,strange,bargain | Time-loop confrontation in the Dark Dimension',
                    ].join('\n')
                  )
                }
                className="rounded border border-arcblue/60 px-2.5 py-1 font-mono text-[11px] text-arcblue hover:bg-arcblue/15"
              >
                Fill 5 MCU Presets
              </button>
            )}
          </div>

          {!rotatePresets ? (
            <div className="grid gap-2 md:grid-cols-3">
              <input
                name="target"
                placeholder="Secret Target Phrase (e.g. I am Iron Man)"
                required
                className="rounded border border-slateborder bg-obsidian p-2 text-white"
              />
              <input
                name="forbidden"
                placeholder="3 Forbidden Words comma-separated (e.g. iron,tony,stark)"
                required
                className="rounded border border-slateborder bg-obsidian p-2 text-white"
              />
              <input
                name="hint"
                placeholder="Optional Hint Card text (-5 pts)"
                className="rounded border border-slateborder bg-obsidian p-2 text-white"
              />
            </div>
          ) : (
            <textarea
              rows={5}
              value={presetText}
              onChange={(e) => setPresetText(e.target.value)}
              placeholder="One per line: Secret Target Phrase | banned1,banned2,banned3 | Optional Hint"
              className="w-full rounded border border-slateborder bg-obsidian p-2.5 font-mono text-[11px] text-white"
            />
          )}
        </div>

        <button
          type="submit"
          disabled={assignBusy}
          className="rounded bg-crimson px-5 py-2.5 font-mono font-bold text-white hover:bg-[#f03e52] disabled:opacity-50"
        >
          {assignBusy
            ? 'Assigning Squads...'
            : assignMode === 'AUTO_SPLIT'
            ? `Auto-Split ${targetScope === 'SELECTED' ? selectedTeamIds.length : targetScope === 'UNASSIGNED_ACTIVE' ? unassignedActiveTeams.length : activeEligibleTeams.length} Squad(s) Into Batches`
            : `Grant Batch Access to ${targetScope === 'SELECTED' ? selectedTeamIds.length : targetScope === 'UNASSIGNED_ACTIVE' ? unassignedActiveTeams.length : activeEligibleTeams.length} Squad(s)`}
        </button>
      </form>

      <div className="grid gap-5 md:grid-cols-2">
        <form onSubmit={createDossier} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3 text-xs">
          <h3 className="font-display text-sm font-bold text-purple-300">3. Round 3 — Create Dossier</h3>
          <input name="code" placeholder="DOSSIER-01" required className="w-full rounded border border-slateborder bg-obsidian p-2" />
          <input name="title" placeholder="THE ARCHIVES" required className="w-full rounded border border-slateborder bg-obsidian p-2" />
          <div className="grid grid-cols-2 gap-2">
            <select name="difficulty" className="rounded border border-slateborder bg-obsidian p-2">
              <option value="MODERATE">MODERATE</option>
              <option value="HARD">HARD</option>
              <option value="EXPERT">EXPERT</option>
            </select>
            <input name="order" type="number" defaultValue={1} className="rounded border border-slateborder bg-obsidian p-2" />
          </div>
          <label className="flex items-center gap-2"><input name="final" type="checkbox" /> Final Mission</label>
          <button type="submit" className="rounded bg-purple-600 px-4 py-2 font-mono font-bold text-white">Create Dossier</button>
        </form>

        <form onSubmit={createR3Image} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-2 text-xs">
          <h3 className="font-display text-sm font-bold text-purple-300">4. Round 3 — Add Evidence Record & Answer Key</h3>
          <select name="dossierId" required className="w-full rounded border border-slateborder bg-obsidian p-2">
            <option value="">Select Dossier...</option>
            {dossiers.map((d) => (
              <option key={d.id} value={d.id}>
                {d.code} — {d.title} ({d.difficulty_label})
              </option>
            ))}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <input name="displayCode" placeholder="REC-01A" required className="rounded border border-slateborder bg-obsidian p-2" />
            <input
              name="assetId"
              value={r3AssetInput}
              onChange={(e) => setR3AssetInput(e.target.value)}
              placeholder="Competition Asset UUID"
              required
              className="rounded border border-slateborder bg-obsidian p-2"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <select name="classification" className="rounded border border-slateborder bg-obsidian p-2">
              <option value="AUTHENTIC">AUTHENTIC</option>
              <option value="COMPROMISED">COMPROMISED</option>
            </select>
            <input name="order" type="number" defaultValue={1} className="rounded border border-slateborder bg-obsidian p-2" />
          </div>
          <input name="canonical" placeholder="Canonical description" className="w-full rounded border border-slateborder bg-obsidian p-2" />
          <input name="keywords" placeholder="Synonym clusters e.g. arc reactor,chest;triangle,triangular" className="w-full rounded border border-slateborder bg-obsidian p-2" />
          <div className="grid grid-cols-3 gap-2">
            <input name="classPts" type="number" step="0.5" defaultValue={4} placeholder="Class Pts" className="rounded border border-slateborder bg-obsidian p-2" />
            <input name="anomPts" type="number" step="0.5" defaultValue={8} placeholder="Anom Pts" className="rounded border border-slateborder bg-obsidian p-2" />
            <input name="expPts" type="number" step="0.5" defaultValue={4} placeholder="Exp Pts" className="rounded border border-slateborder bg-obsidian p-2" />
          </div>
          <label className="flex items-center gap-2"><input name="requiresExp" type="checkbox" /> Requires Contradiction Explanation</label>
          <button type="submit" className="rounded bg-purple-600 px-4 py-2 font-mono font-bold text-white">Save Evidence Record</button>
        </form>
      </div>

      <Round5CmsPanel
        onMessage={(m) => {
          setError('');
          setMsg(m);
        }}
        onError={(e) => {
          setMsg('');
          setError(e);
        }}
      />

      <form onSubmit={createR5Question} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3 text-xs">
        <h3 className="font-display text-sm font-bold text-amber-300">5. Round 5 — Add Gate Question / Cipher</h3>
        <div className="grid grid-cols-3 gap-2">
          <select name="gateNumber" className="rounded border border-slateborder bg-obsidian p-2">
            <option value="1">Gate 1 (Frame Breaker)</option>
            <option value="2">Gate 2 (Riddles of Doom)</option>
            <option value="3">Gate 3 (Sound)</option>
            <option value="4">Gate 4 (Timeline Tangle)</option>
            <option value="5">Gate 5 (The Vault Cipher)</option>
          </select>
          <input name="order" type="number" defaultValue={1} className="rounded border border-slateborder bg-obsidian p-2" />
          <input name="clue" placeholder="Vault clue fragment (optional)" className="rounded border border-slateborder bg-obsidian p-2" />
        </div>
        <textarea name="promptText" rows={2} required placeholder="Question / Riddle / Instructions" className="w-full rounded border border-slateborder bg-obsidian p-2" />
        <div className="grid grid-cols-2 gap-2">
          <input name="mediaAssetId" placeholder="Media Asset UUID (Gates 1 & 3)" className="rounded border border-slateborder bg-obsidian p-2" />
          <input name="correctAnswer" required placeholder="Exact answer (or comma-separated IDs for Gate 4)" className="rounded border border-slateborder bg-obsidian p-2" />
        </div>
        <input name="aliases" placeholder="Accepted aliases (comma-separated)" className="w-full rounded border border-slateborder bg-obsidian p-2" />
        <input name="optionsJson" placeholder='Gate 4 options JSON e.g. [{"id":"e1","label":"Battle of NY"},{"id":"e2","label":"Snap"}]' className="w-full rounded border border-slateborder bg-obsidian p-2" />
          <button type="submit" className="rounded bg-avengergold px-4 py-2 font-mono text-xs font-bold text-[#04060B]">Add Round 5 Question</button>
        </form>

      {/* Existing Configured Content & Deletion Controls */}
      <section className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3">
          <div>
            <h3 className="font-display text-base font-bold text-white">Existing Entered Content — Inspect &amp; Delete</h3>
            <p className="text-slate-300">Clean out individual test batches, dossiers, records, or Round 5 questions per round.</p>
          </div>
          <button
            type="button"
            onClick={() => void deleteCmsItem('/admin/round1/reference', 'Round 1 Reference Image link')}
            className="inline-flex items-center gap-1.5 rounded border border-crimson/55 bg-crimson/15 px-3 py-1.5 font-mono text-[11px] font-bold text-[#FFE4E6] hover:bg-crimson hover:text-white"
          >
            <Trash2 className="h-3.5 w-3.5" /> Clear R1 Reference Image
          </button>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2 rounded border border-slateborder bg-obsidian p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono font-bold text-crimson">Round 2 Batches ({heats.length}) &amp; Assignments ({r2Sessions.length})</p>
              {r2Sessions.length > 5 && (
                <input
                  type="text"
                  value={r2SessionFilter}
                  onChange={(e) => setR2SessionFilter(e.target.value)}
                  placeholder="Filter assignments..."
                  className="rounded border border-slateborder bg-slatecard px-2 py-1 text-[11px] text-white"
                />
              )}
            </div>
            {heats.map((h) => (
              <div key={h.id} className="flex items-center justify-between rounded border border-slateborder/60 bg-slatecard px-2.5 py-1.5">
                <span>Batch #{h.heat_number} ({h.duration_seconds}s • {h.status} • {h.total_sessions ?? 0} squads)</span>
                <button
                  type="button"
                  onClick={() => void deleteCmsItem(`/admin/round2/heats/${h.id}`, `R2 Batch #${h.heat_number}`)}
                  className="text-[#FECDD3] hover:text-white font-mono"
                >
                  Delete
                </button>
              </div>
            ))}
            {filteredR2Sessions.slice(0, 20).map((s) => (
              <div key={s.id} className="flex items-center justify-between rounded border border-slateborder/60 bg-slatecard px-2.5 py-1.5">
                <span className="truncate">B#{s.heat_number ?? '?'} • {s.team_code}: &ldquo;{s.secret_target_phrase}&rdquo;</span>
                <button
                  type="button"
                  onClick={() => void deleteCmsItem(`/admin/round2/sessions/${s.id}`, `R2 Assignment ${s.team_code}`)}
                  className="text-[#FECDD3] hover:text-white font-mono shrink-0 ml-2"
                >
                  Remove
                </button>
              </div>
            ))}
            {filteredR2Sessions.length > 20 && (
              <p className="font-mono text-[10px] text-slate-400">
                Showing 20 of {filteredR2Sessions.length} assignments — filter above to narrow.
              </p>
            )}
            {heats.length === 0 && r2Sessions.length === 0 && <p className="text-slate-300">No Round 2 items.</p>}
          </div>

          <div className="space-y-2 rounded border border-slateborder bg-obsidian p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono font-bold text-multiverse">Round 3 Dossiers ({dossiers.length}) &amp; Records ({r3Images.length})</p>
              <button
                type="button"
                onClick={async () => {
                  setError('');
                  setMsg('');
                  try {
                    const res = await apiRequest<{ imageCount: number }>('/admin/round3/restore-default-archive', { method: 'POST' });
                    setMsg(`Synced Round 3 10-image classification archive (${res.imageCount} active records).`);
                    await loadRefs();
                  } catch (err) {
                    setError(err instanceof ApiError ? err.message : 'Failed to sync Round 3 archive.');
                  }
                }}
                className="rounded border border-purple-400/60 bg-purple-500/20 px-2.5 py-1 font-mono text-[10px] font-bold text-purple-100 hover:bg-purple-500/35"
              >
                Sync 10 Default Images
              </button>
            </div>
            {dossiers.map((d) => (
              <div key={d.id} className="flex items-center justify-between rounded border border-slateborder/60 bg-slatecard px-2.5 py-1.5">
                <span>{d.code}: {d.title}</span>
                <button
                  type="button"
                  onClick={() => void deleteCmsItem(`/admin/round3/dossiers/${d.id}`, `R3 Dossier ${d.code}`)}
                  className="text-[#FECDD3] hover:text-white font-mono"
                >
                  Delete Dossier
                </button>
              </div>
            ))}
            {r3Images.map((img) => (
              <div key={img.id} className="flex items-center justify-between rounded border border-slateborder/60 bg-slatecard px-2.5 py-1.5">
                <span className="truncate">{img.display_code} ({img.correct_classification ?? 'NO_KEY'})</span>
                <button
                  type="button"
                  onClick={() => void deleteCmsItem(`/admin/round3/images/${img.id}`, `R3 Record ${img.display_code}`)}
                  className="text-[#FECDD3] hover:text-white font-mono shrink-0 ml-2"
                >
                  Delete
                </button>
              </div>
            ))}
            {dossiers.length === 0 && r3Images.length === 0 && <p className="text-slate-300">No Round 3 items.</p>}
          </div>
        </div>

        <div className="space-y-2 rounded border border-slateborder bg-obsidian p-3.5">
          <p className="font-mono font-bold text-avengergold">Round 5 Gate Questions &amp; Options ({r5Questions.length})</p>
          <div className="grid gap-2 md:grid-cols-2">
            {r5Questions.map((q) => (
              <div key={q.id} className="flex items-start justify-between gap-2 rounded border border-slateborder/60 bg-slatecard px-3 py-2">
                <div className="min-w-0">
                  <p className="font-mono text-[11px] font-bold text-avengergold">
                    Gate {q.gate_number} • #{q.display_order} {q.vault_clue_reward ? `• Clue: ${q.vault_clue_reward}` : ''}
                  </p>
                  <p className="text-slate-100 line-clamp-2">{q.prompt_text}</p>
                </div>
                <button
                  type="button"
                  onClick={() => void deleteCmsItem(`/admin/round5/questions/${q.id}`, `R5 Gate ${q.gate_number} Q#${q.display_order}`)}
                  className="shrink-0 rounded border border-crimson/50 px-2 py-1 font-mono text-[10px] text-[#FFE4E6] hover:bg-crimson hover:text-white"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
          {r5Questions.length === 0 && <p className="text-slate-300">No Round 5 questions configured.</p>}
        </div>
      </section>
    </div>
  );
};
