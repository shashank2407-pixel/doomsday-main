-- ============================================================================
-- MIGRATION 019: ROUND 03 — COMPLETE CONTENT REFINEMENT, PLAIN-ENGLISH REWRITE
--                & CASE 1 SATELLITE IMAGE REPLACEMENT
--   - Completely preserves 6-Image Triage tables untouched.
--   - Replaces Case 1 hangar photos with LEFT=Fabricated / RIGHT=Authentic
--     satellite terrain imagery.
--   - Rewrites all briefings, evidence, timeline & witness interviews cleanly
--     in plain, logical English for 18-20 yr engineering participants.
-- ============================================================================

UPDATE rounds
   SET title = 'THE AVENGERS INTELLIGENCE BUREAU',
       tagline = 'VOID DOMINION DIVERSION INVESTIGATION • Cases 1–4 + Protected 6-Image Triage',
       updated_at = NOW()
 WHERE id = 3;

-- 1. Cases 1-4 Refined Story, Clear Instructions & Answer Keys
UPDATE r3_bureau_cases
   SET title = 'THE FALSE IMPACT SITE',
       briefing_md = 'The Void Dominion''s operation appears to have begun with a satellite intelligence report identifying a meteorite impact near a remote mountain installation. That report triggered an emergency response redirecting security units away from headquarters. However, a second satellite image recovered from the original intelligence archive tells a different story. Compare both satellite images carefully.',
       objective = 'Compare the two satellite images. Which image shows the authentic meteorite impact site, and which image was manipulated to mislead the investigation?',
       public_rubric_json = '[{"key":"c1_explanation","label":"Technical Explanation (Judge Evaluated)","maxPoints":25}]'::jsonb,
       answer_key_json = jsonb_build_object(
         'verdict', 'ALTERED',
         'leftImageStatus', 'FABRICATED',
         'rightImageStatus', 'AUTHENTIC',
         'idealExplanation', 'Right Image (EV-1B) is authentic and Left Image (EV-1A) is fabricated. Both show the exact same mountain roads, dry riverbed, and facility tunnels except the crater has been moved. In EV-1A (Left), the crater sits right beside the mountain facility entrance roads while nearby roofs, antennas, and roads show no blast debris or damage. In EV-1B (Right), the crater sits cleanly on the distant upper-right hillside across the riverbed.',
         'idealRenderingDistinction', 'Both 1024x576 satellite images share identical surrounding terrain, valleys, roads, and buildings outside the relocated crater footprint, proving targeted manipulation rather than two separate photographs.'
       ),
       updated_at = NOW()
 WHERE case_number = 1;

UPDATE r3_bureau_cases
   SET title = 'WHO IS LYING?',
       briefing_md = 'An external contractor submitted an urgent report claiming a meteorite impact damaged the facility''s communication lines. Investigators recovered five records across separate internal and external sources. Classify how trustworthy and relevant each record is, then determine the strongest supporting proof, the fabricated source, and the verdict on the contractor''s claim.',
       objective = 'Separate genuine incident proof from unrelated genuine logs, altered contractor figures, and incomplete anonymous claims.',
       updated_at = NOW()
 WHERE case_number = 2;

UPDATE r3_bureau_cases
   SET title = 'WHAT HAPPENED FIRST?',
       briefing_md = 'Six records have been recovered from different locations. Their timestamps use different time zones. Arrange all six events from earliest to latest. Pay close attention to the time zones—two events that appear to have happened in one order in local time may have occurred in a different order when converted to the same time zone (UTC). Once arranged, select the statement that exposes the timeline contradiction.',
       objective = 'Convert all six timestamps into UTC, arrange EVT-01 through EVT-06 chronologically (#1 to #6), and select the contradiction.',
       answer_key_json = jsonb_build_object(
         'correctOrder', jsonb_build_array('EVT-01', 'EVT-02', 'EVT-03', 'EVT-04', 'EVT-05', 'EVT-06'),
         'acceptedInconsistencyChoiceId', 'INC_PRE_STAGED_TICKET',
         'inconsistencyChoices', jsonb_build_array(
           jsonb_build_object('id', 'INC_PRE_STAGED_TICKET', 'label', 'EVT-03 references emergency ticket EM-882 before EVT-04 generated that ticket'),
           jsonb_build_object('id', 'INC_TZ_OFFSET', 'label', 'New York EST clocks automatically run 5 minutes and 30 seconds slower than Berlin CET clocks'),
           jsonb_build_object('id', 'INC_CAFETERIA_OVERLAP', 'label', 'The communication outage began in Los Angeles before the emergency dispatch was prepared in New Delhi'),
           jsonb_build_object('id', 'INC_NO_CONTRADICTION', 'label', 'All six events happened cleanly in order once converted to UTC with zero contradiction')
         ),
         'idealInconsistency', 'When converted to UTC, EVT-03 occurred at 14:04:30 UTC (09:04:30 -05:00 EST) citing approval Ticket #EM-882, while EVT-04 did not record the 0.4 N vibration or create #EM-882 until 14:10:00 UTC (15:10:00 +01:00 CET)—5 minutes and 30 seconds later.'
       ),
       updated_at = NOW()
 WHERE case_number = 3;

UPDATE r3_bureau_cases
   SET title = 'FOUR PEOPLE, ONE TRUTH',
       briefing_md = 'Four individuals were interviewed after communications returned: the senior operations officer, the night security guard, a facility staff member, and an anonymous caller. Compare their statements against the evidence you recovered in Cases 1–3 and the Building 4 Lobby Power Log (GND-PWR-4B), classify each statement, select supporting evidence IDs, and resolve why the guard''s lobby monitors stayed green.',
       objective = 'Identify which statements are supported, contradicted, irrelevant, or unverifiable without inventing facts.',
       answer_key_json = jsonb_build_object(
         'classifications', jsonb_build_object(
           'WIT-4A', 'CONTRADICTED',
           'WIT-4B', 'SUPPORTED',
           'WIT-4C', 'NOT_RELEVANT',
           'WIT-4D', 'INSUFFICIENT_EVIDENCE'
         ),
         'acceptedReconciliationChoiceId', 'REC_ISOLATED_CIRCUIT',
         'reconciliationChoices', jsonb_build_array(
           jsonb_build_object('id', 'REC_ISOLATED_CIRCUIT', 'label', 'Downstairs security lobby runs on an isolated local backup circuit while outside communication lines went offline'),
           jsonb_build_object('id', 'REC_GUARD_LYING', 'label', 'Night guard Hannah Kim made up her lobby report to hide an unauthorized visitor'),
           jsonb_build_object('id', 'REC_ORBITAL_HOAX', 'label', 'No communication outage happened anywhere because Building 4 lobby lights stayed green'),
           jsonb_build_object('id', 'REC_CLOCK_BROKEN', 'label', 'All four interviews were recorded on the wrong calendar date due to timezone settings')
         )
       ),
       updated_at = NOW()
 WHERE case_number = 4;

-- 2. Rewrite All 18 Canonical Evidence Items Clearly in Plain English
-- Case 1: Two Satellite Photos + Pixel Diff (LEFT = EV-1A Fabricated, RIGHT = EV-1B Authentic)
UPDATE r3_bureau_evidence
   SET evidence_type = 'IMAGE',
       title = 'Left Satellite Image (EV-1A)',
       subtitle = '1024x576 Satellite Capture • Attached to Emergency Diversion Report',
       content_body = 'Satellite image attached to the contractor''s emergency report. Depicts the mountain tunnel facility, access roads, and dry riverbed with an impact crater positioned directly beside the facility buildings on the left.',
       metadata_json = '{"dimensions":"1024x576","position":"LEFT","sourceSystem":"CONTRACTOR-ALERT-PACKET","capturedAtUtc":"2026-11-18T14:04:30Z"}'::jsonb,
       asset_id = NULL,
       programmatic_variant = 'ORIGINAL',
       display_order = 1
 WHERE evidence_code = 'EV-1A';

UPDATE r3_bureau_evidence
   SET evidence_type = 'IMAGE',
       title = 'Right Satellite Image (EV-1B)',
       subtitle = '1024x576 Satellite Capture • Recovered from Intelligence Archive',
       content_body = 'Archival satellite image of the exact same mountain region and road network, saved earlier in the day. Shows the crater positioned far away on the right hillside across the dry riverbed.',
       metadata_json = '{"dimensions":"1024x576","position":"RIGHT","sourceSystem":"INTELLIGENCE-ARCHIVE","capturedAtUtc":"2026-11-18T13:40:00Z"}'::jsonb,
       asset_id = NULL,
       programmatic_variant = 'ALTERED',
       display_order = 2
 WHERE evidence_code = 'EV-1B';

UPDATE r3_bureau_evidence
   SET evidence_type = 'DIFF_IMAGE',
       title = 'Satellite Visual Difference Map (EV-1DIFF)',
       subtitle = 'Automatic Pixel Comparison Between Left (EV-1A) and Right (EV-1B)',
       content_body = 'Highlights where pixel differences concentrate between the Left and Right satellite images while dimming matching hills, roads, and facility roofs.',
       metadata_json = '{"dimensions":"1024x576","method":"per-pixel-diff"}'::jsonb,
       asset_id = NULL,
       programmatic_variant = 'DIFF',
       display_order = 3
 WHERE evidence_code = 'EV-1DIFF';

-- Case 2: Five Realistic Source Records (Plain English)
UPDATE r3_bureau_evidence
   SET title = 'Official Emergency Dispatch Report',
       subtitle = 'Operations Dispatch Server • 19:25 IST (13:55 UTC)',
       content_body = 'Verified system record showing the emergency response diversion order for Sector 4 was already prepared at 13:55 UTC—15 minutes before any meteorite impact alert was ever logged.',
       metadata_json = '{"sourceSystem":"AIB Operations Dispatch","timezone":"+05:30 IST","occurredAtUtc":"2026-11-18T13:55:00Z","signature":"Verified System Record"}'::jsonb
 WHERE evidence_code = 'SRC-2A';

UPDATE r3_bureau_evidence
   SET title = 'Building 4 Environmental Monitoring Record',
       subtitle = 'Facility Air & Temperature Sensor • 14:05 UTC',
       content_body = 'Genuine sensor log from Building 4''s ground-floor lounge showing normal room temperature (21.5°C) and steady airflow at 14:05 UTC. Accurate equipment data, but unrelated to the communication line outside.',
       metadata_json = '{"sourceSystem":"Facility Climate Monitor","timezone":"UTC","occurredAtUtc":"2026-11-18T14:05:00Z","signature":"Valid Sensor Log"}'::jsonb
 WHERE evidence_code = 'SRC-2B';

UPDATE r3_bureau_evidence
   SET title = 'External Contractor''s Incident Report',
       subtitle = 'Contractor Escalation Filing • 14:10 UTC',
       content_body = 'Claims a "massive 42.0 N meteorite crash" hit next to the mountain bunker and destroyed outside communication lines. However, the raw facility sensor recorded only a harmless 0.4 N vibration bump—the number 42.0 N was altered over the original reading.',
       metadata_json = '{"sourceSystem":"External Contractor Upload","timezone":"UTC","occurredAtUtc":"2026-11-18T14:10:00Z","signature":"Altered Figure Detected (0.4 N -> 42.0 N)"}'::jsonb
 WHERE evidence_code = 'SRC-2C';

UPDATE r3_bureau_evidence
   SET title = 'Incomplete Anonymous Voice Recording',
       subtitle = 'Unmarked Audio Buffer • Unknown Time & Source',
       content_body = 'A clipped voice message saying: "...keep the gate override ready for when the teams leave for the crater..." Missing recording date, speaker name, location ID, and system verification.',
       metadata_json = '{"sourceSystem":"Unknown Source","signature":"None / Unverified"}'::jsonb
 WHERE evidence_code = 'SRC-2D';

UPDATE r3_bureau_evidence
   SET title = 'Automated Security-System Recovery Record',
       subtitle = 'Core Security Ledger #WD-901 • 14:37 UTC',
       content_body = 'Trusted automated log confirming that at 14:37 UTC, the security system cancelled an unauthorized manual gate override, restored outside communication lines after 22 minutes, and noted no physical line damage.',
       metadata_json = '{"sourceSystem":"Core Security Ledger","timezone":"UTC","occurredAtUtc":"2026-11-18T14:37:00Z","signature":"Verified Security System"}'::jsonb
 WHERE evidence_code = 'SRC-2E';

-- Case 3: Six Multi-Timezone Timeline Events (18 Nov 2026 — Clear UTC Normalization)
UPDATE r3_bureau_evidence
   SET title = 'Authentic Satellite Image Saved (EV-1B)',
       subtitle = '13:40:00 UTC • Intelligence Archive',
       content_body = 'Intelligence archive saves the original satellite image showing the impact crater across the dry riverbed on the distant right hillside.',
       metadata_json = '{"eventId":"EVT-01","occurredAtDisplay":"2026-11-18 13:40:00 UTC","timezone":"UTC","occurredAtUtc":"2026-11-18T13:40:00Z","sourceSystem":"Intelligence Archive","timestampMeaning":"Original photo save time (UTC)"}'::jsonb
 WHERE evidence_code = 'EVT-01';

UPDATE r3_bureau_evidence
   SET title = 'Emergency Response Diversion Prepared',
       subtitle = '19:25:00 +05:30 IST • New Delhi Dispatch Server',
       content_body = 'Backup dispatch server in New Delhi saves an emergency diversion order for Sector 4 patrols before any impact report arrives.',
       metadata_json = '{"eventId":"EVT-02","occurredAtDisplay":"2026-11-18 19:25:00 +05:30 IST","timezone":"IST (UTC+05:30)","occurredAtUtc":"2026-11-18T13:55:00Z","sourceSystem":"New Delhi Dispatch Server","timestampMeaning":"Local New Delhi server clock (IST)"}'::jsonb
 WHERE evidence_code = 'EVT-02';

UPDATE r3_bureau_evidence
   SET title = 'Manual Security Override Using Ticket #EM-882',
       subtitle = '09:04:30 -05:00 EST • New York Security Console',
       content_body = 'An operator uses a New York console to manually override Sector 4 sensors and attach the edited Left Image (EV-1A), entering approval code "Emergency Ticket #EM-882".',
       metadata_json = '{"eventId":"EVT-03","occurredAtDisplay":"2026-11-18 09:04:30 -05:00 EST","timezone":"EST (UTC-05:00)","occurredAtUtc":"2026-11-18T14:04:30Z","sourceSystem":"New York Security Console","timestampMeaning":"Local New York console clock (EST)"}'::jsonb
 WHERE evidence_code = 'EVT-03';

UPDATE r3_bureau_evidence
   SET title = 'Minor 0.4 N Vibration Recorded & Ticket #EM-882 Created',
       subtitle = '15:10:00 +01:00 CET • Berlin Sensor Hub',
       content_body = 'Outer perimeter sensor logs a harmless 0.4 N vibration bump and automatically generates Ticket #EM-882 for the first time.',
       metadata_json = '{"eventId":"EVT-04","occurredAtDisplay":"2026-11-18 15:10:00 +01:00 CET","timezone":"CET (UTC+01:00)","occurredAtUtc":"2026-11-18T14:10:00Z","sourceSystem":"Berlin Sensor Hub","timestampMeaning":"Local Berlin sensor clock (CET)"}'::jsonb
 WHERE evidence_code = 'EVT-04';

UPDATE r3_bureau_evidence
   SET title = 'Outside Communication Line Goes Offline',
       subtitle = '06:15:00 -08:00 PST • Los Angeles Comms Hub',
       content_body = 'External communications to the Sector 4 outpost cut out for 22 minutes while security patrols are away investigating the crater alert.',
       metadata_json = '{"eventId":"EVT-05","occurredAtDisplay":"2026-11-18 06:15:00 -08:00 PST","timezone":"PST (UTC-08:00)","occurredAtUtc":"2026-11-18T14:15:00Z","sourceSystem":"Los Angeles Comms Hub","timestampMeaning":"Local Los Angeles relay clock (PST)"}'::jsonb
 WHERE evidence_code = 'EVT-05';

UPDATE r3_bureau_evidence
   SET title = 'Automated Security Timer Restores Communications',
       subtitle = '14:37:00 UTC • Core Security Ledger',
       content_body = 'After 22 minutes, the automated fail-safe cancels the manual override, re-locks gates, and restores normal outside communications.',
       metadata_json = '{"eventId":"EVT-06","occurredAtDisplay":"2026-11-18 14:37:00 UTC","timezone":"UTC","occurredAtUtc":"2026-11-18T14:37:00Z","sourceSystem":"Core Security Ledger","timestampMeaning":"Recovery completion time (UTC)"}'::jsonb
 WHERE evidence_code = 'EVT-06';

-- Case 4: Natural Realistic Witness Statements
UPDATE r3_bureau_evidence
   SET title = 'Witness 4A: Marcus Vance (Senior Operations Officer)',
       subtitle = 'Interview Statement • 16:00 UTC',
       content_body = '"I didn''t prepare anything early. Nobody in operations wrote an emergency dispatch order until after the meteorite alert came in at 14:10 UTC."',
       metadata_json = '{"witnessId":"WIT-4A","role":"Senior Operations Officer"}'::jsonb
 WHERE evidence_code = 'WIT-4A';

UPDATE r3_bureau_evidence
   SET title = 'Witness 4B: Officer Hannah Kim (Night Security Guard)',
       subtitle = 'Interview Statement • 16:20 UTC',
       content_body = '"My desk monitors and the lobby lights downstairs in Building 4 stayed green the whole time between 14:15 and 14:37 UTC. Right at 14:37 UTC, the external communication warning cleared on its own."',
       metadata_json = '{"witnessId":"WIT-4B","role":"Night Security Guard"}'::jsonb
 WHERE evidence_code = 'WIT-4B';

UPDATE r3_bureau_evidence
   SET title = 'Witness 4C: Leo Morgan (Facility Support Staff)',
       subtitle = 'Desk Sign-In Log • 11:00 UTC',
       content_body = '"At 11:00 UTC this morning I signed in the lunch catering delivery van at Lobby B so coffee and sandwiches would be ready for the noon staff meeting."',
       metadata_json = '{"witnessId":"WIT-4C","role":"Facility Support Staff"}'::jsonb
 WHERE evidence_code = 'WIT-4C';

UPDATE r3_bureau_evidence
   SET title = 'Witness 4D: Anonymous Tip-Line Caller',
       subtitle = 'Phone Voicemail Note • No Verified Date or Identity',
       content_body = '"Someone told me two staff members were arguing near the main gate last Tuesday evening about schedule changes, maybe before the blackout happened."',
       metadata_json = '{"witnessId":"WIT-4D","role":"Anonymous Caller"}'::jsonb
 WHERE evidence_code = 'WIT-4D';

-- 3. Replace Case 1 Media Manifest Entries with Satellite Images ONLY (Remove old hangar entries & duplicate annex)
DELETE FROM r3_bureau_media_assets WHERE asset_key IN ('SAT-TERRAIN-A', 'SAT-TERRAIN-B');

INSERT INTO r3_bureau_media_assets (
  asset_key, filename, file_type, case_number, evidence_code, title, description,
  authenticity_status, participant_visible, uploaded_asset_id, fallback_rel_path, current_version
)
VALUES
(
  'EV-1A', 'r3_sat_case1_left_fabricated.jpg', 'image/jpeg', 1, 'EV-1A',
  'EV-1A — Left Satellite Image (Fabricated Impact Site)',
  'Left-hand satellite photo showing the impact crater placed right next to the mountain base tunnels and access road.',
  'FABRICATED_LEFT_IMAGE', TRUE, NULL, 'assets/competition/r3_sat_case1_left_fabricated.jpg', 1
),
(
  'EV-1B', 'r3_sat_case1_right_authentic.jpg', 'image/jpeg', 1, 'EV-1B',
  'EV-1B — Right Satellite Image (Authentic Impact Site)',
  'Right-hand archival satellite photo showing the real impact crater across the dry riverbed on the upper-right hillside.',
  'AUTHENTIC_RIGHT_IMAGE', TRUE, NULL, 'assets/competition/r3_sat_case1_right_authentic.jpg', 1
),
(
  'EV-1DIFF', 'ev-1diff-satellite-delta.png', 'image/png', 1, 'EV-1DIFF',
  'EV-1DIFF — Automatic Visual Difference Map',
  'Highlights pixel-level differences between Left Image EV-1A and Right Image EV-1B.',
  'DERIVED_FORENSIC_ARTIFACT', TRUE, NULL, NULL, 1
)
ON CONFLICT (asset_key) DO UPDATE SET
  filename = EXCLUDED.filename,
  file_type = EXCLUDED.file_type,
  title = EXCLUDED.title,
  description = EXCLUDED.description,
  authenticity_status = EXCLUDED.authenticity_status,
  uploaded_asset_id = NULL,
  fallback_rel_path = EXCLUDED.fallback_rel_path,
  updated_at = NOW();

-- 4. Reset singleton CMS document so the new Void Dominion / False Impact Site content is loaded on startup
DELETE FROM r3_bureau_cms_documents WHERE id = 1;
DELETE FROM r3_bureau_cms_versions;
