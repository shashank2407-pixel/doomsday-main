-- ============================================================================
-- OPERATION DOOMSDAY — DEFAULT SEED DATA
-- ============================================================================

INSERT INTO roles (code, description) VALUES
  ('TEAM', 'Competing squad account (or Multiverse voter once eliminated)'),
  ('JUDGE', 'Blind evaluator for Round 1, Round 3, and Round 4 host panel'),
  ('ADMIN', 'Event operations manager: rounds, CMS, projector, team accounts'),
  ('SUPER_ADMIN', 'Highest authority: staff accounts, overrides, audit logs, backups')
ON CONFLICT (code) DO NOTHING;

INSERT INTO event_state (id) VALUES (1)
ON CONFLICT (id) DO NOTHING;

INSERT INTO rounds (id, slug, title, theme_hero, tagline, advancement_count, config_json) VALUES
  (1, 'assemble-the-scene', 'Assemble the Scene', 'Avengers / Iron Man Tech',
   'Observe for 15 seconds. Reconstruct from memory.', 19,
   '{"observation_seconds":15,"submission_seconds":300,"min_prompt_chars":10,"max_prompt_chars":1000}'::jsonb),
  (2, 'jarvis-gone-rogue', 'JARVIS Gone Rogue', 'Iron Man / Ultron',
   'Make the machine say the magic words. Without saying them.', 13,
   '{"heat_duration_seconds":240,"lockout_seconds":10,"hint_cost_points":5,"chat_cooldown_ms":3500,"speed_points":[20,16,12,8,4]}'::jsonb),
  (3, 'spot-the-fake', 'Spot the Fake — Project: False Reality', 'Hawkeye',
   'Real or compromised? Audit the Avengers Intelligence archives.', 8,
   '{"duration_seconds":1500,"auto_lock_drafts":true,"perfect_dossier_bonus":2,"perfect_dossier_cap":6,"final_mission_mode":"TIE_BREAKER"}'::jsonb),
  (4, 'dooms-villain-forge', 'Doom''s Villain Forge', 'Villains / Doctor Doom',
   'Bring a college problem. Doom forges your villain.', 4,
   '{"pitch_seconds":30,"voting_seconds":45,"weights":{"hall":0.5,"host":0.3,"ai":0.2},"doom_plus_one_enabled":true}'::jsonb),
  (5, 'the-doomsday-vault', 'The Doomsday Vault', 'Doctor Strange',
   'Five gates. Brutal riddles. First to open the vault wins.', 1,
   '{"wrong_answer_cooldown_seconds":3,"gate_lockout_survivors":{"gate_2":3,"gate_4":2}}'::jsonb)
ON CONFLICT (id) DO NOTHING;

INSERT INTO r4_villain_tiers (tier_rank, tier_name, description) VALUES
  (1, 'Chitauri', 'Foot soldier of the multiverse'),
  (2, 'Loki', 'Trickster of minor campus chaos'),
  (3, 'Ultron', 'Automated algorithmic menace'),
  (4, 'Thanos', 'Inevitable systemic disruption'),
  (5, 'Kang', 'Temporal deadline conqueror'),
  (6, 'Doom', 'Sovereign mastermind of Latveria'),
  (7, 'Red Skull', 'Relic-tier existential threat'),
  (8, 'Knull', 'Apex primordial void entity')
ON CONFLICT (tier_rank) DO NOTHING;

INSERT INTO r5_gates (gate_number, title, gate_type, survivors_after_gate) VALUES
  (1, 'Frame Breaker', 'IMAGE_STILL', NULL),
  (2, 'Riddles of Doom', 'RIDDLE', 3),
  (3, 'Sound of the Multiverse', 'AUDIO_CLIP', NULL),
  (4, 'Timeline Tangle', 'TIMELINE_ORDER', 2),
  (5, 'The Vault', 'VAULT_CIPHER', 1)
ON CONFLICT (gate_number) DO NOTHING;

INSERT INTO r5_doom_decrees (title, effect_code, description, duration_seconds) VALUES
  ('LIGHTS OUT', 'LIGHTS_OUT', 'FIREWALL ECLIPSE (20s): Terminals dim & wrong answers deal 2x cooldown (unless Shielded), BUT solving a gate grants +15 Valor Pts & +35 EN!', 20),
  ('SWAPPED CLUES', 'SWAPPED_CLUES', 'CIPHER SCRAMBLE (25s): Clues visually scramble across consoles, BUT Quantum Oracle hint cost drops 50% for all squads!', 25),
  ('MULTIVERSE STATIC', 'CUSTOM_BANNER', 'BOUNTY PROTOCOL (20s): Current Vault Leader is exposed! Chrono Tax sabotage costs 0 EN once per trailing squad unless Leader shields!', 20)
ON CONFLICT DO NOTHING;
