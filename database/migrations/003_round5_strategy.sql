-- ============================================================================
-- Migration 003: Round 5 Strategic Protocol Deck (Tactical Energy, Shields,
-- Underdog Oracle, Leader Chrono Tax, & Doom's Gambit)
-- ============================================================================

CREATE TABLE IF NOT EXISTS r5_tactical_state (
    team_id               UUID PRIMARY KEY REFERENCES teams(id) ON DELETE CASCADE,
    energy                INT NOT NULL DEFAULT 100 CHECK (energy BETWEEN 0 AND 200),
    shield_until          TIMESTAMPTZ,
    gambit_until          TIMESTAMPTZ,
    revealed_question_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    last_bounty_decree_id UUID,
    last_sabotage_at      TIMESTAMPTZ,
    sabotaged_by_code     VARCHAR(32),
    sabotage_note         TEXT,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

UPDATE r5_doom_decrees
   SET description = 'FIREWALL ECLIPSE (20s): Terminals dim & wrong answers deal 2x cooldown (unless Shielded), BUT solving a gate grants +15 Valor Pts & +35 EN!'
 WHERE effect_code = 'LIGHTS_OUT';

UPDATE r5_doom_decrees
   SET description = 'CIPHER SCRAMBLE (25s): Clues visually scramble across consoles, BUT Quantum Oracle hint cost drops 50% for all squads!'
 WHERE effect_code = 'SWAPPED_CLUES';

UPDATE r5_doom_decrees
   SET description = 'BOUNTY PROTOCOL (20s): Current Vault Leader is exposed! Chrono Tax sabotage costs 0 EN once per trailing squad unless Leader shields!'
 WHERE effect_code = 'CUSTOM_BANNER';
