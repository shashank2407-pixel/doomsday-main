import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, RotateCcw, ShieldAlert, Trash2 } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { useAuth } from '../../hooks/useAuth';
import { ConfirmModal } from '../../components/ConfirmModal';

export const SuperAdminPanel: React.FC = () => {
  const { user, refreshMe } = useAuth();
  const [auditData, setAuditData] = useState<{ logs: any[]; integrity: { valid: boolean; totalChecked: number } } | null>(null);
  const [teams, setTeams] = useState<any[]>([]);
  const [staffList, setStaffList] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const [staffToDelete, setStaffToDelete] = useState<{ id: string; username: string; role: string } | null>(null);

  // Event Factory / Fresh-Start Reset state
  const [resetMode, setResetMode] = useState<'KEEP_STAFF' | 'WIPE_EVERYTHING'>('KEEP_STAFF');
  const [wipeStrategy, setWipeStrategy] = useState<'KEEP_ONLY_ME' | 'CREATE_FRESH_ADMIN' | 'NUKE_ZERO_USERS'>('KEEP_ONLY_ME');
  const [freshUsername, setFreshUsername] = useState('');
  const [freshDisplayName, setFreshDisplayName] = useState('');
  const [freshPassword, setFreshPassword] = useState('');
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [resetReason, setResetReason] = useState('');

  const loadData = async () => {
    try {
      const [aud, tRes, sRes] = await Promise.all([
        apiRequest<{ logs: any[]; integrity: any }>('/super-admin/audit-logs?limit=50'),
        apiRequest<{ teams: any[] }>('/admin/teams'),
        apiRequest<{ staff: any[] }>('/super-admin/staff'),
      ]);
      setAuditData(aud);
      setTeams(tRes.teams);
      setStaffList(sRes.staff);
    } catch {
      // ignore initial error
    }
  };

  useEffect(() => {
    void loadData();
  }, []);

  const createStaff = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    setError('');
    setMsg('');
    setBusy(true);
    const fd = new FormData(form);
    try {
      await apiRequest('/super-admin/staff', {
        method: 'POST',
        body: JSON.stringify({
          username: fd.get('username'),
          displayName: fd.get('displayName'),
          password: fd.get('password'),
          roleCode: fd.get('roleCode'),
        }),
      });
      setMsg('Staff account created.');
      form.reset();
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed.');
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteStaff = async () => {
    if (!staffToDelete || busy) return;
    setBusy(true);
    setError('');
    setMsg('');
    try {
      await apiRequest(`/super-admin/staff/${staffToDelete.id}`, { method: 'DELETE' });
      setMsg(`Deleted staff account "${staffToDelete.username}" (${staffToDelete.role}).`);
      setStaffToDelete(null);
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete staff account.');
      setStaffToDelete(null);
    } finally {
      setBusy(false);
    }
  };

  const handleResetEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    setMsg('');
    setBusy(true);
    try {
      const payload: Record<string, any> = {
        mode: resetMode,
        confirmationPhrase: confirmPhrase,
        reason: resetReason,
      };
      if (resetMode === 'WIPE_EVERYTHING') {
        if (wipeStrategy === 'NUKE_ZERO_USERS') {
          payload.includeSelf = true;
        } else if (wipeStrategy === 'CREATE_FRESH_ADMIN') {
          payload.freshSuperAdmin = {
            username: freshUsername,
            displayName: freshDisplayName,
            password: freshPassword,
          };
        }
      }

      const res = await apiRequest<{ ok: boolean; summary: any }>('/super-admin/reset-event', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      setConfirmPhrase('');
      setResetReason('');
      setFreshUsername('');
      setFreshDisplayName('');
      setFreshPassword('');

      if (res.summary?.loggedOutCurrentSession) {
        await refreshMe();
        return;
      }

      setMsg(
        `Event reset cleanly (${res.summary.mode})! State restored to SETUP, ${res.summary.assetsPurged} uploaded asset(s) purged, ${res.summary.remainingStaffCount} staff account(s) active.`
      );
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Event reset failed.');
    } finally {
      setBusy(false);
    }
  };

  const overrideScore = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    setError('');
    setMsg('');
    setBusy(true);
    const fd = new FormData(form);
    const idempotencyKey = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `ovr-${Date.now()}`;
    try {
      await apiRequest('/super-admin/override-score', {
        method: 'POST',
        idempotencyKey,
        body: JSON.stringify({
          teamId: fd.get('teamId'),
          roundId: Number(fd.get('roundId')),
          pointsDelta: Number(fd.get('delta')),
          reason: fd.get('reason'),
        }),
      });
      setMsg('Audited score override appended.');
      form.reset();
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Override failed.');
    } finally {
      setBusy(false);
    }
  };

  const restoreTeam = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (busy) return;
    const form = e.currentTarget;
    setError('');
    setMsg('');
    setBusy(true);
    const fd = new FormData(form);
    try {
      await apiRequest('/super-admin/restore-team', {
        method: 'POST',
        body: JSON.stringify({
          teamId: fd.get('teamId'),
          targetRoundId: Number(fd.get('roundId')),
          reason: fd.get('reason'),
        }),
      });
      setMsg('Squad restored via Multiverse Comeback.');
      form.reset();
      await loadData();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Restore failed.');
    } finally {
      setBusy(false);
    }
  };

  const expectedPhrase = resetMode === 'KEEP_STAFF' ? 'RESET EVENT' : 'WIPE EVERYTHING';

  return (
    <div className="command-grid-bg min-h-screen text-[#F8FAFC] p-6">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="command-surface flex flex-wrap items-center justify-between gap-3 rounded-xl px-5 py-4">
          <div className="flex items-center gap-3">
            <ShieldAlert className="h-6 w-6 text-crimson" />
            <div>
              <p className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-avengergold">
                ROOT EVENT AUTHORITY
              </p>
              <h1 className="font-display text-2xl font-extrabold uppercase tracking-wide text-white">
                Super Admin Authority Console
              </h1>
            </div>
          </div>
          <Link
            to="/admin"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slateborder bg-[#070A14] px-3.5 py-2 font-mono text-xs font-semibold text-slate-100 hover:border-avengergold"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Admin
          </Link>
        </div>

        {msg && (
          <div className="rounded-xl border border-latveria bg-latveria/20 px-4 py-3 text-sm font-semibold text-[#ECFDF5]">
            {msg}
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-xl border border-crimson bg-crimson/20 px-4 py-3 text-sm font-medium text-[#FFE4E6]">
            {error}
          </div>
        )}

        <div className="grid gap-5 md:grid-cols-3 text-xs">
          <form onSubmit={createStaff} className="command-surface rounded-xl p-5 space-y-3">
            <h2 className="font-display text-base font-bold uppercase text-avengergold">Create Staff Account</h2>
            <input name="username" placeholder="Username" required className="command-inset w-full rounded-lg p-2.5 text-white" />
            <input name="displayName" placeholder="Display Name" required className="command-inset w-full rounded-lg p-2.5 text-white" />
            <input name="password" type="password" minLength={8} placeholder="Password (min 8 chars)" required className="command-inset w-full rounded-lg p-2.5 text-white" />
            <select name="roleCode" className="command-inset w-full rounded-lg p-2.5 text-white">
              <option value="JUDGE">JUDGE</option>
              <option value="ADMIN">ADMIN</option>
              <option value="SUPER_ADMIN">SUPER_ADMIN</option>
            </select>
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-avengergold py-2.5 font-mono font-bold uppercase text-[#04060B] hover:bg-[#ffd04d] disabled:opacity-45"
            >
              {busy ? 'Working...' : 'Create Staff'}
            </button>
          </form>

          <form onSubmit={overrideScore} className="command-surface rounded-xl p-5 space-y-3">
            <h2 className="font-display text-base font-bold uppercase text-crimson">Audited Score Override</h2>
            <select name="teamId" className="command-inset w-full rounded-lg p-2.5 text-white">
              {teams.length === 0 && <option value="">No squads registered</option>}
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.team_code} — {t.team_name}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input name="roundId" type="number" min="1" max="5" defaultValue={1} className="command-inset rounded-lg p-2.5 text-white" />
              <input name="delta" type="number" step="0.5" placeholder="+/- Points" required className="command-inset rounded-lg p-2.5 text-white" />
            </div>
            <input name="reason" placeholder="Mandatory justification (min 5 chars)" required className="command-inset w-full rounded-lg p-2.5 text-white" />
            <button
              type="submit"
              disabled={busy || teams.length === 0}
              className="w-full rounded-lg bg-crimson py-2.5 font-mono font-bold uppercase text-white hover:bg-[#f03e52] disabled:opacity-45"
            >
              {busy ? 'Applying...' : 'Apply Override'}
            </button>
          </form>

          <form onSubmit={restoreTeam} className="command-surface rounded-xl p-5 space-y-3">
            <h2 className="font-display text-base font-bold uppercase text-multiverse">Multiverse Comeback Restore</h2>
            <select name="teamId" className="command-inset w-full rounded-lg p-2.5 text-white">
              {teams.length === 0 && <option value="">No squads registered</option>}
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.team_code} ({t.status})
                </option>
              ))}
            </select>
            <input name="roundId" type="number" min="1" max="5" defaultValue={4} className="command-inset w-full rounded-lg p-2.5 text-white" />
            <input name="reason" placeholder="Comeback reason (min 5 chars)" required className="command-inset w-full rounded-lg p-2.5 text-white" />
            <button
              type="submit"
              disabled={busy || teams.length === 0}
              className="w-full rounded-lg bg-multiverse py-2.5 font-mono font-bold uppercase text-[#04060B] disabled:opacity-45"
            >
              {busy ? 'Restoring...' : 'Restore Eligibility'}
            </button>
          </form>
        </div>

        {/* Staff Accounts Table with Individual Delete */}
        <section className="command-surface rounded-xl p-5 space-y-3">
          <h2 className="font-display text-lg font-bold uppercase text-avengergold">Staff Accounts ({staffList.length})</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slateborder font-mono text-slate-300">
                <tr>
                  <th className="py-2">Username</th>
                  <th>Display Name</th>
                  <th>Role</th>
                  <th>Status</th>
                  <th className="text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {staffList.map((s) => {
                  const isSelf = s.id === user?.userId;
                  return (
                    <tr key={s.id} className="border-b border-slateborder/50">
                      <td className="py-2.5 font-mono font-bold text-avengergold">{s.username}</td>
                      <td className="text-white">{s.display_name}</td>
                      <td className="font-mono text-slate-200">{s.role_code}</td>
                      <td className="font-mono text-latveria">{s.is_active ? 'ACTIVE' : 'DISABLED'}</td>
                      <td className="py-2 text-right">
                        {isSelf ? (
                          <span className="rounded border border-arcblue/50 bg-arcblue/15 px-2 py-0.5 font-mono text-[10px] font-bold text-[#E0F2FE]">
                            CURRENT SESSION
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setStaffToDelete({ id: s.id, username: s.username, role: s.role_code })}
                            className="inline-flex items-center gap-1 rounded border border-crimson/55 bg-crimson/15 px-2.5 py-1 font-mono text-[11px] font-bold text-[#FFE4E6] hover:bg-crimson hover:text-white"
                          >
                            <Trash2 className="h-3 w-3" /> Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Master Event Reset & Fresh-Start Wipe Center */}
        <section className="command-surface rounded-xl border-2 border-crimson/60 p-6 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slateborder pb-4">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-crimson/60 bg-crimson/20 text-[#FFE4E6]">
                <RotateCcw className="h-5 w-5" />
              </div>
              <div>
                <p className="font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-[#FECDD3]">
                  DANGER ZONE • FRESH START
                </p>
                <h2 className="font-display text-2xl font-extrabold uppercase text-white">
                  Event Data Wipe &amp; Factory Reset
                </h2>
                <p className="text-xs leading-relaxed text-slate-200">
                  Erase previously entered test squads, scores, submissions, Round 1–5 questions/options, dossiers, batches, and uploaded files so you can start the live event cleanly from <strong className="text-white">SETUP</strong>.
                </p>
              </div>
            </div>
          </div>

          <form onSubmit={handleResetEvent} className="space-y-4 text-xs">
            <div className="grid gap-3 md:grid-cols-2">
              <label
                className={`cursor-pointer rounded-xl border p-4 space-y-2 transition ${
                  resetMode === 'KEEP_STAFF'
                    ? 'border-latveria bg-latveria/15'
                    : 'border-slateborder bg-[#070A14] hover:border-slate-400'
                }`}
              >
                <div className="flex items-center gap-2 font-mono text-sm font-bold text-white">
                  <input
                    type="radio"
                    name="resetMode"
                    checked={resetMode === 'KEEP_STAFF'}
                    onChange={() => setResetMode('KEEP_STAFF')}
                  />
                  <span>Keep Admin, Judge &amp; Super Admin Accounts</span>
                </div>
                <p className="text-slate-200 leading-relaxed">
                  <strong>Keeps:</strong> All existing ADMIN, JUDGE, and SUPER_ADMIN logins active.<br />
                  <strong>Wipes:</strong> All Squads/TEAM users, Round 1–5 questions, options, dossiers, batches, submissions, scores, uploaded images/audio, audit test logs, and resets Event State to <strong>SETUP</strong>.
                </p>
              </label>

              <label
                className={`cursor-pointer rounded-xl border p-4 space-y-2 transition ${
                  resetMode === 'WIPE_EVERYTHING'
                    ? 'border-crimson bg-crimson/20'
                    : 'border-slateborder bg-[#070A14] hover:border-slate-400'
                }`}
              >
                <div className="flex items-center gap-2 font-mono text-sm font-bold text-white">
                  <input
                    type="radio"
                    name="resetMode"
                    checked={resetMode === 'WIPE_EVERYTHING'}
                    onChange={() => setResetMode('WIPE_EVERYTHING')}
                  />
                  <span>Wipe Everything (Full Reset)</span>
                </div>
                <p className="text-slate-200 leading-relaxed">
                  <strong>Wipes ALL Event Data + Staff Accounts:</strong> Erases everything above <em>plus</em> deletes Judge, Admin, and old Super Admin accounts cleanly for a zero-residue restart.
                </p>
              </label>
            </div>

            {resetMode === 'WIPE_EVERYTHING' && (
              <div className="command-inset rounded-xl border border-crimson/55 p-4 space-y-3">
                <p className="font-mono font-bold uppercase text-[#FECDD3]">Choose Account Handling for &ldquo;Wipe Everything&rdquo;:</p>
                <div className="space-y-2 text-slate-100">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="wipeStrategy"
                      checked={wipeStrategy === 'KEEP_ONLY_ME'}
                      onChange={() => setWipeStrategy('KEEP_ONLY_ME')}
                    />
                    <span>Delete all Admins, Judges &amp; other Super Admins — keep <strong>only my current login</strong> active so I stay signed in</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="radio"
                      name="wipeStrategy"
                      checked={wipeStrategy === 'CREATE_FRESH_ADMIN'}
                      onChange={() => setWipeStrategy('CREATE_FRESH_ADMIN')}
                    />
                    <span>Delete ALL accounts including mine and create 1 brand-new Super Admin account right now</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer text-[#FFE4E6]">
                    <input
                      type="radio"
                      name="wipeStrategy"
                      checked={wipeStrategy === 'NUKE_ZERO_USERS'}
                      onChange={() => setWipeStrategy('NUKE_ZERO_USERS')}
                    />
                    <span>Erase 100% of users (0 accounts left; recreate via CLI <code>npm run create-super-admin</code>)</span>
                  </label>
                </div>

                {wipeStrategy === 'CREATE_FRESH_ADMIN' && (
                  <div className="grid gap-2 pt-2 sm:grid-cols-3">
                    <input
                      required
                      minLength={3}
                      value={freshUsername}
                      onChange={(e) => setFreshUsername(e.target.value)}
                      placeholder="New Super Admin Username"
                      className="command-inset rounded-lg p-2.5 text-white"
                    />
                    <input
                      required
                      minLength={2}
                      value={freshDisplayName}
                      onChange={(e) => setFreshDisplayName(e.target.value)}
                      placeholder="New Display Name"
                      className="command-inset rounded-lg p-2.5 text-white"
                    />
                    <input
                      required
                      minLength={8}
                      type="password"
                      value={freshPassword}
                      onChange={(e) => setFreshPassword(e.target.value)}
                      placeholder="New Password (min 8 chars)"
                      className="command-inset rounded-lg p-2.5 text-white"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="grid gap-3 md:grid-cols-2">
              <div>
                <label className="mb-1 block font-mono font-bold text-slate-200">
                  Type exact confirmation phrase: <span className="text-avengergold">{expectedPhrase}</span>
                </label>
                <input
                  required
                  value={confirmPhrase}
                  onChange={(e) => setConfirmPhrase(e.target.value)}
                  placeholder={expectedPhrase}
                  className="command-inset w-full rounded-lg p-2.5 font-mono text-white"
                />
              </div>
              <div>
                <label className="mb-1 block font-mono font-bold text-slate-200">Audit Justification Reason</label>
                <input
                  required
                  minLength={5}
                  value={resetReason}
                  onChange={(e) => setResetReason(e.target.value)}
                  placeholder="e.g. Clearing dry-run test data before live auditorium launch"
                  className="command-inset w-full rounded-lg p-2.5 text-white"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={busy || confirmPhrase.trim().toUpperCase() !== expectedPhrase}
              className="inline-flex items-center gap-2 rounded-lg bg-crimson px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(229,36,59,0.3)] hover:bg-[#f03e52] disabled:opacity-45"
            >
              <AlertTriangle className="h-4 w-4" />
              {busy ? 'Resetting Event...' : resetMode === 'KEEP_STAFF' ? 'Reset Event Data & Keep Staff' : 'Execute Full Factory Wipe'}
            </button>
          </form>
        </section>

        <section className="command-surface rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold uppercase text-white">Immutable Hash-Chained Audit Log</h2>
            {auditData?.integrity && (
              <span className={`inline-flex items-center gap-1.5 font-mono text-xs ${auditData.integrity.valid ? 'text-latveria' : 'text-crimson'}`}>
                <CheckCircle2 className="h-4 w-4" />
                {auditData.integrity.valid ? `HASH CHAIN VERIFIED (${auditData.integrity.totalChecked} entries)` : 'CHAIN BROKEN'}
              </span>
            )}
          </div>
          <div className="max-h-96 overflow-y-auto space-y-1.5 font-mono text-xs">
            {auditData?.logs.map((l) => (
              <div key={l.id} className="command-inset rounded-lg px-3 py-2">
                <span className="text-avengergold">#{l.id} [{l.action_type}]</span>{' '}
                <span className="text-slate-200">by {l.actor_role}</span>{' '}
                {l.reason && <span className="text-[#FEF08A]">• &ldquo;{l.reason}&rdquo;</span>}{' '}
                <span className="text-slate-300">({l.entry_hash.slice(0, 12)}...)</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <ConfirmModal
        open={Boolean(staffToDelete)}
        tone="crimson"
        busy={busy}
        title={staffToDelete ? `Delete Staff "${staffToDelete.username}"?` : 'Delete Staff?'}
        description={
          staffToDelete
            ? `Permanently delete ${staffToDelete.role} account "${staffToDelete.username}"? Active sessions for this account will terminate immediately.`
            : ''
        }
        confirmLabel="Delete Staff Account"
        onConfirm={() => void confirmDeleteStaff()}
        onCancel={() => setStaffToDelete(null)}
      />
    </div>
  );
};
