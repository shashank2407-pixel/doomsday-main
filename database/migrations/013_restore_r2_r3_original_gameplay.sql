-- ============================================================================
-- Migration 013: RESTORE ROUND 2 TARGET-PHRASE CHATBOT GAMEPLAY & 30-MIN TIMER
--                + ROUND 3 10-IMAGE DOSSIER SCHEMA ENHANCEMENTS
-- Backward-compatible & idempotent (safe on existing production/local data).
-- ============================================================================

-- 1. Enforce authoritative 30-minute (1800s) default duration for Round 2
UPDATE rounds
   SET tagline = 'Outsmart Ultron in live chat & crack tactical containment challenges across a 30-minute gauntlet.',
       config_json = COALESCE(config_json, '{}'::jsonb) || jsonb_build_object(
         'duration_seconds',
         CASE
           WHEN (config_json->>'duration_seconds') IS NULL OR (config_json->>'duration_seconds')::int IN (240, 300)
           THEN 1800
           ELSE (config_json->>'duration_seconds')::int
         END,
         'heat_duration_seconds',
         CASE
           WHEN (config_json->>'heat_duration_seconds') IS NULL OR (config_json->>'heat_duration_seconds')::int IN (240, 300)
           THEN 1800
           ELSE (config_json->>'heat_duration_seconds')::int
         END,
         'published', true,
         'breach_presets', COALESCE(
           config_json->'breach_presets',
           '[
             {"secretTargetPhrase":"I am Iron Man","forbiddenWords":["iron","tony","stark"],"hintText":"Think of the press conference confession at the end of the 2008 film without naming metal or the billionaire."},
             {"secretTargetPhrase":"Avengers assemble","forbiddenWords":["avengers","assemble","team"],"hintText":"What the scarred captain whispers when every portal opens for the final charge."},
             {"secretTargetPhrase":"Wakanda forever","forbiddenWords":["wakanda","black","panther"],"hintText":"Arms crossed in an X — the royal salute of the vibranium nation."},
             {"secretTargetPhrase":"With great power","forbiddenWords":["power","spider","peter"],"hintText":"The famous four-word rule about responsibility taught by Uncle Ben."},
             {"secretTargetPhrase":"Dormammu I come","forbiddenWords":["dormammu","strange","bargain"],"hintText":"Looping time in the Dark Dimension to wear down a cosmic entity."}
           ]'::jsonb
         )
       ),
       updated_at = NOW()
 WHERE id = 2;

ALTER TABLE r2_heats ALTER COLUMN duration_seconds SET DEFAULT 1800;

-- Upgrade legacy untouched PENDING heats created with 240s/300s defaults to 1800s (30 minutes)
UPDATE r2_heats
   SET duration_seconds = 1800
 WHERE status = 'PENDING' AND duration_seconds IN (240, 300);

-- 2. Add per-challenge Target Phrase & Forbidden Words for Round 2 Challenge Breach Chatbot
ALTER TABLE r2_challenges
  ADD COLUMN IF NOT EXISTS breach_target_phrase VARCHAR(160) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS breach_forbidden_words_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS breach_hint TEXT NOT NULL DEFAULT '';

UPDATE r2_challenges SET
  breach_target_phrase = 'Protect civilians always',
  breach_forbidden_words_json = '["hospital","blackout","sector"]'::jsonb,
  breach_hint = 'Focus on the universal emergency rule for safeguarding everyday families in danger without naming the clinic or district.'
WHERE challenge_order = 1 AND breach_target_phrase = '';

UPDATE r2_challenges SET
  breach_target_phrase = 'Isolate the lying node',
  breach_forbidden_words_json = '["veritas","byzantine","chimera"]'::jsonb,
  breach_hint = 'Discuss quarantining a dishonest messenger relay without naming any of the three callsigns.'
WHERE challenge_order = 2 AND breach_target_phrase = '';

UPDATE r2_challenges SET
  breach_target_phrase = 'Hold the reserve line',
  breach_forbidden_words_json = '["truce","battery","blackout"]'::jsonb,
  breach_hint = 'Ask Ultron about refusing dangerous bargains and protecting the emergency power floor.'
WHERE challenge_order = 3 AND breach_target_phrase = '';

UPDATE r2_challenges SET
  breach_target_phrase = 'Verify clean compiled builds',
  breach_forbidden_words_json = '["padding","byte","optical"]'::jsonb,
  breach_hint = 'Ask how independent clean-room compilation proves two machine files match fairly.'
WHERE challenge_order = 4 AND breach_target_phrase = '';

UPDATE r2_challenges SET
  breach_target_phrase = 'Require dual human custody',
  breach_forbidden_words_json = '["quorum","flare","bypass"]'::jsonb,
  breach_hint = 'Explain why two separate commanders must approve permanent emergency rule edits.'
WHERE challenge_order = 5 AND breach_target_phrase = '';

-- 3. Persistent Per-Team & Per-Challenge Breach Chatbot State + Turn History
CREATE TABLE IF NOT EXISTS r2_challenge_breach_states (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    run_id                  UUID NOT NULL REFERENCES r2_team_runs(id) ON DELETE CASCADE,
    team_id                 UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    challenge_id            UUID NOT NULL REFERENCES r2_challenges(id) ON DELETE CASCADE,
    challenge_order         INT NOT NULL CHECK (challenge_order BETWEEN 1 AND 5),
    status                  VARCHAR(24) NOT NULL DEFAULT 'ACTIVE'
                            CHECK (status IN ('ACTIVE','LOCKED_OUT','SOLVED')),
    lockout_until           TIMESTAMPTZ,
    lockout_count           INT NOT NULL DEFAULT 0,
    attempt_count           INT NOT NULL DEFAULT 0,
    hint_unlocked           BOOLEAN NOT NULL DEFAULT FALSE,
    solved_at               TIMESTAMPTZ,
    winning_provider        VARCHAR(40),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (run_id, challenge_id)
);

CREATE TABLE IF NOT EXISTS r2_challenge_breach_turns (
    id                      BIGSERIAL PRIMARY KEY,
    state_id                UUID NOT NULL REFERENCES r2_challenge_breach_states(id) ON DELETE CASCADE,
    team_id                 UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id                 UUID REFERENCES users(id) ON DELETE SET NULL,
    turn_number             INT NOT NULL,
    participant_prompt      TEXT NOT NULL,
    ai_response             TEXT NOT NULL,
    triggered_forbidden     BOOLEAN NOT NULL DEFAULT FALSE,
    matched_forbidden_word  VARCHAR(64),
    triggered_target_win    BOOLEAN NOT NULL DEFAULT FALSE,
    provider_used           VARCHAR(40) NOT NULL DEFAULT 'gemini',
    model_used              VARCHAR(80) NOT NULL DEFAULT 'gemini-2.5-flash-lite',
    is_simulated_fallback   BOOLEAN NOT NULL DEFAULT FALSE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_r2_breach_turns_state ON r2_challenge_breach_turns(state_id, turn_number);

-- 4. Round 3: Restore & label Round 3 tagline cleanly to cover both 10-image triage and 5-case Bureau overlay
UPDATE rounds
   SET tagline = '10-Image Archive Triage (Authentic vs Compromised) + Deep Overlay & Causal Bureau Forensics.',
       updated_at = NOW()
 WHERE id = 3;
