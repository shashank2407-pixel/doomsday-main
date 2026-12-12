import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  Lock,
  RefreshCw,
  Shuffle,
  Skull,
  Trash2,
  Unlock,
  UploadCloud,
} from 'lucide-react';
import { apiRequest, ApiError, getCsrfToken } from '../api/httpClient';

function readCookie(name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export const Round4VillainAssignmentPanel: React.FC<{
  onNotice?: (msg: string) => void;
  onError?: (err: string) => void;
}> = ({ onNotice, onError }) => {
  const [data, setData] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);

  const [villainName, setVillainName] = useState('');
  const [villainTitle, setVillainTitle] = useState('');
  const [replaceId, setReplaceId] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const [assignMode, setAssignMode] = useState<'RANDOM' | 'MANUAL'>('RANDOM');
  const [allowDuplicates, setAllowDuplicates] = useState(false);
  const [manualMap, setManualMap] = useState<Record<string, string>>({});

  const loadOverview = useCallback(async () => {
    try {
      const res = await apiRequest<any>('/admin/round4/villains');
      setData(res);
      setAllowDuplicates(Boolean(res.allowDuplicates));
      setManualMap((prev) => {
        const next: Record<string, string> = {};
        for (const t of res.participatingTeams ?? []) {
          const existing = (res.assignments ?? []).find((a: any) => a.teamId === t.id);
          next[t.id] = existing?.portraitId ?? prev[t.id] ?? '';
        }
        return next;
      });
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Unable to load Round 4 Villain Assignment state.');
    } finally {
      setLoading(false);
    }
  }, [onError]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleUpload = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedFile || busy) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(selectedFile.type)) {
      onError?.('Invalid file format. Only PNG, JPEG, or WEBP portraits are allowed.');
      return;
    }
    if (selectedFile.size > 5 * 1024 * 1024) {
      onError?.('Portrait image exceeds 5 MB maximum.');
      return;
    }

    setBusy(true);
    setUploadProgress(0);
    const form = e.currentTarget;
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      fd.append('villainName', villainName.trim());
      fd.append('villainTitle', villainTitle.trim());
      if (replaceId) fd.append('replacePortraitId', replaceId);

      const csrf = getCsrfToken() || readCookie('doomsday_csrf');
      const res = await new Promise<any>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('POST', '/api/v1/admin/round4/villains/portraits', true);
        xhr.withCredentials = true;
        if (csrf) xhr.setRequestHeader('X-CSRF-Token', csrf);
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) {
            setUploadProgress(Math.round((ev.loaded / ev.total) * 100));
          }
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText || '{}');
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.message || parsed.error || `Upload failed (${xhr.status})`));
            }
          } catch {
            reject(new Error(`Upload failed (${xhr.status})`));
          }
        };
        xhr.onerror = () => reject(new Error('Network error while uploading portrait.'));
        xhr.send(fd);
      });

      if (res.overview) setData(res.overview);
      onNotice?.(replaceId ? `Replaced villain portrait for "${villainName}".` : `Uploaded villain portrait "${villainName}".`);
      setVillainName('');
      setVillainTitle('');
      setReplaceId(null);
      setSelectedFile(null);
      form.reset();
    } catch (err: any) {
      onError?.(err?.message || 'Portrait upload failed.');
    } finally {
      setBusy(false);
      setUploadProgress(null);
    }
  };

  const handleAssign = async (finalize: boolean) => {
    if (!data || busy) return;
    setBusy(true);
    try {
      const payload: Record<string, any> = {
        mode: assignMode,
        allowDuplicates,
        finalize,
      };
      if (assignMode === 'MANUAL') {
        payload.assignments = (data.participatingTeams ?? []).map((t: any) => ({
          teamId: t.id,
          portraitId: manualMap[t.id] || '',
        }));
      }
      const res = await apiRequest<any>('/admin/round4/villains/assign', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setData(res);
      onNotice?.(
        finalize
          ? `Assigned and finalized ${res.assignments.length} Round 4 villain pairings!`
          : 'Saved draft team-to-villain pairings.'
      );
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Villain assignment failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePortrait = async (portraitId: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiRequest<any>(`/admin/round4/villains/portraits/${portraitId}`, { method: 'DELETE' });
      setData(res);
      if (replaceId === portraitId) setReplaceId(null);
      onNotice?.('Removed unfinalized portrait slot.');
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Failed removing portrait.');
    } finally {
      setBusy(false);
    }
  };

  const handleReopen = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiRequest<any>('/admin/round4/villains/reopen', { method: 'POST' });
      setData(res);
      onNotice?.('Reopened Round 4 villain portraits & assignments for editing.');
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Unable to reopen assignments.');
    } finally {
      setBusy(false);
    }
  };

  const handleReveal = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await apiRequest<any>('/admin/round4/villains/reveal', { method: 'POST' });
      setData(res);
      onNotice?.('Assigned Marvel Villains REVEALED across Participant Arena & Live Display!');
    } catch (err) {
      onError?.(err instanceof ApiError ? err.message : 'Unable to reveal villains.');
    } finally {
      setBusy(false);
    }
  };

  if (loading || !data) {
    return (
      <section className="rounded-lg border border-latveria/45 bg-slatecard p-5 text-xs text-slate-300">
        Loading Round 4 Villain Assignment System...
      </section>
    );
  }

  const uploadedCount = data.portraits?.length ?? 0;
  const requiredCount = data.participatingTeamCount ?? 0;
  const remaining = data.remainingToUpload ?? 0;
  const allUploaded = requiredCount > 0 && uploadedCount === requiredCount;
  const uploadFull = !replaceId && uploadedCount >= requiredCount;

  return (
    <section className="rounded-lg border border-latveria/55 bg-slatecard p-5 space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slateborder pb-3">
        <div>
          <p className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-latveria">
            ROUND 04 • CANONICAL MARVEL VILLAIN ASSIGNMENT SYSTEM
          </p>
          <h3 className="flex items-center gap-2 font-display text-base font-extrabold text-white">
            <Skull className="h-4 w-4 text-latveria" />
            Participating Teams: <span className="text-avengergold">{requiredCount}</span> • Portraits: <span className="text-latveria">{uploadedCount}/{requiredCount}</span>
          </h3>
          <p className="text-slate-300 mt-0.5">
            Active Round 4 Squads: {requiredCount} (Total Roster: {data.totalRegisteredTeams}, Multiverse Crowd: {data.multiverseSpectatorTeams}) •{' '}
            {remaining > 0 ? `${remaining} portrait(s) remaining` : 'Exact quota uploaded ✓'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono">
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1 rounded border border-slateborder bg-obsidian px-2.5 py-1.5 text-slate-200 hover:border-avengergold"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Sync Count
          </button>
          {data.assignmentsFinalized && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleReopen()}
              className="inline-flex items-center gap-1 rounded border border-amber-400 bg-amber-500/15 px-3 py-1.5 font-bold text-amber-200 hover:bg-amber-500/25"
            >
              <Unlock className="h-3.5 w-3.5" /> Reopen Assignments
            </button>
          )}
          <button
            type="button"
            disabled={busy || !data.assignmentsFinalized || data.discrepancy?.hasDiscrepancy}
            onClick={() => void handleReveal()}
            className={`inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 font-bold ${
              data.assignmentsRevealed
                ? 'border border-latveria bg-latveria/20 text-emerald-100'
                : 'bg-avengergold text-obsidian hover:bg-amber-300 disabled:opacity-45'
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            {data.assignmentsRevealed ? 'Villains Revealed Live ✓' : 'Reveal Villains Live'}
          </button>
        </div>
      </div>

      {/* Team Count Discrepancy Alert */}
      {data.discrepancy?.hasDiscrepancy && (
        <div role="alert" className="rounded-lg border border-amber-400 bg-amber-950/50 p-3.5 text-amber-100 space-y-1 font-mono">
          <p className="font-bold flex items-center gap-1.5 text-amber-300">
            <AlertTriangle className="h-4 w-4" /> PARTICIPATING TEAM COUNT DISCREPANCY DETECTED
          </p>
          <p className="text-[11px]">
            Existing assignments were preserved without silent deletion. Reconcile portraits/assignments before finalizing:
            {data.discrepancy.missingTeamCodes?.length > 0 && ` Unassigned active teams: ${data.discrepancy.missingTeamCodes.join(', ')}.`}
            {data.discrepancy.orphanedTeamCodes?.length > 0 && ` Inactive/removed teams with old assignments: ${data.discrepancy.orphanedTeamCodes.join(', ')}.`}
            {data.discrepancy.excessPortraitsCount > 0 && ` ${data.discrepancy.excessPortraitsCount} extra portrait(s) exceed active team count.`}
          </p>
        </div>
      )}

      {/* Step 2: Upload / Replace Portraits */}
      <div className="grid gap-4 lg:grid-cols-12">
        <form onSubmit={handleUpload} className="lg:col-span-5 rounded-lg border border-slateborder bg-obsidian p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-mono font-bold text-avengergold">
              {replaceId ? 'REPLACE VILLAIN PORTRAIT' : `UPLOAD VILLAIN PORTRAIT (${uploadedCount}/${requiredCount})`}
            </span>
            {replaceId && (
              <button
                type="button"
                onClick={() => {
                  setReplaceId(null);
                  setVillainName('');
                  setVillainTitle('');
                }}
                className="font-mono text-[11px] text-crimson hover:underline"
              >
                Cancel Replace
              </button>
            )}
          </div>

          <label className="block space-y-1">
            <span className="font-mono text-[11px] text-slate-300">Quick Preset (Marvel Villains Ranked Reference)</span>
            <select
              value=""
              disabled={data.assignmentsFinalized || uploadFull}
              onChange={(e) => {
                const picked = (data.curatedPresets ?? []).find((p: any) => p.name === e.target.value);
                if (picked) {
                  setVillainName(picked.name);
                  setVillainTitle(picked.title);
                }
              }}
              className="w-full rounded border border-slateborder bg-slatecard p-2 text-white disabled:opacity-50"
            >
              <option value="">Select preset or type custom villain below...</option>
              {(data.curatedPresets ?? []).map((p: any) => (
                <option key={p.name} value={p.name}>{p.name} — {p.title}</option>
              ))}
            </select>
          </label>

          <div className="grid gap-2 sm:grid-cols-2">
            <input
              type="text"
              required
              disabled={data.assignmentsFinalized || uploadFull}
              value={villainName}
              onChange={(e) => setVillainName(e.target.value)}
              placeholder="Villain Name (e.g. Thanos)"
              className="rounded border border-slateborder bg-slatecard p-2 text-white disabled:opacity-50"
            />
            <input
              type="text"
              disabled={data.assignmentsFinalized || uploadFull}
              value={villainTitle}
              onChange={(e) => setVillainTitle(e.target.value)}
              placeholder="Title (e.g. The Mad Titan)"
              className="rounded border border-slateborder bg-slatecard p-2 text-white disabled:opacity-50"
            />
          </div>

          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            required
            disabled={data.assignmentsFinalized || uploadFull}
            onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
            className="block w-full text-xs text-slate-200 disabled:opacity-50"
          />

          {uploadProgress !== null && (
            <div className="space-y-1">
              <div className="h-2 w-full overflow-hidden rounded-full bg-slatecard border border-slateborder">
                <div className="h-full bg-latveria transition-all" style={{ width: `${uploadProgress}%` }} />
              </div>
              <p className="font-mono text-[10px] text-latveria">Uploading portrait: {uploadProgress}%</p>
            </div>
          )}

          <button
            type="submit"
            disabled={busy || data.assignmentsFinalized || uploadFull || !selectedFile}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded bg-latveria py-2 font-mono font-bold text-obsidian hover:bg-emerald-400 disabled:opacity-45"
          >
            <UploadCloud className="h-4 w-4" />
            {replaceId
              ? 'Upload Replacement Portrait'
              : uploadFull
              ? `All ${requiredCount} Slots Uploaded`
              : `Upload Portrait (${remaining} Remaining)`}
          </button>
        </form>

        {/* Uploaded Portraits Preview Grid */}
        <div className="lg:col-span-7 rounded-lg border border-slateborder bg-obsidian p-4 space-y-3">
          <div className="flex items-center justify-between font-mono text-[11px]">
            <span className="font-bold text-slate-200">UPLOADED VILLAIN PORTRAITS ({uploadedCount}/{requiredCount})</span>
            <span className={allUploaded ? 'text-latveria font-bold' : 'text-amber-300 font-bold'}>
              {allUploaded ? 'READY FOR ASSIGNMENT' : `NEED ${remaining} MORE`}
            </span>
          </div>

          {uploadedCount === 0 ? (
            <p className="py-8 text-center text-slate-400">
              No portraits uploaded yet. Upload exactly {requiredCount} villain portrait(s) for participating teams.
            </p>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-3 md:grid-cols-4 max-h-64 overflow-y-auto pr-1">
              {(data.portraits ?? []).map((p: any) => (
                <div
                  key={p.id}
                  className={`rounded-lg border p-2 space-y-1.5 bg-slatecard ${
                    replaceId === p.id ? 'border-avengergold' : 'border-slateborder'
                  }`}
                >
                  <img src={p.previewUrl} alt={p.villainName} className="h-20 w-full rounded object-cover bg-black" />
                  <p className="font-mono text-[11px] font-bold text-white truncate">{p.villainName}</p>
                  {p.villainTitle && <p className="text-[10px] text-slate-400 truncate">{p.villainTitle}</p>}
                  {!data.assignmentsFinalized && (
                    <div className="flex gap-1 font-mono text-[10px]">
                      <button
                        type="button"
                        onClick={() => {
                          setReplaceId(p.id);
                          setVillainName(p.villainName);
                          setVillainTitle(p.villainTitle || '');
                        }}
                        className="flex-1 rounded border border-arcblue/60 py-0.5 text-arcblue hover:bg-arcblue/15"
                      >
                        Replace
                      </button>
                      <button
                        type="button"
                        aria-label={`Remove ${p.villainName}`}
                        onClick={() => void handleDeletePortrait(p.id)}
                        className="rounded border border-crimson/60 px-1.5 py-0.5 text-crimson hover:bg-crimson/15"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Step 3: Team-to-Villain Assignment Controls & Mapping View */}
      <div className="rounded-lg border border-slateborder bg-obsidian p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 font-mono">
            <span className="font-bold text-avengergold">TEAM-TO-VILLAIN ASSIGNMENT</span>
            <select
              disabled={data.assignmentsFinalized}
              value={assignMode}
              onChange={(e) => setAssignMode(e.target.value as 'RANDOM' | 'MANUAL')}
              className="rounded border border-slateborder bg-slatecard px-2 py-1 text-white"
            >
              <option value="RANDOM">Random 1-to-1 Shuffle</option>
              <option value="MANUAL">Manual Per-Team Mapping</option>
            </select>
            <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                disabled={data.assignmentsFinalized}
                checked={allowDuplicates}
                onChange={(e) => setAllowDuplicates(e.target.checked)}
              />
              Allow Duplicates
            </label>
          </div>

          <div className="flex flex-wrap gap-2 font-mono">
            <button
              type="button"
              disabled={busy || data.assignmentsFinalized || (!allowDuplicates && !allUploaded)}
              onClick={() => void handleAssign(false)}
              className="inline-flex items-center gap-1.5 rounded border border-arcblue px-3 py-1.5 font-bold text-arcblue disabled:opacity-40"
            >
              <Shuffle className="h-3.5 w-3.5" /> Preview / Save Mapping
            </button>
            <button
              type="button"
              disabled={busy || data.assignmentsFinalized || (!allowDuplicates && !allUploaded)}
              onClick={() => void handleAssign(true)}
              className="inline-flex items-center gap-1.5 rounded bg-avengergold px-3.5 py-1.5 font-bold text-obsidian disabled:opacity-40"
            >
              <Lock className="h-3.5 w-3.5" /> {data.assignmentsFinalized ? 'Assignments Finalized ✓' : 'Assign & Finalize'}
            </button>
          </div>
        </div>

        {assignMode === 'MANUAL' && !data.assignmentsFinalized && (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 pt-1">
            {(data.participatingTeams ?? []).map((t: any) => (
              <div key={t.id} className="flex items-center justify-between gap-2 rounded border border-slateborder bg-slatecard px-2.5 py-1.5">
                <span className="font-mono font-bold text-white truncate">{t.team_code}</span>
                <select
                  value={manualMap[t.id] ?? ''}
                  onChange={(e) => setManualMap((p) => ({ ...p, [t.id]: e.target.value }))}
                  className="max-w-[170px] rounded border border-slateborder bg-obsidian px-2 py-1 text-white"
                >
                  <option value="">Select villain...</option>
                  {(data.portraits ?? []).map((p: any) => (
                    <option key={p.id} value={p.id}>
                      #{p.slotIndex} {p.villainName}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        )}

        {(data.assignments ?? []).length > 0 && (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 pt-1">
            {data.assignments.map((a: any) => (
              <div key={a.id} className="flex items-center gap-2.5 rounded-lg border border-latveria/40 bg-slatecard p-2">
                <img src={a.previewUrl} alt={a.villainName} className="h-11 w-11 rounded object-cover bg-black shrink-0" />
                <div className="min-w-0 font-mono">
                  <p className="text-[11px] font-bold text-avengergold truncate">{a.teamCode}</p>
                  <p className="text-xs font-bold text-white truncate">{a.villainName}</p>
                  <p className="text-[10px] text-slate-400 truncate">
                    {a.isRevealed ? 'REVEALED ✓' : 'HIDDEN FROM TEAMS'}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}

        {data.assignments?.length > 0 && (
          <p className="flex items-center gap-1.5 font-mono text-[10px] text-slate-400">
            <CheckCircle2 className="h-3.5 w-3.5 text-latveria" />
            Participants and judges cannot view assigned villains until you click &ldquo;Reveal Villains Live&rdquo;.
          </p>
        )}
      </div>
    </section>
  );
};
