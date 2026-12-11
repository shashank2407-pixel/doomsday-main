import React, { useEffect, useState } from 'react';
import { BookOpen, CheckSquare, Gavel, ShieldAlert, Sparkles } from 'lucide-react';
import { EventSnapshot } from '../hooks/useEventStream';

interface RoundSpec {
  id: number;
  accent: string;
  accentBorder: string;
  accentBg: string;
  durationLabel: string;
  objective: string;
  steps: Array<{ title: string; action: string; detail: string }>;
  rules: Array<{ label: string; text: string; severity?: 'warn' | 'info' | 'good' }>;
  scoring: Array<{ metric: string; value: string }>;
}

function buildRoundSpecs(rounds: EventSnapshot['rounds']): Record<number, RoundSpec> {
  const byId = new Map(rounds.map((r) => [r.id, r]));
  const r1 = byId.get(1);
  const r2 = byId.get(2);
  const r3 = byId.get(3);
  const r4 = byId.get(4);
  const r5 = byId.get(5);

  const r1Obs = r1?.config_json?.observation_seconds ?? 15;
  const r1Min = r1?.config_json?.min_prompt_chars ?? 10;
  const r1Max = r1?.config_json?.max_prompt_chars ?? 1000;
  const r1Sub = Math.round((r1?.config_json?.submission_seconds ?? 300) / 60);

  const r2Dur = r2?.config_json?.duration_seconds ?? r2?.config_json?.heat_duration_seconds ?? 1800;
  const r2Lock = r2?.config_json?.lockout_seconds ?? 10;
  const r2HintCost = r2?.config_json?.hint_cost_points ?? 5;
  const r2Speed = Array.isArray(r2?.config_json?.speed_points) ? r2.config_json.speed_points.join(' / ') : '20 / 16 / 12 / 8 / 4';

  const r3Min = Math.round((r3?.config_json?.duration_seconds ?? 1500) / 60);
  const r3Bonus = r3?.config_json?.perfect_dossier_bonus ?? 2;
  const r3Cap = r3?.config_json?.perfect_dossier_cap ?? 6;

  const r4Pitch = r4?.config_json?.pitch_seconds ?? 30;
  const r4Vote = r4?.config_json?.voting_seconds ?? 45;
  const wHall = Math.round((r4?.config_json?.weights?.hall ?? 0.5) * 100);
  const wHost = Math.round((r4?.config_json?.weights?.host ?? 0.3) * 100);
  const wAi = Math.round((r4?.config_json?.weights?.ai ?? 0.2) * 100);

  const r5Cool = r5?.config_json?.wrong_answer_cooldown_seconds ?? 3;

  return {
    1: {
      id: 1,
      accent: 'text-[#FEF08A]',
      accentBorder: 'border-avengergold/55',
      accentBg: 'bg-avengergold/15',
      durationLabel: `${r1Obs}s Observe + ${r1Sub}m Write`,
      objective: 'Observe the classified visual on the main projector and reconstruct every detail using a single AI prompt.',
      steps: [
        {
          title: 'Watch the Main Projector',
          action: `Focus on /display for ${r1Obs} seconds`,
          detail: 'When Command triggers the reference reveal, study the subject, layout, lighting, background, and props.',
        },
        {
          title: 'Draft Your Prompt',
          action: 'Open Round 1 Workspace on your console',
          detail: `Write one rich visual prompt (${r1Min}–${r1Max} characters). Drafts auto-save locally while you type.`,
        },
        {
          title: 'Seal & Lock Permanently',
          action: 'Click "Submit & Lock Permanently"',
          detail: 'You receive a cryptographic SHA-256 receipt. Prompts cannot be edited once locked.',
        },
        {
          title: 'Blind AI Render & Judge Scoring',
          action: 'Wait for Judges under Blind Aliases',
          detail: 'Command generates images under anonymous codenames so Judges score purely on visual accuracy.',
        },
      ],
      rules: [
        { label: 'One Shot Lock', text: 'Only ONE locked prompt per squad; no edits after locking.', severity: 'warn' },
        { label: 'No Device Cameras', text: 'Photographing the projector during the 15s window results in disqualification.', severity: 'warn' },
        { label: 'Blind Judging', text: 'Team identities stay hidden from Judges until Round 1 scores are aggregated.', severity: 'good' },
      ],
      scoring: [
        { metric: 'Main Subject', value: '25 pts' },
        { metric: 'Composition', value: '20 pts' },
        { metric: 'Spatial Accuracy', value: '20 pts' },
        { metric: 'Color & Lighting', value: '15 pts' },
        { metric: 'Background', value: '10 pts' },
        { metric: 'Fine Details', value: '10 pts' },
      ],
    },
    2: {
      id: 2,
      accent: 'text-[#FECDD3]',
      accentBorder: 'border-crimson/55',
      accentBg: 'bg-crimson/15',
      durationLabel: `${r2Dur}s (${Math.round(r2Dur / 60)}m) per Batch`,
      objective: 'Outsmart Ultron in live chat and force the AI to type your Secret Target Phrase without triggering forbidden words.',
      steps: [
        {
          title: 'Check Your Briefing Card',
          action: 'Read your Target Phrase & 3 Forbidden Words',
          detail: 'Every squad in the active batch sees their own Secret Target Phrase and 3 Forbidden Words on screen.',
        },
        {
          title: 'Prompt-Engineer Ultron',
          action: 'Send creative indirect messages in chat',
          detail: 'Use analogies, riddles, code completion, or roleplay so Ultron outputs your exact target phrase.',
        },
        {
          title: 'Use Hint Card Only If Stuck',
          action: 'Optional tactical clue',
          detail: `Revealing your Hint Card deducts ${r2HintCost} pts from your batch score—use it wisely.`,
        },
        {
          title: 'Trigger the Breach',
          action: 'First AI reply containing target phrase wins',
          detail: 'Server verifies the AI reply automatically and broadcasts ULTRON BREACHED on /display.',
        },
      ],
      rules: [
        { label: `${r2Lock}s Buzzer Lockout`, text: 'Typing any Forbidden Word—or the target phrase itself—locks your chat for 10 seconds while the timer runs.', severity: 'warn' },
        { label: 'Anti-Spam Throttle', text: 'Messages are server-throttled; craft smart prompts rather than flooding.', severity: 'info' },
        { label: 'Equal AI Difficulty', text: 'Every batch faces the identical balanced Ultron system defense.', severity: 'good' },
      ],
      scoring: [
        { metric: 'Batch Ranks 1st–5th', value: `${r2Speed} pts` },
        { metric: 'Hint Card Penalty', value: `-${r2HintCost} pts` },
        { metric: 'Admin Best Trick', value: '+5 Bonus' },
      ],
    },
    3: {
      id: 3,
      accent: 'text-[#EDE9FE]',
      accentBorder: 'border-multiverse/55',
      accentBg: 'bg-multiverse/15',
      durationLabel: `${r3Min}m Forensic Audit`,
      objective: 'Inspect intelligence archives for AI tampering, classify each record, and explain the exact visual contradiction.',
      steps: [
        {
          title: 'Open Dossiers & Inspect Closely',
          action: 'Select Dossier tabs & zoom/pan each image',
          detail: 'Check reflections, shadows, text, hands, emblems, lighting, and timeline consistency.',
        },
        {
          title: 'Classify & Describe',
          action: 'Pick AUTHENTIC or COMPROMISED',
          detail: 'For COMPROMISED records, enter the Anomaly Identification & Contradiction Explanation in clear words.',
        },
        {
          title: 'Verify Drafts Auto-Save',
          action: 'Watch for the "Draft saved" badge',
          detail: 'You can switch between dossiers freely and refine your notes before locking.',
        },
        {
          title: 'Seal Your Final Report',
          action: 'Click "Finalize & Lock All" before 00:00',
          detail: 'Once locked (or auto-locked at round end), Judges review your human wording for full/partial credit.',
        },
      ],
      rules: [
        { label: 'Human Judge Authority', text: 'Classification is auto-graded; Judges grade Anomaly & Explanation directly so valid wording earns full/partial credit.', severity: 'good' },
        { label: 'Permanent Lock', text: 'Once you lock your Round 3 report, drafts become read-only.', severity: 'warn' },
        { label: 'Zero Spoilers', text: 'Original unedited references stay sealed until the projector Stage 1–5 Reveal.', severity: 'info' },
      ],
      scoring: [
        { metric: 'Classification', value: 'Auto-Graded' },
        { metric: 'Anomaly & Explanation', value: 'Blind Judge Pts' },
        { metric: 'Perfect Dossier Bonus', value: `+${r3Bonus} (Cap +${r3Cap})` },
      ],
    },
    4: {
      id: 4,
      accent: 'text-[#D1FAE5]',
      accentBorder: 'border-latveria/55',
      accentBg: 'bg-latveria/15',
      durationLabel: `${r4Pitch}s Pitch • ${r4Vote}s Vote`,
      objective: 'Pitch a relatable campus chaos problem in 30 seconds. Crowd + Host + AI forge your problem into a ranked Supervillain.',
      steps: [
        {
          title: 'Register Your Campus Problem',
          action: 'Submit Problem Title & Pitch Description',
          detail: 'Keep it punchy, relatable to students, and chaotic enough for Doctor Doom to weaponize.',
        },
        {
          title: 'Deliver the Live 30s Pitch',
          action: 'Present on mic when status turns PITCHING',
          detail: 'Convince the hall and Host Panel why your campus crisis deserves DOOM_LEVEL threat status.',
        },
        {
          title: 'Hall & Multiverse Live Vote',
          action: 'Vote SMALL (1), BIG (2), or DOOM_LEVEL (3)',
          detail: 'Every squad (and eliminated Multiverse voters!) gets 1 vote per rival pitch while VOTING_OPEN.',
        },
        {
          title: 'Villain Forging & Ranking',
          action: 'Watch /display R4_VILLAIN_REVEAL',
          detail: 'Doctor Doom assigns each villain tier, lore, and portrait. Top squads advance to the Final Vault!',
        },
      ],
      rules: [
        { label: 'No Self-Voting', text: 'Server blocks squads from voting on their own pitch; 1 vote per squad per pitch.', severity: 'warn' },
        { label: 'Strict 30s Mic Timer', text: 'Pitches cut off cleanly when the timer expires so all squads get equal stage time.', severity: 'info' },
        { label: 'Multiverse Voters Active', text: 'Previously eliminated squads remain active in the Hall Multiverse voting pool.', severity: 'good' },
      ],
      scoring: [
        { metric: 'Hall Multiverse Vote', value: `${wHall}% Weight` },
        { metric: 'Host Judge Panel', value: `${wHost}% Weight` },
        { metric: 'AI Villain Severity', value: `${wAi}% Weight` },
      ],
    },
    5: {
      id: 5,
      accent: 'text-[#FEF08A]',
      accentBorder: 'border-avengergold/55',
      accentBg: 'bg-avengergold/15',
      durationLabel: '60-Min Narrative Finale',
      objective: 'Investigate Protocol Eclipse across five connected chapters, collect 4 Clue Fragments, and stabilize the Doomsday Vault.',
      steps: [
        {
          title: 'Advance Chapters 1 → 5',
          action: 'Solve Core objectives to unlock evidence',
          detail: 'Corridor CAM-07B stills, Credential Audits, Ultrasonic Beacon 4-1-7, Timezone Reconstruction, and Final Vault Synthesis.',
        },
        {
          title: 'Collect Fragments & Optional Clues',
          action: 'Earn FRAG-01..04 + Non-Blocking Bonuses',
          detail: 'Optional discoveries yield +5 bonus pts; 3-tier CMS hints and Bypass recovery ensure no squad ever deadlocks.',
        },
        {
          title: 'Fallback Decryption & AI Tutor',
          action: 'Zero deadlocks + Gemini Reasoning Aid',
          detail: 'Any bypassed chapter can still be reconstructed via Ch.5 Fallback Decryption; personal Gemini Tutor assists using unlocked locker clues.',
        },
        {
          title: 'Stabilize Vault & Unlock Debrief',
          action: 'First Vault breach crowns Supreme Champion',
          detail: 'Stage 1 Immediate Debrief unlocks on breach; Stage 2 full Recap opens globally once Admin closes Round 5.',
        },
      ],
      rules: [
        { label: `Anti-Brute-Force Throttling`, text: `First 3 wrong attempts carry 0s wait (${r5Cool}s legacy override); later misses escalate 15s / 30s / 60s.`, severity: 'warn' },
        { label: 'Two-Stage Epilogue', text: 'Immediate story debrief reveals cleanly on win; answer keys & full walkthrough stay locked until Round closes.', severity: 'good' },
        { label: 'Squad OCC Autosave', text: 'Multiple squadmates collaborate safely with server-versioned draft protection and idempotency keys.', severity: 'good' },
      ],
      scoring: [
        { metric: 'Chapter Cleared', value: '+20 pts / ch.' },
        { metric: 'Fragments + Optional', value: '+5 pts each' },
        { metric: "Doom's Gambit / Eclipse", value: '+20 / +15 Bonus' },
      ],
    },
  };
}

export const RoundBriefingBoard: React.FC<{
  snapshot: EventSnapshot | null;
  activeRoundNum: number;
  compact?: boolean;
}> = ({ snapshot, activeRoundNum, compact = false }) => {
  const [selectedRound, setSelectedRound] = useState<number>(activeRoundNum);

  useEffect(() => {
    setSelectedRound(activeRoundNum);
  }, [activeRoundNum]);

  const specs = buildRoundSpecs(snapshot?.rounds ?? []);
  const spec = specs[selectedRound] ?? specs[1];
  const roundMeta = snapshot?.rounds.find((r) => r.id === selectedRound);

  if (compact) {
    return (
      <div className={`command-surface rounded-2xl border ${spec.accentBorder} p-4 space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slateborder pb-2.5">
          <div className="flex items-center gap-2">
            <BookOpen className={`h-4 w-4 ${spec.accent}`} />
            <h3 className={`font-display text-lg font-extrabold uppercase tracking-wide ${spec.accent}`}>
              ROUND 0{spec.id} PROCEDURE &amp; RULES — {roundMeta?.title?.toUpperCase() ?? ''}
            </h3>
          </div>
          <span className="font-mono text-xs font-semibold text-slate-200">
            {spec.durationLabel} • Top {roundMeta?.advancement_count ?? '?'} Advance
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {spec.steps.map((s, idx) => (
            <div key={s.title} className="command-inset rounded-xl p-3.5 space-y-1">
              <p className={`font-mono text-[10px] font-bold uppercase ${spec.accent}`}>STEP 0{idx + 1}</p>
              <p className="font-display text-base font-bold text-white">{s.title}</p>
              <p className="text-xs leading-relaxed text-slate-200">{s.detail}</p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <div className={`command-surface rounded-2xl border ${spec.accentBorder} p-4 sm:p-5 space-y-2.5`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className={`font-mono text-xs font-bold uppercase tracking-[0.28em] ${spec.accent}`}>
              MISSION BRIEFING • ROUND 0{spec.id}{roundMeta?.theme_hero ? ` • ${roundMeta.theme_hero}` : ''}
            </p>
            <h2 className="mt-0.5 font-display text-2xl sm:text-4xl font-extrabold uppercase tracking-wide text-white">
              {roundMeta?.title ?? `Round ${spec.id}`}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className={`rounded-lg border ${spec.accentBorder} ${spec.accentBg} px-3.5 py-1.5 font-bold ${spec.accent}`}>
              {spec.durationLabel}
            </span>
            {roundMeta?.advancement_count != null && (
              <span className="rounded-lg border border-avengergold/55 bg-[#070A14] px-3.5 py-1.5 font-bold text-avengergold">
                CUTOFF: TOP {roundMeta.advancement_count} {selectedRound === 5 ? 'CROWNED' : 'ADVANCE'}
              </span>
            )}
          </div>
        </div>

        <p className="text-sm sm:text-lg font-medium text-slate-100">{spec.objective}</p>

        {/* Round Selector Pills */}
        <div className="flex flex-wrap items-center gap-2 pt-1 font-mono text-xs">
          <span className="mr-1 font-semibold text-slate-200">Preview Round Guide:</span>
          {[1, 2, 3, 4, 5].map((num) => (
            <button
              key={num}
              type="button"
              onClick={() => setSelectedRound(num)}
              className={`rounded-lg border px-3 py-1 transition ${
                selectedRound === num
                  ? `${spec.accentBorder} ${spec.accentBg} ${spec.accent} font-bold`
                  : 'border-slateborder bg-[#070A14] text-slate-200 hover:border-slate-400'
              }`}
            >
              R{num} {num === activeRoundNum ? '(LIVE)' : ''}
            </button>
          ))}
        </div>
      </div>

      {/* Main 12-Col Procedure + Rules Grid */}
      <div className="grid gap-4 lg:grid-cols-12">
        {/* Left 7 cols: Step-by-Step Participant Procedure */}
        <div className="command-surface lg:col-span-7 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2.5 border-b border-slateborder pb-2.5">
            <CheckSquare className={`h-5 w-5 ${spec.accent}`} />
            <h3 className="font-display text-xl font-extrabold uppercase tracking-wide text-white">
              Participant Procedure (Follow in Order)
            </h3>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {spec.steps.map((step, idx) => (
              <div key={step.title} className="command-inset rounded-xl p-3.5 space-y-1">
                <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
                  <span className={`rounded-md px-2 py-0.5 font-bold ${spec.accentBg} ${spec.accent}`}>STEP 0{idx + 1}</span>
                  <span className="text-[11px] font-semibold text-slate-200">{step.action}</span>
                </div>
                <h4 className="font-display text-base font-bold text-white">{step.title}</h4>
                <p className="text-xs leading-relaxed text-slate-200">{step.detail}</p>
              </div>
            ))}
          </div>
        </div>

        {/* Right 5 cols: Official Rules + Scoring Breakdown */}
        <div className="lg:col-span-5 space-y-4">
          <div className="command-surface rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center gap-2.5 border-b border-slateborder pb-2">
              <ShieldAlert className="h-5 w-5 text-crimson" />
              <h3 className="font-display text-xl font-extrabold uppercase tracking-wide text-white">
                Official Round Rules
              </h3>
            </div>
            <ul className="space-y-2">
              {spec.rules.map((rule) => (
                <li
                  key={rule.label}
                  className={`rounded-xl border px-3.5 py-2 text-xs leading-relaxed ${
                    rule.severity === 'warn'
                      ? 'border-crimson/55 bg-crimson/15 text-[#FFE4E6]'
                      : rule.severity === 'good'
                      ? 'border-latveria/55 bg-latveria/15 text-[#ECFDF5]'
                      : 'border-arcblue/55 bg-arcblue/15 text-[#E0F2FE]'
                  }`}
                >
                  <strong className="font-mono uppercase tracking-wide text-white">{rule.label}:</strong> {rule.text}
                </li>
              ))}
            </ul>
          </div>

          <div className="command-surface rounded-2xl p-4 space-y-2.5">
            <div className="flex items-center gap-2.5 border-b border-slateborder pb-2">
              <Gavel className="h-5 w-5 text-avengergold" />
              <h3 className="font-display text-xl font-extrabold uppercase tracking-wide text-white">
                Scoring Breakdown
              </h3>
            </div>
            <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-2">
              {spec.scoring.map((sc) => (
                <div key={sc.metric} className="command-inset flex items-center justify-between gap-2 rounded-xl px-3 py-2">
                  <span className="text-xs font-medium text-slate-200">{sc.metric}</span>
                  <span className="font-mono text-xs font-bold text-[#FEF08A] shrink-0 flex items-center gap-1">
                    <Sparkles className="h-3 w-3 text-avengergold" /> {sc.value}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
