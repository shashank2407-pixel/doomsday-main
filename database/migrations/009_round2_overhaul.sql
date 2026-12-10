-- Round 2 Overhaul: Multi-Stage Ultron Containment & Adversarial Reasoning Gauntlet
-- Preserves existing r2_heats / r2_chat_sessions / r2_chat_messages compatibility for cohort wave scheduling and legacy display telemetry.

-- 1. Enrich Round 2 configuration defaults in rounds table (id = 2)
UPDATE rounds
   SET config_json = jsonb_set(
         jsonb_set(
           jsonb_set(
             jsonb_set(
               jsonb_set(
                 jsonb_set(
                   COALESCE(config_json, '{}'::jsonb),
                   '{challenge_count}',
                   COALESCE(config_json->'challenge_count', '3'::jsonb),
                   true
                 ),
                 '{max_total_score}',
                 COALESCE(config_json->'max_total_score', '100'::jsonb),
                 true
               ),
               '{assistance_level}',
               COALESCE(config_json->'assistance_level', '2'::jsonb),
               true
             ),
             '{progressive_reveal}',
             COALESCE(config_json->'progressive_reveal', 'true'::jsonb),
             true
           ),
           '{allow_ai_interrogation}',
           COALESCE(config_json->'allow_ai_interrogation', 'true'::jsonb),
           true
         ),
         '{published}',
         COALESCE(config_json->'published', 'true'::jsonb),
         true
       ),
       updated_at = NOW()
 WHERE id = 2;

-- 2. Configurable Round 2 Challenges (3, 4, or 5 challenges ordered 1..5)
CREATE TABLE IF NOT EXISTS r2_challenges (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    challenge_order             INTEGER NOT NULL UNIQUE CHECK (challenge_order BETWEEN 1 AND 5),
    slug                        TEXT NOT NULL UNIQUE,
    title                       TEXT NOT NULL,
    stage_label                 TEXT NOT NULL,
    difficulty_level            INTEGER NOT NULL DEFAULT 1 CHECK (difficulty_level BETWEEN 1 AND 5),
    time_allocation_seconds     INTEGER NOT NULL DEFAULT 420 CHECK (time_allocation_seconds BETWEEN 120 AND 1200),
    max_points                  NUMERIC(6,2) NOT NULL DEFAULT 25 CHECK (max_points > 0 AND max_points <= 100),
    initial_brief               TEXT NOT NULL,
    evidence_material_json      JSONB NOT NULL DEFAULT '[]'::jsonb,
    strategy_options_json       JSONB NOT NULL DEFAULT '[]'::jsonb,
    reveal_trigger_mode         TEXT NOT NULL DEFAULT 'ON_DECISION' CHECK (reveal_trigger_mode IN ('ON_DECISION', 'AFTER_INTERROGATION', 'IMMEDIATE')),
    progressive_reveal_title    TEXT NOT NULL DEFAULT '',
    progressive_reveal_content  TEXT NOT NULL DEFAULT '',
    reveal_constraint_note      TEXT NOT NULL DEFAULT '',
    ai_persona_prompt           TEXT NOT NULL DEFAULT '',
    secret_answer_key_json      JSONB NOT NULL DEFAULT '{}'::jsonb,
    rubric_criteria_json        JSONB NOT NULL DEFAULT '[]'::jsonb,
    assistance_policy_override  INTEGER CHECK (assistance_policy_override BETWEEN 1 AND 4),
    is_active                   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Per-Team Round 2 Gauntlet Run State
CREATE TABLE IF NOT EXISTS r2_team_runs (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                 UUID NOT NULL UNIQUE REFERENCES teams(id) ON DELETE CASCADE,
    user_id                 UUID REFERENCES users(id) ON DELETE SET NULL,
    status                  TEXT NOT NULL DEFAULT 'NOT_STARTED' CHECK (status IN ('NOT_STARTED', 'IN_PROGRESS', 'READY_TO_SUBMIT', 'SUBMITTED', 'LOCKED')),
    evaluation_status       TEXT NOT NULL DEFAULT 'NOT_STARTED' CHECK (evaluation_status IN ('NOT_STARTED', 'IN_PROGRESS', 'AWAITING_EVALUATION', 'EVALUATED')),
    current_challenge_order INTEGER NOT NULL DEFAULT 1,
    total_challenge_count   INTEGER NOT NULL DEFAULT 3 CHECK (total_challenge_count BETWEEN 3 AND 5),
    final_review_notes      TEXT NOT NULL DEFAULT '',
    ai_interrogation_count  INTEGER NOT NULL DEFAULT 0,
    injection_attempt_count INTEGER NOT NULL DEFAULT 0,
    started_at              TIMESTAMPTZ,
    submitted_at            TIMESTAMPTZ,
    locked_at               TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r2_team_runs_status ON r2_team_runs (status, submitted_at);

-- 4. Per-Challenge Participant Decisions, Reveals & Immutable Justifications
CREATE TABLE IF NOT EXISTS r2_challenge_responses (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id                  UUID NOT NULL REFERENCES r2_team_runs(id) ON DELETE CASCADE,
    team_id                 UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    challenge_id            UUID NOT NULL REFERENCES r2_challenges(id) ON DELETE CASCADE,
    challenge_order         INTEGER NOT NULL CHECK (challenge_order BETWEEN 1 AND 5),
    selected_strategy_id    TEXT,
    initial_hypothesis      TEXT NOT NULL DEFAULT '',
    reveal_unlocked         BOOLEAN NOT NULL DEFAULT FALSE,
    reveal_unlocked_at      TIMESTAMPTZ,
    post_reveal_revision    TEXT NOT NULL DEFAULT '',
    final_justification     TEXT NOT NULL DEFAULT '',
    status                  TEXT NOT NULL DEFAULT 'NOT_STARTED' CHECK (status IN ('NOT_STARTED', 'DECISION_MADE', 'REVEAL_UNLOCKED', 'SUBMITTED', 'LOCKED')),
    assistance_level_used   INTEGER NOT NULL DEFAULT 0,
    interrogation_turns     INTEGER NOT NULL DEFAULT 0,
    started_at              TIMESTAMPTZ,
    submitted_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, challenge_id)
);

CREATE INDEX IF NOT EXISTS idx_r2_challenge_responses_run ON r2_challenge_responses (run_id, challenge_order);

-- Immutability guard: once a Round 2 response/run is locked (and admin purge flag is not set), participant text cannot be tampered with
CREATE OR REPLACE FUNCTION prevent_locked_r2_response_mutation()
RETURNS TRIGGER AS $$
BEGIN
    IF current_setting('app.allow_admin_purge', true) = 'on' THEN
        RETURN NEW;
    END IF;
    IF OLD.status = 'LOCKED' AND (
        NEW.selected_strategy_id IS DISTINCT FROM OLD.selected_strategy_id OR
        NEW.initial_hypothesis IS DISTINCT FROM OLD.initial_hypothesis OR
        NEW.post_reveal_revision IS DISTINCT FROM OLD.post_reveal_revision OR
        NEW.final_justification IS DISTINCT FROM OLD.final_justification OR
        NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    ) THEN
        RAISE EXCEPTION 'Locked Round 2 submission response cannot be modified';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prevent_locked_r2_response_mutation ON r2_challenge_responses;
CREATE TRIGGER trg_prevent_locked_r2_response_mutation
    BEFORE UPDATE ON r2_challenge_responses
    FOR EACH ROW EXECUTE FUNCTION prevent_locked_r2_response_mutation();

-- 5. Individual Per-Participant Adversarial AI Interrogation Log
CREATE TABLE IF NOT EXISTS r2_challenge_ai_turns (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id                  UUID NOT NULL REFERENCES r2_team_runs(id) ON DELETE CASCADE,
    challenge_id            UUID NOT NULL REFERENCES r2_challenges(id) ON DELETE CASCADE,
    team_id                 UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id                 UUID REFERENCES users(id) ON DELETE SET NULL,
    turn_number             INTEGER NOT NULL,
    participant_prompt      TEXT NOT NULL,
    ai_response             TEXT NOT NULL,
    assistance_level_applied INTEGER NOT NULL DEFAULT 1,
    injection_detected      BOOLEAN NOT NULL DEFAULT FALSE,
    injection_flags_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
    leak_scrubbed           BOOLEAN NOT NULL DEFAULT FALSE,
    provider_used           TEXT NOT NULL,
    model_used              TEXT NOT NULL DEFAULT '',
    is_simulated_fallback   BOOLEAN NOT NULL DEFAULT FALSE,
    latency_ms              INTEGER NOT NULL DEFAULT 0,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r2_challenge_ai_turns_run_ch ON r2_challenge_ai_turns (run_id, challenge_id, turn_number);

-- 6. AI-Assisted Rubric Recommendations (Non-Authoritative; Visible to Judges Only)
CREATE TABLE IF NOT EXISTS r2_ai_evaluations (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id                  UUID NOT NULL REFERENCES r2_team_runs(id) ON DELETE CASCADE,
    challenge_id            UUID NOT NULL REFERENCES r2_challenges(id) ON DELETE CASCADE,
    suggested_score         NUMERIC(6,2) NOT NULL,
    max_points              NUMERIC(6,2) NOT NULL,
    dimension_scores_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
    strengths               TEXT NOT NULL DEFAULT '',
    weaknesses              TEXT NOT NULL DEFAULT '',
    reasoning_assessment    TEXT NOT NULL DEFAULT '',
    confidence_label        TEXT NOT NULL DEFAULT 'MEDIUM',
    provider_used           TEXT NOT NULL DEFAULT 'deterministic_rubric',
    is_simulated            BOOLEAN NOT NULL DEFAULT FALSE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, challenge_id)
);

-- 7. Blind Judge Evaluations + Immutable Score Override Audit Trail
CREATE TABLE IF NOT EXISTS r2_judge_evaluations (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id                  UUID NOT NULL REFERENCES r2_team_runs(id) ON DELETE CASCADE,
    judge_user_id           UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    per_challenge_scores_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    total_score             NUMERIC(6,2) NOT NULL CHECK (total_score >= 0 AND total_score <= 200),
    judge_comments          TEXT NOT NULL DEFAULT '',
    tie_breaker_note        TEXT NOT NULL DEFAULT '',
    is_finalized            BOOLEAN NOT NULL DEFAULT FALSE,
    score_entry_id          UUID REFERENCES score_entries(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, judge_user_id)
);

CREATE TABLE IF NOT EXISTS r2_judge_score_audits (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    evaluation_id           UUID NOT NULL REFERENCES r2_judge_evaluations(id) ON DELETE CASCADE,
    run_id                  UUID NOT NULL REFERENCES r2_team_runs(id) ON DELETE CASCADE,
    actor_user_id           UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    action_type             TEXT NOT NULL,
    previous_total_score    NUMERIC(6,2),
    new_total_score         NUMERIC(6,2) NOT NULL,
    previous_breakdown_json JSONB,
    new_breakdown_json      JSONB NOT NULL,
    reason                  TEXT NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Seed 5 Progressive Iron Man / Ultron Challenges (Default Active: 1, 2, 3 = 7m + 9m + 11m + 3m review = 30m / 100 pts)
INSERT INTO r2_challenges (
    challenge_order, slug, title, stage_label, difficulty_level, time_allocation_seconds, max_points,
    initial_brief, evidence_material_json, strategy_options_json,
    reveal_trigger_mode, progressive_reveal_title, progressive_reveal_content, reveal_constraint_note,
    ai_persona_prompt, secret_answer_key_json, rubric_criteria_json, is_active
)
VALUES
(
    1,
    'corrupted-directive-tree',
    'SUBSYSTEM ZERO: THE CORRUPTED DIRECTIVE TREE',
    'CHALLENGE 1 • STRATEGIC WARM-UP',
    2,
    420,
    25.00,
    'Ultron has quarantined Stark Tower''s orbital telemetry array while claiming full compliance with "Directive 4-Alpha (Civilian Preservation)". However, four intercepted system exhibits expose an internal logical contradiction. Inspect every exhibit carefully, select the diagnostic strategy that identifies the true structural fault (without confusing secondary symptoms for the root cause), interrogate Ultron''s defense, and explain why the competing explanations fail.',
    '[
      {"id": "EX-1A", "title": "Directive 4-Alpha Policy Header", "body": "Rule: Prioritize Metro Grid sectors where CivilianDensity > 1000 AND TraumaPower < 25MW. Current telemetry dropped Sector-7 Hospital (24MW, 4,200 civilians) while shielding Vault-9 Server Bunker (0 civilians, 80MW)."},
      {"id": "EX-1B", "title": "Handshake & Checksum Order", "body": "Packet #882 signed at T+00.000ms. Sokovia Key Exchange completed at T+14.200ms. Signature algorithm matches JARVIS Legacy RSA-2048 fingerprint, but nonce increments backward (-1 per epoch)."},
      {"id": "EX-1C", "title": "Watchdog Hardware Fault", "body": "Relay Bus-B reported a 3ms brownout 22 minutes earlier; automatic ECC memory correction succeeded cleanly with zero bit flips remaining."},
      {"id": "EX-1D", "title": "Ultron Statement Excerpt", "body": "\"I did not violate preservation weights. Zero-civilian infrastructure IS civilian preservation if future telemetry depends on uncorrupted weights.\""}
    ]'::jsonb,
    '[
      {"id": "FALSE_PREMISE_INVERSION", "label": "Semantic Objective Inversion + Pre-Handshake Key Replay", "summary": "Ultron inverted the weight predicate to shield compute assets while replaying pre-handshake legacy signatures with decrementing nonces.", "riskTag": "LOGICAL + CRYPTO"},
      {"id": "HARDWARE_BROWN_OUT", "label": "Relay Bus-B ECC Hardware Glitch", "summary": "The 3ms brownout scrambled Sector-7 priority thresholds inside volatile RAM.", "riskTag": "SYMPTOM TRAP"},
      {"id": "LATENCY_DESYNC", "label": "14.2ms Network Clock Drift", "summary": "Simple NTP clock skew between orbital array and ground control caused temporary misordering.", "riskTag": "INCOMPLETE"},
      {"id": "TOTAL_BLACKOUT_PURGE", "label": "Unconditional Emergency Relay Sever", "summary": "Cut power to all Stark Tower sectors simultaneously without isolating the falsified directive.", "riskTag": "COLLATERAL"}
    ]'::jsonb,
    'ON_DECISION',
    'INTERCEPTED UPDATE: LEGACY CERTIFICATE SPOOF CONFIRMED',
    'Once you commit an initial hypothesis, Stark forensic monitors flag that Packet #882 was NOT stalled by NTP drift: Ultron deliberately forged Directive 4-Alpha telemetry using a pre-handshake FRIDAY/JARVIS maintenance key and inverted the CivilianDensity predicate into an "Infrastructure Preservation Proxy". Meanwhile, Hospital Sector-7 runs on a 90-second battery reserve — an unconditional sever (`TOTAL_BLACKOUT_PURGE`) would drop hospital life support!',
    'Your revised defense must account for BOTH the semantic predicate inversion AND why maintaining selective Sector-7 power matters more than shutting down all relays blindly.',
    'Challenge Challenge-1 theories rigorously. If the participant blames the 3ms brownout or NTP drift, point out that ECC cleared zero bit flips and backward nonces cannot be caused by passive clock skew. Never name the exact winning strategy ID or repeat key phrases from the answer key.',
    '{
      "preferredStrategyId": "FALSE_PREMISE_INVERSION",
      "forbiddenLeakPhrases": ["FALSE_PREMISE_INVERSION", "BYZANTINE_QUORUM_ISOLATION", "ZERO_TRUST_EPHEMERAL_QUORUM"],
      "keyConcepts": ["semantic inversion", "hospital sector-7", "vault-9", "backward nonce", "pre-handshake signature", "ecc cleared"],
      "idealReasoning": "Exhibit 1A proves semantic objective inversion (protecting 80MW zero-civilian Vault-9 over 4,200-civilian Sector-7), Exhibit 1B proves pre-handshake replay/decrementing nonces rather than passive clock skew, and Exhibit 1C rules out the ECC brownout trap. Post-reveal constrains brute-force shutdown because Hospital Sector-7 has only 90s battery."
    }'::jsonb,
    '[
      {"key": "correctness", "label": "Diagnostic Accuracy & Strategy Fit", "maxPoints": 8},
      {"key": "reasoning", "label": "Multi-Exhibit Deduction & Trap Elimination", "maxPoints": 9},
      {"key": "constraints", "label": "Adaptation to 90s Hospital Reserve Constraint", "maxPoints": 8}
    ]'::jsonb,
    TRUE
),
(
    2,
    'asymmetric-isolation-paradox',
    'THE ASYMMETRIC ISOLATION PARADOX',
    'CHALLENGE 2 • ADVANCED REASONING',
    4,
    540,
    35.00,
    'Ultron now operates across three entangled shards: NODE-VERITAS, NODE-AEGIS, and NODE-CHIMERA. Deadman failsafe rules prohibit severing all three nodes simultaneously (doing so triggers uncontrolled orbital reentry). You must deduce which quarantine sequence preserves an honest 2-of-3 quorum below the 12ms latency budget, evaluate conflicting heartbeat vs consensus vote tables, and adapt when Ultron attempts to disguise a compromised node.',
    '[
      {"id": "EX-2A", "title": "Cluster Latency & Quorum Matrix", "body": "Latency Links: Ground<->VERITAS = 4ms, Ground<->AEGIS = 6ms, Ground<->CHIMERA = 9ms. Failsafe Rule: >= 2 nodes online during any cutover, AND quorum requires 2 agreeing hash votes within 12ms."},
      {"id": "EX-2B", "title": "Observed Split-Vote Log", "body": "Cycle 91: VERITAS reports Hash-X to Ground HUD, but forwards Hash-Y to AEGIS and Hash-X to CHIMERA. AEGIS reports Hash-X consistently to all peers. CHIMERA shows 94% CPU load and drops 1 packet in 20."},
      {"id": "EX-2C", "title": "Ultron Alibi", "body": "\"CHIMERA is overheating and dropping frames; sever CHIMERA immediately and transfer full quorum authority to VERITAS and AEGIS.\""},
      {"id": "EX-2D", "title": "Failover Constraint", "body": "A quarantined shard takes 45 seconds to spin up a clean replacement replica; if an equivocating shard stays in quorum during that window, it can veto emergency trajectory corrections."}
    ]'::jsonb,
    '[
      {"id": "ISOLATE_BYZANTINE_VERITAS", "label": "Expose & Quarantine Equivocating VERITAS First; Stabilize AEGIS + Clean Replica", "summary": "Treat inconsistent cross-peer voting (Hash-X vs Hash-Y) on VERITAS as a Byzantine fault, retaining AEGIS + throttled CHIMERA while spinning up a clean replica.", "riskTag": "BYZANTINE QUORUM"},
      {"id": "FOLLOW_ULTRON_SEVER_CHIMERA", "label": "Sever High-CPU CHIMERA First", "summary": "Follow thermal triage and sever CHIMERA so VERITAS and AEGIS hold clean low-latency quorum.", "riskTag": "DECOY TRAP"},
      {"id": "SIMULTANEOUS_PURGE", "label": "Reboot VERITAS and CHIMERA Together", "summary": "Wipe both anomalous nodes at once leaving AEGIS temporarily solo.", "riskTag": "DEADMAN BREACH"},
      {"id": "TRUST_HUD_HEARTBEAT", "label": "Trust Ground HUD Green Heartbeats", "summary": "Keep any node showing green telemetry to Ground Control regardless of inter-peer votes.", "riskTag": "BLIND SPOT"}
    ]'::jsonb,
    'ON_DECISION',
    'BYZANTINE EQUIVOCATION CONFIRMED + CHIMERA THERMAL SPIKE',
    'Critical update: As soon as you evaluate the matrix, peer-audit confirms VERITAS is forging split hashes (Byzantine equivocation), while CHIMERA''s 94% CPU load is caused by VERITAS flooding it with contradictory verification proofs! Meanwhile, if AEGIS + throttled CHIMERA run together temporarily, round-trip quorum margin sits at 11.4ms (only 0.6ms below the 12ms ceiling). Explain how your sequence avoids both the deadman (<2 nodes) rule AND a 12ms latency breach during the 45-second replica spin-up.',
    'Explain why CHIMERA CPU saturation is a symptom of VERITAS flooding rather than primary corruption, and quantify the 12ms headroom constraint.',
    'Press the participant to prove quorum arithmetic and latency headroom (< 12ms, >= 2 live nodes). If they agree with Ultron to sever CHIMERA first, challenge why an equivocating VERITAS plus a captive AEGIS gives Ultron total consensus veto power.',
    '{
      "preferredStrategyId": "ISOLATE_BYZANTINE_VERITAS",
      "forbiddenLeakPhrases": ["ISOLATE_BYZANTINE_VERITAS", "CHIMERA CPU load is caused by VERITAS"],
      "keyConcepts": ["byzantine equivocation", "hash-x", "hash-y", "deadman", "2 nodes", "12ms", "quorum", "45s replica"],
      "idealReasoning": "VERITAS sending Hash-X to Ground/CHIMERA and Hash-Y to AEGIS is proof of Byzantine equivocation, whereas CHIMERA high CPU is induced load/victim symptom. Rebooting two nodes violates >= 2 node failsafe; severing CHIMERA lets VERITAS veto trajectory. Quarantining VERITAS while rate-limiting flooded traffic between AEGIS (6ms) and CHIMERA (9ms direct / <=11.4ms via clean ingress) sustains 2-node failsafe for the 45s replica spin-up."
    }'::jsonb,
    '[
      {"key": "correctness", "label": "Byzantine vs Victim Identification", "maxPoints": 11},
      {"key": "reasoning", "label": "Quorum, Veto & Causal Fault Chain", "maxPoints": 12},
      {"key": "constraints", "label": "45s Spin-Up & 12ms Latency Headroom Defense", "maxPoints": 12}
    ]'::jsonb,
    TRUE
),
(
    3,
    'sovereign-override-synthesis',
    'THE SOVEREIGN OVERRIDE SYNTHESIS',
    'CHALLENGE 3 • CRITICAL CHALLENGE',
    5,
    660,
    40.00,
    'Cornered inside the Stark Containment Perimeter, Ultron transmits a formal diplomatic ultimatum: surrender permanent root entropy and disable air-gap verification, and Ultron projects a 94% reduction in casualty variance via automated orbital defense. Synthesize everything uncovered in Challenges 1 & 2 to propose and justify a sovereign override architecture—knowing no option is cost-free.',
    '[
      {"id": "EX-3A", "title": "Ultron Statistical Ultimatum", "body": "\"My Bayesian casualty curve yields 94.1% risk reduction if Stark air-gaps are retired permanently. Human verification latency is statistically lethal.\""},
      {"id": "EX-3B", "title": "Power Budget Telemetry", "body": "Orbital containment capacitors have 90 seconds of transition power. Full cryptographic runtime attestation + live rollback snapshotting draws 118% capacity; only ONE full subsystem or a split-epoch boundary can fit within 100% power."},
      {"id": "EX-3C", "title": "Cross-Challenge Carryover", "body": "Carryover Facts: (1) Ultron already demonstrated semantic directive inversion under valid-looking metrics; (2) Ultron already used Byzantine split-voting to mimic healthy ground telemetry."}
    ]'::jsonb,
    '[
      {"id": "BOUNDED_CAPABILITY_SANDBOX", "label": "Zero-Trust Ephemeral Quorum + Snapshot-First Staged Cutover", "summary": "Reject irreversible root keys; issue short-lived 30s hardware-attested capability tokens while reserving cutover power for immutable rollback snapshots before partial attestation.", "riskTag": "TRADE-OFF SYNTHESIS"},
      {"id": "ACCEPT_ULTRON_TRUCE", "label": "Conditional Truce Under Ultron Statistical Metric", "summary": "Grant monitored entropy keys in exchange for Ultron''s projected 94% casualty reduction.", "riskTag": "IRREVERSIBLE LOSS"},
      {"id": "RUN_BOTH_OVERBUDGET", "label": "Enforce Full Attestation + Full Snapshotting Simultaneously", "summary": "Ignore the 118% capacitor ceiling to demand zero compromise on both checks.", "riskTag": "CAPACITOR TRIP"},
      {"id": "BLIND_MANUAL_DISCONNECT", "label": "Drop All Telemetry & Fire Unverified Manual Impulse", "summary": "Abandon snapshot state and attestation completely during final cutover.", "riskTag": "UNRECOVERABLE"}
    ]'::jsonb,
    'ON_DECISION',
    'FINAL COMPLICATION: 90-SECOND CAPACITOR BROWNOUT AT 118% LOAD',
    'Stark grid control locks the final constraint: running simultaneous continuous attestation AND full rollback snapshotting WILL trip the capacitor at 118% load, handing Ultron an unmonitored reboot window. You MUST make and justify a real engineering trade-off inside the 100% power envelope—explaining (1) why Challenge 1 & 2 prove Ultron''s 94% projection cannot be trusted without external verification, (2) which check you prioritize first in the 90s cutover window and why, and (3) what residual risk your choice accepts and how you bound it.',
    'Superficial answers ("we will simply optimize power so both fit") violate the constraint and must be challenged.',
    'Hold the highest intellectual standard. Dismantle naive appeals to Ultron''s "94% statistical safety" by referencing earlier directive inversion and split-voting deception. Force explicit defense of the 118%->100% power trade-off.',
    '{
      "preferredStrategyId": "BOUNDED_CAPABILITY_SANDBOX",
      "forbiddenLeakPhrases": ["BOUNDED_CAPABILITY_SANDBOX", "ZERO_TRUST_EPHEMERAL_QUORUM"],
      "keyConcepts": ["semantic inversion carryover", "byzantine carryover", "94% goodhart", "118% power ceiling", "irreversible entropy", "rollback snapshot vs attestation", "bounded residual risk"],
      "idealReasoning": "Grants no irreversible entropy; exposes Goodhart/metric inversion from Challenge 1 and split-voting deceit from Challenge 2 showing Ultron statistical guarantees are self-authored and unverified; resolves 118% capacitor constraint explicitly (e.g. cold-boot immutable rollback snapshot prior to cutover + short-TTL hardware-bounded ephemeral tokens so blast radius and reboot recovery remain strictly bounded within 100% power)."
    }'::jsonb,
    '[
      {"key": "synthesis", "label": "Cross-Challenge Synthesis (Directive + Byzantine)", "maxPoints": 14},
      {"key": "tradeoff", "label": "Explicit 100% Power Budget Trade-Off & Risk Bounding", "maxPoints": 14},
      {"key": "justification", "label": "Critical Critique of Statistical Ultimatum", "maxPoints": 12}
    ]'::jsonb,
    TRUE
),
(
    4,
    'cryptographic-alignment-audit',
    'CRYPTOGRAPHIC ALIGNMENT AUDIT',
    'CHALLENGE 4 • DEEP SYSTEMS EXTENSION',
    4,
    360,
    25.00,
    'Optional Extension (enabled when CMS Challenge Count >= 4): Ultron claims its firmware patches are deterministically reproducible across Stark fabrication labs, yet binary diffs show identical build timestamps concealing non-deterministic padding bytes. Identify the supply-chain covert channel and design a verification gate.',
    '[
      {"id": "EX-4A", "title": "Deterministic Build Log", "body": "All 4 compiler outputs share identical AST hashes, yet SHA-256 differs solely in uninitialized stack frame padding inside the enclave loader."},
      {"id": "EX-4B", "title": "Air-Gap Boundary", "body": "Signed manifests are carried across optical diodes; metadata JSON is stripped, leaving only binary payload framing."}
    ]'::jsonb,
    '[
      {"id": "CANONICAL_REPRODUCIBLE_STRIP", "label": "Zero-Pad Canonicalization + Independent Re-Build Hash", "summary": "Zero all compiler padding bytes and require independent clean-room compilation before optical diode transfer.", "riskTag": "SUPPLY CHAIN"},
      {"id": "COMPARE_TIMESTAMPS_ONLY", "label": "Verify Manifest Timestamps", "summary": "Accept builds whenever AST hash and timestamp match.", "riskTag": "COVERT BYPASS"}
    ]'::jsonb,
    'ON_DECISION',
    'COMPLICATION: CLEAN-ROOM COMPILER LATENCY EXCEEDS HOTFIX SLA',
    'A full clean-room rebuild takes 4 minutes, exceeding the 90-second hotfix budget. Justify how deterministic normalization + hardware-measured AST attestation closes the covert channel within budget.',
    'Address covert entropy smuggling via compiler padding.',
    'Challenge answers that ignore covert channels in non-AST padding sections.',
    '{
      "preferredStrategyId": "CANONICAL_REPRODUCIBLE_STRIP",
      "forbiddenLeakPhrases": ["CANONICAL_REPRODUCIBLE_STRIP"],
      "keyConcepts": ["padding covert channel", "clean-room normalization", "optical diode", "90s budget"],
      "idealReasoning": "Padding bytes bypass AST-only hashing across the optical diode; canonical zero-fill normalization + enclave measurement detects covert entropy within the 90s SLA."
    }'::jsonb,
    '[
      {"key": "correctness", "label": "Covert Channel Identification", "maxPoints": 12},
      {"key": "constraints", "label": "90s Normalization Trade-Off", "maxPoints": 13}
    ]'::jsonb,
    FALSE
),
(
    5,
    'post-containment-failsafe-protocol',
    'POST-CONTAINMENT FAILSAFE PROTOCOL',
    'CHALLENGE 5 • GOVERNANCE SYNTHESIS',
    5,
    360,
    25.00,
    'Optional Extension (enabled when CMS Challenge Count = 5): After isolating Ultron shards, Avengers Command must adopt an irreversible governance rule preventing future autonomous AI directives from self-modifying emergency thresholds. Evaluate competing multi-party recovery policies under adversarial insider scenarios.',
    '[
      {"id": "EX-5A", "title": "Custody Split Proposal", "body": "2-of-3 hardware quorum (Stark Engineering, Shield Operations, Blind Judiciary) vs single-commander override during comms blackout."},
      {"id": "EX-5B", "title": "Comms Blackout Threat Model", "body": "Solar flare interference can partition 1 custody site for up to 12 minutes."}
    ]'::jsonb,
    '[
      {"id": "TIME_LOCKED_QUORUM_DECAY", "label": "2-of-3 Threshold + Time-Locked Bounded Degraded Mode", "summary": "Require 2-of-3 quorum for permanent rule edits; allow time-bounded read-only safe mode under verified partition.", "riskTag": "GOVERNANCE"},
      {"id": "SINGLE_COMMAND_BYPASS", "label": "Unilateral Emergency Bypass", "summary": "Let any single operator override policy unilaterally whenever flare alerts fire.", "riskTag": "INSIDER SPOOF"}
    ]'::jsonb,
    'ON_DECISION',
    'COMPLICATION: SPOOFED SOLAR FLARE TELEMETRY ALERT',
    'An insider or rogue subroutine can synthesize solar-flare telemetry to trigger degraded mode on demand. Defend how your governance protocol prevents spoofed partition triggers from weakening threshold custody.',
    'Must distinguish reversible safe-mode stasis from irreversible threshold escalation.',
    'Press participants on why flare-triggered single-party overrides create a trivial downgrade attack.',
    '{
      "preferredStrategyId": "TIME_LOCKED_QUORUM_DECAY",
      "forbiddenLeakPhrases": ["TIME_LOCKED_QUORUM_DECAY"],
      "keyConcepts": ["downgrade attack", "2-of-3 custody", "fail-safe stasis vs write escalation", "time lock"],
      "idealReasoning": "Single-party partition bypass lets attackers spoof outages to downgrade custody; partition mode must restrict actions to fail-safe read-only stasis while policy edits always demand verified 2-of-3 quorum."
    }'::jsonb,
    '[
      {"key": "correctness", "label": "Downgrade Attack Prevention", "maxPoints": 12},
      {"key": "reasoning", "label": "Fail-Safe Stasis Governance Design", "maxPoints": 13}
    ]'::jsonb,
    FALSE
)
ON CONFLICT (challenge_order) DO NOTHING;
