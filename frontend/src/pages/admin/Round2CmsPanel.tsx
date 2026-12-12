import React, { useCallback, useEffect, useState } from 'react';
import { Eye, Lock, Save, Settings, ShieldAlert, X } from 'lucide-react';
import { apiRequest, ApiError } from '../../api/httpClient';

interface Round2BreachStage {
  id: string;
  challengeOrder: number;
  title: string;
  stageLabel: string;
  difficultyLevel: number;
  maxPoints: number;
  initialBrief: string;
  breachTargetPhrase: string;
  breachForbiddenWords: string[];
  breachHint: string;
}

interface Round2Settings {
  mode: 'ULTRON_BREACH_ONLY';
  challengeCount: number;
  maxTotalScore: number;
  published: boolean;
  durationSeconds: number;
}

export const Round2CmsPanel: React.FC<{
  onNotice: (msg: string) => void;
  onError: (err: string) => void;
}> = ({ onNotice, onError }) => {
  const [settings, setSettings] = useState<Round2Settings | null>(null);
  const [challenges, setChallenges] = useState<Round2BreachStage[]>([]);
  const [policyNote, setPolicyNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [previewData, setPreviewData] = useState<any | null>(null);

  const loadConfig = useCallback(async () => {
    try {
      const res = await apiRequest<{
        settings: Round2Settings;
        challenges: Round2BreachStage[];
        hardcodedPolicyNote: string;
      }>('/admin/round2/cms');
      setSettings(res.settings);
      setChallenges(res.challenges);
      setPolicyNote(res.hardcodedPolicyNote);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Failed to load Round 2 settings.');
    }
  }, [onError]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  if (!settings) {
    return (
      <div className="rounded-lg border border-slateborder bg-slatecard p-5 text-xs text-slate-300">
        Loading Round 2 Ultron Breach configuration...
      </div>
    );
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const res = await apiRequest<{ settings: Round2Settings; challenges: Round2BreachStage[] }>('/admin/round2/cms', {
        method: 'PUT',
        body: JSON.stringify({
          durationSeconds: settings.durationSeconds,
          published: settings.published,
        }),
      });
      setSettings(res.settings);
      setChallenges(res.challenges);
      onNotice(
        `Saved Round 2 Live Ultron Breach settings (${Math.round(res.settings.durationSeconds / 60)}m continuous window, 6 hardcoded phrases).`
      );
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Round 2 CMS save rejected.');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenPreview = async () => {
    try {
      const res = await apiRequest<{ preview: any }>('/admin/round2/cms/preview');
      setPreviewData(res.preview);
    } catch (err) {
      onError(err instanceof ApiError ? err.message : 'Unable to load preview.');
    }
  };

  return (
    <form onSubmit={handleSave} className="rounded-lg border border-crimson/55 bg-slatecard p-5 space-y-5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-display text-sm font-bold text-crimson">
            <Settings className="h-4 w-4" /> Round 2 — Live Ultron Breach (6 Hardcoded Phrases)
          </h3>
          <p className="text-slate-300 mt-0.5">{policyNote}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleOpenPreview()}
            className="inline-flex items-center gap-1.5 rounded border border-arcblue/65 bg-arcblue/15 px-3 py-1.5 font-mono font-bold text-sky-200 hover:bg-arcblue/25"
          >
            <Eye className="h-3.5 w-3.5" /> Preview Breach Gauntlet
          </button>
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded bg-avengergold px-4 py-1.5 font-mono font-bold text-obsidian hover:bg-amber-300 disabled:opacity-50"
          >
            <Save className="h-3.5 w-3.5" /> {saving ? 'Saving...' : 'Save Window Config'}
          </button>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-3 rounded border border-slateborder bg-obsidian p-3.5">
        <label className="space-y-1">
          <span className="font-mono text-[11px] text-slate-300">Continuous Round Duration (sec)</span>
          <input
            type="number"
            min={180}
            max={7200}
            value={settings.durationSeconds}
            onChange={(e) => setSettings((s) => (s ? { ...s, durationSeconds: Number(e.target.value || 1800) } : s))}
            className="w-full rounded border border-slateborder bg-slatecard p-2 text-white"
          />
          <p className="font-mono text-[10px] text-slate-400">Default: 1800s (30 minutes continuous)</p>
        </label>

        <div className="space-y-1">
          <span className="font-mono text-[11px] text-slate-300">Hardcoded Gauntlet Matrix</span>
          <div className="rounded border border-slateborder bg-slatecard px-3 py-2 font-mono text-white">
            6 Phrases • 3 Forbidden Words Each • {settings.maxTotalScore} Pts Max
          </div>
        </div>

        <label className="flex items-center gap-2 pt-5 cursor-pointer text-avengergold font-mono text-[11px] font-bold">
          <input
            type="checkbox"
            checked={settings.published}
            onChange={(e) => setSettings((s) => (s ? { ...s, published: e.target.checked } : s))}
          />
          Publish &amp; Allow Activation
        </label>
      </div>

      {/* Authoritative Hardcoded 6-Phrase Matrix (Locked Read-Only) */}
      <div className="space-y-2.5">
        <p className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase text-avengergold">
          <Lock className="h-3.5 w-3.5" /> Authoritative 6 Sequential Secret Phrases &amp; Forbidden Words
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          {challenges.map((c) => (
            <div key={c.challengeOrder} className="rounded-lg border border-slateborder bg-obsidian p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                <span className="font-bold text-avengergold">
                  #{c.challengeOrder} • Difficulty {c.difficultyLevel}/6
                </span>
                <span className="rounded bg-latveria/20 px-2 py-0.5 font-bold text-latveria">{c.maxPoints} pts</span>
              </div>
              <p className="font-mono text-xs font-bold text-white">&ldquo;{c.breachTargetPhrase}&rdquo;</p>
              <div className="flex flex-wrap items-center gap-1.5">
                <ShieldAlert className="h-3.5 w-3.5 text-crimson shrink-0" />
                {c.breachForbiddenWords.map((w) => (
                  <span
                    key={w}
                    className="rounded border border-crimson/55 bg-crimson/15 px-2 py-0.5 font-mono text-[10px] font-bold text-red-200"
                  >
                    {w}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      {previewData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="max-h-[85vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-arcblue bg-obsidian p-6 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-slateborder pb-3">
              <div>
                <h4 className="font-display text-base font-bold text-white">
                  PREVIEW MODE — {previewData.title} (6 Hardcoded Phrases • 30m Continuous)
                </h4>
                <p className="text-xs text-slate-300">
                  Sequential participant gauntlet view across all 6 escalating Ultron target phrases.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewData(null)}
                className="rounded border border-slateborder p-1.5 text-slate-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            {previewData.challenges.map((c: any) => (
              <div key={c.challengeOrder} className="rounded-xl border border-slateborder bg-slatecard p-4 space-y-2">
                <div className="flex justify-between font-mono text-xs font-bold text-avengergold">
                  <span>{c.stageLabel}: {c.title}</span>
                  <span>{c.maxPoints} pts • Diff {c.difficultyLevel}/6</span>
                </div>
                <p className="text-xs text-slate-200">{c.initialBrief}</p>
                <p className="font-mono text-xs text-white">Target: &ldquo;{c.breachTargetPhrase}&rdquo;</p>
                <p className="font-mono text-[11px] text-red-300">
                  Forbidden (3): {(c.breachForbiddenWords ?? []).join(', ')}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </form>
  );
};
