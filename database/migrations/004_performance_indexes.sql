-- ============================================================================
-- Migration 004: High-Concurrency Performance Indexes (300+ Users Target)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_score_entries_supersedes
  ON score_entries(supersedes_entry_id) WHERE supersedes_entry_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_r2_messages_session_id
  ON r2_chat_messages(session_id, id DESC);

CREATE INDEX IF NOT EXISTS idx_r2_sessions_heat_status
  ON r2_chat_sessions(heat_id, status);

CREATE INDEX IF NOT EXISTS idx_r3_answers_sub_img
  ON r3_answers(submission_id, image_id);

CREATE INDEX IF NOT EXISTS idx_r3_images_dossier_active
  ON r3_images(dossier_id, display_order) WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_r4_votes_pitch
  ON r4_votes(pitch_id);

CREATE INDEX IF NOT EXISTS idx_teams_status
  ON teams(status);
