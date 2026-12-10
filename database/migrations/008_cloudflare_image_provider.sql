-- Migration 008: Cloudflare Workers AI Organizer Image Provider & Encrypted Credential Vault
-- Switches Round 1 default image engine to Cloudflare Workers AI (Free 10,000 Neurons/day)
-- while keeping Gemini text onboarding & AI Copilot active without requiring participant billing.

CREATE TABLE IF NOT EXISTS organizer_api_credentials (
  provider TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  encrypted_token TEXT NOT NULL,
  token_iv TEXT NOT NULL,
  token_auth_tag TEXT NOT NULL,
  verified_model TEXT,
  verified_at TIMESTAMPTZ,
  updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

UPDATE rounds
   SET config_json = jsonb_build_object(
         'image_provider', 'cloudflare',
         'cloudflare_image_model', '@cf/black-forest-labs/flux-1-schnell'
       ) || COALESCE(config_json, '{}'::jsonb),
       version = version + 1,
       updated_at = NOW()
 WHERE id = 1;
