import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff, Monitor, ShieldCheck } from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { ApiError } from '../api/httpClient';

export const LoginPage: React.FC = () => {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const user = await login(username, password);
      if (user.role === 'SUPER_ADMIN') navigate('/super-admin');
      else if (user.role === 'ADMIN') navigate('/admin');
      else if (user.role === 'JUDGE') navigate('/judge');
      else if (!user.apiOnboardingCompleted) navigate('/onboarding/gemini');
      else navigate('/app');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="command-grid-bg relative flex min-h-screen items-center justify-center overflow-hidden px-4 py-8">
      {/* Controlled atmospheric backdrop matching official Doomsday slide motif */}
      <img
        src="/brand/doomsday-seal-bg.webp"
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 mix-blend-screen"
      />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,_rgba(5,7,13,0.45)_0%,_rgba(5,7,13,0.92)_75%)]" />

      <div className="relative z-10 w-full max-w-4xl">
        <div className="command-surface grid overflow-hidden rounded-2xl md:grid-cols-12">
          {/* Left Event Identity Panel */}
          <div className="relative flex flex-col justify-between border-b border-slateborder bg-[#070B16]/90 p-5 sm:p-8 md:col-span-5 md:border-b-0 md:border-r">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <img src="/brand/ruas-ai-club.png" alt="RUAS AI Club" className="h-9 sm:h-10 w-auto object-contain" />
                <div className="h-7 w-px bg-slateborder" />
                <img src="/brand/ruas-crest.png" alt="Ramaiah University" className="h-8 sm:h-9 w-auto object-contain" />
              </div>

              <div className="pt-1">
                <img
                  src="/brand/doomsday-wordmark.webp"
                  alt="Avengers: Doomsday"
                  className="w-full max-w-[230px] sm:max-w-[260px] object-contain drop-shadow-[0_6px_22px_rgba(39,224,138,0.22)]"
                />
                <p className="mt-2.5 font-mono text-[11px] font-bold uppercase tracking-[0.28em] text-latveria">
                  THE MULTIVERSE SHOWDOWN
                </p>
              </div>

              <p className="hidden sm:block text-sm leading-relaxed text-slate-200">
                Doom has hijacked the Multiverse core. Enter your squad terminal to compete across five escalating rounds of AI synthesis, interrogation, forensics, pitching, and tactical strategy.
              </p>
            </div>

            <div className="mt-5 hidden sm:grid grid-cols-3 gap-2 border-t border-slateborder pt-5 text-center font-mono">
              <div className="rounded-lg border border-slateborder bg-[#0E1428] px-2 py-2">
                <p className="text-lg font-bold text-avengergold">5</p>
                <p className="text-[10px] uppercase tracking-wider text-slate-300">Rounds</p>
              </div>
              <div className="rounded-lg border border-slateborder bg-[#0E1428] px-2 py-2">
                <p className="text-lg font-bold text-latveria">LIVE</p>
                <p className="text-[10px] uppercase tracking-wider text-slate-300">Arena Sync</p>
              </div>
              <div className="rounded-lg border border-slateborder bg-[#0E1428] px-2 py-2">
                <p className="text-lg font-bold text-crimson">1</p>
                <p className="text-[10px] uppercase tracking-wider text-slate-300">Champion</p>
              </div>
            </div>
          </div>

          {/* Right Tactical Auth Form */}
          <div className="flex flex-col justify-center p-5 sm:p-9 md:col-span-7">
            <div className="mb-6 flex items-center gap-3">
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-avengergold/50 bg-[#070A14]">
                <img src="/brand/avengers-a-steel.webp" alt="Avengers crest" className="h-7 w-auto" />
              </div>
              <div>
                <p className="font-mono text-[11px] font-bold uppercase tracking-[0.24em] text-avengergold">
                  SQUAD &amp; OPERATOR ACCESS
                </p>
                <h1 className="font-display text-2xl font-extrabold uppercase tracking-wide text-white sm:text-3xl">
                  Command Console Sign In
                </h1>
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="login-username"
                  className="mb-1.5 block font-mono text-xs font-semibold uppercase tracking-wider text-slate-200"
                >
                  Squad / Operator ID
                </label>
                <input
                  id="login-username"
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="e.g. doom01"
                  className="command-inset w-full rounded-lg px-4 py-3 text-base text-white transition focus:border-avengergold focus:outline-none"
                />
              </div>

              <div>
                <label
                  htmlFor="login-password"
                  className="mb-1.5 block font-mono text-xs font-semibold uppercase tracking-wider text-slate-200"
                >
                  Access Passcode
                </label>
                <div className="relative">
                  <input
                    id="login-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter squad passcode"
                    className="command-inset w-full rounded-lg py-3 pl-4 pr-11 text-base text-white transition focus:border-avengergold focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? 'Hide passcode' : 'Show passcode'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded p-1 text-slate-300 transition hover:text-white"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="rounded-lg border border-crimson bg-crimson/20 px-4 py-2.5 text-sm font-medium text-[#FFE4E6]"
                >
                  {error}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-avengergold px-5 py-3 font-display text-base font-extrabold uppercase tracking-wider text-[#04060B] shadow-[0_0_24px_rgba(255,194,26,0.28)] transition hover:bg-[#ffd04d] disabled:opacity-50"
              >
                <ShieldCheck className="h-5 w-5" />
                {submitting ? 'Verifying Credentials...' : 'Enter Arena'}
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-slateborder pt-4 text-xs">
              <span className="font-mono text-slate-300">Public hall stream active</span>
              <a
                href="/display"
                className="inline-flex items-center gap-1.5 rounded-md border border-arcblue/40 bg-arcblue/10 px-3 py-1 font-mono font-semibold text-[#BAE6FD] transition hover:border-arcblue hover:text-white"
              >
                <Monitor className="h-3.5 w-3.5" /> Open Projector /display
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
