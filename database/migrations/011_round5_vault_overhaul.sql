-- ============================================================================
-- Migration 011: Round 5 — THE DOOMSDAY VAULT ("Protocol Eclipse")
-- Narrative Overhaul, Multi-Chapter Evidence Locker, Clue Fragments,
-- Progressive Hints, Safe Bypass Recovery, Pairwise Timeline Scoring,
-- Squad OCC Drafts, Idempotency Keys & Versioned Story CMS
-- ============================================================================

-- 1. Upgrade Round 5 timer & competition policy (60-minute flagship finale)
UPDATE rounds
   SET title = 'The Doomsday Vault',
       theme_hero = 'Citadel Sector 7 • Protocol Eclipse',
       tagline = 'Five chapters. One hidden betrayal. Breach the Doomsday Vault before T = 0.',
       grace_buffer_seconds = 0,
       config_json = COALESCE(config_json, '{}'::jsonb) || jsonb_build_object(
         'duration_seconds', 3600,
         'wrong_answer_cooldown_seconds', 3,
         'free_attempts_before_cooldown', 3,
         'escalation_cooldowns_seconds', jsonb_build_array(15, 30, 60),
         'bypass_attempt_threshold', 5,
         'bypass_time_threshold_seconds', 480,
         'checkpoint_lockouts_enabled', false,
         'post_game_recap_released', false,
         'ai_tutor_enabled', true,
         'ai_requests_per_min', 6,
         'optional_discovery_bonus_pts', 5,
         'fragment_synergy_pts', 5,
         'max_round_score', 140
       ),
       updated_at = NOW()
 WHERE id = 5;

-- 2. Extend r5_gates with narrative metadata & pacing
ALTER TABLE r5_gates
  ADD COLUMN IF NOT EXISTS chapter_subtitle VARCHAR(120),
  ADD COLUMN IF NOT EXISTS story_intro TEXT,
  ADD COLUMN IF NOT EXISTS story_unlock_note TEXT,
  ADD COLUMN IF NOT EXISTS suggested_minutes INT NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS max_points NUMERIC(8,2) NOT NULL DEFAULT 20;

-- 3. Extend r5_questions with CORE vs OPTIONAL, multi-tier hints, evidence links & opaque media keys
ALTER TABLE r5_questions
  ADD COLUMN IF NOT EXISTS question_role VARCHAR(16) NOT NULL DEFAULT 'CORE',
  ADD COLUMN IF NOT EXISTS hint_tiers_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS max_points NUMERIC(8,2) NOT NULL DEFAULT 20,
  ADD COLUMN IF NOT EXISTS evidence_refs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS media_key VARCHAR(48);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'r5_questions_role_check'
  ) THEN
    ALTER TABLE r5_questions
      ADD CONSTRAINT r5_questions_role_check CHECK (question_role IN ('CORE', 'OPTIONAL'));
  END IF;
END$$;

-- 4. Extend r5_team_progress & r5_tactical_state with hints, bypasses, fragments & closure state
ALTER TABLE r5_team_progress
  ADD COLUMN IF NOT EXISTS unlocked_hints_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS bypass_used BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS bypass_reason TEXT,
  ADD COLUMN IF NOT EXISTS bypass_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS best_partial_score NUMERIC(8,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS core_attempts INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS state_version INT NOT NULL DEFAULT 1;

ALTER TABLE r5_tactical_state
  ADD COLUMN IF NOT EXISTS collected_fragments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS fallback_decrypted_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS final_closure_status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS final_submitted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS final_snapshot_json JSONB,
  ADD COLUMN IF NOT EXISTS ai_requests_count INT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS judge_bonus_notes TEXT;

-- 5. Evidence Locker Catalog
CREATE TABLE IF NOT EXISTS r5_evidence_items (
    evidence_id          VARCHAR(32) PRIMARY KEY,
    chapter_number       INT NOT NULL REFERENCES r5_gates(gate_number) ON DELETE CASCADE,
    title                VARCHAR(120) NOT NULL,
    category             VARCHAR(32) NOT NULL CHECK (category IN ('IMAGE','AUDIO','LOG','REGISTRY','TECHNICAL','FALLBACK')),
    is_primary_clue      BOOLEAN NOT NULL DEFAULT TRUE,
    authenticity_status  VARCHAR(32) NOT NULL,
    source_label         VARCHAR(96) NOT NULL,
    occurred_at_utc      VARCHAR(48),
    displayed_timestamp  VARCHAR(64),
    created_at_utc       VARCHAR(48),
    narrative_summary    TEXT NOT NULL,
    content_text         TEXT NOT NULL,
    media_key            VARCHAR(48),
    depends_on_json      JSONB NOT NULL DEFAULT '[]'::jsonb,
    contributes_fragment VARCHAR(16),
    accessibility_json   JSONB,
    is_active            BOOLEAN NOT NULL DEFAULT TRUE
);

-- 6. Versioned Narrative Graph & Epilogue Reveals
CREATE TABLE IF NOT EXISTS r5_narrative_versions (
    id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_number            INT NOT NULL UNIQUE,
    title                     VARCHAR(120) NOT NULL,
    central_incident          TEXT NOT NULL,
    opening_briefing          TEXT NOT NULL,
    stage1_ending_reveal      TEXT NOT NULL,
    stage2_postgame_recap_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    characters_json           JSONB NOT NULL DEFAULT '[]'::jsonb,
    validation_report_json    JSONB,
    is_published              BOOLEAN NOT NULL DEFAULT FALSE,
    published_at              TIMESTAMPTZ,
    updated_by                UUID REFERENCES users(id),
    created_at                TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Squad Multi-Device Draft Autosave (OCC) & Idempotency
CREATE TABLE IF NOT EXISTS r5_squad_drafts (
    team_id              UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    draft_key            VARCHAR(64) NOT NULL,
    payload_json         JSONB NOT NULL DEFAULT '{}'::jsonb,
    version              INT NOT NULL DEFAULT 1,
    updated_by_user_id   UUID REFERENCES users(id),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (team_id, draft_key)
);

CREATE TABLE IF NOT EXISTS r5_idempotency_keys (
    team_id              UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    action_key           VARCHAR(128) NOT NULL,
    status_code          INT NOT NULL DEFAULT 200,
    response_json        JSONB NOT NULL,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (team_id, action_key)
);

-- 8. Structurally Isolated Vault AI Tutor Conversations
CREATE TABLE IF NOT EXISTS r5_ai_tutor_turns (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id              UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id              UUID REFERENCES users(id),
    chapter_number       INT NOT NULL,
    user_prompt          TEXT NOT NULL,
    assistant_reply      TEXT NOT NULL,
    provider_used        VARCHAR(24) NOT NULL,
    injection_detected   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Seed Five Narrative Chapters ("Protocol Eclipse")
UPDATE r5_gates SET
  chapter_subtitle = 'Visual Forensics • Corridor Optical Buffer CAM-07B',
  story_intro = 'At 21:44 UTC, Sub-Level Vault B sealed itself mid-calibration. Oversight Deputy Viktor Orlov insists Security Chief Marcus Thorne killed power, while Chief Architect Dr. Elena Vance remains unreachable inside. Inspect the optical camera still captured six minutes before the seal.',
  story_unlock_note = 'Corridor telemetry reveals an unauthorized firmware override running BEFORE the thermal spike.',
  suggested_minutes = 11,
  max_points = 20
WHERE gate_number = 1;

UPDATE r5_gates SET
  chapter_subtitle = 'Analytical Deduction • Access Registry & Red-Herring Audit',
  story_intro = 'Orlov handed over the maintenance relay dump claiming a 42.8 Hz vibration spike proves an outside EMP team breached Sector 7. Cross-reference Citadel badge records and Chapter 1''s glass reflection to uncover who actually pushed the overload firmware.',
  story_unlock_note = 'Credential cross-checks point to Oversight Deputy Viktor Orlov (#009)—and expose the 42.8 Hz alert as benign turbine noise.',
  suggested_minutes = 12,
  max_points = 20
WHERE gate_number = 2;

UPDATE r5_gates SET
  chapter_subtitle = 'Audio Intelligence • Vault B Acoustic Pulse Bridge',
  story_intro = 'An air-gapped ultrasonic relay inside Vault B transmitted a 6-second modulated tone burst just before silence fell. Decode the three-cluster beacon rhythm (either via playback or the timestamped signal envelope) to learn who locked the Vault and why.',
  story_unlock_note = 'Dr. Elena Vance (#417) sealed Vault B deliberately using SEAL-OMEGA to stop thermal venting—contradicting Orlov''s sabotage claim.',
  suggested_minutes = 12,
  max_points = 20
WHERE gate_number = 3;

UPDATE r5_gates SET
  chapter_subtitle = 'Chronological Reconstruction • Cross-Timezone SIEM Correlation',
  story_intro = 'Six server logs arrived from four separate clock zones (IST +05:30, EST -05:00, CET +01:00, UTC). Normalize every event to UTC execution time so Commander Thorne''s containment role—and Orlov''s post-facto cover alert—stand in true causal order.',
  story_unlock_note = 'All timestamps align: Firmware bypass (21:12Z) preceded Vance''s Seal (21:44Z), which preceded Thorne''s outer bulkhead drop (21:45Z).',
  suggested_minutes = 13,
  max_points = 20
WHERE gate_number = 4;

UPDATE r5_gates SET
  chapter_subtitle = 'The Doomsday Vault • Protocol Eclipse Stabilization',
  story_intro = 'Everything converges at Vault B''s Primary Stabilization Bus. Combine your four Clue Fragments (or use the Fallback Decryption Terminal to reconstruct any bypassed chapter) to assemble the official stabilization vector and release Dr. Vance safely.',
  story_unlock_note = 'Protocol Eclipse stabilized! Containment interlocks disengaged and the complete case file is sealed.',
  suggested_minutes = 12,
  max_points = 20
WHERE gate_number = 5;

-- 10. Seed Evidence Inventory (`EV5-*`)
INSERT INTO r5_evidence_items (
  evidence_id, chapter_number, title, category, is_primary_clue, authenticity_status,
  source_label, occurred_at_utc, displayed_timestamp, created_at_utc,
  narrative_summary, content_text, media_key, depends_on_json, contributes_fragment, accessibility_json
) VALUES
(
  'EV5-C1-STILL', 1, 'Corridor 07B Optical Frame (CAM-07B)', 'IMAGE', TRUE, 'AUTHENTIC',
  'Optics Node CAM-07B', '2026-12-11T21:38:00Z', '22:38:00 CET (+01:00)', '2026-12-11T21:38:10Z',
  'Surveillance frame captured 6 minutes before Vault B lockdown.',
  'Telemetry overlay reads CORE TEMP: 445 K vs safe 380 K cap. Inspect the high-res CAM-07B frame directly to identify the active override firmware ID and inspect the upper-left glass panel of terminal LAT-WEST-02.',
  'vault-img-01', '[]'::jsonb, 'FRAG-01',
  '{"type":"IMAGE_ALT","summary":"Optical still at 22:38 CET showing Coolant Conduit C at 445K, thermal override footer banner, and terminal LAT-WEST-02 glass reflection containing an operator badge trace."}'::jsonb
),
(
  'EV5-C1-SPEC', 1, 'AETHER-IX Thermal Safety Spec Excerpt', 'TECHNICAL', FALSE, 'AUTHENTIC',
  'Engineering Archive REV-4', NULL, NULL, '2026-12-01T10:00:00Z',
  'Design threshold manual for Project AETHER-IX.',
  'Normal factory firmware FW-40S enforces an automatic thermal scram at 380 K. Any logged run exceeding 380 K with alerts suppressed requires an alternate unsigned firmware build loaded from a west-wing console.',
  NULL, '[]'::jsonb, NULL, NULL
),
(
  'EV5-C2-BADGES', 2, 'Citadel Senior Staff Credential Registry', 'REGISTRY', TRUE, 'AUTHENTIC',
  'Citadel Identity Vault', NULL, NULL, '2026-12-10T09:00:00Z',
  'Authoritative badge-to-personnel roster for Sector 7.',
  'Badge #009: Director Viktor Orlov (Oversight Deputy, granted Terminal LAT-WEST-02 override key) | Badge #204: Commander Marcus Thorne (Outer Bulkhead Security) | Badge #311: Soren Patel (Chennai Mirror Tech) | Badge #417: Dr. Elena Vance (Vault Architect, Core Seal Auth).',
  NULL, '["EV5-C1-STILL"]'::jsonb, 'FRAG-02', NULL
),
(
  'EV5-C2-TEMP', 2, 'Auxiliary Vibration & Relay Ticket #R-42', 'LOG', FALSE, 'AUTHENTIC_RED_HERRING',
  'Sector 7 Diagnostics', '2026-12-11T21:35:00Z', '22:35:00 CET (+01:00)', '2026-12-11T21:35:04Z',
  'Submitted by Orlov as "proof of external EMP attack", but disproved by baseline specs.',
  'Sensor Log: Coolant Pump B acoustic vibration measured 42.8 Hz for 9 seconds. Engineering Footnote: Standard operational harmonic for Backup Coolant Turbines under load is 40.0–45.0 Hz (nominal, non-hostile).',
  NULL, '["EV5-C1-SPEC"]'::jsonb, NULL, NULL
),
(
  'EV5-C3-AUDIO', 3, 'Vault B Ultrasonic Beacon Recording', 'AUDIO', TRUE, 'AUTHENTIC',
  'Vault B Air-Gapped Audio Bridge', '2026-12-11T21:44:10Z', '21:44:10 UTC', '2026-12-11T21:46:30Z',
  '6-second telemetry carrier transmitted right before containment isolation.',
  'Three discrete 660 Hz pulse clusters followed by carrier metadata footer: "PROTOCOL SEAL-OMEGA ENGAGED TO CONTAIN 445K RUNAWAY. OUTER DOORS OPEN."',
  'vault-aud-01', '["EV5-C2-BADGES"]'::jsonb, 'FRAG-03',
  '{
    "type":"AUDIO_PULSE_ENVELOPE",
    "carrierNote":"Transmission Header: INTERNAL CONTAINMENT PROTOCOL SEAL-OMEGA ENGAGED — ORIGIN AUTH BADGE [Cluster A - Cluster B - Cluster C]",
    "segments":[
      {"window":"0.40s – 1.75s","label":"Burst Cluster A","pulseCount":4,"frequencyHz":660},
      {"window":"1.75s – 2.55s","label":"Inter-Digit Guard Silence","pulseCount":0,"frequencyHz":0},
      {"window":"2.55s – 2.85s","label":"Burst Cluster B","pulseCount":1,"frequencyHz":660},
      {"window":"2.85s – 3.65s","label":"Inter-Digit Guard Silence","pulseCount":0,"frequencyHz":0},
      {"window":"3.65s – 5.85s","label":"Burst Cluster C","pulseCount":7,"frequencyHz":660}
    ],
    "footer":"Carrier Tag: SEAL-OMEGA activated from inside Vault B before Bulkhead-N dropped."
  }'::jsonb
),
(
  'EV5-C4-LOGS', 4, 'Cross-Node SIEM Time-Series Extract (6 Records)', 'LOG', TRUE, 'MIXED_TIMELINE',
  'Citadel SIEM Correlator', NULL, NULL, '2026-12-11T21:55:00Z',
  'Six raw incident timestamps emitted across IST (+05:30), EST (-05:00), CET (+01:00), and UTC.',
  'EVT-5A [02:25:00 IST+1 (20:55 UTC)]: Patel archives clean 380K baseline | EVT-5B [16:12:00 EST (21:12 UTC)]: Badge #009 flashes FW-88R | EVT-5C [22:38:00 CET (21:38 UTC)]: CAM-07B sees 445K conduit | EVT-5D [21:44:10 UTC]: Vance triggers SEAL-OMEGA | EVT-5E [22:45:05 CET (21:45:05 UTC)]: Thorne seals outer Bulkhead-N | EVT-5F [16:51:00 EST (21:51 UTC)]: Orlov files cover alert accusing Thorne.',
  NULL, '["EV5-C3-AUDIO"]'::jsonb, 'FRAG-04', NULL
),
(
  'EV5-C5-DECRYPT', 5, 'Vault B Fallback Decryption Matrix', 'FALLBACK', FALSE, 'AUTHENTIC',
  'Vault B Emergency Bus', NULL, NULL, '2026-12-11T21:44:15Z',
  'Backup recovery bus allowing teams missing any earlier fragment to reconstruct it directly from unlocked evidence.',
  'Each Vault coordinate corresponds cleanly to one investigation pillar: [1] Firmware override code from CAM-07B, [2] Last name of Badge #009 holder, [3] Three-digit Seal-Omega initiator badge, [4] 4-digit UTC HHMM timestamp of the first hostile firmware push.',
  NULL, '["EV5-C4-LOGS"]'::jsonb, NULL, NULL
)
ON CONFLICT (evidence_id) DO UPDATE SET
  chapter_number = EXCLUDED.chapter_number,
  title = EXCLUDED.title,
  category = EXCLUDED.category,
  is_primary_clue = EXCLUDED.is_primary_clue,
  authenticity_status = EXCLUDED.authenticity_status,
  source_label = EXCLUDED.source_label,
  occurred_at_utc = EXCLUDED.occurred_at_utc,
  displayed_timestamp = EXCLUDED.displayed_timestamp,
  created_at_utc = EXCLUDED.created_at_utc,
  narrative_summary = EXCLUDED.narrative_summary,
  content_text = EXCLUDED.content_text,
  media_key = EXCLUDED.media_key,
  depends_on_json = EXCLUDED.depends_on_json,
  contributes_fragment = EXCLUDED.contributes_fragment,
  accessibility_json = EXCLUDED.accessibility_json,
  is_active = TRUE;

-- 11. Seed Canonical Version 1 Narrative Bible
INSERT INTO r5_narrative_versions (
  version_number, title, central_incident, opening_briefing, stage1_ending_reveal,
  stage2_postgame_recap_json, characters_json, is_published, published_at
) VALUES (
  1,
  'Protocol Eclipse: The Latverian Chrono-Vault',
  'Director Viktor Orlov secretly pushed unsigned firmware FW-88R (bypass DELTA-09) at 21:12 UTC to extract extra Chrono-Flux above 380 K. Chief Architect Dr. Elena Vance (#417) detected the 445 K thermal runaway, locked Vault B internally (SEAL-OMEGA), and transmitted beacon 4-1-7 while Commander Thorne (#204) sealed outer Bulkhead-N to protect the Citadel.',
  'Vault B locked itself at 21:44 UTC during Project AETHER-IX calibration. Deputy Director Viktor Orlov claims Security Commander Marcus Thorne sabotaged external conduits while Architect Elena Vance disappeared inside. Audit the recovered forensics across five security gates to expose what actually occurred before core shutdown.',
  'VAULT STABILIZED • SEAL-OMEGA DISENGAGED: With the authentic vector (Viktor Orlov / FW-88R / Seal #417 / 21:12 UTC) verified, Vault B''s containment hatches vent safely. Dr. Elena Vance steps onto the catwalk with the uncorrupted Null-Key Core intact, Commander Marcus Thorne is cleared of sabotage, and Oversight Security places Viktor Orlov under immediate arrest for falsifying incident logs. (Complete post-game case walkthrough & red-herring annotations unlock once Admin closes Round 5.)',
  jsonb_build_object(
    'headline', 'Full Post-Game Intelligence Debrief: Protocol Eclipse',
    'truthSummary', 'Every anomaly noticed in Gate 1 traced straight back to 21:12 UTC: Orlov flashed unsigned firmware FW-88R on LAT-WEST-02 (badge reflection #009), triggering a 445 K coolant excursion. Neither Soren Patel''s 42.8 Hz pump ticket nor Thorne''s 21:45 UTC outer bulkhead lock caused the crisis—both were normal/protective responses.',
    'characterResolutions', jsonb_build_array(
      jsonb_build_object('name', 'Dr. Elena Vance (#417)', 'verdict', 'PROTECTIVE DEFENDER — Triggered SEAL-OMEGA inside Vault B at 21:44:10 UTC and sent acoustic beacon 4-1-7.'),
      jsonb_build_object('name', 'Commander Marcus Thorne (#204)', 'verdict', 'VINDICATED — Dropped outer Bulkhead-N at 21:45:05 UTC solely to contain thermal venting.'),
      jsonb_build_object('name', 'Director Viktor Orlov (#009)', 'verdict', 'CULPRIT — Pushed FW-88R at 16:12 EST (21:12 UTC) and filed a forged 21:51 UTC blame alert.'),
      jsonb_build_object('name', 'Soren Patel (#311)', 'verdict', 'EXONERATED WITNESS — Chennai mirror 02:25 IST+1 clock matched 20:55 UTC pre-incident baseline.')
    ),
    'redHerringsExposed', jsonb_build_array(
      'EV5-C2-TEMP 42.8 Hz reading fell strictly within normal 40–45 Hz backup coolant pump harmonics.',
      'EVT-5A IST (+05:30) timestamp 02:25 next-day only looked later than EST 16:12 until normalized to UTC.'
    ),
    'masterChronologyUtc', jsonb_build_array(
      '20:55:00Z — EVT-5A: Clean 380 K baseline archived by Soren Patel (02:25 IST+1)',
      '21:12:00Z — EVT-5B: Viktor Orlov (#009) flashes FW-88R overload on LAT-WEST-02 (16:12 EST)',
      '21:38:00Z — EVT-5C: CAM-07B captures 445 K conduit + #009 terminal reflection (22:38 CET)',
      '21:44:10Z — EVT-5D: Elena Vance (#417) activates SEAL-OMEGA & sends 4-1-7 beacon (UTC)',
      '21:45:05Z — EVT-5E: Marcus Thorne (#204) seals outer Bulkhead-N (22:45:05 CET)',
      '21:51:00Z — EVT-5F: Orlov transmits cover alert accusing Thorne (16:51 EST)'
    )
  ),
  jsonb_build_array(
    jsonb_build_object('id', 'VANCE', 'name', 'Dr. Elena Vance', 'badge', '#417', 'role', 'Chief Vault Architect'),
    jsonb_build_object('id', 'THORNE', 'name', 'Commander Marcus Thorne', 'badge', '#204', 'role', 'Citadel Security Chief'),
    jsonb_build_object('id', 'ORLOV', 'name', 'Director Viktor Orlov', 'badge', '#009', 'role', 'Oversight Deputy'),
    jsonb_build_object('id', 'PATEL', 'name', 'Soren Patel', 'badge', '#311', 'role', 'Telemetry Mirror Tech')
  ),
  TRUE,
  NOW()
)
ON CONFLICT (version_number) DO NOTHING;

-- 12. Seed Story-Native Questions (Only when no custom questions occupy those slots)
INSERT INTO r5_questions (
  gate_number, display_order, question_role, prompt_text, media_key, options_json,
  correct_answer_json, accepted_aliases_json, vault_clue_reward, hint_text, hint_tiers_json, max_points, evidence_refs_json
)
VALUES
(
  1, 1, 'CORE',
  'Examine the CAM-07B optical still in your Evidence Locker (EV5-C1-STILL). Which unauthorized firmware build ID in the bottom telemetry banner overrode the 380 K thermal safety limit?',
  'vault-img-01', NULL,
  '"FW-88R"'::jsonb, '["FW88R","FW 88R","DELTA-09","FIRMWARE FW-88R"]'::jsonb,
  'FRAG-01: OVERLOAD FW-88R @ LAT-WEST-02',
  'Check the amber thermal override telemetry bar below the coolant schematic.',
  '["Focus on the telemetry footer banner beneath Coolant Conduit C (EV5-C1-STILL).","Notice the bypass identifier compared against the safe FW-40S baseline in EV5-C1-SPEC.","Look for the alphanumeric code shaped like FW-##R."]'::jsonb,
  20, '["EV5-C1-STILL","EV5-C1-SPEC"]'::jsonb
),
(
  1, 2, 'OPTIONAL',
  '[OPTIONAL OBSERVATION +5 PTS] Inspect the top-left console reflection on LAT-WEST-02 in EV5-C1-STILL. What 3-digit operator badge number is reflected in the glass?',
  'vault-img-01', NULL,
  '"009"'::jsonb, '["#009","BADGE 009","BADGE #009","9"]'::jsonb,
  NULL,
  'Look closely at the cyan reflection etched onto the upper-left glass display.',
  '["Zoom into the upper-left terminal glass panel labeled LAT-WEST-02.","A three-digit security badge ID starting with double zeros is glowing in cyan.","Read the three digits verbatim (e.g. 009)."]'::jsonb,
  5, '["EV5-C1-STILL"]'::jsonb
),
(
  2, 1, 'CORE',
  'Cross-reference the LAT-WEST-02 console badge reflection from Chapter 1 against the Citadel Credential Registry (EV5-C2-BADGES). Identify the full name of the official who authorized FW-88R.',
  NULL, NULL,
  '"VIKTOR ORLOV"'::jsonb, '["ORLOV","DIRECTOR ORLOV","DIRECTOR VIKTOR ORLOV","V ORLOV"]'::jsonb,
  'FRAG-02: CULPRIT VIKTOR ORLOV (#009)',
  'Match the 3-digit badge number from Terminal LAT-WEST-02 against EV5-C2-BADGES.',
  '["Recall the 3-digit badge reflection on LAT-WEST-02 (#009) from Chapter 1.","Look up Badge #009 inside EV5-C2-BADGES (Citadel Credential Registry).","Enter the full name of the Badge #009 holder (First + Last name)."]'::jsonb,
  20, '["EV5-C1-STILL","EV5-C2-BADGES"]'::jsonb
),
(
  2, 2, 'OPTIONAL',
  '[OPTIONAL RED-HERRING AUDIT +5 PTS] Orlov claimed EV5-C2-TEMP shows an EMP attack, yet technical specs mark one frequency as normal coolant turbine harmonic noise. Enter that frequency in Hz.',
  NULL, NULL,
  '"42.8 HZ"'::jsonb, '["42.8","42.8HZ","42 8","42 8 HZ","COOLANT PUMP"]'::jsonb,
  NULL,
  'Check the engineering footnote inside EV5-C2-TEMP comparing 40–45 Hz.',
  '["Inspect EV5-C2-TEMP (Relay Ticket #R-42) in your Evidence Locker.","Notice which Hz measurement falls inside the 40.0–45.0 Hz backup turbine band.","Enter the decimal frequency (e.g. 42.8 Hz)."]'::jsonb,
  5, '["EV5-C2-TEMP"]'::jsonb
),
(
  3, 1, 'CORE',
  'Play the Vault B ultrasonic transmission (or inspect the accessible pulse cluster log in EV5-C3-AUDIO). Count the tones in each of the three separated clusters [Cluster A - Cluster B - Cluster C] to decode the protective initiator badge number.',
  'vault-aud-01', NULL,
  '"417"'::jsonb, '["#417","BADGE 417","4-1-7","4 1 7","ELENA VANCE 417","SEAL-OMEGA 417"]'::jsonb,
  'FRAG-03: PROTECTIVE SEAL #417 (VANCE)',
  'Count the short 660 Hz beeps in each of the three windows separated by 0.8s gaps.',
  '["Listen for three separate bursts separated by silent intervals (or open the Non-Spoiler Pulse Log).","Count exact pulses per cluster: Cluster A pulses, then B pulses, then C pulses.","Combine the three single-digit counts into a 3-digit badge ID (matches Dr. Vance in EV5-C2-BADGES)."]'::jsonb,
  20, '["EV5-C3-AUDIO","EV5-C2-BADGES"]'::jsonb
),
(
  4, 1, 'CORE',
  'Normalize all 6 incident records (EV5-C4-LOGS) from IST (+05:30), EST (-05:00), CET (+01:00), and UTC into true chronological order from earliest occurrence to latest cover alert.',
  NULL,
  '[
    {"id":"EVT-5A","label":"[IST +05:30] 02:25+1 — Soren Patel archives clean 380 K baseline snapshot"},
    {"id":"EVT-5B","label":"[EST -05:00] 16:12 — Badge #009 flashes FW-88R bypass on LAT-WEST-02"},
    {"id":"EVT-5C","label":"[CET +01:00] 22:38 — CAM-07B detects 445 K thermal conduit excursion"},
    {"id":"EVT-5D","label":"[UTC +00:00] 21:44 — Dr. Vance activates SEAL-OMEGA & transmits beacon"},
    {"id":"EVT-5E","label":"[CET +01:00] 22:45 — Commander Thorne seals Outer Bulkhead-N"},
    {"id":"EVT-5F","label":"[EST -05:00] 16:51 — Deputy Orlov broadcasts blame alert accusing Thorne"}
  ]'::jsonb,
  '["EVT-5A","EVT-5B","EVT-5C","EVT-5D","EVT-5E","EVT-5F"]'::jsonb,
  '[]'::jsonb,
  'FRAG-04: CAUSAL PIVOT 21:12Z -> 21:44Z -> 21:45Z',
  'Convert every local time to UTC: IST subtracts 5h30m, CET subtracts 1h, EST adds 5h.',
  '["Remember: IST +05:30 (02:25 next day) minus 5h30m = 20:55 UTC!","Convert EST (-05:00) by adding +5h00m (16:12 EST = 21:12 UTC; 16:51 EST = 21:51 UTC).","Convert CET (+01:00) by subtracting 1h00m (22:38 = 21:38 UTC; 22:45 = 21:45 UTC)."]'::jsonb,
  20, '["EV5-C4-LOGS"]'::jsonb
),
(
  4, 2, 'OPTIONAL',
  '[OPTIONAL CONTRADICTION CHECK +5 PTS] Why did Orlov accuse Commander Thorne despite Vault B already being sealed internally before Bulkhead-N dropped?',
  NULL,
  NULL,
  '"COVERUP"'::jsonb, '["TO HIDE FW-88R","FRAME THORNE","TIMEZONE CONFUSION","HIDE HIS SABOTAGE","BLAME SHIFT","COVER UP"]'::jsonb,
  NULL,
  'Compare EVT-5B (Orlov at 21:12 UTC) and EVT-5E (Thorne at 21:45 UTC) with Orlov''s 21:51 UTC alert.',
  '["Look at who flashed FW-88R first and who was locked outside Bulkhead-N.","Orlov waited until 21:51 UTC after being shut out to deflect blame onto Thorne.","Enter the 1-2 word motive summary (e.g. COVERUP or FRAME THORNE)."]'::jsonb,
  5, '["EV5-C4-LOGS","EV5-C2-BADGES"]'::jsonb
),
(
  5, 1, 'CORE',
  'Assemble the Final Vault Stabilization Vector in format <INSTIGATOR_SURNAME>-<FIRMWARE>-<SEAL_BADGE>-<BYPASS_UTC_HHMM> combining Chapters 1–4 deductions.',
  NULL, NULL,
  '"ORLOV-FW88R-417-2112"'::jsonb,
  '["ORLOV-FW-88R-417-2112","VIKTOR ORLOV-FW88R-417-2112","ORLOV FW88R 417 2112","ORLOV FW 88R 417 2112","ORLOV-DELTA09-417-2112"]'::jsonb,
  'VAULT BREACHED: PROTOCOL ECLIPSE',
  'Combine [Instigator Surname]-[Firmware Flag]-[Seal-Omega Badge]-[Bypass Time UTC HHMM].',
  '["Use the 4 pillars: Orlov (Ch.2) + FW88R (Ch.1) + 417 (Ch.3) + 2112 (16:12 EST in UTC from Ch.4).","Connect the four tokens without spaces using hyphens (or spaces).","Exact pattern example: SURNAME-FW88R-###-HHMM."]'::jsonb,
  20, '["EV5-C1-STILL","EV5-C2-BADGES","EV5-C3-AUDIO","EV5-C4-LOGS","EV5-C5-DECRYPT"]'::jsonb
)
ON CONFLICT (gate_number, display_order) DO NOTHING;
