import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Save, ShieldCheck, Zap } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

export const Round3CmsPanel: React.FC<{ onNotice: (m: string) => void; onError: (e: string) => void }> = ({
  onNotice,
  onError,
}) => {
  const [cms, setCms] = useState<any | null>(null);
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
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to load Round 3 Bureau CMS.');
    }
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!cms) return null;

  const handleSave = async (e: React.FormEvent) => {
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
      onNotice('Round 3 Avengers Intelligence Bureau configuration validated and saved.');
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Round 3 CMS save rejected.');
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

  return (
    <form onSubmit={handleSave} className="rounded-lg border border-purple-400/55 bg-slatecard p-5 space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-sm font-bold text-purple-300">
            Round 3 — Avengers Intelligence Bureau CMS &amp; Publishing Validation
          </h3>
          <p className="text-slate-300">6-Image Classification + Cases 1–4 Digital Forensics (Case 1 Judge + Cases 2–4 Auto) • Strict cutoff `server_received_at &lt;= round_closes_at`.</p>
        </div>
        <button type="submit" disabled={saving} className="inline-flex items-center gap-1.5 rounded bg-avengergold px-4 py-1.5 font-mono font-bold text-obsidian">
          <Save className="h-3.5 w-3.5" /> {saving ? 'Validating...' : 'Save Round 3 CMS'}
        </button>
      </div>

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

      <div className="flex flex-wrap items-center gap-4 font-mono text-[11px]">
        <label className="flex items-center gap-1.5"><input type="checkbox" checked={aiEnabled} onChange={(e) => setAiEnabled(e.target.checked)} /> Enable Restricted AI Mentor</label>
        <label className="flex items-center gap-1.5 font-bold text-avengergold"><input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} /> Published for Competition</label>
      </div>

      {/* Live Validation Checks */}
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

      {/* Accelerated Testing Mode + 10-Image Classification Archive Controls */}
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
              if (!window.confirm('Clear all Round 3 submissions (including AUTO_SUBMITTED_PARTIAL locks) and reopen a fresh 30-minute Round 3 session for all squads?')) {
                return;
              }
              try {
                await apiRequest('/admin/round3/bureau/reset-session', {
                  method: 'POST',
                  body: JSON.stringify({ reopenActive: true }),
                });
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
                onNotice(`Round 3 10-image AUTHENTIC vs COMPROMISED triage archive synced (${res.imageCount} active records).`);
              } catch (err) {
                onError(err instanceof ApiError ? err.message : 'Failed to sync 10-image archive.');
              }
            }}
            className="rounded border border-purple-400/70 bg-purple-500/20 px-2.5 py-1 font-bold text-purple-100 hover:bg-purple-500/35"
          >
            Seed / Sync 10-Image Triage Archive
          </button>
        </div>
      </div>
    </form>
  );
};
