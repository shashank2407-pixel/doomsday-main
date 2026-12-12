-- ============================================================================
-- MIGRATION 018: ROUND 3 — THE AVENGERS INTELLIGENCE BUREAU: OPERATION FALSE HORIZON
--   - Completely preserves 6-Image Triage (`r3_dossiers`, `r3_images`, `r3_answer_keys`,
--     `r3_submissions`, `r3_answers`) untouched.
--   - Populates cohesive Operation False Horizon cases, evidence descriptions,
--     exact 5m30s contradiction copy, CMS documents, versioning, and media manifest.
-- ============================================================================

-- 1. Round 3 Operation Title & Classification Tagline
UPDATE rounds
   SET title = 'THE AVENGERS INTELLIGENCE BUREAU',
       tagline = 'OPERATION FALSE HORIZON • AIB LEVEL 07 / EYES ONLY • Cases 1–4 + Protected 6-Image Triage',
       updated_at = NOW()
 WHERE id = 3;

-- 2. Refine Cases 1–4 Copy, Non-Spoiling Briefings & Accurate Answer Keys
UPDATE r3_bureau_cases
   SET title = 'THE ALTERED HANGAR STILL',
       briefing_md = 'Inspect authenticated Vault frame EV-1A alongside suspect override frame EV-1B using Side-by-Side, Overlay, and Pixel-Difference inspection. Identify which record is compromised, document every visible discrepancy in emblem geometry, crate markings, and checksum headers, and explain why uniform cropping, scaling, or compression cannot explain them.',
       objective = 'Determine which still frame was altered, verify the exact visual differences, and separate intentional semantic edits from recompression noise.',
       answer_key_json = jsonb_build_object(
         'verdict', 'ALTERED',
         'compromisedImage', 'EV-1B',
         'acceptedVerdicts', jsonb_build_array('ALTERED', 'MODIFIED', 'TAMPERED'),
         'targetProperties', jsonb_build_array('ev-1b', 'red inverted triangle', 'yellow triangle', 'bypass', 'locked', 'chk-9b42', 'chk-4a19', '960x640', 'crate', 'emblem'),
         'idealExplanation', 'EV-1B is compromised. Both stills share identical 960x640 geometry and stationary background pixels including the 14:00 UTC wall clock, ruling out cropping, scaling, or uniform compression. Differences isolate strictly to three intentional alterations: chest emblem swapped from yellow upright triangle (EV-1A) to red inverted crossed triangle (EV-1B), right crate tag altered from LOCKED to BYPASS, and header/footer checksum changed from CHK-4A19 to CHK-9B42.',
         'idealRenderingDistinction', 'Both images retain identical 960x640 dimensions, framing, and stationary architectural pixels, establishing localized graphic manipulation rather than global crop, rescale, or lossy compression.'
       ),
       updated_at = NOW()
 WHERE case_number = 1;

UPDATE r3_bureau_cases
   SET title = 'THE METEOROID COVER STORY',
       briefing_md = 'The Bureau''s external contractor submitted an escalation claim attributing the Sector 4 communications failure to a high-velocity 42.0 N meteoroid strike at 14:10 UTC. Command has assembled five records from separate build, facility, contractor, audio, and Watchdog systems (plus conflicting satellite reconnaissance captures). Audit each record on its own merits before judging whether the official external claim holds.',
       objective = 'Classify all five records (SRC-2A through SRC-2E) accurately across authenticity vs relevance vs sufficiency, then identify the strongest supporting proof, the fabricated artifact, and the net status of the contractor claim.',
       updated_at = NOW()
 WHERE case_number = 2;

UPDATE r3_bureau_cases
   SET title = 'SIX CLOCKS, ONE IMPOSSIBLE TICKET',
       briefing_md = 'Six operational logs surfaced across UTC vault imaging, New Delhi (+05:30 IST), New York (-05:00 EST), Berlin (+01:00 CET), and Los Angeles (-08:00 PST). Convert every timestamp into UTC, sequence all six events chronologically from earliest to latest, isolate the 5 minute 30 second causal impossibility, and identify both the blackout trigger event and system recovery commit.',
       objective = 'Reconstruct the exact chronological UTC order of EVT-01 through EVT-06 and identify the impossible authorization reference.',
       answer_key_json = COALESCE(answer_key_json, '{}'::jsonb) || jsonb_build_object(
         'correctOrder', jsonb_build_array('EVT-01', 'EVT-02', 'EVT-03', 'EVT-04', 'EVT-05', 'EVT-06'),
         'acceptedInconsistencyChoiceId', 'INC_PRE_STAGED_TICKET',
         'acceptedBlackoutStartEventId', 'EVT-05',
         'acceptedRecoveryEventId', 'EVT-06',
         'inconsistencyChoices', jsonb_build_array(
           jsonb_build_object('id', 'INC_PRE_STAGED_TICKET', 'label', 'EVT-03 references emergency ticket EM-882 before EVT-04 generated that ticket'),
           jsonb_build_object('id', 'INC_TZ_OFFSET', 'label', 'Local wall-clock offsets across PST and EST automatically drift by 5 minutes 30 seconds during relay bursts'),
           jsonb_build_object('id', 'INC_CAFETERIA_OVERLAP', 'label', 'Patch-44B finished compiling in IST after the Sector 4 orbital blackout ended in UTC'),
           jsonb_build_object('id', 'INC_NO_CONTRADICTION', 'label', 'All six system logs align in causal order once converted from local time zones to UTC')
         ),
         'idealInconsistency', 'Normalized to UTC, EVT-03 executed at 14:04:30 UTC (09:04:30 -05:00 EST) citing Emergency Ticket #EM-882, whereas EVT-04 did not record the 0.4 N dust ping or generate #EM-882 until 14:10:00 UTC (15:10:00 +01:00 CET)—exactly 5 minutes and 30 seconds later.'
       ),
       updated_at = NOW()
 WHERE case_number = 3;

UPDATE r3_bureau_cases
   SET title = 'FOUR WITNESSES AFTER LIGHTS OUT',
       briefing_md = 'Compare four personnel and hotline interviews (WIT-4A through WIT-4D) against authenticated telemetry and Ground Building 4 auxiliary power ledger GND-PWR-4B. Determine which accounts are supported, contradicted, irrelevant, or unverifiable, cite corroborating evidence IDs, and resolve why green ground consoles do not contradict an orbital telemetry blackout.',
       objective = 'Classify all four witness statements without conflating local facility microgrid power with orbital relay communications.',
       answer_key_json = COALESCE(answer_key_json, '{}'::jsonb) || jsonb_build_object(
         'classifications', jsonb_build_object(
           'WIT-4A', 'CONTRADICTED',
           'WIT-4B', 'SUPPORTED',
           'WIT-4C', 'NOT_RELEVANT',
           'WIT-4D', 'INSUFFICIENT_EVIDENCE'
         ),
         'acceptedReconciliationChoiceId', 'REC_ISOLATED_CIRCUIT',
         'reconciliationChoices', jsonb_build_array(
           jsonb_build_object('id', 'REC_ISOLATED_CIRCUIT', 'label', 'Downstairs security lobby runs on an isolated local backup circuit while orbital comm relay lost power'),
           jsonb_build_object('id', 'REC_GUARD_LYING', 'label', 'Duty Officer Kim falsified Building 4 power logs to conceal unauthorized terminal access'),
           jsonb_build_object('id', 'REC_ORBITAL_HOAX', 'label', 'No blackout occurred anywhere on Sector 4 relays because Building 4 console indicators stayed green'),
           jsonb_build_object('id', 'REC_CLOCK_BROKEN', 'label', 'All four witness interviews were misdated to the wrong calendar day due to EST daylight skew')
         )
       ),
       updated_at = NOW()
 WHERE case_number = 4;

-- 3. Align Case 1 Hangar Evidence Descriptions Strictly to Actual Visual Contents
UPDATE r3_bureau_evidence
   SET title = 'Authenticated Hangar Photo EV-1A',
       subtitle = '960x640 Lossless PNG • AIB-VAULT-IMAGING • 13:42:10 UTC • CHK-4A19',
       content_body = 'Cryptographic vault baseline captured at Hangar CAM-04 prior to staging activity. Figure breastplate displays a yellow upright triangular emblem, the right-side cargo crate is stenciled LOCKED, the wall clock reads 14:00 UTC, and the frame footer bears stamp CHK-4A19.',
       metadata_json = '{"dimensions":"960x640","format":"PNG","capturedAtUtc":"2026-11-18T13:42:10Z","sourceSystem":"AIB-VAULT-IMAGING","checksumTag":"CHK-4A19"}'::jsonb
 WHERE evidence_code = 'EV-1A';

UPDATE r3_bureau_evidence
   SET title = 'Suspect Leaked Photo EV-1B',
       subtitle = '960x640 Lossless PNG • Attached to Override Docket • 14:04:30 UTC • CHK-9B42',
       content_body = 'Suspect hangar still attached to Reactor Bus override docket EVT-03 at identical 960x640 resolution. Compare the breastplate emblem (red inverted crossed triangle), cargo crate stencil (BYPASS), wall clock (14:00 UTC), and checksum stamp (CHK-9B42) against EV-1A.',
       metadata_json = '{"dimensions":"960x640","format":"PNG","capturedAtUtc":"2026-11-18T14:04:30Z","sourceSystem":"REACTOR-BUS-02","checksumTag":"CHK-9B42"}'::jsonb
 WHERE evidence_code = 'EV-1B';

UPDATE r3_bureau_evidence
   SET title = 'Server-Computed Pixel Delta Map |EV-1A - EV-1B|',
       subtitle = 'Deterministic Per-Pixel Difference View • Zero Uniform Recompression Noise',
       content_body = 'Exact channel-by-channel subtraction of EV-1A and EV-1B demonstrating stationary background architecture and concentrated differences on the chest crest, crate label, and stamp strips.',
       metadata_json = '{"dimensions":"960x640","format":"PNG","method":"exact-pixel-abs-diff"}'::jsonb
 WHERE evidence_code = 'EV-1DIFF';

UPDATE r3_bureau_evidence
   SET content_body = 'Workstation WS-KINETIC-09 finishes building unsigned Patch-44B.bin firmware package (15m before #EM-882 creation, 20m before outage).'
 WHERE evidence_code = 'EVT-02';

UPDATE r3_bureau_evidence
   SET content_body = 'Watchdog timer expires after exact 22m blackout (14:15–14:37 UTC), disables unsigned Patch-44B.bin, resets Valve B3 to 0 deg, and restores full Sector 4 telemetry.'
 WHERE evidence_code = 'EVT-06';

-- 4. Full Future-Editable Operation False Horizon CMS Document & Version History
CREATE TABLE IF NOT EXISTS r3_bureau_cms_documents (
    id              INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    draft_json      JSONB NOT NULL,
    published_json  JSONB NOT NULL,
    current_version INT NOT NULL DEFAULT 1,
    updated_by      UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS r3_bureau_cms_versions (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version_number          INT NOT NULL,
    snapshot_json           JSONB NOT NULL,
    cases_snapshot_json     JSONB NOT NULL,
    evidence_snapshot_json  JSONB NOT NULL,
    change_summary          TEXT NOT NULL DEFAULT '',
    created_by              UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r3_bureau_cms_versions_num ON r3_bureau_cms_versions (version_number DESC);

-- 5. Dedicated Media Asset Manifest (Hangar Assets + Satellite Recon Stills; Zero Triage Impact)
CREATE TABLE IF NOT EXISTS r3_bureau_media_assets (
    asset_key               VARCHAR(48) PRIMARY KEY,
    filename                TEXT NOT NULL,
    file_type               VARCHAR(64) NOT NULL,
    case_number             INT NOT NULL CHECK (case_number BETWEEN 0 AND 5),
    evidence_code           VARCHAR(32),
    title                   TEXT NOT NULL,
    description             TEXT NOT NULL,
    authenticity_status     VARCHAR(48) NOT NULL,
    participant_visible     BOOLEAN NOT NULL DEFAULT TRUE,
    uploaded_asset_id       UUID REFERENCES uploaded_assets(id) ON DELETE SET NULL,
    fallback_rel_path       TEXT,
    current_version         INT NOT NULL DEFAULT 1,
    replacement_history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    updated_by              UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO r3_bureau_media_assets (
  asset_key, filename, file_type, case_number, evidence_code, title, description,
  authenticity_status, participant_visible, fallback_rel_path, current_version
)
VALUES
(
  'EV-1A', 'ev-1a-hangar-baseline.png', 'image/png', 1, 'EV-1A',
  'EV-1A — Authenticated Briefing Hangar Still (CHK-4A19)',
  'Baseline lossless hangar camera frame showing a yellow upright triangle emblem, a red crate marked LOCKED, 14:00 UTC wall clock, and checksum CHK-4A19.',
  'AUTHENTIC_BASELINE', TRUE, 'assets/competition/r3_case1_base.png', 1
),
(
  'EV-1B', 'ev-1b-hangar-suspect.png', 'image/png', 1, 'EV-1B',
  'EV-1B — Suspect Override Attachment Still (CHK-9B42)',
  'Suspect hangar camera frame attached to Reactor Bus override docket showing a red inverted crossed emblem, crate marked BYPASS, 14:00 UTC wall clock, and checksum CHK-9B42.',
  'COMPROMISED_ALTERATION', TRUE, 'assets/competition/r3_case1_base.png', 1
),
(
  'EV-1DIFF', 'ev-1diff-pixel-delta.png', 'image/png', 1, 'EV-1DIFF',
  'EV-1DIFF — Server-Computed Per-Pixel Difference Map',
  'Deterministic channel-wise difference view highlighting strictly localized modifications between EV-1A and EV-1B.',
  'DERIVED_FORENSIC_ARTIFACT', TRUE, NULL, 1
),
(
  'SAT-TERRAIN-A', 'r3_sat_terrain_ref.jpg', 'image/jpeg', 2, NULL,
  'SAT-TERRAIN-A — Citadel Orbital Recon Baseline (Left-Center Crater)',
  'Overhead desert terrain frame showing underground bunker tunnel portals along the left slope, a dry central riverbed, secondary structures on the right slope, and a circular scorch crater on the left-center ridge directly above the bunker access road.',
  'REFERENCE_RECON_CAPTURE', TRUE, 'assets/competition/r3_sat_terrain_ref.jpg', 1
),
(
  'SAT-TERRAIN-B', 'r3_sat_terrain_suspect.jpg', 'image/jpeg', 2, NULL,
  'SAT-TERRAIN-B — External Impact Attachment Still (Upper-Right Displaced Crater)',
  'Conflicting aerial reconnaissance frame of the identical desert compound terrain in which the crater mark is absent from the left-center bunker ridge and instead appears on the upper-right hillside across the dry riverbed.',
  'CONFLICTING_CRATER_PLACEMENT', TRUE, 'assets/competition/r3_sat_terrain_suspect.jpg', 1
)
ON CONFLICT (asset_key) DO NOTHING;
