-- ============================================================================
-- Migration 006: Mandatory Google Gemini 2.5 API Key Onboarding Gate
-- Stores onboarding/verification metadata on users and isolates encrypted
-- API credentials in a separate dedicated table.
-- ============================================================================

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS api_onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS api_key_status VARCHAR(24) NOT NULL DEFAULT 'NOT_SUBMITTED',
    ADD COLUMN IF NOT EXISTS api_key_verified_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS api_key_updated_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS api_key_last_error VARCHAR(160),
    ADD COLUMN IF NOT EXISTS api_key_replacement_count INT NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_api_key_status'
    ) THEN
        ALTER TABLE users
            ADD CONSTRAINT chk_users_api_key_status
            CHECK (api_key_status IN ('NOT_SUBMITTED', 'FAILED', 'VERIFIED'));
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS participant_gemini_keys (
    user_id         UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    encrypted_key   TEXT NOT NULL,
    key_iv          VARCHAR(32) NOT NULL,
    key_auth_tag    VARCHAR(32) NOT NULL,
    key_fingerprint VARCHAR(64) NOT NULL,
    verified_model  VARCHAR(80) NOT NULL,
    key_version     INT NOT NULL DEFAULT 1,
    verified_at     TIMESTAMPTZ NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_role_onboarding
    ON users(role_code, api_onboarding_completed, api_key_status);
