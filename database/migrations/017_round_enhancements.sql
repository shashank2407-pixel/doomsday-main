-- ============================================================================
-- MIGRATION 017: CRITICAL FIXES & ENHANCEMENTS ACROSS ROUNDS 1, 3, 4, AND 5
--   1. Round 1: Enforce explicit 15-second reference observation window.
--   2. Round 4: Dedicated Villain Portrait Upload & Team Assignment system.
--   3. Round 5: Complete removal of Anti-Deadlock Bypass columns & config.
-- ============================================================================

-- 1. Round 1 explicit 15-second reference reveal duration
UPDATE rounds
   SET config_json = COALESCE(config_json, '{}'::jsonb) || jsonb_build_object('observation_seconds', 15),
       updated_at = NOW()
 WHERE id = 1;

-- 2. Round 4 Villain Portrait Upload & Assignment State
CREATE TABLE IF NOT EXISTS r4_villain_portraits (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_index INT NOT NULL,
  villain_name VARCHAR(100) NOT NULL,
  villain_title VARCHAR(160) NOT NULL DEFAULT '',
  asset_id UUID NOT NULL REFERENCES uploaded_assets(id) ON DELETE CASCADE,
  uploaded_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r4_portraits_slot ON r4_villain_portraits (slot_index ASC, created_at ASC);

CREATE TABLE IF NOT EXISTS r4_team_villain_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  team_id UUID NOT NULL UNIQUE REFERENCES teams(id) ON DELETE CASCADE,
  portrait_id UUID NOT NULL REFERENCES r4_villain_portraits(id) ON DELETE CASCADE,
  assigned_by UUID REFERENCES users(id),
  is_revealed BOOLEAN NOT NULL DEFAULT FALSE,
  revealed_at TIMESTAMPTZ,
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_r4_assignments_portrait ON r4_team_villain_assignments (portrait_id);

CREATE TABLE IF NOT EXISTS r4_assignment_state (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  assignments_finalized BOOLEAN NOT NULL DEFAULT FALSE,
  assignments_revealed BOOLEAN NOT NULL DEFAULT FALSE,
  allow_duplicates BOOLEAN NOT NULL DEFAULT FALSE,
  expected_team_count INT,
  finalized_by UUID REFERENCES users(id),
  finalized_at TIMESTAMPTZ,
  revealed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO r4_assignment_state (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 3. Round 5 Anti-Deadlock Bypass removal
UPDATE rounds
   SET config_json = COALESCE(config_json, '{}'::jsonb) - 'bypass_attempt_threshold' - 'bypass_time_threshold_seconds',
       updated_at = NOW()
 WHERE id = 5;

ALTER TABLE r5_team_progress
  DROP COLUMN IF EXISTS bypass_used,
  DROP COLUMN IF EXISTS bypass_reason,
  DROP COLUMN IF EXISTS bypass_at;

ALTER TABLE r5_tactical_state
  DROP COLUMN IF EXISTS fallback_decrypted_json;
