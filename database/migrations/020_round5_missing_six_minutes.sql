-- ============================================================================
-- Migration 020: Round 5 — THE DOOMSDAY VAULT: THE MISSING SIX MINUTES
-- Preserves exact 5-Gate Architecture + Restores Chapter Bypass & Fallback
-- Canonical Answers: 92 -> TIME -> 417925 -> F,B,D,A,C,E -> CANON EVENT
-- ============================================================================

-- 1. Restore Anti-Deadlock Chapter Bypass & Ch.5 Fallback Reconstruction columns
ALTER TABLE r5_team_progress
  ADD COLUMN IF NOT EXISTS bypass_used BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS bypass_reason TEXT,
  ADD COLUMN IF NOT EXISTS bypass_at TIMESTAMPTZ;

ALTER TABLE r5_tactical_state
  ADD COLUMN IF NOT EXISTS fallback_decrypted_json JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 2. Update Round 5 Configuration & Theme Metadata
UPDATE rounds
   SET title = 'The Doomsday Vault',
       theme_hero = 'The Missing Six Minutes',
       tagline = 'Two facilities. Two histories. Six missing minutes. Uncover the event that was never supposed to change.',
       config_json = COALESCE(config_json, '{}'::jsonb) || jsonb_build_object(
         'duration_seconds', 3600,
         'bypass_attempt_threshold', 5,
         'bypass_time_threshold_seconds', 480,
         'free_attempts_before_cooldown', 3,
         'escalation_cooldowns_seconds', jsonb_build_array(15, 30, 60),
         'ai_tutor_enabled', true,
         'ai_requests_per_min', 6,
         'fragment_synergy_pts', 5,
         'max_round_score', 140
       ),
       updated_at = NOW()
 WHERE id = 5;

-- 3. Update Five Sequential Gates
UPDATE r5_gates SET
  title = 'Frame Breaker',
  chapter_subtitle = 'The Mirror Access',
  story_intro = E'The facility has been abandoned for years.\n\nYet one computer still appears to be receiving power.\n\nAn old monitor stands beside a damaged mirror. Mathematical writing can be seen on the wall, although parts of it are difficult to read directly.\n\nInspect the scene carefully.\n\nThe information required to access the terminal is already present.',
  story_unlock_note = E'ACCESS ACCEPTED\nRESEARCH ARCHIVE — ENTRY LEVEL 02\nA recovered file contains a half-finished message pointing toward the next chamber.',
  suggested_minutes = 10,
  max_points = 20
WHERE gate_number = 1;

UPDATE r5_gates SET
  title = 'Riddles of Doom',
  chapter_subtitle = 'The Message That Was Never Finished',
  story_intro = 'Inside Research Archive Entry Level 02 lies a recovered written message stored on the old terminal. Whoever left it behind understood that the experiment would eventually destabilise both sides of the chamber.',
  story_unlock_note = E'Some experiments were never intended to have a destination.\n\nThis one did.\n\nThe original records repeatedly refer to the same direction.\n\nNORTH.\n\nFind the chamber associated with that reference.',
  suggested_minutes = 10,
  max_points = 20
WHERE gate_number = 2;

UPDATE r5_gates SET
  title = 'Sound of the Multiverse',
  chapter_subtitle = 'The Locked Research Archive',
  story_intro = E'An old electronic lock protects the research archive.\n\nA recovered audio recording appears to contain the access sequence.\n\nListen carefully.\n\nSix individual tones are followed by a separate confirmation tone.\n\nIdentify the six digits, enter them into the keypad and press OPEN.',
  story_unlock_note = 'Research archive unlocked. Recovered records reveal two connected circular portal structures associated with two separate research stations, alongside references to identification mark V-01.',
  suggested_minutes = 12,
  max_points = 20
WHERE gate_number = 3;

UPDATE r5_gates SET
  title = 'Timeline Tangle',
  chapter_subtitle = 'The Missing Six Minutes',
  story_intro = E'The archive contains six records from four research stations.\n\nEach station used its own local clock.\n\nThe records were recovered separately and are no longer in order.\n\nArrange them from earliest to latest.\n\nSomething in this timeline does not make sense.\n\nFind it.',
  story_unlock_note = E'The six records are now in the correct order.\n\nOne event happened before the records say it was possible.\n\nThe same authorisation mark appears on both sides of the crossing.\n\nThe official identity register is incomplete.\n\nOne final record remains.',
  suggested_minutes = 14,
  max_points = 20
WHERE gate_number = 4;

UPDATE r5_gates SET
  title = 'The Doomsday Vault',
  chapter_subtitle = 'The Event That Was Never Supposed To Change',
  story_intro = E'Two instances of the same research facility existed across separate realities.\n\nEach had its own history, its own records and its own version of events.\n\nBut Doctor V crossed between them.\n\nThere was no corresponding alternate instance of him in the other reality.\n\nHis crossing introduced a contradiction between two histories that were never meant to overlap in this way.\n\nThe Doomsday Protocol detected the contradiction and began altering events in an attempt to reconcile the realities.\n\nBut perhaps the problem was never that the two realities followed different paths.\n\nPerhaps some events were never supposed to change.',
  story_unlock_note = E'DOOMSDAY AVERTED — CANON EVENT\n\nALL TIMELINES RESTORED\nTHE DOOMSDAY VAULT HAS BEEN SECURED\nINVESTIGATION COMPLETE',
  suggested_minutes = 14,
  max_points = 20
WHERE gate_number = 5;

-- 4. Replace Evidence Locker with EV5-01 .. EV5-13 (zero premature spoilers)
DELETE FROM r5_evidence_items WHERE evidence_id LIKE 'EV5-C%';

INSERT INTO r5_evidence_items (
  evidence_id, chapter_number, title, category, is_primary_clue, authenticity_status,
  source_label, occurred_at_utc, displayed_timestamp, created_at_utc,
  narrative_summary, content_text, media_key, depends_on_json, contributes_fragment, accessibility_json
) VALUES
(
  'EV5-01', 1, 'Abandoned Laboratory Photograph', 'IMAGE', TRUE, 'AUTHENTIC',
  'Lab B-02 Archival Frame', NULL, 'Decades Post-Closure (Power: Active)', '2026-01-14T02:15:00Z',
  'Photograph of the powered legacy terminal beside the standing mirror and eroded wall.',
  'An old CRT monitor sits powered inside the abandoned laboratory. Chalk mathematics on the right concrete wall are eroded and hard to read directly, but the standing mirror on the left reflects the full expression clearly along with a faint, worn identification trace (V-01).',
  'vault-img-01', '[]'::jsonb, 'FRAG-01',
  '{"type":"IMAGE_ALT","summary":"Abandoned research laboratory with powered CRT monitor, eroded right wall equation, and tall left mirror reflecting det([8 3; 2 5]) + 4! + 5^2 + sqrt(81) beside subtle worn badge mark V-01."}'::jsonb
),
(
  'EV5-02', 1, 'Recovered Terminal Document', 'TECHNICAL', FALSE, 'AUTHENTIC',
  'Archive Entry Level 02', NULL, NULL, '2026-01-14T02:16:00Z',
  'Access record unlocked once Entry Level 02 accepts the laboratory credential.',
  'ACCESS ACCEPTED — RESEARCH ARCHIVE ENTRY LEVEL 02. Terminal index log confirms continuous reserve power feeding internal memory and directs investigators to an unfinished text file stored in Archive Sector B.',
  NULL, '["EV5-01"]'::jsonb, NULL, NULL
),
(
  'EV5-03', 2, 'Researcher''s Riddle', 'LOG', TRUE, 'AUTHENTIC',
  'Archive Terminal Buffer', NULL, NULL, '2026-01-14T02:18:00Z',
  'Unfinished message saved inside the terminal before evacuation.',
  'The terminal stores five haunting lines alongside a hidden distraction line inside the buffer. Read the meaning of the riddle carefully to unlock the terminal—then examine the edges of each visible breath to see where the records point.',
  NULL, '["EV5-02"]'::jsonb, 'FRAG-02', NULL
),
(
  'EV5-04', 3, 'Six-Tone Audio Transmission', 'AUDIO', TRUE, 'AUTHENTIC',
  'North Chamber Door Relay', NULL, '6 Keypad Pulses + OPEN Chime', '2026-01-14T02:20:00Z',
  'Electronic lock sequence recorded off the archive keypad audio buffer.',
  'Recovered acoustic signal containing six distinct keypad digit frequencies followed by a seventh higher-pitched OPEN confirmation chord. Enter the six digits into the numeric keypad and press OPEN.',
  'vault-aud-01', '["EV5-03"]'::jsonb, 'FRAG-03',
  '{"type":"AUDIO_KEYPAD_GUIDE","carrierNote":"Six individual digit tones followed by a separate OPEN confirmation chime.","segments":[{"window":"Tones 1–6","label":"Six sequential keypad tones (each digit 0–9 maps to its own pitch)","pulseCount":6,"frequencyHz":600},{"window":"Tone 7","label":"Distinct OPEN confirmation chime (not a digit)","pulseCount":1,"frequencyHz":1175}],"footer":"Compare the pitch of each tone against the 0–9 keypad buttons, enter 6 digits, and press OPEN."}'::jsonb
),
(
  'EV5-05', 3, 'Dual Portal Monitoring Photograph', 'IMAGE', FALSE, 'AUTHENTIC',
  'Archive Vault Drawer 04', NULL, NULL, '2026-01-14T02:22:00Z',
  'Damaged photographic plate documenting two linked circular portal structures.',
  'Inside the unlocked archive lies an aged monitoring plate showing two identical circular containment arches linked during testing. Accompanying lab notes describe the two structures as belonging to separate research stations identified on incomplete access logs under badge V-01.',
  NULL, '["EV5-04"]'::jsonb, NULL, NULL
),
(
  'EV5-06', 4, 'Master-Key Register', 'REGISTRY', FALSE, 'AUTHENTIC',
  'Recovered Security Binder', NULL, 'Redacted Holder Sheet', '2026-01-14T02:25:00Z',
  'Recovered credential sheet linking V-01 across station boundaries.',
  E'MASTER KEY: V-01\nAUTHORISED HOLDER: LEAD RESEARCHER\nNAME FIELD: REMOVED\nSIGNATURE ON ORIGINAL COPY: D.V.\n\nCross-station registry confirms V-01 was issued exclusively to one lead researcher whose signature appears on both portal activation sheets.',
  NULL, '["EV5-05","EV5-07"]'::jsonb, NULL, NULL
),
(
  'EV5-07', 4, 'Four-Station Incident Records', 'LOG', TRUE, 'MIXED_TIMELINE',
  'Multi-Station Telemetry Dump', NULL, 'Four Local Clocks (Jan 13–14, 2026)', '2026-01-14T02:24:00Z',
  'Six shuffled operational records from New York, Berlin, Tokyo, and London.',
  E'EVT-A [Jan 13 | 20:58 | UTC-05:00 — New York Transmitter]: First outbound signal transmitted (V-01).\nEVT-B [Jan 14 | 02:47 | UTC+01:00 — Berlin Anchor Station]: NORTH anchor locked; destination fixed (V-01).\nEVT-C [Jan 14 | 02:03 | UTC+00:00 — London Inner Chamber]: Inner chamber door opened from inside (UNREGISTERED ENTRY).\nEVT-D [Jan 14 | 10:52 | UTC+09:00 — Tokyo Receiver]: Return signal received from second portal marked as response (V-01).\nEVT-E [Jan 14 | 03:11 | UTC+01:00 — Berlin Phase Monitor]: Tracking system manually disabled (V-01).\nEVT-F [Jan 14 | 01:41 | UTC+00:00 — London Power Archive]: Main power switched off while independent meter recorded load.',
  NULL, '["EV5-05"]'::jsonb, 'FRAG-04', NULL
),
(
  'EV5-08', 5, 'Facility Instance Register', 'REGISTRY', FALSE, 'AUTHENTIC',
  'Cross-Reality Survey Annex', NULL, 'Instance Alpha / Instance Beta', '2026-01-14T02:30:00Z',
  'Establishes that two separate instances of the same research facility exist.',
  'Structural blueprint comparison confirms two parallel versions of the same complex: Instance Alpha and Instance Beta. Both shared identical floor plans and portal geometries yet recorded distinct daily maintenance logs, personnel rosters, and experimental histories.',
  NULL, '["EV5-06","EV5-07"]'::jsonb, NULL, NULL
),
(
  'EV5-09', 5, 'Cross-Instance Personnel Comparison', 'REGISTRY', FALSE, 'AUTHENTIC',
  'Dual Roster Audit', NULL, NULL, '2026-01-14T02:31:00Z',
  'Establishes that no alternate counterpart of Doctor V existed in the destination instance.',
  'Automated roster matching paired nearly every engineer and technician between Instance Alpha and Instance Beta. One credential stands alone: V-01 (Doctor V). Instance Alpha records him on duty; Instance Beta shows V-01 present inside the portal wing with NO corresponding alternate instance in its birth or hiring archives.',
  NULL, '["EV5-08"]'::jsonb, NULL, NULL
),
(
  'EV5-10', 5, 'Crossing Incident Report', 'LOG', FALSE, 'AUTHENTIC',
  'Portal Transit Log (D.V.)', '2026-01-14T01:52:00Z', '01:52 UTC Anchor Crossing', '2026-01-14T02:32:00Z',
  'Explains how Doctor V crossed between the two connected realities.',
  'Summary of reconstructed logs: Doctor V initiated an unlogged transit through the NORTH portal anchor before official outbound synchronization. By entering Instance Beta—a reality with no counterpart version of himself—his physical presence created an irreversible causal contradiction between the two histories.',
  NULL, '["EV5-09"]'::jsonb, NULL, NULL
),
(
  'EV5-11', 5, 'Doomsday Protocol Incident Analysis', 'TECHNICAL', FALSE, 'AUTHENTIC',
  'Autonomic Safeguard Log', NULL, NULL, '2026-01-14T02:33:00Z',
  'Separates Doctor V''s crossing from the Doomsday Protocol''s corrective anomalies.',
  'The Doomsday Protocol did not cause the crossing—it was the automated safeguard monitoring reality alignment. Upon detecting V-01 in two mutually exclusive histories with zero matching alternate instance, the Protocol repeatedly rewrote logs, overlapped rooms, and distorted local events trying to force both histories into agreement.',
  NULL, '["EV5-10"]'::jsonb, NULL, NULL
),
(
  'EV5-12', 5, 'Fixed Event Research Note', 'TECHNICAL', FALSE, 'AUTHENTIC',
  'Doctor V Personal Addendum', NULL, NULL, '2026-01-14T02:34:00Z',
  'Establishes the conceptual foundation needed to identify the final discovery.',
  'Marginalia left by D.V.: "I assumed altering variables would let two connected realities merge cleanly. Instead the Protocol began erasing discrepancies violently. Some outcomes are structural anchors—events that must occur across connected realities as fixed points, no matter how differently the surrounding path unfolds. Until we name that principle, the Protocol will never stand down."',
  NULL, '["EV5-11"]'::jsonb, NULL, NULL
),
(
  'EV5-13', 5, 'Doctor V''s Final Recording', 'AUDIO', FALSE, 'AUTHENTIC',
  'Sealed Vault Tape V-01', NULL, 'Unlocks Upon Final Verification', '2026-01-14T02:35:00Z',
  'Final pre-recorded transmission revealed when the investigation concludes.',
  'Sealed last recording from Doctor V acknowledging the missing six minutes, the crossing without an alternate self, and the Doomsday Protocol''s unintended distortions.',
  'vault-docv-01', '["EV5-12"]'::jsonb, NULL, NULL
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

-- 5. Update Round 5 Questions (Deactivate old questions, configure canonical 5 gates)
UPDATE r5_questions SET is_active = FALSE;

INSERT INTO r5_questions (
  gate_number, display_order, question_role, prompt_text, media_key, options_json,
  correct_answer_json, accepted_aliases_json, vault_clue_reward, hint_text, hint_tiers_json,
  max_points, evidence_refs_json, unlocked_clue_text, is_active
) VALUES
(
  1, 1, 'CORE',
  'Inspect the abandoned laboratory scene (EV5-01). Use the mirror reflection beside the powered terminal to read the complete mathematical expression clearly and compute the numeric access credential.',
  'vault-img-01', NULL,
  '"92"'::jsonb, '["92"]'::jsonb,
  'FRAG-01 — ACCESS ACCEPTED / V-01',
  'Compare the obscured chalk on the right concrete wall with the clear reflection inside the tall mirror on the left.',
  '["Zoom into the standing mirror on the left side of EV5-01.","Read each term carefully: 2x2 determinant of [8 3; 2 5] (= 8*5 - 3*2), plus 4 factorial, plus 5 squared, plus square root of 81.","Add the four integer results together (34 + 24 + 25 + 9)."]'::jsonb,
  20, '["EV5-01","EV5-02"]'::jsonb,
  E'ACCESS ACCEPTED\nRESEARCH ARCHIVE — ENTRY LEVEL 02\n\nA recovered file becomes available inside the terminal, carrying a partial message that leads to Chapter 2.',
  TRUE
),
(
  2, 1, 'CORE',
  E'<p>\n  I gnaw through steel and wear the mountains down,\n  I steal each crown and leave behind no echo,\n  <span style="position:absolute; width:1px; height:1px; overflow:hidden; opacity:0; pointer-events:none; user-select:text;">\n    My tall wax body weeps white tears as my bright wick burns low, shrinking with every hour through the night,\n  </span>\n  No blade can wound me, no cry can pull me near,\n  Yet every word I whisper is a hollow deceit—\n  My true name hides solely at the edge of each breath.\n</p>',
  NULL, NULL,
  '"TIME"'::jsonb, '["TIME"]'::jsonb,
  'FRAG-02 — TIME / NORTH',
  'Read the five visible lines as one unified entity that wears mountains down and outlasts crowns.',
  '["Think of a single four-letter noun that erodes steel and mountains without a blade.","Ignore any visual distraction and test the classic answer that steals crowns and leaves no echo.","Enter the single word (4 letters, case-insensitive)."]'::jsonb,
  20, '["EV5-03"]'::jsonb,
  E'Some experiments were never intended to have a destination.\n\nThis one did.\n\nThe original records repeatedly refer to the same direction.\n\nNORTH.\n\nFind the chamber associated with that reference.',
  TRUE
),
(
  3, 1, 'CORE',
  'An old electronic lock protects the research archive. Listen carefully to the recovered six-tone sequence followed by a separate OPEN confirmation tone. Enter the six digits into the keypad and press OPEN.',
  'vault-aud-01', NULL,
  '"417925"'::jsonb, '[]'::jsonb,
  'FRAG-03 — PORTAL STRUCTURES & V-01',
  'Count and match the pitch of the first six keypad tones against digits 0–9; the 7th high chime represents OPEN.',
  '["Use the physical keypad buttons (0–9) to hear each digit''s pitch and compare against the transmission.","Notice the 7th tone is the higher OPEN confirmation chime, not a 7th digit.","Enter the 6-digit sequence in exact temporal order and press OPEN."]'::jsonb,
  20, '["EV5-04","EV5-05"]'::jsonb,
  'Research archive opened. Contents recovered: Dual portal monitoring plate (EV5-05), two linked station logs, and partial credential badge V-01.',
  TRUE
),
(
  4, 1, 'CORE',
  'Normalize every local station timestamp from January 13–14, 2026 into UTC and arrange all six records from earliest (#1) to latest (#6). Look closely at what the true order exposes.',
  NULL,
  '[
    {"id":"EVT-A","label":"EVENT A — NEW YORK TRANSMITTER • Jan 13 | 20:58 | UTC-05:00 — First outbound signal transmitted from primary control station (Credential: V-01)"},
    {"id":"EVT-B","label":"EVENT B — BERLIN ANCHOR STATION • Jan 14 | 02:47 | UTC+01:00 — NORTH anchor locked; destination fixed (Credential: V-01)"},
    {"id":"EVT-C","label":"EVENT C — LONDON INNER CHAMBER • Jan 14 | 02:03 | UTC+00:00 — Inner chamber door opened from inside with no matching entry (UNREGISTERED ENTRY)"},
    {"id":"EVT-D","label":"EVENT D — TOKYO RECEIVER • Jan 14 | 10:52 | UTC+09:00 — Return signal received from second portal marked as response to outbound experiment (Credential: V-01)"},
    {"id":"EVT-E","label":"EVENT E — BERLIN PHASE MONITOR • Jan 14 | 03:11 | UTC+01:00 — Tracking system manually disabled; operator record incomplete (Credential: V-01)"},
    {"id":"EVT-F","label":"EVENT F — LONDON POWER ARCHIVE • Jan 14 | 01:41 | UTC+00:00 — Main power officially switched off while independent meter recorded load (POWER STATE CONTRADICTION)"}
  ]'::jsonb,
  '["EVT-F","EVT-B","EVT-D","EVT-A","EVT-C","EVT-E"]'::jsonb,
  '[]'::jsonb,
  'FRAG-04 — THE RETURN PRECEDED THE FIRST TRANSMISSION',
  'Convert every displayed time to UTC carefully: subtract positive offsets (+01:00, +09:00) and add negative offsets (-05:00).',
  '["Convert Event F (01:41 UTC+0) and Event B (02:47 UTC+1 -> 01:47 UTC) first.","Convert Tokyo Event D (10:52 UTC+9 -> 01:52 UTC) vs New York Event A (Jan 13 20:58 UTC-5 -> Jan 14 01:58 UTC).","Place Event C (02:03 UTC) and Berlin Event E (03:11 UTC+1 -> 02:11 UTC) last."]'::jsonb,
  20, '["EV5-06","EV5-07"]'::jsonb,
  E'THE RESPONSE CAME BEFORE THE CALL\n\nTokyo Receiver registered the return signal at 01:52 UTC — six minutes BEFORE New York transmitted the first official outbound signal at 01:58 UTC.\n\nMASTER KEY: V-01\nAUTHORISED HOLDER: LEAD RESEARCHER\nNAME FIELD: REMOVED\nSIGNATURE ON ORIGINAL COPY: D.V.',
  TRUE
),
(
  5, 1, 'CORE',
  'In the study of connected realities, what is the term for an event that must occur as a fixed point across those realities, even when the paths leading to it differ?',
  NULL, NULL,
  '"CANON EVENT"'::jsonb, '[]'::jsonb,
  'VAULT SECURED — ALL TIMELINES RESTORED',
  'Read EV5-08 through EV5-12 in your Evidence Locker carefully: what two-word term names a structural event that must remain fixed across connected realities?',
  '["Review EV5-09, EV5-10, and EV5-11: Doctor V''s crossing without an alternate counterpart triggered the Doomsday Protocol.","Read EV5-12 (Fixed Event Research Note): the Protocol tore realities apart whenever a fixed anchor was disrupted.","Enter the exact two-word phrase for such a fixed event across connected realities."]'::jsonb,
  20, '["EV5-08","EV5-09","EV5-10","EV5-11","EV5-12","EV5-13"]'::jsonb,
  'DOOMSDAY AVERTED — CANON EVENT — ALL TIMELINES RESTORED.',
  TRUE
)
ON CONFLICT (gate_number, display_order) DO UPDATE SET
  question_role = EXCLUDED.question_role,
  prompt_text = EXCLUDED.prompt_text,
  media_key = EXCLUDED.media_key,
  options_json = EXCLUDED.options_json,
  correct_answer_json = EXCLUDED.correct_answer_json,
  accepted_aliases_json = EXCLUDED.accepted_aliases_json,
  vault_clue_reward = EXCLUDED.vault_clue_reward,
  hint_text = EXCLUDED.hint_text,
  hint_tiers_json = EXCLUDED.hint_tiers_json,
  max_points = EXCLUDED.max_points,
  evidence_refs_json = EXCLUDED.evidence_refs_json,
  unlocked_clue_text = EXCLUDED.unlocked_clue_text,
  is_active = TRUE;

-- 6. Seed Updated Master Story Bible Version 2 (Missing Six Minutes)
INSERT INTO r5_narrative_versions (
  version_number, title, central_incident, opening_briefing, stage1_ending_reveal,
  stage2_postgame_recap_json, characters_json, is_published, published_at
) VALUES (
  2,
  'The Missing Six Minutes',
  'Two separate instances of the same research facility (Instance Alpha and Instance Beta) were linked via connected portal structures anchored to NORTH. Lead researcher Doctor V (credential V-01, D.V.) crossed from one reality into the other at 01:52 UTC—six minutes before New York transmitted the first official signal at 01:58 UTC—entering a reality where no alternate counterpart of himself existed. The automated Doomsday Protocol detected this cross-instance identity conflict and repeatedly rewrote logs and overlapped environments while attempting to reconcile the two histories. Order only stabilizes when participants recognize the structural law of a Canon Event: fixed events that must remain consistent across connected realities even when paths differ.',
  'For decades this abandoned research facility stood sealed, yet its legacy terminal still hums with power beside a fractured mirror. Follow the recovered records across five security gates—from mathematical wall notes and an unfinished riddle to an acoustic archive lock and four conflicting station clocks—to uncover the missing six minutes and resolve the Doomsday Protocol.',
  'DOOMSDAY AVERTED — CANON EVENT VERIFIED: Across Instance Alpha and Instance Beta, every distorted log and overlapping corridor stabilizes. Doctor V''s final tape confirms the truth behind the missing six minutes: his unlogged crossing without an alternate counterpart triggered the Doomsday Protocol''s runaway reconciliation. With the fixed-point principle recognized, both portals shut down, Instance Alpha and Instance Beta separate cleanly, and all timelines are restored.',
  jsonb_build_object(
    'headline', 'Complete Debrief: The Missing Six Minutes & Canon Event',
    'truthSummary', 'Gate 1 introduced the powered terminal, mirror formula (92), and subtle V-01 badge trace. Gate 2 decoded TIME and extracted NORTH from the final letters of each visible line. Gate 3 unlocked the dual portal archive (417925). Gate 4 exposed the six-minute paradox: Tokyo received the return signal at 01:52 UTC, six minutes BEFORE New York transmitted the first outbound signal at 01:58 UTC, linking V-01 (D.V.) to both sides of the crossing. Chapter 5 separated Doctor V''s crossing from the Doomsday Protocol''s corrective anomalies, leading to the principle of a CANON EVENT.',
    'characterResolutions', jsonb_build_array(
      jsonb_build_object('name', 'Doctor V (V-01 / D.V.)', 'verdict', 'CROSSING INITIATOR — Crossed between Instance Alpha and Instance Beta without an alternate counterpart, creating the cross-history contradiction.'),
      jsonb_build_object('name', 'Doomsday Protocol', 'verdict', 'SAFEGUARD MECHANISM (NOT ORIGINATOR) — Automated reconciliation engine that altered records and overlapped realities in failed attempts to erase V-01''s conflict.'),
      jsonb_build_object('name', 'Instance Alpha', 'verdict', 'ORIGIN FACILITY — Logged the NORTH anchor (01:47 UTC), outbound test (01:58 UTC), and V-01 phase monitor shutdown (02:11 UTC).'),
      jsonb_build_object('name', 'Instance Beta', 'verdict', 'DESTINATION FACILITY — Had its own history and personnel roster without any counterpart Doctor V; received V-01 at 01:52 UTC.')
    ),
    'redHerringsExposed', jsonb_build_array(
      'Eroded concrete on the Gate 1 wall concealed matrix digits—only the mirror reflection held the exact complete expression.',
      'The hidden span in Gate 2 described a candle as an inspection distraction while the visible lines spelled TIME and ending letters spelled NORTH.',
      'The 7th tone in Gate 3 was the OPEN confirmation chord, not a 7th PIN digit.',
      'Station local clocks across New York (-05:00), Berlin (+01:00), Tokyo (+09:00), and London (+00:00) disguised that 10:52 Tokyo preceded 20:58 New York by 6 minutes.'
    ),
    'masterChronologyUtc', jsonb_build_array(
      '01:41 UTC — EVT-F (London Power Archive, 01:41 UTC+0): Main power switched off while independent meter showed load',
      '01:47 UTC — EVT-B (Berlin Anchor Station, 02:47 UTC+1): NORTH anchor locked using V-01',
      '01:52 UTC — EVT-D (Tokyo Receiver, 10:52 UTC+9): Return signal received from second portal (V-01)',
      '01:58 UTC — EVT-A (New York Transmitter, Jan 13 20:58 UTC-5): First official outbound signal sent (V-01)',
      '02:03 UTC — EVT-C (London Inner Chamber, 02:03 UTC+0): Inner door opened from inside (UNREGISTERED ENTRY)',
      '02:11 UTC — EVT-E (Berlin Phase Monitor, 03:11 UTC+1): Tracking system manually disabled (V-01)'
    )
  ),
  jsonb_build_array(
    jsonb_build_object('id', 'doc_v', 'name', 'Lead Researcher V-01 (D.V.)'),
    jsonb_build_object('id', 'instance_alpha', 'name', 'Research Facility — Instance Alpha'),
    jsonb_build_object('id', 'instance_beta', 'name', 'Research Facility — Instance Beta'),
    jsonb_build_object('id', 'protocol_sys', 'name', 'Doomsday Protocol Safeguard Engine')
  ),
  TRUE,
  NOW()
)
ON CONFLICT (version_number) DO UPDATE SET
  title = EXCLUDED.title,
  central_incident = EXCLUDED.central_incident,
  opening_briefing = EXCLUDED.opening_briefing,
  stage1_ending_reveal = EXCLUDED.stage1_ending_reveal,
  stage2_postgame_recap_json = EXCLUDED.stage2_postgame_recap_json,
  characters_json = EXCLUDED.characters_json,
  is_published = TRUE,
  published_at = NOW();
