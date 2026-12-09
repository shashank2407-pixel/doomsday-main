-- Round 1 Complete AI Image Generation & Competition Overhaul
-- Preserves all existing Rounds 1-5 schemas, scoring rules, and auth architecture.

-- 1. Track Gemini 2.5 Flash Image verification status alongside general API onboarding
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS gemini_image_verified BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS gemini_image_model TEXT,
  ADD COLUMN IF NOT EXISTS gemini_image_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS gemini_image_error_code TEXT;

ALTER TABLE participant_gemini_keys
  ADD COLUMN IF NOT EXISTS verified_image_model TEXT,
  ADD COLUMN IF NOT EXISTS image_verified_at TIMESTAMPTZ;

-- 2. Lift restrictive legacy Round 1 prompt char ceiling while preserving admin configurability
-- NOTE: max_generations is intentionally NOT hardcoded here; Admins must configure it in CMS.
UPDATE rounds
   SET config_json = jsonb_set(
         COALESCE(config_json, '{}'::jsonb),
         '{max_prompt_chars}',
         '8000'::jsonb,
         true
       )
 WHERE id = 1
   AND COALESCE((config_json->>'max_prompt_chars')::int, 1000) <= 1000;

-- 3. Update Round 1 lock trigger so explicit audited admin resubmission overrides can run cleanly
CREATE OR REPLACE FUNCTION prevent_locked_r1_mutation()
RETURNS TRIGGER AS $$
BEGIN
    IF current_setting('app.allow_admin_purge', true) = 'on' THEN
        RETURN NEW;
    END IF;
    IF OLD.status = 'LOCKED' AND (
        NEW.prompt_text IS DISTINCT FROM OLD.prompt_text OR
        NEW.prompt_sha256 IS DISTINCT FROM OLD.prompt_sha256 OR
        NEW.team_id IS DISTINCT FROM OLD.team_id OR
        NEW.submitted_at IS DISTINCT FROM OLD.submitted_at OR
        NEW.selected_generation_id IS DISTINCT FROM OLD.selected_generation_id OR
        NEW.final_asset_id IS DISTINCT FROM OLD.final_asset_id
    ) THEN
        RAISE EXCEPTION 'Locked Round 1 submission cannot be modified';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 4. Round 1 Interactive Generation Sessions (tracks quota, workflow state, selection, resubmission unlock)
CREATE TABLE IF NOT EXISTS r1_generation_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id INTEGER NOT NULL DEFAULT 1 REFERENCES rounds(id) CHECK (round_id = 1),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    initiated_by_user_id UUID REFERENCES users(id),
    workflow_status VARCHAR(32) NOT NULL DEFAULT 'NOT_STARTED'
      CHECK (workflow_status IN ('NOT_STARTED', 'IN_PROGRESS', 'READY_TO_SUBMIT', 'SUBMITTED', 'LOCKED')),
    allowance_snapshot INTEGER,
    reserved_generations INTEGER NOT NULL DEFAULT 0 CHECK (reserved_generations >= 0),
    successful_generations INTEGER NOT NULL DEFAULT 0 CHECK (successful_generations >= 0),
    failed_generations INTEGER NOT NULL DEFAULT 0 CHECK (failed_generations >= 0),
    text_chat_turns INTEGER NOT NULL DEFAULT 0 CHECK (text_chat_turns >= 0),
    selected_generation_id UUID,
    first_activity_at TIMESTAMPTZ,
    submitted_at TIMESTAMPTZ,
    locked_at TIMESTAMPTZ,
    resubmission_count INTEGER NOT NULL DEFAULT 0,
    last_resubmit_unlocked_by UUID REFERENCES users(id),
    last_resubmit_unlocked_at TIMESTAMPTZ,
    last_resubmit_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (round_id, team_id)
);

-- 5. Individual Generation Attempts & Retained Gallery Images
CREATE TABLE IF NOT EXISTS r1_generations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES r1_generation_sessions(id) ON DELETE CASCADE,
    round_id INTEGER NOT NULL DEFAULT 1 REFERENCES rounds(id) CHECK (round_id = 1),
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id),
    generation_number INTEGER NOT NULL CHECK (generation_number >= 1),
    prompt_text TEXT NOT NULL,
    prompt_sha256 VARCHAR(64) NOT NULL,
    idempotency_key VARCHAR(128) NOT NULL,
    model_name VARCHAR(96) NOT NULL,
    status VARCHAR(24) NOT NULL CHECK (status IN ('RESERVED', 'SUCCEEDED', 'FAILED')),
    full_asset_id UUID REFERENCES uploaded_assets(id) ON DELETE SET NULL,
    thumbnail_asset_id UUID REFERENCES uploaded_assets(id) ON DELETE SET NULL,
    error_code VARCHAR(64),
    error_message TEXT,
    provider_latency_ms INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    UNIQUE (team_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_r1_generations_team_created ON r1_generations(team_id, generation_number DESC);
CREATE INDEX IF NOT EXISTS idx_r1_generations_session_status ON r1_generations(session_id, status);

-- 6. Integrated Round 1 Creative Assistant Chat Messages (separate from image quota)
CREATE TABLE IF NOT EXISTS r1_ai_chat_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES r1_generation_sessions(id) ON DELETE CASCADE,
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id),
    role VARCHAR(16) NOT NULL CHECK (role IN ('USER', 'ASSISTANT')),
    content TEXT NOT NULL,
    suggested_prompt TEXT,
    referenced_generation_id UUID REFERENCES r1_generations(id) ON DELETE SET NULL,
    model_used VARCHAR(96),
    token_usage_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r1_ai_chat_session_created ON r1_ai_chat_messages(session_id, created_at ASC);

-- 7. Extend r1_submissions for generation provenance, first-finisher ranking, AI exceptional flags
ALTER TABLE r1_submissions
  ADD COLUMN IF NOT EXISTS selected_generation_id UUID REFERENCES r1_generations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS final_asset_id UUID REFERENCES uploaded_assets(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS generation_number_used INTEGER,
  ADD COLUMN IF NOT EXISTS generation_count_used INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS max_generations_allowance INTEGER,
  ADD COLUMN IF NOT EXISTS submission_order INTEGER,
  ADD COLUMN IF NOT EXISTS time_taken_ms BIGINT,
  ADD COLUMN IF NOT EXISTS is_first_finisher BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS first_finisher_tie_group INTEGER,
  ADD COLUMN IF NOT EXISTS ai_flag_status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (ai_flag_status IN ('PENDING', 'NONE', 'EXCEPTIONAL')),
  ADD COLUMN IF NOT EXISTS ai_flag_json JSONB,
  ADD COLUMN IF NOT EXISTS ai_analyzed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS submitted_by_user_id UUID REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resubmission_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_r1_submissions_order ON r1_submissions(round_id, status, submitted_at ASC);

-- 8. Audited Judge Bonus Point Awards (append-only, configurable by Super Admin)
CREATE TABLE IF NOT EXISTS r1_bonus_point_awards (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submission_id UUID NOT NULL REFERENCES r1_submissions(id) ON DELETE CASCADE,
    team_id UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    judge_user_id UUID NOT NULL REFERENCES users(id),
    points NUMERIC(6,2) NOT NULL CHECK (points > 0 AND points <= 50),
    reason_code VARCHAR(48) NOT NULL
      CHECK (reason_code IN (
        'EXCEPTIONAL_CREATIVITY',
        'FIRST_FINISHER_EXCELLENCE',
        'TIE_BREAKER_RESOLUTION',
        'CHALLENGE_MASTERY',
        'TECHNICAL_EXECUTION'
      )),
    justification TEXT NOT NULL CHECK (length(trim(justification)) >= 10),
    confirmed_by_judge BOOLEAN NOT NULL DEFAULT TRUE CHECK (confirmed_by_judge = TRUE),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r1_bonus_awards_submission ON r1_bonus_point_awards(submission_id, created_at DESC);

DROP TRIGGER IF EXISTS trg_r1_bonus_awards_immutable ON r1_bonus_point_awards;
CREATE TRIGGER trg_r1_bonus_awards_immutable
    BEFORE UPDATE OR DELETE ON r1_bonus_point_awards
    FOR EACH ROW EXECUTE FUNCTION prevent_mutation();
