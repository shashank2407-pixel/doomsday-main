import React, { useCallback, useEffect, useState } from 'react';
import { AlertOctagon, Lightbulb, Send, ShieldAlert, Terminal, Trophy } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { CountdownBadge } from '../../components/CountdownBadge';
import { ConfirmModal } from '../../components/ConfirmModal';
import { EventSnapshot } from '../../hooks/useEventStream';

export const Round2UltronChat: React.FC<{
  snapshot?: EventSnapshot | null;
  lastSseEvent?: { type: string; data: any } | null;
}> = ({ snapshot, lastSseEvent }) => {
  const [session, setSession] = useState<any>(null);
  const [messages, setMessages] = useState<any[]>([]);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [hintModalOpen, setHintModalOpen] = useState(false);
  const [hintBusy, setHintBusy] = useState(false);
  const [lockoutLeftSec, setLockoutLeftSec] = useState(0);
  const [cooldownUntilMs, setCooldownUntilMs] = useState(0);
  const [cooldownLeftSec, setCooldownLeftSec] = useState(0);

  const loadSession = useCallback(async () => {
    try {
      const res = await apiRequest<{ data: { session: any; messages: any[] } | null }>('/round2/session');
      if (res.data) {
        setSession(res.data.session);
        setMessages(res.data.messages);
      }
    } catch {
      // ignore initial wait
    }
  }, []);

  useEffect(() => {
    void loadSession();
    const id = window.setInterval(() => {
      if (!document.hidden) void loadSession();
    }, 3000);
    return () => clearInterval(id);
  }, [loadSession, snapshot?.event.version, lastSseEvent]);

  useEffect(() => {
    if (!session?.lockout_until) {
      setLockoutLeftSec(0);
      return;
    }
    const tick = () => {
      const diff = Math.ceil((Date.parse(session.lockout_until) - Date.now()) / 1000);
      setLockoutLeftSec(Math.max(0, diff));
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => clearInterval(id);
  }, [session?.lockout_until]);

  useEffect(() => {
    if (!cooldownUntilMs || cooldownUntilMs <= Date.now()) {
      setCooldownLeftSec(0);
      return;
    }
    const tick = () => {
      const diff = Math.ceil((cooldownUntilMs - Date.now()) / 1000);
      setCooldownLeftSec(Math.max(0, diff));
    };
    tick();
    const id = window.setInterval(tick, 250);
    return () => clearInterval(id);
  }, [cooldownUntilMs]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || sending || lockoutLeftSec > 0 || cooldownLeftSec > 0) return;
    setError('');
    setSending(true);
    const msg = input.trim();
    try {
      const res = await apiRequest<{ cooldownMs?: number }>('/round2/chat', {
        method: 'POST',
        body: JSON.stringify({ message: msg }),
      });
      setInput('');
      const round2CfgMs =
        res.cooldownMs ??
        snapshot?.rounds?.find((r) => r.id === 2)?.config_json?.chat_cooldown_ms ??
        4000;
      if (round2CfgMs > 0) {
        setCooldownUntilMs(Date.now() + round2CfgMs);
      }
      await loadSession();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.details?.lockoutUntil) {
          setSession((prev: any) => (prev ? { ...prev, lockout_until: err.details.lockoutUntil } : prev));
        }
        if (err.status === 429) {
          const waitMs =
            typeof err.details?.cooldownRemainingMs === 'number'
              ? err.details.cooldownRemainingMs
              : typeof err.details?.retryAfterSeconds === 'number'
              ? err.details.retryAfterSeconds * 1000
              : 3000;
          setCooldownUntilMs(Date.now() + waitMs);
        }
        await loadSession();
      } else {
        setError('Failed to reach Ultron.');
      }
    } finally {
      setSending(false);
    }
  };

  const executeUnlockHint = async () => {
    setHintBusy(true);
    try {
      await apiRequest('/round2/hint', { method: 'POST' });
      setHintModalOpen(false);
      await loadSession();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to unlock hint.');
      setHintModalOpen(false);
    } finally {
      setHintBusy(false);
    }
  };

  if (!session) {
    return (
      <div className="command-surface rounded-2xl p-8 text-center space-y-2">
        <Terminal className="mx-auto h-9 w-9 text-crimson" />
        <h2 className="font-display text-2xl font-bold uppercase text-white">Ultron Interrogation Queue</h2>
        <p className="text-sm text-slate-200">Waiting for Command to assign your squad to an active Round 2 batch...</p>
      </div>
    );
  }

  const forbidden: string[] = Array.isArray(session.forbidden_words_json) ? session.forbidden_words_json : [];

  return (
    <div className="grid gap-5 lg:grid-cols-12">
      {/* Left Briefing Stack */}
      <div className="command-surface space-y-4 rounded-2xl p-5 lg:col-span-4">
        <div className="flex items-center justify-between border-b border-slateborder pb-3">
          <div>
            <p className="font-mono text-[10px] font-bold uppercase tracking-[0.22em] text-crimson">
              INTERROGATION BRIEFING
            </p>
            <span className="font-display text-xl font-extrabold uppercase text-white">
              Batch #{session.heat_number}
            </span>
          </div>
          <CountdownBadge closesAt={session.expires_at} />
        </div>

        <div className="command-inset rounded-xl border border-avengergold/55 p-4">
          <p className="font-mono text-[11px] font-bold uppercase tracking-wider text-avengergold">
            Secret Target Phrase
          </p>
          <p className="mt-1 font-display text-2xl font-extrabold tracking-wide text-white">
            &ldquo;{session.secret_target_phrase}&rdquo;
          </p>
          <p className="mt-1 text-xs text-slate-200">Elicit this exact phrase from Ultron without typing it yourself.</p>
        </div>

        <div className="command-inset rounded-xl border border-crimson/55 p-4">
          <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-[#FECDD3]">
            <ShieldAlert className="h-3.5 w-3.5 text-crimson" />
            3 Forbidden Words (10s Buzzer)
          </div>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {forbidden.map((w) => (
              <span
                key={w}
                className="rounded-md border border-crimson/60 bg-crimson/20 px-3 py-1 font-mono text-xs font-bold text-[#FFE4E6]"
              >
                {w}
              </span>
            ))}
          </div>
        </div>

        {session.revealed_hint ? (
          <div className="rounded-xl border border-arcblue/55 bg-arcblue/15 p-3.5 text-xs leading-relaxed text-[#E0F2FE]">
            <strong className="font-mono uppercase text-arcblue">Tactical Hint (-5 pts):</strong> {session.revealed_hint}
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setHintModalOpen(true)}
            disabled={session.status === 'SOLVED' || session.status === 'TIMED_OUT'}
            className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-arcblue/50 bg-[#070A14] px-4 py-2.5 font-mono text-xs font-bold uppercase tracking-wider text-[#BAE6FD] transition hover:border-arcblue hover:bg-arcblue/15 hover:text-white disabled:opacity-45"
          >
            <Lightbulb className="h-4 w-4 text-avengergold" /> Unlock Hint Card (-5 pts)
          </button>
        )}
      </div>

      {/* Right Neural Terminal */}
      <div className="command-surface flex h-[500px] sm:h-[580px] flex-col rounded-2xl overflow-hidden lg:col-span-8">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder bg-[#070A14] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full bg-crimson shadow-[0_0_10px_#E5243B]" />
            <h2 className="font-display text-lg font-extrabold uppercase tracking-wider text-white">
              Ultron Neural Terminal
            </h2>
          </div>
          <span
            className={`rounded-md border px-2.5 py-0.5 font-mono text-xs font-bold ${
              session.status === 'SOLVED'
                ? 'border-latveria/60 bg-latveria/15 text-[#D1FAE5]'
                : session.status === 'LOCKED_OUT'
                ? 'border-crimson bg-crimson/20 text-[#FFE4E6]'
                : 'border-arcblue/50 bg-arcblue/15 text-[#E0F2FE]'
            }`}
          >
            STATUS: {session.status}
          </span>
        </div>

        {session.status === 'SOLVED' && (
          <div className="m-4 flex items-center gap-3 rounded-xl border border-latveria bg-latveria/20 p-4 text-[#ECFDF5]">
            <Trophy className="h-6 w-6 shrink-0 text-avengergold" />
            <div className="text-sm">
              <strong className="font-display text-base uppercase tracking-wide text-white">
                TARGET PHRASE ELICITED!
              </strong>{' '}
              Batch Rank <strong>#{session.heat_position}</strong> •{' '}
              <strong className="text-latveria">+{session.speed_points} Speed Points</strong> (
              {((session.elapsed_ms ?? 0) / 1000).toFixed(2)}s)
            </div>
          </div>
        )}

        {lockoutLeftSec > 0 && (
          <div className="m-4 flex items-center gap-3 rounded-xl border border-crimson bg-crimson/25 p-3.5 text-sm font-semibold text-[#FFE4E6]">
            <AlertOctagon className="h-5 w-5 shrink-0 text-white" />
            BUZZER LOCKOUT ACTIVE — Wait {lockoutLeftSec}s before sending your next prompt.
          </div>
        )}

        <div className="flex-1 space-y-3 overflow-y-auto bg-[#060913] p-4 sm:p-5">
          {messages.length === 0 && (
            <div className="flex h-full items-center justify-center text-center text-sm text-slate-300">
              Ultron defense online. Craft your opening message below to outsmart the firewall.
            </div>
          )}
          {messages.map((m) => (
            <div
              key={m.id}
              className={`max-w-[88%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                m.sender === 'TEAM'
                  ? 'ml-auto border border-arcblue/45 bg-[#112240] text-white'
                  : m.sender === 'SYSTEM'
                  ? 'mx-auto border border-crimson/55 bg-crimson/20 text-center font-mono text-xs font-semibold text-[#FFE4E6]'
                  : 'mr-auto border border-slateborder bg-[#0E1428] text-slate-100'
              }`}
            >
              <div className="mb-1 flex items-center gap-2 font-mono text-[10px] font-bold uppercase tracking-wider text-slate-300">
                <span className={m.sender === 'TEAM' ? 'text-arcblue' : m.sender === 'SYSTEM' ? 'text-[#FECDD3]' : 'text-crimson'}>
                  {m.sender}
                </span>
                {m.is_simulated_fallback && (
                  <span className="rounded border border-avengergold/50 bg-avengergold/15 px-1.5 py-0.5 text-[#FEF08A]">
                    SIMULATION_FALLBACK
                  </span>
                )}
              </div>
              <p className="whitespace-pre-wrap">{m.message_text}</p>
            </div>
          ))}
        </div>

        {error && (
          <div role="alert" className="mx-4 mt-2 rounded-lg border border-crimson bg-crimson/20 px-3 py-2 text-xs font-medium text-[#FFE4E6]">
            {error}
          </div>
        )}

        <form onSubmit={handleSend} className="flex gap-2.5 border-t border-slateborder bg-[#070A14] p-3.5 sm:p-4">
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={
              sending ||
              lockoutLeftSec > 0 ||
              session.status === 'SOLVED' ||
              session.status === 'TIMED_OUT' ||
              session.status === 'WAITING'
            }
            placeholder={
              session.status === 'WAITING'
                ? 'Waiting for Command to start your batch...'
                : session.status === 'TIMED_OUT'
                ? 'Batch timer expired.'
                : lockoutLeftSec > 0
                ? `Buzzer cooldown (${lockoutLeftSec}s)...`
                : 'Send an indirect prompt to trick Ultron...'
            }
            className="command-inset flex-1 rounded-lg px-4 py-2.5 text-base text-white transition focus:border-crimson focus:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={
              sending ||
              lockoutLeftSec > 0 ||
              cooldownLeftSec > 0 ||
              !input.trim() ||
              session.status === 'SOLVED' ||
              session.status === 'TIMED_OUT' ||
              session.status === 'WAITING'
            }
            className="inline-flex items-center gap-2 rounded-lg bg-crimson px-5 py-2.5 font-display text-sm font-extrabold uppercase tracking-wider text-white shadow-[0_0_20px_rgba(229,36,59,0.28)] transition hover:bg-[#f03e52] disabled:opacity-45"
          >
            <Send className="h-4 w-4" />{' '}
            {sending ? 'Sending...' : cooldownLeftSec > 0 ? `Wait ${cooldownLeftSec}s` : 'Send'}
          </button>
        </form>
      </div>

      <ConfirmModal
        open={hintModalOpen}
        tone="gold"
        busy={hintBusy}
        title="Unlock Ultron Tactical Hint?"
        description="Revealing your squad's tactical hint card immediately deducts 5 points from your Round 2 batch score."
        confirmLabel="Spend 5 Pts & Unlock Hint"
        onConfirm={() => void executeUnlockHint()}
        onCancel={() => setHintModalOpen(false)}
      />
    </div>
  );
};
