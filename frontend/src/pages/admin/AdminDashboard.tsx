import { Round1CmsPanel } from './Round1CmsPanel';
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { LogOut, Monitor, Play, Pause, ShieldAlert, SkipForward, Trash2, Users } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { useAuth } from '../../hooks/useAuth';
import { EventSnapshot } from '../../hooks/useEventStream';
import { ConfirmModal } from '../../components/ConfirmModal';
import { Round4VillainAssignmentPanel } from '../../components/Round4VillainAssignmentPanel';
import { CmsManager } from './CmsManager';

export const AdminDashboard: React.FC<{ snapshot: EventSnapshot | null; refreshSnapshot?: () => void }> = ({ snapshot, refreshSnapshot }) => {
  const { user, logout } = useAuth();
  const [tab, setTab] = useState<'ops' | 'teams' | 'cms'>('ops');
  const [teams, setTeams] = useState<any[]>([]);
  const [onboardingSummary, setOnboardingSummary] = useState<{
    totalParticipants: number;
    verifiedCount: number;
    pendingCount: number;
    failedCount: number;
  } | null>(null);
  const [r1Subs, setR1Subs] = useState<any[]>([]);
  const [heats, setHeats] = useState<any[]>([]);
  const [sessions, setSessions] = useState<any[]>([]);
  const [pitches, setPitches] = useState<any[]>([]);
  const [decrees, setDecrees] = useState<any[]>([]);
  const [aiStatus, setAiStatus] = useState<any>(null);
  const [aiForm, setAiForm] = useState<{
    primaryProvider: string;
    fallbackProvider: string;
    maxConcurrency: number;
    geminiRpmLimit: number;
    groqRpmLimit: number;
    squadCooldownMs: number;
    exhaustedMode: string;
  } | null>(null);
  const [r2Search, setR2Search] = useState('');
  const [r2HeatFilter, setR2HeatFilter] = useState('ALL');
  const [sysHealth, setSysHealth] = useState<{
    ok: boolean;
    db: string;
    sseClients: number;
    rssMb: number;
    poolTotal: number;
    poolWaiting: number;
  } | null>(null);
  const [teamToDelete, setTeamToDelete] = useState<{ id: string; code: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');

  const loadOpsData = useCallback(async () => {
    try {
      const [tRes, onbRes, r1Res, r2Res, r4Res, r5Res, hRes] = await Promise.all([
        apiRequest<{ teams: any[] }>('/admin/teams'),
        apiRequest<{ summary: any }>('/admin/onboarding-status').catch(() => null),
        apiRequest<{ submissions: any[] }>('/admin/round1/submissions'),
        apiRequest<{ heats: any[]; sessions: any[]; aiStatus?: any }>('/admin/round2/heats'),
        apiRequest<{ pitches: any[] }>('/round4/arena'),
        apiRequest<{ decrees: any[] }>('/admin/round5/cms'),
        apiRequest<any>('/health').catch(() => null),
      ]);
      setTeams(tRes.teams);
      if (onbRes?.summary) setOnboardingSummary(onbRes.summary);
      setR1Subs(r1Res.submissions);
      setHeats(r2Res.heats);
      setSessions(r2Res.sessions);
      if (r2Res.aiStatus) {
        setAiStatus(r2Res.aiStatus);
        setAiForm((prev) => prev ?? r2Res.aiStatus.policy);
      }
      setPitches(r4Res.pitches);
      setDecrees(r5Res.decrees);
      if (hRes) setSysHealth(hRes);
    } catch {
      // ignore initial
    }
  }, []);

  useEffect(() => {
    void loadOpsData();
    const id = window.setInterval(() => {
      if (!document.hidden) void loadOpsData();
    }, 5000);
    return () => clearInterval(id);
  }, [loadOpsData]);

  const runAction = async (fn: () => Promise<any>, successText: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await fn();
      setMsg(successText);
      refreshSnapshot?.();
      await loadOpsData();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Operation failed.');
      refreshSnapshot?.();
      await loadOpsData();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const transition = (targetStatus: string, roundNumber?: number, reason?: string) => {
    const r1 = snapshot?.rounds?.find((r) => r.id === 1);
    const hasR1Allowance = typeof r1?.config_json?.max_generations === 'number' && r1.config_json.max_generations > 0;
    if (targetStatus === 'ROUND_ACTIVE' && (roundNumber ?? activeRoundNum) === 1 && !hasR1Allowance) {
      setMsg('');
      setError('Configure Round 1 Max Image Generations in the Round 1 Competition panel below before opening Round 1.');
      return Promise.resolve();
    }
    return runAction(
      () =>
        apiRequest('/admin/event/transition', {
          method: 'POST',
          body: JSON.stringify({
            targetStatus,
            roundNumber,
            expectedVersion: snapshot?.event.version,
            reason,
          }),
        }),
      `Transitioned to ${targetStatus}`
    );
  };

  const createTeam = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const fd = new FormData(form);
    const ok = await runAction(
      () =>
        apiRequest('/admin/teams', {
          method: 'POST',
          body: JSON.stringify({
            teamCode: fd.get('teamCode'),
            teamName: fd.get('teamName'),
            username: fd.get('username'),
            password: fd.get('password'),
            activateImmediately: true,
          }),
        }),
      'Squad account created.'
    );
    if (ok) form.reset();
  };

  const activeRoundNum = snapshot?.event.active_round_number ?? 1;

  return (
    <div className="min-h-screen bg-obsidian text-[#EEF2F7]">
      <header className="border-b border-slateborder bg-slatecard px-6 py-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-mono text-xs text-avengergold">
            EVENT CONTROL • {user?.role} ({user?.displayName})
          </p>
          <h1 className="font-display text-lg font-bold">
            Status: {snapshot?.event.global_status} • Active Round: {activeRoundNum}
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {sysHealth && (
            <span
              className={`rounded border px-2.5 py-1 font-mono text-[11px] ${
                !sysHealth.ok || sysHealth.poolWaiting > 0
                  ? 'border-crimson bg-crimson/20 text-red-200 animate-pulse'
                  : 'border-latveria/50 bg-latveria/15 text-emerald-300'
              }`}
            >
              DB:{sysHealth.db?.toUpperCase()} • SSE:{sysHealth.sseClients} • Pool:{sysHealth.poolTotal}(W:{sysHealth.poolWaiting}) • {sysHealth.rssMb}MB
            </span>
          )}
          <Link to="/display" target="_blank" className="inline-flex items-center gap-1.5 rounded border border-arcblue/50 px-3 py-1.5 text-xs text-arcblue">
            <Monitor className="h-3.5 w-3.5" /> Open /display
          </Link>
          {user?.role === 'SUPER_ADMIN' && (
            <Link to="/super-admin" className="inline-flex items-center gap-1.5 rounded border border-crimson/60 px-3 py-1.5 text-xs text-red-300">
              <ShieldAlert className="h-3.5 w-3.5" /> Super Admin
            </Link>
          )}
          <button onClick={() => void logout()} className="inline-flex items-center gap-1.5 rounded border border-slateborder px-3 py-1.5 text-xs">
            <LogOut className="h-3.5 w-3.5" /> Logout
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl p-6 space-y-6">
        <div className="flex gap-2">
          {[
            ['ops', 'Live Event Control'],
            ['teams', `Squad Roster (${teams.length})`],
            ['cms', 'CMS & Media Assets'],
          ].map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => setTab(k as any)}
              className={`rounded border px-4 py-2 font-mono text-xs font-semibold ${
                tab === k ? 'border-avengergold bg-avengergold/20 text-avengergold' : 'border-slateborder bg-slatecard text-slate-400'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {msg && <div className="rounded border border-latveria bg-latveria/15 px-4 py-2 text-sm text-emerald-200">{msg}</div>}
        {error && <div className="rounded border border-crimson bg-crimson/15 px-4 py-2 text-sm text-red-200">{error}</div>}

        {tab === 'ops' && (
          <div className="space-y-6">
            <section className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-4">
              <h2 className="font-display text-base font-bold text-avengergold">Event State Machine & Round Launcher</h2>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => void transition('READY')} className="rounded border border-slateborder bg-obsidian px-3 py-2 font-mono text-xs">Set READY</button>
                {[1, 2, 3, 4, 5].map((r) => (
                  <button key={r} onClick={() => void transition('ROUND_INTRO', r)} className="rounded bg-avengergold px-3 py-2 font-mono text-xs font-bold text-obsidian">
                    Start R{r} Intro
                  </button>
                ))}
                <button onClick={() => void runAction(() => apiRequest('/admin/event/skip-intro', { method: 'POST' }), 'Intro skipped')} className="inline-flex items-center gap-1 rounded border border-slateborder px-3 py-2 font-mono text-xs">
                  <SkipForward className="h-3.5 w-3.5" /> Skip Intro
                </button>
                <button onClick={() => void transition('ROUND_ACTIVE', activeRoundNum)} className="inline-flex items-center gap-1 rounded bg-latveria px-3 py-2 font-mono text-xs font-bold text-obsidian">
                  <Play className="h-3.5 w-3.5" /> Open Round Active
                </button>
                <button
                  onClick={() => {
                    const reason = window.prompt('Enter pause reason (min 5 chars):');
                    if (reason) void transition('EMERGENCY_PAUSED', activeRoundNum, reason);
                  }}
                  className="inline-flex items-center gap-1 rounded bg-amber-500 px-3 py-2 font-mono text-xs font-bold text-obsidian"
                >
                  <Pause className="h-3.5 w-3.5" /> Pause
                </button>
                <button onClick={() => void transition('ROUND_LOCKED', activeRoundNum)} className="rounded bg-crimson px-3 py-2 font-mono text-xs font-bold text-white">Lock Submissions</button>
                {activeRoundNum === 3 && (
                  <button
                    onClick={() => {
                      if (window.confirm('Clear any Round 3 expired/partial locks (AUTO_SUBMITTED_PARTIAL) and reopen Round 3 with a fresh 30-minute timer for all squads?')) {
                        void runAction(
                          () => apiRequest('/admin/round3/bureau/reset-session', { method: 'POST', body: JSON.stringify({ reopenActive: true }) }),
                          'Round 3 unlocked & restarted (fresh 30-minute window).'
                        );
                      }
                    }}
                    className="rounded border border-purple-400 bg-purple-500/20 px-3 py-2 font-mono text-xs font-bold text-purple-100 hover:bg-purple-500/35"
                  >
                    Unlock &amp; Restart R3 (Clear Partial Locks)
                  </button>
                )}
                <button onClick={() => void transition('EVALUATION', activeRoundNum)} className="rounded border border-purple-400 px-3 py-2 font-mono text-xs text-purple-200">Evaluation</button>
                <button onClick={() => void transition('RESULTS', activeRoundNum)} className="rounded border border-arcblue px-3 py-2 font-mono text-xs text-arcblue">Publish Results</button>
                <button
                  onClick={() => {
                    if (window.confirm(`Finalize Round ${activeRoundNum} Knockout and move bottom squads to The Multiverse?`)) {
                      void runAction(() => apiRequest(`/admin/rounds/${activeRoundNum}/finalize`, { method: 'POST' }), `Round ${activeRoundNum} knockout finalized!`);
                    }
                  }}
                  className="rounded bg-purple-600 px-3 py-2 font-mono text-xs font-bold text-white"
                >
                  Finalize Knockout
                </button>
                <button
                  onClick={() => {
                    if (user?.role === 'SUPER_ADMIN') {
                      if (window.confirm('End the entire live event session now (forces status to COMPLETED and closes active rounds)?')) {
                        void runAction(
                          () =>
                            apiRequest('/super-admin/emergency-state', {
                              method: 'POST',
                              body: JSON.stringify({
                                targetStatus: 'COMPLETED',
                                roundNumber: activeRoundNum,
                                reason: 'Admin ended event session',
                              }),
                            }),
                          'Whole event session ended (COMPLETED).'
                        );
                      }
                    } else {
                      void transition('COMPLETED', activeRoundNum);
                    }
                  }}
                  className="rounded border border-crimson bg-crimson/20 px-3 py-2 font-mono text-xs font-bold text-red-200 hover:bg-crimson hover:text-white"
                >
                  End Whole Session
                </button>
              </div>
            </section>

            <section className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-base font-bold text-arcblue">Projector (/display) Scene Remote</h2>
                <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                  {snapshot?.rounds?.find((r) => r.id === 1)?.reference_asset_id ? (
                    <span className="rounded border border-latveria/55 bg-latveria/15 px-2.5 py-1 font-bold text-[#D1FAE5]">
                      R1 Reference Image: Linked
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setTab('cms')}
                      className="rounded border border-crimson/60 bg-crimson/15 px-2.5 py-1 font-bold text-[#FFE4E6] hover:bg-crimson hover:text-white"
                    >
                      ⚠ No R1 Reference Image Linked — Set in CMS
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      void runAction(
                        () => apiRequest('/admin/projector/scene', { method: 'POST', body: JSON.stringify({ scene: 'R1_REFERENCE_15S' }) }),
                        'Flashing 15s Round 1 reference image on /display'
                      )
                    }
                    className="rounded border border-avengergold/70 bg-avengergold/20 px-2.5 py-1 font-bold text-[#FEF08A] hover:bg-avengergold hover:text-obsidian"
                  >
                    Flash 15s Reference Now
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {[
                  'EVENT_OPENING', 'R1_REFERENCE_15S', 'R2_LIVE_CHAT', 'R3_EVIDENCE_REVEAL',
                  'R4_VILLAIN_REVEAL', 'R5_VAULT_BOARD', 'LEADERBOARD', 'ELIMINATION_CEREMONY', 'CHAMPION_REVEAL',
                ].map((scene) => (
                  <button
                    key={scene}
                    onClick={() => void runAction(() => apiRequest('/admin/projector/scene', { method: 'POST', body: JSON.stringify({ scene }) }), `Projector switched to ${scene}`)}
                    className={`rounded border px-3 py-1.5 font-mono text-xs ${
                      snapshot?.event.projector_scene === scene ? 'border-arcblue bg-arcblue/20 text-arcblue' : 'border-slateborder bg-obsidian text-slate-300'
                    }`}
                  >
                    {scene}
                  </button>
                ))}
              </div>
              {snapshot?.event.projector_scene === 'R3_EVIDENCE_REVEAL' && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slateborder pt-3 text-xs font-mono">
                  <span className="text-purple-300">R3 Reveal Controls:</span>
                  {[0, 1, 2, 3].map((idx) => (
                    <button
                      key={idx}
                      onClick={() =>
                        void runAction(
                          () =>
                            apiRequest('/admin/projector/scene', {
                              method: 'POST',
                              body: JSON.stringify({
                                scene: 'R3_EVIDENCE_REVEAL',
                                payload: { ...(snapshot?.event.projector_payload_json ?? {}), r3Index: idx },
                              }),
                            }),
                          `Showing R3 Record #${idx + 1}`
                        )
                      }
                      className={`rounded border px-2.5 py-1 ${
                        (snapshot?.event.projector_payload_json?.r3Index ?? 0) === idx
                          ? 'border-purple-400 bg-purple-500/20 text-purple-200'
                          : 'border-slateborder bg-obsidian text-slate-300'
                      }`}
                    >
                      Record #{idx + 1}
                    </button>
                  ))}
                  <span className="ml-2 text-slate-400">Stage:</span>
                  {[1, 2, 3, 4, 5].map((st) => (
                    <button
                      key={st}
                      onClick={() =>
                        void runAction(
                          () =>
                            apiRequest('/admin/projector/scene', {
                              method: 'POST',
                              body: JSON.stringify({
                                scene: 'R3_EVIDENCE_REVEAL',
                                payload: { ...(snapshot?.event.projector_payload_json ?? {}), r3Stage: st },
                              }),
                            }),
                          `Switched R3 Reveal Stage ${st}`
                        )
                      }
                      className={`rounded border px-2 py-1 ${
                        (snapshot?.event.projector_payload_json?.r3Stage ?? 5) === st
                          ? 'border-avengergold bg-avengergold/20 text-avengergold'
                          : 'border-slateborder bg-obsidian text-slate-300'
                      }`}
                    >
                      S{st}
                    </button>
                  ))}
                </div>
              )}
            </section>

            <div className="grid gap-5 md:grid-cols-2">
              <section className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3">
                <h3 className="font-display text-sm font-bold text-avengergold">Round 1 & Round 3 Batch Controls</h3>
                <div className="flex flex-wrap gap-2">
                  <button onClick={() => void runAction(() => apiRequest('/admin/round1/generate', { method: 'POST' }), 'R1 batch queued')} className="rounded border border-slateborder bg-obsidian px-3 py-1.5 font-mono text-xs">R1 Generate Batch</button>
                  <button onClick={() => void runAction(() => apiRequest('/admin/round1/assign-aliases', { method: 'POST' }), 'Blind aliases assigned')} className="rounded border border-slateborder bg-obsidian px-3 py-1.5 font-mono text-xs">R1 Assign Blind Aliases</button>
                  <button onClick={() => void runAction(() => apiRequest('/admin/round1/aggregate', { method: 'POST' }), 'R1 scores aggregated')} className="rounded border border-slateborder bg-obsidian px-3 py-1.5 font-mono text-xs">R1 Aggregate Scores</button>
                  <button onClick={() => void runAction(() => apiRequest('/admin/round3/score-auto', { method: 'POST' }), 'R3 auto-scored')} className="rounded border border-purple-400/50 bg-obsidian px-3 py-1.5 font-mono text-xs text-purple-200">R3 Run Auto-Scorer</button>
                </div>
              </section>

              <section className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3">
                <h3 className="font-display text-sm font-bold text-amber-300">Round 5 Doom Decrees (Strategic Chaos Cards)</h3>
                <div className="grid gap-2 sm:grid-cols-3">
                  {decrees.map((d) => (
                    <button
                      key={d.id}
                      onClick={() => void runAction(() => apiRequest(`/admin/round5/decrees/${d.id}/activate`, { method: 'POST' }), `Activated ${d.title}`)}
                      className="rounded border border-amber-500/50 bg-amber-500/10 p-2.5 text-left hover:bg-amber-500/20"
                    >
                      <p className="font-mono text-xs font-bold text-amber-300">Trigger {d.title} ({d.duration_seconds}s)</p>
                      <p className="mt-1 text-[11px] text-slate-300 leading-snug">{d.description}</p>
                    </button>
                  ))}
                </div>
              </section>
            </div>

            <section className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-sm font-bold text-crimson">Round 2 — JARVIS Gone Rogue (Batches &amp; Squad Sessions)</h3>
                <button
                  type="button"
                  onClick={() => setTab('cms')}
                  className="rounded border border-avengergold/60 bg-avengergold/15 px-3 py-1 font-mono text-[11px] font-bold text-avengergold hover:bg-avengergold hover:text-obsidian"
                >
                  + Bulk Assign Squads in CMS
                </button>
              </div>

              {/* AI Rate-Limit & Capacity Guard */}
              {aiStatus && aiForm && (
                <div className="rounded-lg border border-arcblue/40 bg-obsidian p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono font-bold text-arcblue">AI Rate-Limit Gateway (100-Squad Guard)</span>
                    <div className="flex flex-wrap gap-2 font-mono text-[11px]">
                      <span className="rounded border border-slateborder bg-slatecard px-2 py-0.5 text-slate-200">
                        60s Req: {aiStatus.metricsLast60s?.totalRequests ?? 0}
                      </span>
                      <span className="rounded border border-latveria/50 bg-latveria/10 px-2 py-0.5 text-emerald-300">
                        Live OK: {aiStatus.metricsLast60s?.liveSucceeded ?? 0}
                      </span>
                      <span className={`rounded border px-2 py-0.5 ${(aiStatus.metricsLast60s?.rateLimited429 ?? 0) > 0 ? 'border-amber-400 bg-amber-500/15 text-amber-200' : 'border-slateborder bg-slatecard text-slate-300'}`}>
                        429 Cooldowns: {aiStatus.metricsLast60s?.rateLimited429 ?? 0}
                      </span>
                      <span className="rounded border border-slateborder bg-slatecard px-2 py-0.5 text-slate-300">
                        Fallbacks: {aiStatus.metricsLast60s?.simulationFallbacks ?? 0} • Avg {aiStatus.metricsLast60s?.avgLatencyMs ?? 0}ms
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2 font-mono text-[11px]">
                    {(aiStatus.providers ?? []).map((p: any) => (
                      <span
                        key={p.name}
                        className={`rounded border px-2.5 py-1 ${
                          !p.configured
                            ? 'border-slateborder/60 text-slate-400'
                            : p.healthyKeys > 0
                            ? 'border-latveria/50 bg-latveria/10 text-emerald-200'
                            : 'border-amber-500/60 bg-amber-500/15 text-amber-200'
                        }`}
                      >
                        {p.name.toUpperCase()}: {p.configured ? `${p.healthyKeys}/${p.totalKeys} keys ready • act:${p.activeInFlight} q:${p.queued}` : 'not configured'}
                        {p.soonestRecoverySec > 0 ? ` (cool ${p.soonestRecoverySec}s)` : ''}
                      </span>
                    ))}
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runAction(
                        async () => {
                          const res = await apiRequest<{ status: any }>('/admin/round2/ai-config', {
                            method: 'PATCH',
                            body: JSON.stringify(aiForm),
                          });
                          setAiStatus(res.status);
                          setAiForm(res.status.policy);
                        },
                        'Updated Round 2 AI rate-limit & cooldown policy.'
                      );
                    }}
                    className="grid gap-2 border-t border-slateborder/60 pt-3 sm:grid-cols-4 lg:grid-cols-7 items-end"
                  >
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] text-slate-400">Primary AI</span>
                      <select
                        value={aiForm.primaryProvider}
                        onChange={(e) => setAiForm({ ...aiForm, primaryProvider: e.target.value })}
                        className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white"
                      >
                        <option value="gemini">gemini</option>
                        <option value="groq">groq</option>
                        <option value="ollama">ollama</option>
                        <option value="simulation">simulation</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] text-slate-400">Fallback AI</span>
                      <select
                        value={aiForm.fallbackProvider}
                        onChange={(e) => setAiForm({ ...aiForm, fallbackProvider: e.target.value })}
                        className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white"
                      >
                        <option value="groq">groq</option>
                        <option value="gemini">gemini</option>
                        <option value="ollama">ollama</option>
                        <option value="simulation">simulation</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] text-slate-400">Max Concurrent</span>
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={aiForm.maxConcurrency}
                        onChange={(e) => setAiForm({ ...aiForm, maxConcurrency: Number(e.target.value || 10) })}
                        className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] text-slate-400">Gemini RPM (0=auto)</span>
                      <input
                        type="number"
                        min={0}
                        max={10000}
                        value={aiForm.geminiRpmLimit}
                        onChange={(e) => setAiForm({ ...aiForm, geminiRpmLimit: Number(e.target.value || 0) })}
                        className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] text-slate-400">Squad Cooldown (ms)</span>
                      <input
                        type="number"
                        min={500}
                        max={30000}
                        step={500}
                        value={aiForm.squadCooldownMs}
                        onChange={(e) => setAiForm({ ...aiForm, squadCooldownMs: Number(e.target.value || 4000) })}
                        className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="block font-mono text-[10px] text-slate-400">On 429 Saturated</span>
                      <select
                        value={aiForm.exhaustedMode}
                        onChange={(e) => setAiForm({ ...aiForm, exhaustedMode: e.target.value })}
                        className="w-full rounded border border-slateborder bg-slatecard p-1.5 text-white"
                      >
                        <option value="RETRY_429">Ask Squad Retry (429)</option>
                        <option value="SIMULATION_FALLBACK">Fallback Simulation</option>
                      </select>
                    </label>
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded bg-arcblue px-3 py-1.5 font-mono font-bold text-obsidian hover:bg-sky-300 disabled:opacity-50"
                    >
                      Save Guard
                    </button>
                  </form>
                </div>
              )}

              <div className="space-y-2">
                {heats.map((h) => (
                  <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slateborder bg-obsidian p-3 text-xs">
                    <div>
                      <span className="font-mono font-bold text-crimson">Batch #{h.heat_number}</span>{' '}
                      <span className="text-slate-400">• {h.duration_seconds}s • {h.total_sessions ?? 0} squad(s) ({h.solved_sessions ?? 0} solved) • Status: </span>
                      <span className={`font-mono font-bold ${h.status === 'ACTIVE' ? 'text-emerald-400' : h.status === 'COMPLETED' ? 'text-amber-300' : 'text-slate-300'}`}>
                        {h.status}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => void runAction(() => apiRequest(`/admin/round2/heats/${h.id}/start`, { method: 'POST' }), `Started Batch #${h.heat_number}`)}
                        className="rounded bg-latveria px-3 py-1 font-mono font-bold text-obsidian"
                      >
                        {h.status === 'ACTIVE' ? 'Restart Timer' : 'Start Batch'}
                      </button>
                      <button
                        disabled={h.status !== 'ACTIVE'}
                        onClick={() => void runAction(() => apiRequest(`/admin/round2/heats/${h.id}/stop`, { method: 'POST' }), `Stopped Batch #${h.heat_number} (chat locked)`)}
                        className="rounded bg-crimson px-3 py-1 font-mono font-bold text-white disabled:opacity-40"
                      >
                        End / Disable Batch
                      </button>
                      <button
                        onClick={() => {
                          if (window.confirm(`Reset Batch #${h.heat_number} and clear its test messages?`)) {
                            void runAction(() => apiRequest(`/admin/round2/heats/${h.id}/reset`, { method: 'POST' }), `Reset Batch #${h.heat_number}`);
                          }
                        }}
                        className="rounded border border-slateborder px-3 py-1 font-mono text-slate-300 hover:border-amber-400"
                      >
                        Reset Batch
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {sessions.length > 0 && (() => {
                const filtered = sessions.filter((s) => {
                  const matchHeat = r2HeatFilter === 'ALL' || String(s.heat_id) === r2HeatFilter;
                  const q = r2Search.trim().toLowerCase();
                  const matchText =
                    !q ||
                    String(s.team_code || '').toLowerCase().includes(q) ||
                    String(s.team_name || '').toLowerCase().includes(q);
                  return matchHeat && matchText;
                });
                return (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-slate-300">
                        Squad Sessions ({filtered.length} of {sessions.length})
                      </span>
                      <div className="flex flex-wrap gap-2">
                        <select
                          value={r2HeatFilter}
                          onChange={(e) => setR2HeatFilter(e.target.value)}
                          className="rounded border border-slateborder bg-obsidian px-2.5 py-1 text-white"
                        >
                          <option value="ALL">All Batches</option>
                          {heats.map((h) => (
                            <option key={h.id} value={h.id}>
                              Batch #{h.heat_number}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={r2Search}
                          onChange={(e) => setR2Search(e.target.value)}
                          placeholder="Search squad..."
                          className="rounded border border-slateborder bg-obsidian px-2.5 py-1 text-white"
                        />
                      </div>
                    </div>
                    <div className="grid gap-2 md:grid-cols-2">
                      {filtered.slice(0, 24).map((s) => (
                        <div key={s.id} className="rounded border border-slateborder bg-obsidian p-3 text-xs space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="font-mono font-bold text-avengergold">
                              B#{s.heat_number ?? '?'} • {s.team_code} ({s.team_name})
                            </span>
                            <span className="font-mono text-slate-300">{s.status} {s.speed_points > 0 ? `• +${s.speed_points} pts` : ''}</span>
                          </div>
                          <p className="text-slate-400">
                            Target: <span className="text-slate-200">&quot;{s.secret_target_phrase}&quot;</span> • Banned: {Array.isArray(s.forbidden_words_json) ? s.forbidden_words_json.join(', ') : ''}
                          </p>
                          <div className="flex flex-wrap gap-2 pt-1">
                            <button
                              onClick={() => void runAction(() => apiRequest(`/admin/round2/sessions/${s.id}/feature`, { method: 'POST' }), `Featuring ${s.team_code} on /display`)}
                              className={`rounded border px-2.5 py-1 font-mono text-[11px] ${
                                s.is_featured_on_display
                                  ? 'border-arcblue bg-arcblue/20 font-bold text-arcblue'
                                  : 'border-slateborder text-slate-300'
                              }`}
                            >
                              {s.is_featured_on_display ? '★ Featured on /display' : 'Feature on /display'}
                            </button>
                            <button
                              onClick={() => void runAction(() => apiRequest(`/admin/round2/sessions/${s.id}/best-trick`, { method: 'POST', body: JSON.stringify({ bonusPoints: 5 }) }), `Awarded +5 Best Trick bonus to ${s.team_code}`)}
                              className="rounded border border-avengergold/50 px-2.5 py-1 font-mono text-[11px] text-avengergold hover:bg-avengergold/10"
                            >
                              +5 Best Trick ({s.best_trick_bonus ?? 0})
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                    {filtered.length > 24 && (
                      <p className="font-mono text-[11px] text-slate-400">
                        Showing first 24 of {filtered.length} matching sessions — filter by batch or squad code above.
                      </p>
                    )}
                  </div>
                );
              })()}
            </section>

            <Round1CmsPanel
              round1={snapshot?.rounds?.find((r) => r.id === 1)}
              userRole={user?.role ?? 'ADMIN'}
              submissions={r1Subs}
              onUpdated={async () => {
                refreshSnapshot?.();
                await loadOpsData();
              }}
              onNotice={(text) => {
                setError('');
                setMsg(text);
              }}
            />

            <Round4VillainAssignmentPanel
              onNotice={(text) => {
                setError('');
                setMsg(text);
                refreshSnapshot?.();
              }}
              onError={(errText) => {
                setMsg('');
                setError(errText);
              }}
            />

            {pitches.length > 0 && (
              <section className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3">
                <h3 className="font-display text-sm font-bold text-latveria">Round 4 Pitches & Villain Forge</h3>
                <div className="space-y-2">
                  {pitches.map((p) => (
                    <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-slateborder bg-obsidian p-3 text-xs">
                      <span><strong>#{p.pitch_order} {p.team_code}:</strong> {p.problem_title} ({p.pitch_status})</span>
                      <div className="flex gap-1.5">
                        <button onClick={() => void runAction(() => apiRequest(`/admin/round4/pitches/${p.id}/open-voting`, { method: 'POST', body: JSON.stringify({ votingSeconds: 45 }) }), 'Voting opened')} className="rounded border border-arcblue px-2 py-1 text-arcblue">Open Vote</button>
                        <button onClick={() => void runAction(() => apiRequest(`/admin/round4/pitches/${p.id}/forge`, { method: 'POST' }), 'Villain forged')} className="rounded bg-latveria px-2 py-1 font-bold text-obsidian">Forge Villain</button>
                        <button onClick={() => void runAction(() => apiRequest(`/admin/round4/pitches/${p.id}/doom-plus-one`, { method: 'POST' }), 'Doom +1 applied')} className="rounded border border-amber-400 px-2 py-1 text-amber-300">Doom +1</button>
                        <button onClick={() => void runAction(() => apiRequest(`/admin/round4/pitches/${p.id}/approve`, { method: 'POST' }), 'Card approved for reveal')} className="rounded bg-avengergold px-2 py-1 font-bold text-obsidian">Approve Reveal</button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {tab === 'teams' && (
          <div className="grid gap-6 md:grid-cols-3">
            <form onSubmit={createTeam} className="rounded-lg border border-slateborder bg-slatecard p-5 space-y-3 text-xs">
              <h3 className="flex items-center gap-2 font-display text-sm font-bold text-avengergold"><Users className="h-4 w-4" /> Register Squad</h3>
              <input name="teamCode" placeholder="DOOM-01" required className="w-full rounded border border-slateborder bg-obsidian p-2" />
              <input name="teamName" placeholder="Squad Name" required className="w-full rounded border border-slateborder bg-obsidian p-2" />
              <input name="username" placeholder="Login username (e.g. doom01)" required className="w-full rounded border border-slateborder bg-obsidian p-2" />
              <input name="password" type="password" placeholder="Passcode (min 6 chars)" required className="w-full rounded border border-slateborder bg-obsidian p-2" />
              <button type="submit" className="w-full rounded bg-avengergold py-2 font-mono font-bold text-obsidian">Create Squad</button>
            </form>

            <div className="rounded-lg border border-slateborder bg-slatecard p-5 md:col-span-2 overflow-x-auto space-y-4">
              {onboardingSummary && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-3 text-xs font-mono">
                  <span className="font-bold text-avengergold">Participant Gemini 2.5 Onboarding</span>
                  <div className="flex flex-wrap gap-2">
                    <span className="rounded border border-slateborder bg-obsidian px-2 py-0.5 text-slate-200">
                      Total: {onboardingSummary.totalParticipants}
                    </span>
                    <span className="rounded border border-latveria/50 bg-latveria/10 px-2 py-0.5 text-emerald-300">
                      Verified: {onboardingSummary.verifiedCount}
                    </span>
                    <span className="rounded border border-amber-400/50 bg-amber-500/10 px-2 py-0.5 text-amber-200">
                      Pending: {onboardingSummary.pendingCount}
                    </span>
                    <span className="rounded border border-crimson/50 bg-crimson/10 px-2 py-0.5 text-red-200">
                      Failed Attempts: {onboardingSummary.failedCount}
                    </span>
                  </div>
                </div>
              )}
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slateborder font-mono text-slate-300">
                  <tr>
                    <th className="py-2">Code</th>
                    <th>Team Name</th>
                    <th>Participant</th>
                    <th>Username</th>
                    <th>Squad Status</th>
                    <th>Gemini Onboarding</th>
                    <th className="text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {teams.map((t) => (
                    <tr key={t.id} className="border-b border-slateborder/50">
                      <td className="py-2 font-mono font-bold text-avengergold">{t.team_code}</td>
                      <td className="text-white">{t.team_name}</td>
                      <td className="text-slate-200">{t.participant_name || t.team_name}</td>
                      <td className="font-mono text-slate-300">{t.username}</td>
                      <td className="font-mono text-slate-200">{t.status}</td>
                      <td className="py-2 font-mono space-y-1">
                        <div>
                          {t.api_onboarding_completed && t.api_key_status === 'VERIFIED' ? (
                            <span
                              className="inline-flex items-center gap-1 rounded border border-latveria/55 bg-latveria/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300"
                              title={t.api_key_verified_at ? `Verified at ${new Date(t.api_key_verified_at).toLocaleString()}` : 'Verified'}
                            >
                              COMPLETED • VERIFIED
                            </span>
                          ) : t.api_key_status === 'FAILED' ? (
                            <span className="inline-flex items-center gap-1 rounded border border-crimson/60 bg-crimson/15 px-2 py-0.5 text-[10px] font-bold text-[#FFE4E6]">
                              INCOMPLETE • FAILED ({t.api_key_last_error || 'ERR'})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded border border-amber-400/50 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                              PENDING • NOT_SUBMITTED
                            </span>
                          )}
                        </div>
                        {t.api_onboarding_completed && (
                          <div className="text-[10px]">
                            <span
                              className={
                                t.gemini_image_verified
                                  ? 'text-arcblue font-bold'
                                  : 'text-amber-300 font-semibold'
                              }
                            >
                              R1 Image: {t.gemini_image_verified ? `READY (${t.gemini_image_model || 'gemini-2.5-flash-image'})` : t.gemini_image_error_code || 'UNVERIFIED'}
                            </span>
                          </div>
                        )}
                        {Array.isArray(t.members) && t.members.length > 0 && (
                          <div className="pt-1 flex items-center gap-1.5 text-[10px]">
                            <span className="text-slate-400">Submitter:</span>
                            <select
                              value={t.designated_submitter_user_id || ''}
                              onChange={(e) => {
                                const nextId = e.target.value;
                                if (!nextId || nextId === t.designated_submitter_user_id) return;
                                const reason = window.prompt('Audit reason for reassigning Designated Submitter (min 5 chars):');
                                if (reason && reason.trim().length >= 5) {
                                  void runAction(
                                    () =>
                                      apiRequest(`/admin/teams/${t.id}/submitter`, {
                                        method: 'PATCH',
                                        body: JSON.stringify({ newSubmitterUserId: nextId, reason }),
                                      }),
                                    `Updated Designated Submitter for ${t.team_code}.`
                                  );
                                }
                              }}
                              className="rounded border border-slateborder bg-obsidian px-1.5 py-0.5 text-slate-200"
                            >
                              {t.members.map((m: any) => (
                                <option key={m.userId} value={m.userId}>
                                  {m.username}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          onClick={() => setTeamToDelete({ id: t.id, code: t.team_code, name: t.team_name })}
                          className="inline-flex items-center gap-1 rounded border border-crimson/55 bg-crimson/15 px-2.5 py-1 font-mono text-[11px] font-bold text-[#FFE4E6] hover:bg-crimson hover:text-white"
                        >
                          <Trash2 className="h-3 w-3" /> Delete
                        </button>
                      </td>
                    </tr>
                  ))}
                  {teams.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center font-mono text-slate-300">
                        No squads registered yet. Create one on the left.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'cms' && <CmsManager />}
      </main>

      <ConfirmModal
        open={Boolean(teamToDelete)}
        tone="crimson"
        busy={busy}
        title={teamToDelete ? `Delete Squad ${teamToDelete.code}?` : 'Delete Squad?'}
        description={
          teamToDelete
            ? `This permanently deletes squad "${teamToDelete.name}" (${teamToDelete.code}), its TEAM login account, and all of its submissions and scores.`
            : ''
        }
        confirmLabel="Delete Squad Permanently"
        onConfirm={() => {
          if (!teamToDelete) return;
          const target = teamToDelete;
          setTeamToDelete(null);
          void runAction(
            () => apiRequest(`/admin/teams/${target.id}`, { method: 'DELETE' }),
            `Deleted squad ${target.code} (${target.name}).`
          );
        }}
        onCancel={() => setTeamToDelete(null)}
      />
    </div>
  );
};
