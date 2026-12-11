-- ============================================================================
-- Migration 014: Hot-Path Performance Indexes for Overhaul Tables (300 VUs)
-- Additive, idempotent, backward-compatible indexes only (zero schema mutation).
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_sessions_token_hash_active
  ON sessions(token_hash) WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_r1_generations_full_asset
  ON r1_generations(full_asset_id) WHERE full_asset_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_r1_generations_thumb_asset
  ON r1_generations(thumbnail_asset_id) WHERE thumbnail_asset_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_r1_submissions_final_asset
  ON r1_submissions(final_asset_id) WHERE final_asset_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_r2_breach_states_run_order
  ON r2_challenge_breach_states(run_id, challenge_order);

CREATE INDEX IF NOT EXISTS idx_r5_ai_tutor_turns_team_chap
  ON r5_ai_tutor_turns(team_id, chapter_number, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_score_entries_round_team_cat
  ON score_entries(round_id, team_id, category, created_at DESC);
