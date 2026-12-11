import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';
import { useAuth } from '../../hooks/useAuth';

interface OnboardingStatus {
  onboardingCompleted: boolean;
  verificationStatus: 'NOT_SUBMITTED' | 'FAILED' | 'VERIFIED';
  verifiedAt: string | null;
  updatedAt: string | null;
  lastErrorCode: string | null;
  replacementCount: number;
  requiredModel: string;
  textModelMode?: 'COMPATIBLE' | 'STRICT';
  allowedTextModels?: string[];
  verifiedModel: string | null;
  keyVersion: number;
  imageGenerationVerified?: boolean;
  imageProvider?: 'cloudflare' | 'gemini' | 'auto';
  cloudflareConfigured?: boolean;
  cloudflareImageModel?: string;
  requiredImageModel?: string;
  imageModelMode?: 'COMPATIBLE' | 'STRICT';
  allowedImageModels?: string[];
  verifiedImageModel?: string | null;
  imageVerifiedAt?: string | null;
  lastImageErrorCode?: string | null;
  imageVerificationMessage?: string | null;
}

interface VerificationErrorDetails {
  upstreamStatus?: number;
  upstreamMessage?: string;
  attemptedModels?: string[];
  availableModels?: string[];
}

const GOOGLE_AI_STUDIO_URL = 'https://aistudio.google.com/app/apikey';

export const GeminiOnboardingPage: React.FC = () => {
  const { user, logout, refreshMe } = useAuth();
  const navigate = useNavigate();

  const [status, setStatus] = useState<OnboardingStatus | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState('');
  const [errorDetails, setErrorDetails] = useState<VerificationErrorDetails | null>(null);
  const [successMsg, setSuccessMsg] = useState('');
  const [reverifyBusy, setReverifyBusy] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const data = await apiRequest<OnboardingStatus>('/onboarding/gemini-status');
      setStatus(data);
    } catch {
      // handled gracefully via auth state
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleReverifyImage = async () => {
    if (reverifyBusy) return;
    setError('');
    setErrorDetails(null);
    setSuccessMsg('');
    setReverifyBusy(true);
    try {
      const res = await apiRequest<OnboardingStatus>('/onboarding/gemini-verify-image', { method: 'POST' });
      setStatus(res);
      await refreshMe();
      setSuccessMsg(`Round 1 image model verified (${res.verifiedImageModel || res.requiredImageModel})! Full Round 1 access unlocked.`);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setErrorDetails((err.details as VerificationErrorDetails) ?? null);
      } else {
        setError('Unable to re-verify image generation capability right now.');
      }
      await loadStatus();
    } finally {
      setReverifyBusy(false);
    }
  };

  const handleVerifyAndSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifying) return;
    setError('');
    setErrorDetails(null);
    setSuccessMsg('');

    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setError('Missing API key: please paste your Google Gemini API key from Google AI Studio.');
      return;
    }

    setVerifying(true);
    try {
      const res = await apiRequest<OnboardingStatus & { replaced?: boolean }>('/onboarding/gemini-key', {
        method: 'POST',
        body: JSON.stringify({ apiKey: trimmed }),
      });
      // Immediately scrub key from component memory and never store in browser storage
      setApiKeyInput('');
      setShowKey(false);
      setStatus(res);
      await refreshMe();

      const useCloudflareImages = res.imageProvider === 'cloudflare' || (res.imageProvider === 'auto' && !res.imageGenerationVerified);

      if (res.replaced) {
        setSuccessMsg(
          useCloudflareImages
            ? `Replacement Gemini key verified for AI Copilot (${res.verifiedModel}, Key v${res.keyVersion}). Round 1 images run on Cloudflare Workers AI.`
            : res.imageGenerationVerified
            ? `Replacement Gemini key verified for text (${res.verifiedModel}) and Round 1 image (${res.verifiedImageModel}) (Key v${res.keyVersion}).`
            : `Text model verified (${res.verifiedModel}, Key v${res.keyVersion}), but Round 1 image check (${res.requiredImageModel}) needs attention: ${res.imageVerificationMessage || res.lastImageErrorCode}`
        );
      } else if (useCloudflareImages || res.imageGenerationVerified) {
        setSuccessMsg(
          useCloudflareImages
            ? `Gemini clearance verified (${res.verifiedModel})! Round 1 images run on Cloudflare Workers AI. Entering Command Console...`
            : `Gemini text & Round 1 image access verified (${res.verifiedModel} + ${res.verifiedImageModel})! Entering Command Console...`
        );
        window.setTimeout(() => {
          navigate('/app', { replace: true });
        }, 900);
      } else {
        setSuccessMsg(
          `Core text model verified (${res.verifiedModel}), enabling dashboard access. Note: Round 1 image model (${res.requiredImageModel}) was not verified (${res.imageVerificationMessage || res.lastImageErrorCode}). Enable billing or submit an image-capable key before entering Round 1.`
        );
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        setErrorDetails((err.details as VerificationErrorDetails) ?? null);
      } else {
        setError('Verification service encountered an unexpected error. Please retry.');
      }
      await loadStatus();
    } finally {
      setVerifying(false);
    }
  };

  const isCompleted = Boolean(status?.onboardingCompleted ?? user?.apiOnboardingCompleted);
  const requiredModel = status?.requiredModel ?? 'gemini-2.5-flash-lite';

  return (
    <div className="command-grid-bg relative min-h-screen overflow-hidden text-[#F8FAFC]">
      <img
        src="/brand/doomsday-seal-bg.webp"
        alt=""
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 h-full w-full object-cover opacity-15 mix-blend-screen"
      />
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_top,_rgba(39,224,138,0.08)_0%,_rgba(5,7,13,0.94)_70%)]" />

      {/* Header */}
      <header className="relative z-10 border-b border-slateborder bg-[#090D1C]/95 backdrop-blur-md px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <img src="/brand/avengers-a-steel.webp" alt="Avengers Doomsday" className="h-9 w-auto" />
            <div>
              <div className="flex flex-wrap items-center gap-2">
                {user?.teamCode && (
                  <span className="rounded border border-avengergold/55 bg-avengergold/15 px-2 py-0.5 font-mono text-[11px] font-bold uppercase tracking-wider text-avengergold">
                    {user.teamCode}
                  </span>
                )}
                <span className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-200">
                  {user?.displayName || user?.teamName || user?.username}
                </span>
              </div>
              <p className="font-mono text-[11px] uppercase tracking-[0.22em] text-latveria">
                MANDATORY ARENA CLEARANCE • GEMINI 2.5 VERIFICATION
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-bold uppercase tracking-wider ${
                isCompleted
                  ? 'border-latveria/60 bg-latveria/15 text-[#A7F3D0]'
                  : 'border-amber-400/60 bg-amber-500/15 text-amber-200'
              }`}
            >
              {isCompleted ? <CheckCircle2 className="h-3.5 w-3.5" /> : <KeyRound className="h-3.5 w-3.5" />}
              {isCompleted ? 'API VERIFIED' : 'ONBOARDING REQUIRED'}
            </span>

            {isCompleted && (
              <Link
                to="/app"
                className="inline-flex items-center gap-1.5 rounded-lg bg-latveria px-3.5 py-1.5 font-mono text-xs font-bold text-[#04060B] hover:bg-emerald-400"
              >
                Enter Arena Console <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            )}

            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slateborder bg-[#070A14] px-3 py-1.5 font-mono text-xs font-semibold text-slate-100 transition hover:border-crimson hover:bg-crimson/15"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign Out
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="relative z-10 mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left Column: Core Gate + Key Submission */}
          <section className="command-surface rounded-2xl p-6 sm:p-8 lg:col-span-7 space-y-6">
            <div className="space-y-2 border-b border-slateborder pb-5">
              <div className="flex items-center gap-2.5">
                <img src="/brand/ruas-ai-club.png" alt="RUAS AI Club" className="h-7 w-auto object-contain" />
                <span className="font-mono text-[11px] font-bold uppercase tracking-[0.26em] text-avengergold">
                  STEP 01 • NEURAL CORE ACTIVATION
                </span>
              </div>
              <h1 className="font-display text-3xl font-extrabold uppercase tracking-wide text-white sm:text-4xl">
                POWER UP YOUR ACCESS
              </h1>
              <p className="text-sm leading-relaxed text-slate-200 sm:text-base">
                Google Gemini API access (<code className="rounded bg-[#070A14] px-1.5 py-0.5 font-mono text-xs text-arcblue">{requiredModel}</code>
                {status?.textModelMode !== 'STRICT' ? (
                  <> or compatible <code className="rounded bg-[#070A14] px-1.5 py-0.5 font-mono text-xs text-arcblue">gemini-3.5-flash-lite / 3.8</code></>
                ) : null}
                ) is <strong className="text-avengergold">mandatory</strong> for every participant before unlocking the Command Console or entering any event round.
              </p>
            </div>

            {/* Why Required + Encryption Notice */}
            <div className="grid gap-3 sm:grid-cols-2 text-xs">
              <div className="command-inset rounded-xl p-4 space-y-1.5">
                <p className="flex items-center gap-1.5 font-mono font-bold uppercase tracking-wider text-arcblue">
                  <Sparkles className="h-3.5 w-3.5" /> Why This Key Is Required
                </p>
                <p className="leading-relaxed text-slate-300">
                  Live AI interrogation &amp; challenge nodes run on Gemini 2.5. Verifying your own key ensures your squad gets dedicated, unthrottled AI capacity during live rounds.
                </p>
              </div>
              <div className="command-inset rounded-xl p-4 space-y-1.5">
                <p className="flex items-center gap-1.5 font-mono font-bold uppercase tracking-wider text-latveria">
                  <ShieldCheck className="h-3.5 w-3.5" /> Encrypted Zero-Exposure Vault
                </p>
                <p className="leading-relaxed text-slate-300">
                  Your key is validated directly on our server, encrypted at rest with <strong className="text-white">AES-256-GCM</strong>, never saved in browser storage, and never visible to admins, judges, or other squads.
                </p>
              </div>
            </div>

            {/* Current Verification Status Card (if already verified or failed earlier) */}
            {status && (status.onboardingCompleted || status.verificationStatus === 'FAILED') && (
              <div
                className={`rounded-xl border p-4 text-xs ${
                  status.onboardingCompleted
                    ? 'border-latveria/55 bg-latveria/10 text-emerald-100'
                    : 'border-amber-500/50 bg-amber-500/10 text-amber-100'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                  <span className="font-bold">
                    STATUS: {status.verificationStatus}
                    {status.verifiedModel ? ` • ${status.verifiedModel}` : ''}
                    {status.keyVersion > 0 ? ` • Key v${status.keyVersion}` : ''}
                  </span>
                  {status.verifiedAt && (
                    <span className="text-[11px] opacity-85">
                      Verified: {new Date(status.verifiedAt).toLocaleString()}
                    </span>
                  )}
                </div>
                {status.onboardingCompleted && (
                  <p className="mt-1.5 text-slate-200">
                    Your Gemini 2.5 clearance is active. You can enter the arena anytime or submit a new key below to safely replace your stored key.
                  </p>
                )}
                {status.onboardingCompleted && (
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#070A14]/70 px-3 py-2">
                    {status.imageProvider === 'cloudflare' ? (
                      <span className="font-mono text-[11px]">
                        ROUND 1 IMAGE ENGINE ({status.cloudflareImageModel || '@cf/black-forest-labs/flux-1-schnell'}):{' '}
                        {status.cloudflareConfigured !== false ? (
                          <strong className="text-latveria">CLOUDFLARE WORKERS AI (READY)</strong>
                        ) : (
                          <strong className="text-amber-300">CLOUDFLARE SETUP PENDING (ADMIN CMS CREDENTIALS NEEDED)</strong>
                        )}
                      </span>
                    ) : (
                      <>
                        <span className="font-mono text-[11px]">
                          ROUND 1 IMAGE MODEL ({status.requiredImageModel || 'gemini-2.5-flash-image'}):{' '}
                          <strong className={status.imageGenerationVerified ? 'text-latveria' : 'text-amber-300'}>
                            {status.imageGenerationVerified ? 'VERIFIED' : status.lastImageErrorCode || 'UNVERIFIED'}
                          </strong>
                        </span>
                        {!status.imageGenerationVerified && (
                          <button
                            type="button"
                            disabled={reverifyBusy}
                            onClick={() => void handleReverifyImage()}
                            className="rounded border border-avengergold/60 bg-avengergold/15 px-2.5 py-1 font-mono text-[11px] font-bold text-avengergold hover:bg-avengergold hover:text-[#04060B] disabled:opacity-60"
                          >
                            {reverifyBusy ? 'Testing Image Output...' : 'Re-Verify Image Access'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Form */}
            <form onSubmit={handleVerifyAndSubmit} className="space-y-4">
              <div>
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="gemini-api-key-input"
                    className="font-mono text-xs font-bold uppercase tracking-wider text-slate-100"
                  >
                    Google Gemini 2.5 API Key
                  </label>
                  <a
                    href={GOOGLE_AI_STUDIO_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-arcblue hover:text-white underline underline-offset-4"
                  >
                    Get key at Google AI Studio <ExternalLink className="h-3 w-3" />
                  </a>
                </div>

                <div className="relative">
                  <input
                    id="gemini-api-key-input"
                    name="geminiApiKey"
                    type={showKey ? 'text' : 'password'}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    value={apiKeyInput}
                    onChange={(e) => setApiKeyInput(e.target.value)}
                    placeholder="Paste your Gemini 2.5 API key (e.g. AIzaSy...)"
                    disabled={verifying}
                    className="command-inset w-full rounded-xl py-3.5 pl-4 pr-12 font-mono text-sm text-white transition focus:border-avengergold focus:outline-none disabled:opacity-60"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label={showKey ? 'Hide API key' : 'Show API key'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-slate-300 transition hover:bg-slatecard hover:text-white"
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-crimson bg-crimson/20 px-4 py-3 text-sm text-[#FFE4E6]"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-crimson" />
                  <div className="space-y-1.5 min-w-0">
                    <p className="font-semibold">{error}</p>
                    {errorDetails?.upstreamMessage && (
                      <p className="rounded bg-black/35 px-2.5 py-1.5 font-mono text-[11px] text-red-100 break-words">
                        Upstream (HTTP {errorDetails.upstreamStatus ?? 'ERR'}): {errorDetails.upstreamMessage}
                      </p>
                    )}
                    {Array.isArray(errorDetails?.attemptedModels) && errorDetails.attemptedModels.length > 0 && (
                      <p className="font-mono text-[11px] text-red-200/90">
                        Models checked: {errorDetails.attemptedModels.join(', ')}
                      </p>
                    )}
                    {Array.isArray(errorDetails?.availableModels) && errorDetails.availableModels.length > 0 && (
                      <p className="font-mono text-[11px] text-amber-200">
                        Models enabled on this key: {errorDetails.availableModels.join(', ')}
                      </p>
                    )}
                    <p className="mt-0.5 text-xs text-red-200/90">
                      You can fix or generate a new key and retry immediately without logging in again.
                    </p>
                  </div>
                </div>
              )}

              {successMsg && (
                <div
                  role="status"
                  className="flex items-center gap-2.5 rounded-xl border border-latveria bg-latveria/20 px-4 py-3 text-sm font-semibold text-[#ECFDF5]"
                >
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-latveria" />
                  <span>{successMsg}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="submit"
                  disabled={verifying}
                  className="inline-flex flex-1 min-w-[220px] items-center justify-center gap-2 rounded-xl bg-avengergold px-6 py-3.5 font-display text-base font-extrabold uppercase tracking-wider text-[#04060B] shadow-[0_0_26px_rgba(255,194,26,0.28)] transition hover:bg-[#ffd04d] disabled:opacity-60"
                >
                  {verifying ? (
                    <>
                      <Loader2 className="h-5 w-5 animate-spin" />
                      Verifying with Gemini 2.5...
                    </>
                  ) : isCompleted ? (
                    <>
                      <RefreshCw className="h-4 w-4" />
                      Replace &amp; Verify API Key
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-5 w-5" />
                      Submit and Verify Key
                    </>
                  )}
                </button>

                {isCompleted && (
                  <Link
                    to="/app"
                    className="inline-flex items-center justify-center gap-2 rounded-xl border border-latveria bg-latveria/15 px-5 py-3.5 font-display text-sm font-extrabold uppercase tracking-wider text-[#D1FAE5] hover:bg-latveria hover:text-[#04060B]"
                  >
                    Go to Dashboard <ArrowRight className="h-4 w-4" />
                  </Link>
                )}
              </div>
            </form>
          </section>

          {/* Right Column: Basic Instruction Manual for Google AI Studio */}
          <aside className="command-surface rounded-2xl p-6 sm:p-7 lg:col-span-5 space-y-5">
            <div className="border-b border-slateborder pb-4 space-y-1">
              <p className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-[0.22em] text-arcblue">
                <BookOpen className="h-3.5 w-3.5" /> QUICK START MANUAL
              </p>
              <h2 className="font-display text-xl font-extrabold uppercase tracking-wide text-white">
                How to Generate Your Gemini 2.5 API Key
              </h2>
              <p className="text-xs text-slate-300">
                First time creating a key? Follow these 4 steps (~30 seconds, free on Google AI Studio):
              </p>
            </div>

            <ol className="space-y-3 text-xs leading-relaxed text-slate-200">
              <li className="command-inset rounded-xl p-3.5 flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-avengergold/20 font-mono font-bold text-avengergold border border-avengergold/40">
                  1
                </span>
                <div>
                  <p className="font-semibold text-white">Open Google AI Studio</p>
                  <p className="mt-0.5 text-slate-300">
                    Click the button below to open <span className="font-mono text-arcblue">aistudio.google.com/app/apikey</span> and sign in with your personal Google account (use a personal Gmail if a college Workspace account blocks AI Studio).
                  </p>
                </div>
              </li>

              <li className="command-inset rounded-xl p-3.5 flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-avengergold/20 font-mono font-bold text-avengergold border border-avengergold/40">
                  2
                </span>
                <div>
                  <p className="font-semibold text-white">Click &ldquo;Create API key&rdquo;</p>
                  <p className="mt-0.5 text-slate-300">
                    Accept the Terms of Service if prompted, click <strong className="text-white">Create API key</strong> in the top-right, and select <strong className="text-white">Create API key in new project</strong> (or pick an existing project).
                  </p>
                </div>
              </li>

              <li className="command-inset rounded-xl p-3.5 flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-avengergold/20 font-mono font-bold text-avengergold border border-avengergold/40">
                  3
                </span>
                <div>
                  <p className="font-semibold text-white">Copy the Generated Key</p>
                  <p className="mt-0.5 text-slate-300">
                    Click the <strong className="text-white">Copy</strong> button next to your new key (it looks like <code className="text-latveria">AIzaSy...</code>). Do not share it with other squads.
                  </p>
                </div>
              </li>

              <li className="command-inset rounded-xl p-3.5 flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-avengergold/20 font-mono font-bold text-avengergold border border-avengergold/40">
                  4
                </span>
                <div>
                  <p className="font-semibold text-white">Paste &amp; Verify Here</p>
                  <p className="mt-0.5 text-slate-300">
                    Paste the key into the form on the left and click <strong className="text-avengergold">Submit and Verify Key</strong>. We validate live access to <code className="text-arcblue">{requiredModel}</code> before unlocking your dashboard.
                  </p>
                </div>
              </li>
            </ol>

            <a
              href={GOOGLE_AI_STUDIO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-arcblue/60 bg-arcblue/15 px-4 py-3 font-mono text-xs font-bold uppercase tracking-wider text-[#E0F2FE] transition hover:bg-arcblue hover:text-[#04060B]"
            >
              Open Google AI Studio API Keys <ExternalLink className="h-4 w-4" />
            </a>

            <div className="rounded-xl border border-slateborder/70 bg-[#070A14] p-3.5 text-[11px] leading-relaxed text-slate-300 space-y-1">
              <p className="font-mono font-bold uppercase text-amber-300">Troubleshooting Tips</p>
              <p>• <strong>Quota exhausted?</strong> Create a new API key inside a fresh project in Google AI Studio.</p>
              <p>• <strong>Key restricted?</strong> Ensure the key has no HTTP referrer/IP block and allows the Generative Language API.</p>
              <p>• <strong>Access blocked on school email?</strong> Switch to a personal <code className="text-white">@gmail.com</code> account in Google AI Studio.</p>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
};
