import React, { useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

export const CmsManager: React.FC = () => {
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [uploadedAssetId, setUploadedAssetId] = useState('');
  const [r1AssetInput, setR1AssetInput] = useState('');
  const [r1LinkedAssetId, setR1LinkedAssetId] = useState<string | null>(null);
  const [r3AssetInput, setR3AssetInput] = useState('');
  const [teams, setTeams] = useState<any[]>([]);
  const [heats, setHeats] = useState<any[]>([]);
  const [r2Sessions, setR2Sessions] = useState<any[]>([]);
  const [dossiers, setDossiers] = useState<any[]>([]);
  const [r3Images, setR3Images] = useState<any[]>([]);
  const [r5Questions, setR5Questions] = useState<any[]>([]);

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
          durationSeconds: Number(fd.get('duration') || 240),
        }),
      });
      setMsg(`Created Round 2 Batch #${res.heat.heat_number}`);
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to create batch.');
    }
  };

  const createR2Session = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    try {
      await apiRequest('/admin/round2/sessions', {
        method: 'POST',
        body: JSON.stringify({
          heatId: fd.get('heatId'),
          teamId: fd.get('teamId'),
          secretTargetPhrase: fd.get('target'),
          forbiddenWords: String(fd.get('forbidden') || '').split(',').map((w) => w.trim()).filter(Boolean),
          hintText: String(fd.get('hint') || '') || null,
        }),
      });
      setMsg('Assigned squad to Round 2 batch with target phrase & forbidden words.');
      await loadRefs();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to assign Round 2 session.');
    }
  };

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
            <input name="duration" type="number" min="30" defaultValue={240} placeholder="Seconds" required className="rounded border border-slateborder bg-obsidian p-2" />
          </div>
          <input name="modifier" placeholder="Optional Ultron prompt modifier" className="w-full rounded border border-slateborder bg-obsidian p-2" />
          <button type="submit" className="rounded bg-crimson px-4 py-2 font-mono font-bold text-white">Create Batch</button>
        </form>
      </div>

      <form onSubmit={createR2Session} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-2.5 text-xs">
        <h3 className="font-display text-sm font-bold text-crimson">Round 2 — Assign Squad to Batch, Target Phrase &amp; 3 Forbidden Words</h3>
        <div className="grid gap-2 md:grid-cols-2">
          <select name="heatId" required className="rounded border border-slateborder bg-obsidian p-2">
            <option value="">Select Batch...</option>
            {heats.map((h) => (
              <option key={h.id} value={h.id}>
                Batch #{h.heat_number} ({h.duration_seconds}s • {h.status})
              </option>
            ))}
          </select>
          <select name="teamId" required className="rounded border border-slateborder bg-obsidian p-2">
            <option value="">Select Squad...</option>
            {teams.map((t) => (
              <option key={t.id} value={t.id}>
                {t.team_code} — {t.team_name} ({t.status})
              </option>
            ))}
          </select>
          <input name="target" placeholder="Secret Target Phrase (e.g. I am Iron Man)" required className="rounded border border-slateborder bg-obsidian p-2" />
          <input name="forbidden" placeholder="3 Forbidden Words comma-separated (e.g. iron,tony,stark)" required className="rounded border border-slateborder bg-obsidian p-2" />
        </div>
        <input name="hint" placeholder="Optional Hint Card text (-5 pts)" className="w-full rounded border border-slateborder bg-obsidian p-2" />
        <button type="submit" className="rounded bg-crimson px-4 py-2 font-mono font-bold text-white">Assign Squad to Batch</button>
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
            <p className="font-mono font-bold text-crimson">Round 2 Batches ({heats.length}) &amp; Assignments ({r2Sessions.length})</p>
            {heats.map((h) => (
              <div key={h.id} className="flex items-center justify-between rounded border border-slateborder/60 bg-slatecard px-2.5 py-1.5">
                <span>Batch #{h.heat_number} ({h.duration_seconds}s • {h.status})</span>
                <button
                  type="button"
                  onClick={() => void deleteCmsItem(`/admin/round2/heats/${h.id}`, `R2 Batch #${h.heat_number}`)}
                  className="text-[#FECDD3] hover:text-white font-mono"
                >
                  Delete
                </button>
              </div>
            ))}
            {r2Sessions.map((s) => (
              <div key={s.id} className="flex items-center justify-between rounded border border-slateborder/60 bg-slatecard px-2.5 py-1.5">
                <span className="truncate">{s.team_code}: &ldquo;{s.secret_target_phrase}&rdquo;</span>
                <button
                  type="button"
                  onClick={() => void deleteCmsItem(`/admin/round2/sessions/${s.id}`, `R2 Assignment ${s.team_code}`)}
                  className="text-[#FECDD3] hover:text-white font-mono shrink-0 ml-2"
                >
                  Remove
                </button>
              </div>
            ))}
            {heats.length === 0 && r2Sessions.length === 0 && <p className="text-slate-300">No Round 2 items.</p>}
          </div>

          <div className="space-y-2 rounded border border-slateborder bg-obsidian p-3.5">
            <p className="font-mono font-bold text-multiverse">Round 3 Dossiers ({dossiers.length}) &amp; Records ({r3Images.length})</p>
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
