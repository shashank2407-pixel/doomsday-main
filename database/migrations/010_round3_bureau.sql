-- Round 3: The Avengers Intelligence Bureau (Complete Digital Forensic Competition)
-- Preserves legacy r3_dossiers/r3_images/r3_submissions compatibility for existing security tests
-- while adding multi-member team permissions, OCC versioned workspaces, canonical 5-case Bureau tables,
-- deterministic + async AI provisional grading queue, private participant AI assistant logs, and judge audits.

-- 1. Enable multiple participant login accounts per team & designated Team Submitter permission
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_team_id_key;

ALTER TABLE teams
  ADD COLUMN IF NOT EXISTS designated_submitter_user_id UUID REFERENCES users(id) ON DELETE SET NULL;

UPDATE teams t
   SET designated_submitter_user_id = (
     SELECT u.id
       FROM users u
      WHERE u.team_id = t.id
        AND u.role_code = 'TEAM'
      ORDER BY u.created_at ASC
      LIMIT 1
   )
 WHERE t.designated_submitter_user_id IS NULL;

CREATE TABLE IF NOT EXISTS team_submitter_audits (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                     UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    previous_submitter_user_id  UUID REFERENCES users(id) ON DELETE SET NULL,
    new_submitter_user_id       UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_user_id               UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason                      TEXT NOT NULL,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Configure Round 3 (id = 3) Bureau timing (strict 30m = 1800s cutoff, zero grace buffer) & test mode settings
UPDATE rounds
   SET title = 'THE AVENGERS INTELLIGENCE BUREAU',
       tagline = 'Digital Forensic Investigation • Verify claims, reconstruct timelines & defend conclusions.',
       grace_buffer_seconds = 0,
       config_json = jsonb_set(
         jsonb_set(
           jsonb_set(
             jsonb_set(
               jsonb_set(
                 jsonb_set(
                   COALESCE(config_json, '{}'::jsonb),
                   '{duration_seconds}',
                   '1800'::jsonb,
                   true
                 ),
                 '{published}',
                 'true'::jsonb,
                 true
               ),
               '{ai_enabled}',
               'true'::jsonb,
               true
             ),
             '{ai_assistance_level}',
             COALESCE(config_json->'ai_assistance_level', '2'::jsonb),
             true
           ),
           '{phase_pacing_seconds}',
           '{"briefing":120,"case1":360,"case2":300,"case3":360,"case4":300,"case5":240,"review":120}'::jsonb,
           true
         ),
         '{ai_rate_limits}',
         '{"userPerMin":8,"teamPerMin":18}'::jsonb,
         true
       ),
       updated_at = NOW()
 WHERE id = 3;

-- 3. Round 3 Cases & Server-Only Answer Keys (1..5 = 100 pts)
CREATE TABLE IF NOT EXISTS r3_bureau_cases (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    case_number         INT NOT NULL UNIQUE CHECK (case_number BETWEEN 1 AND 5),
    code                VARCHAR(32) NOT NULL UNIQUE,
    title               TEXT NOT NULL,
    category            TEXT NOT NULL,
    suggested_seconds   INT NOT NULL CHECK (suggested_seconds >= 5 AND suggested_seconds <= 1800),
    max_points          NUMERIC(6,2) NOT NULL CHECK (max_points > 0 AND max_points <= 100),
    briefing_md         TEXT NOT NULL,
    objective           TEXT NOT NULL,
    prompt_config_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
    public_rubric_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
    answer_key_json     JSONB NOT NULL DEFAULT '{}'::jsonb,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Round 3 Forensic Evidence Inventory
CREATE TABLE IF NOT EXISTS r3_bureau_evidence (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    evidence_code       VARCHAR(32) NOT NULL UNIQUE,
    case_number         INT NOT NULL CHECK (case_number BETWEEN 1 AND 5),
    evidence_type       VARCHAR(32) NOT NULL CHECK (evidence_type IN ('IMAGE','DIFF_IMAGE','SOURCE_RECORD','TIMELINE_EVENT','WITNESS_STATEMENT')),
    title               TEXT NOT NULL,
    subtitle            TEXT NOT NULL DEFAULT '',
    content_body        TEXT NOT NULL DEFAULT '',
    metadata_json       JSONB NOT NULL DEFAULT '{}'::jsonb,
    asset_id            UUID REFERENCES uploaded_assets(id) ON DELETE SET NULL,
    programmatic_variant VARCHAR(32),
    display_order       INT NOT NULL DEFAULT 1,
    is_active           BOOLEAN NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r3_bureau_evidence_case ON r3_bureau_evidence (case_number, display_order);

-- 5. Shared Team Investigation Workspace with Optimistic Concurrency Control (Versioned Columns)
CREATE TABLE IF NOT EXISTS r3_bureau_team_workspaces (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                 UUID NOT NULL UNIQUE REFERENCES teams(id) ON DELETE CASCADE,
    submission_status       VARCHAR(32) NOT NULL DEFAULT 'IN_PROGRESS'
                            CHECK (submission_status IN ('IN_PROGRESS','SUBMITTED','AUTO_SUBMITTED_PARTIAL')),
    case1_json              JSONB NOT NULL DEFAULT '{}'::jsonb,
    case1_version           INT NOT NULL DEFAULT 1,
    case2_json              JSONB NOT NULL DEFAULT '{}'::jsonb,
    case2_version           INT NOT NULL DEFAULT 1,
    case3_json              JSONB NOT NULL DEFAULT '{}'::jsonb,
    case3_version           INT NOT NULL DEFAULT 1,
    case4_json              JSONB NOT NULL DEFAULT '{}'::jsonb,
    case4_version           INT NOT NULL DEFAULT 1,
    case5_json              JSONB NOT NULL DEFAULT '{}'::jsonb,
    case5_version           INT NOT NULL DEFAULT 1,
    notes_text              TEXT NOT NULL DEFAULT '',
    notes_version           INT NOT NULL DEFAULT 1,
    bookmarks_json          JSONB NOT NULL DEFAULT '[]'::jsonb,
    bookmarks_version       INT NOT NULL DEFAULT 1,
    last_saved_at           TIMESTAMPTZ,
    updated_by_user_id      UUID REFERENCES users(id) ON DELETE SET NULL,
    submitted_at            TIMESTAMPTZ,
    submitted_by_user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. Official Locked Submissions (Manual or Partial Auto-Submitted) + Judge Reviews
CREATE TABLE IF NOT EXISTS r3_bureau_submissions (
    id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                     UUID NOT NULL UNIQUE REFERENCES teams(id) ON DELETE CASCADE,
    submission_type             VARCHAR(32) NOT NULL CHECK (submission_type IN ('OFFICIAL_SUBMITTED','AUTO_SUBMITTED_PARTIAL')),
    receipt_code                VARCHAR(48) NOT NULL UNIQUE,
    idempotency_key             VARCHAR(64) UNIQUE,
    snapshot_json               JSONB NOT NULL,
    payload_sha256              VARCHAR(64) NOT NULL,
    submitted_by_user_id        UUID REFERENCES users(id) ON DELETE SET NULL,
    server_received_at          TIMESTAMPTZ NOT NULL,
    is_locked                   BOOLEAN NOT NULL DEFAULT TRUE,
    is_test_record              BOOLEAN NOT NULL DEFAULT FALSE,
    deterministic_breakdown_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    deterministic_score         NUMERIC(6,2) NOT NULL DEFAULT 0.00,
    ai_grading_status           VARCHAR(24) NOT NULL DEFAULT 'PENDING' CHECK (ai_grading_status IN ('PENDING','RUNNING','COMPLETED','FAILED')),
    ai_provisional_json         JSONB,
    ai_suggested_total          NUMERIC(6,2),
    ai_grading_error            TEXT,
    judge_version               INT NOT NULL DEFAULT 1,
    judge_scores_json           JSONB,
    final_total_score           NUMERIC(6,2),
    judge_comments              TEXT NOT NULL DEFAULT '',
    finalized_by_judge_id       UUID REFERENCES users(id) ON DELETE SET NULL,
    finalized_at                TIMESTAMPTZ,
    score_entry_id              UUID REFERENCES score_entries(id) ON DELETE SET NULL,
    created_at                  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE OR REPLACE FUNCTION prevent_locked_r3_bureau_submission_mutation()
RETURNS TRIGGER AS $$
BEGIN
    IF current_setting('app.allow_admin_purge', true) = 'on' THEN
        RETURN NEW;
    END IF;
    IF OLD.is_locked = TRUE AND (
        NEW.snapshot_json IS DISTINCT FROM OLD.snapshot_json OR
        NEW.payload_sha256 IS DISTINCT FROM OLD.payload_sha256 OR
        NEW.submission_type IS DISTINCT FROM OLD.submission_type OR
        NEW.server_received_at IS DISTINCT FROM OLD.server_received_at
    ) THEN
        RAISE EXCEPTION 'Locked Round 3 Bureau submission snapshot cannot be modified';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_prevent_locked_r3_bureau_submission_mutation ON r3_bureau_submissions;
CREATE TRIGGER trg_prevent_locked_r3_bureau_submission_mutation
    BEFORE UPDATE ON r3_bureau_submissions
    FOR EACH ROW EXECUTE FUNCTION prevent_locked_r3_bureau_submission_mutation();

-- 7. Async Background AI Grading Jobs
CREATE TABLE IF NOT EXISTS r3_bureau_ai_grading_jobs (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submission_id   UUID NOT NULL REFERENCES r3_bureau_submissions(id) ON DELETE CASCADE,
    status          VARCHAR(24) NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','SUCCEEDED','FAILED')),
    attempts        INT NOT NULL DEFAULT 0,
    max_attempts    INT NOT NULL DEFAULT 3,
    last_error      TEXT,
    started_at      TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r3_bureau_jobs_status ON r3_bureau_ai_grading_jobs (status, created_at);

-- 8. Judge Evaluation & Override Audit Trail
CREATE TABLE IF NOT EXISTS r3_bureau_judge_audits (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submission_id           UUID NOT NULL REFERENCES r3_bureau_submissions(id) ON DELETE CASCADE,
    actor_user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    action_type             VARCHAR(32) NOT NULL,
    previous_total_score    NUMERIC(6,2),
    new_total_score         NUMERIC(6,2) NOT NULL,
    previous_scores_json    JSONB,
    new_scores_json         JSONB NOT NULL,
    reason                  TEXT NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. Participant-Private Investigation Assistant Logs (strictly isolated per user_id)
CREATE TABLE IF NOT EXISTS r3_bureau_ai_conversations (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                 UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    case_number             INT NOT NULL CHECK (case_number BETWEEN 1 AND 5),
    turn_number             INT NOT NULL,
    participant_prompt      TEXT NOT NULL,
    assistant_reply         TEXT NOT NULL,
    assistance_level_applied INT NOT NULL DEFAULT 2,
    injection_detected      BOOLEAN NOT NULL DEFAULT FALSE,
    injection_flags_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
    provider_used           TEXT NOT NULL DEFAULT 'simulation',
    latency_ms              INT NOT NULL DEFAULT 0,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r3_bureau_ai_conv_user ON r3_bureau_ai_conversations (user_id, case_number, turn_number);

-- ============================================================================
-- 10. SEED CANONICAL 5 CASES ("OPERATION ASHWOOD" — 100 POINTS TOTAL)
-- ============================================================================
INSERT INTO r3_bureau_cases (case_number, code, title, category, suggested_seconds, max_points, briefing_md, objective, public_rubric_json, answer_key_json)
VALUES
(
  1, 'CASE-1', 'THE ARC REACTOR ANOMALY', 'Visual Forensics', 360, 15.00,
  'Inspect authenticated baseline blueprint EV-1A alongside suspect schematic EV-1B recovered from Orbital Bus B. Determine whether EV-1B was altered, isolate exact modified geometric & checksum properties, and distinguish deliberate schematic tampering from cropping, scaling, or lossy compression.',
  'Compare EV-1A and EV-1B via side-by-side, overlay, and server difference views to verify tampering and reject false compression explanations.',
  '[{"key":"alterationId","label":"Correct alteration identification","maxPoints":6},{"key":"locationProperty","label":"Exact altered location & properties","maxPoints":4},{"key":"explanation","label":"Technical explanation of alteration","maxPoints":3},{"key":"renderingDistinction","label":"Distinguishing alteration from crop/scale/compression","maxPoints":2}]'::jsonb,
  '{"verdict":"ALTERED","acceptedVerdicts":["ALTERED","MODIFIED","TAMPERED"],"targetProperties":["valve b3","v-b3","45","+45","calibration","18px","chk-9b42","upper-right","northeast","ne","checksum","footer"],"idealExplanation":"EV-1B alters Reactor Coolant Valve V-B3 in the upper-right quadrant (rotated +45 degrees open bypass), widens the NE calibration arc gap by 18px, and updates footer checksum from CHK-4A19 to CHK-9B42.","idealRenderingDistinction":"Both images retain exact 960x640 pixel dimensions, identical global coordinate alignment, and crisp edges outside localized edits, ruling out cropping, scaling, or uniform JPEG compression."}'::jsonb
),
(
  2, 'CASE-2', 'THE MISSING SCENE', 'Source Verification', 300, 15.00,
  'Evaluate five submitted source records (SRC-2A through SRC-2E) tied to the contractor claim (Claim M1: a 42N meteoroid crippled AIB-SAT-04 at 14:10 UTC, forcing reactive Patch-44B after outage). Classify every source using exact Bureau taxonomy, distinguish authentic irrelevant artifacts from fabrications, and evaluate claim sufficiency.',
  'Classify all five sources cleanly without mislabeling incomplete evidence as fabricated.',
  '[{"key":"classifications","label":"Five source classifications (1 pt each)","maxPoints":5},{"key":"claimRelation","label":"Correct claim-source mapping","maxPoints":4},{"key":"conclusion","label":"Evidence sufficiency conclusion","maxPoints":3},{"key":"justification","label":"Written verification reasoning","maxPoints":3}]'::jsonb,
  '{"classifications":{"SRC-2A":"AUTHENTIC_RELEVANT","SRC-2B":"AUTHENTIC_IRRELEVANT","SRC-2C":"ALTERED_OR_FABRICATED","SRC-2D":"INSUFFICIENT_TO_VERIFY","SRC-2E":"AUTHENTIC_RELEVANT"},"acceptedStrongestSupport":["SRC-2A","SRC-2E"],"acceptedMisleading":["SRC-2C"],"acceptedConclusions":["CONTRADICTED"],"idealJustification":"SRC-2A proves Patch-44B existed 20 minutes before outage; SRC-2E proves automated Watchdog recovery upon reverting Patch-44B; SRC-2B is true facility HVAC data unrelated to orbit; SRC-2C falsifies 42N damage vs raw 0.4N telemetry; SRC-2D lacks metadata/identity and remains insufficient to verify."}'::jsonb
),
(
  3, 'CASE-3', 'THE IMPOSSIBLE SEQUENCE', 'Timeline Reconstruction', 360, 20.00,
  'Reconstruct six cross-timezone operational records (EVT-01 through EVT-06) into true chronological order from earliest to latest. Identify the deterministic causal/temporal inconsistency proving pre-staged intervention and explain timestamp semantics across local offsets, event occurrence, and log creation.',
  'Order all 6 events strictly by UTC occurrence time and expose how cross-timezone display masked an impossible ticket reference.',
  '[{"key":"ordering","label":"Pairwise timeline ordering (15 pairs -> 8 pts)","maxPoints":8},{"key":"inconsistency","label":"Temporal inconsistency identification","maxPoints":5},{"key":"semantics","label":"Timestamp semantics accuracy","maxPoints":3},{"key":"reasoning","label":"Chronological reasoning justification","maxPoints":4}]'::jsonb,
  '{"correctOrder":["EVT-01","EVT-02","EVT-03","EVT-04","EVT-05","EVT-06"],"inconsistencyKeywords":[["evt-03","09:04","14:04"],["em-882","ticket"],["evt-04","14:10","15:10","before","prior","precedes"]],"idealInconsistency":"EVT-03 (09:04:30 -05:00 = 14:04:30 UTC) manually executes Valve B3 override citing Emergency Ticket #EM-882, yet EVT-04 (15:10:00 +01:00 = 14:10:00 UTC) did not trigger dust ping or emit #EM-882 until 5 minutes 30 seconds later.","idealSemantics":"Distinguishes local wall-clock timezone offsets (IST +05:30, EST -05:00, CET +01:00, PST -08:00) normalized to UTC, as well as physical event occurrence timestamps versus record creation / relay ingestion timestamps."}'::jsonb
),
(
  4, 'CASE-4', 'THE WITNESS WHO WAS RIGHT', 'Contradictory Evidence', 300, 20.00,
  'Inspect four witness statements (WIT-4A through WIT-4D) collected during incident interviews. Classify each rigorously as SUPPORTED, CONTRADICTED, INSUFFICIENT_EVIDENCE, or NOT_RELEVANT, then analyze whether seemingly opposing observations can coexist without forcing false contradictions.',
  'Classify all four witness statements accurately and reconcile Kim green ground console with the orbital Sector-4 drop.',
  '[{"key":"classifications","label":"Four witness classifications (2 pts each)","maxPoints":8},{"key":"coexistence","label":"Contradiction & coexistence analysis","maxPoints":5},{"key":"evidenceRefs","label":"Grounded evidence citations","maxPoints":3},{"key":"reasoning","label":"Analytical justification","maxPoints":4}]'::jsonb,
  '{"classifications":{"WIT-4A":"CONTRADICTED","WIT-4B":"SUPPORTED","WIT-4C":"NOT_RELEVANT","WIT-4D":"INSUFFICIENT_EVIDENCE"},"idealCoexistence":"WIT-4A fails against SRC-2A build time (13:55 UTC < 14:10 UTC). WIT-4B (Building 4 ground bus healthy, 14:37 watchdog recovery) coexists with orbital blackout because fault was isolated to orbital Patch-44B / Valve B3 override (EVT-03, EV-1B, SRC-2E). WIT-4C is genuine non-incident coffee delivery; WIT-4D lacks verifiable date, actors, or system logs."}'::jsonb
),
(
  5, 'CASE-5', 'THE FINAL INVESTIGATION REPORT', 'Integrated Reasoning', 240, 30.00,
  'Synthesize all findings from Cases 1–4 into a defensible intelligence assessment. Cite at least four distinct valid evidence IDs from this investigation, map cross-case connections cleanly, confront unverified gaps explicitly without inventing facts, and justify your calibrated confidence level.',
  'Deliver a complete multi-case synthesis backed by >=4 distinct valid evidence IDs and explicit uncertainty handling.',
  '[{"key":"overallConclusion","label":"Overall forensic conclusion","maxPoints":6},{"key":"evidenceRefs","label":"Distinct valid evidence references (>=4 x 1.5)","maxPoints":6},{"key":"crossCase","label":"Cross-case analytical connections","maxPoints":6},{"key":"uncertainties","label":"Explicit uncertainty & evidence gaps","maxPoints":4},{"key":"consistency","label":"Internal logical consistency","maxPoints":4},{"key":"justification","label":"Calibrated confidence & defense","maxPoints":4}]'::jsonb,
  '{"minDistinctRefs":4,"validEvidenceIds":["EV-1A","EV-1B","EV-1DIFF","SRC-2A","SRC-2B","SRC-2C","SRC-2D","SRC-2E","EVT-01","EVT-02","EVT-03","EVT-04","EVT-05","EVT-06","WIT-4A","WIT-4B","WIT-4C","WIT-4D"],"acceptedConfidenceLevels":["HIGH","MODERATE"],"idealConclusion":"Operation Ashwood Sector-4 blackout was triggered by pre-staged internal firmware (Patch-44B at 13:55Z) and Valve V-B3 bypass (14:04:30Z citing future ticket #EM-882), falsely disguised behind a falsified 42N meteoroid claim (0.4N actual). Primary human actor identity behind WS-KINETIC-09 / SRC-2D remains an open evidentiary gap."}'::jsonb
)
ON CONFLICT (case_number) DO NOTHING;

-- ============================================================================
-- 11. SEED EVIDENCE INVENTORY (18 CANONICAL ITEMS ACROSS CASES 1–4)
-- ============================================================================
INSERT INTO r3_bureau_evidence (evidence_code, case_number, evidence_type, title, subtitle, content_body, metadata_json, programmatic_variant, display_order)
VALUES
('EV-1A', 1, 'IMAGE', 'Baseline Schematic A (Authenticated Vault Capture)', '960x640 PNG • SHA256 Baseline • 13:42:10 UTC',
 'Control schematic captured by AIB-VAULT-IMAGING prior to Patch-44B compile. Shows Reactor Coolant Valve V-B3 closed-horizontal (0 deg), calibration arc nominal gap, footer CHK-4A19.',
 '{"dimensions":"960x640","format":"PNG","capturedAtUtc":"2026-11-18T13:42:10Z","sourceSystem":"AIB-VAULT-IMAGING","checksumTag":"CHK-4A19"}'::jsonb, 'ORIGINAL', 1),

('EV-1B', 1, 'IMAGE', 'Suspect Schematic B (Orbital Bus Dump)', '960x640 PNG • Recovered at 14:04:30 UTC',
 'Schematic attached to manual Actuator Override log EVT-03 on Reactor Bus B. Rendered at identical canvas scale for direct pixel forensics.',
 '{"dimensions":"960x640","format":"PNG","capturedAtUtc":"2026-11-18T14:04:30Z","sourceSystem":"REACTOR-BUS-02","note":"Examine NE quadrant Valve V-B3 angle, arc spacing & footer checksum."}'::jsonb, 'ALTERED', 2),

('EV-1DIFF', 1, 'DIFF_IMAGE', 'Server-Computed Pixel Delta Map |EV-1A - EV-1B|', 'Deterministic Per-Pixel Difference View',
 'Programmatically computed per-channel difference map across exact 960x640 pixels proving zero uniform blur/scale noise.',
 '{"dimensions":"960x640","format":"PNG","method":"exact-pixel-abs-diff"}'::jsonb, 'DIFF', 3),

('SRC-2A', 2, 'SOURCE_RECORD', 'CI Artifact Build Receipt #BLD-449', 'BUILD-CI-KINETIC • Signed SHA256 Digest',
 'Binary: Patch-44B.bin | Compile Finished: 2026-11-18 19:25:00 +05:30 IST (13:55:00 UTC) | Signer: unsigned-staging-flag | Attached to Claim M3.',
 '{"sourceSystem":"BUILD-CI-KINETIC","timezone":"+05:30","occurredAtUtc":"2026-11-18T13:55:00Z","relatedClaim":"Claim M3 (timing of Patch-44B authorship)","signature":"ED25519-VERIFIED"}'::jsonb, NULL, 1),

('SRC-2B', 2, 'SOURCE_RECORD', 'Ground Campus Cafeteria HVAC Telemetry', 'FACILITIES-HVAC-04 • Authentic Sensor CSV',
 'Station: Ground Building 4 Atrium | Temp: 21.5C | Airflow: Nominal | Timestamp: 2026-11-18 14:05:00 UTC.',
 '{"sourceSystem":"FACILITIES-HVAC-04","timezone":"UTC","occurredAtUtc":"2026-11-18T14:05:00Z","relatedClaim":"Facility ambient baseline","signature":"VALID-SENSOR"}'::jsonb, NULL, 2),

('SRC-2C', 2, 'SOURCE_RECORD', 'Vendor Incident Summary PDF Screenshot', 'External Contractor Attachment • Claim M1 (42N Strike)',
 'Submitted screenshot claiming "14:10 UTC: High-velocity 42.0 N meteoroid sheared Exterior Telemetry Bus". Inspection shows non-monospace digit splice over "0.4 N" raw field.',
 '{"sourceSystem":"VENDOR-PORTAL-UPLOAD","timezone":"UTC","relatedClaim":"Claim M1 (42N meteoroid impact)","anomalyNote":"Contradicts raw HULL-SENSOR-NET packet 0.4N & font baseline mismatch"}'::jsonb, NULL, 3),

('SRC-2D', 2, 'SOURCE_RECORD', 'Truncated Unverified Voice Transcript Clip', 'Orphan Buffer • Zero Signature / Zero Clock Metadata',
 'Transcript fragment: "...keep the bypass ready for when the telemetry window opens..." — Missing recording timestamp, workstation ID, speaker biometric hash, and chain-of-custody header.',
 '{"sourceSystem":"UNKNOWN-UNVERIFIED","signature":"NONE","occurredAtUtc":null,"relatedClaim":"Intent attribution"}'::jsonb, NULL, 4),

('SRC-2E', 2, 'SOURCE_RECORD', 'Watchdog Automated Recovery Commit Ledger', 'AIB-INCIDENT-LEDGER • Hardware Root Signed',
 'Entry #WD-901: At 14:37:00 UTC autonomous watchdog quarantined unsigned Patch-44B.bin & reverted Valve V-B3 to 0 deg; Sector 4 telemetry lock restored within 1.8s.',
 '{"sourceSystem":"AIB-INCIDENT-LEDGER","timezone":"UTC","occurredAtUtc":"2026-11-18T14:37:00Z","relatedClaim":"Claim M2 / Root outage recovery","signature":"HARDWARE-TPM-VERIFIED"}'::jsonb, NULL, 5),

('EVT-01', 3, 'TIMELINE_EVENT', 'Baseline Schematic Capture (EV-1A)', '13:42:10 Z (UTC) • AIB-VAULT-IMAGING',
 'Vault imaging service captures clean reference schematic EV-1A (Valve V-B3 horizontal, footer CHK-4A19).',
 '{"eventId":"EVT-01","occurredAtDisplay":"2026-11-18 13:42:10 UTC","timezone":"UTC","occurredAtUtc":"2026-11-18T13:42:10Z","recordCreatedAtUtc":"2026-11-18T13:42:11Z","sourceSystem":"AIB-VAULT-IMAGING","timestampMeaning":"Cryptographic image capture completion time"}'::jsonb, NULL, 1),

('EVT-02', 3, 'TIMELINE_EVENT', 'Patch-44B Staging Binary Compiled', '19:25:00 +05:30 (IST) • BUILD-CI-KINETIC',
 'Workstation WS-KINETIC-09 finishes building unsigned Patch-44B.bin firmware package (20m before outage).',
 '{"eventId":"EVT-02","occurredAtDisplay":"2026-11-18 19:25:00 +05:30 IST","timezone":"UTC+05:30","occurredAtUtc":"2026-11-18T13:55:00Z","recordCreatedAtUtc":"2026-11-18T13:55:02Z","sourceSystem":"BUILD-CI-KINETIC","timestampMeaning":"Local CI worker compile finish timestamp (IST)"}'::jsonb, NULL, 2),

('EVT-03', 3, 'TIMELINE_EVENT', 'Manual Valve B3 Override (+45 deg) Executed', '09:04:30 -05:00 (EST) • REACTOR-BUS-02',
 'Manual override writes VALVE_B3_OVERRIDE = +45 deg and uploads altered schematic EV-1B, citing "Authorization: Emergency Ticket #EM-882".',
 '{"eventId":"EVT-03","occurredAtDisplay":"2026-11-18 09:04:30 -05:00 EST","timezone":"UTC-05:00","occurredAtUtc":"2026-11-18T14:04:30Z","recordCreatedAtUtc":"2026-11-18T14:04:31Z","sourceSystem":"REACTOR-BUS-02","timestampMeaning":"Hardware bus actuator command execution timestamp (EST)"}'::jsonb, NULL, 3),

('EVT-04', 3, 'TIMELINE_EVENT', 'Exterior Micro-Dust Ping (0.4 N) & #EM-882 Issued', '15:10:00 +01:00 (CET) • HULL-SENSOR-NET',
 'Hull acoustic sensor logs benign 0.4 N dust contact (no hull breach) and auto-generates Ticket #EM-882 for telemetry inspection.',
 '{"eventId":"EVT-04","occurredAtDisplay":"2026-11-18 15:10:00 +01:00 CET","timezone":"UTC+01:00","occurredAtUtc":"2026-11-18T14:10:00Z","recordCreatedAtUtc":"2026-11-18T14:10:01Z","sourceSystem":"HULL-SENSOR-NET","timestampMeaning":"Sensor packet trigger & ticket creation time (CET)"}'::jsonb, NULL, 4),

('EVT-05', 3, 'TIMELINE_EVENT', 'Orbital Sector 4 Telemetry Blackout Begins', '06:15:00 -08:00 (PST) • ORBITAL-RELAY-CORE',
 'Patch-44B activates alongside altered coolant loop state; North Atlantic Grid Sector 4 telemetry drops completely for 22 minutes.',
 '{"eventId":"EVT-05","occurredAtDisplay":"2026-11-18 06:15:00 -08:00 PST","timezone":"UTC-08:00","occurredAtUtc":"2026-11-18T14:15:00Z","recordCreatedAtUtc":"2026-11-18T14:15:05Z","sourceSystem":"ORBITAL-RELAY-CORE","timestampMeaning":"Central relay ingestion blackout start time (PST, 5s telemetry buffer lag)"}'::jsonb, NULL, 5),

('EVT-06', 3, 'TIMELINE_EVENT', 'Hardware Watchdog Failover & Restoration', '14:37:00 Z (UTC) • AIB-INCIDENT-LEDGER',
 'Watchdog timer expires after 22m blackout, disables unsigned Patch-44B, resets Valve B3 to 0 deg, and restores full Sector 4 telemetry.',
 '{"eventId":"EVT-06","occurredAtDisplay":"2026-11-18 14:37:00 UTC","timezone":"UTC","occurredAtUtc":"2026-11-18T14:37:00Z","recordCreatedAtUtc":"2026-11-18T14:37:02Z","sourceSystem":"AIB-INCIDENT-LEDGER","timestampMeaning":"Failover rollback commit timestamp (UTC)"}'::jsonb, NULL, 6),

('WIT-4A', 4, 'WITNESS_STATEMENT', 'Statement WIT-4A: Dr. Aris Vance (Propulsion Lead)', 'Formal Interview • 16:00 UTC',
 '"Patch-44B could not have caused the blackout. I never saw or compiled any patch binary until after the 14:10 UTC debris impact triggered emergency escalation."',
 '{"witnessId":"WIT-4A","role":"Propulsion Lead"}'::jsonb, NULL, 1),

('WIT-4B', 4, 'WITNESS_STATEMENT', 'Statement WIT-4B: Duty Officer Kim (Ground Ops Console)', 'Formal Interview • 16:20 UTC',
 '"My local console in Building 4 showed green ground-power status throughout 14:15–14:37 UTC, and full orbital telemetry returned the exact second the Watchdog rolled back Valve B3 and the firmware patch."',
 '{"witnessId":"WIT-4B","role":"Ground Ops Officer"}'::jsonb, NULL, 2),

('WIT-4C', 4, 'WITNESS_STATEMENT', 'Statement WIT-4C: Night Custodian Morgan', 'Shift Log • 11:00 UTC',
 '"At 11:00 UTC I signed in an approved campus catering van bringing two thermal coffee urns into Lobby B for the noon briefing."',
 '{"witnessId":"WIT-4C","role":"Facilities Custodian"}'::jsonb, NULL, 3),

('WIT-4D', 4, 'WITNESS_STATEMENT', 'Statement WIT-4D: Anonymous Intake Tipster', 'Hotline Note • Undated / Unverified',
 '"Someone told me two engineers had an argument about cooling margins sometime last Tuesday night, maybe regarding one of the orbital relays."',
 '{"witnessId":"WIT-4D","role":"Anonymous Caller"}'::jsonb, NULL, 4)
ON CONFLICT (evidence_code) DO NOTHING;
