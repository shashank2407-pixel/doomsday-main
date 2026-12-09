-- ============================================================================
-- OPERATION DOOMSDAY — COMPLETE POSTGRESQL 16 SCHEMA (27+ TABLES)
-- ============================================================================

CREATE TABLE IF NOT EXISTS schema_migrations (
    filename    TEXT PRIMARY KEY,
    applied_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 1. EVENT CONFIGURATION (Single-row global event controller)
CREATE TABLE event_state (
    id                      INT PRIMARY KEY CHECK (id = 1),
    event_title             VARCHAR(120) NOT NULL DEFAULT 'OPERATION DOOMSDAY — THE MULTIVERSE SHOWDOWN',
    global_status           VARCHAR(32) NOT NULL DEFAULT 'SETUP'
                            CHECK (global_status IN (
                                'SETUP','READY','ROUND_INTRO','ROUND_ACTIVE',
                                'ROUND_LOCKED','EVALUATION','RESULTS',
                                'ELIMINATION','EMERGENCY_PAUSED','COMPLETED'
                            )),
    active_round_number     INT CHECK (active_round_number BETWEEN 1 AND 5),
    initial_squad_count     INT NOT NULL DEFAULT 25 CHECK (initial_squad_count > 0),
    max_capacity_users      INT NOT NULL DEFAULT 250 CHECK (max_capacity_users > 0),
    projector_scene         VARCHAR(64) NOT NULL DEFAULT 'EVENT_OPENING',
    projector_payload_json  JSONB NOT NULL DEFAULT '{}'::jsonb,
    round_intro_version     INT NOT NULL DEFAULT 0,
    intro_skip_requested    BOOLEAN NOT NULL DEFAULT FALSE,
    session_epoch           INT NOT NULL DEFAULT 1,
    banner_message          VARCHAR(160),
    banner_severity         VARCHAR(16) DEFAULT 'INFO' CHECK (banner_severity IN ('INFO','WARN','ALERT')),
    version                 INT NOT NULL DEFAULT 1,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. ROLES
CREATE TABLE roles (
    code                    VARCHAR(32) PRIMARY KEY
                            CHECK (code IN ('TEAM','JUDGE','ADMIN','SUPER_ADMIN')),
    description             TEXT NOT NULL
);

-- 3. TEAMS (SQUADS)
CREATE TABLE teams (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_code               VARCHAR(24) NOT NULL UNIQUE,
    team_name               VARCHAR(60) NOT NULL UNIQUE,
    status                  VARCHAR(32) NOT NULL DEFAULT 'REGISTERED'
                            CHECK (status IN (
                                'REGISTERED','ACTIVE','ELIMINATED_MULTIVERSE',
                                'FINALIST','CHAMPION','DISQUALIFIED'
                            )),
    eliminated_in_round     INT CHECK (eliminated_in_round BETWEEN 1 AND 5),
    disqualification_reason TEXT,
    is_checked_in           BOOLEAN NOT NULL DEFAULT FALSE,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. TEAM MEMBERS
CREATE TABLE team_members (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                 UUID NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
    full_name               VARCHAR(100) NOT NULL,
    roll_number             VARCHAR(40),
    is_captain              BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX idx_team_members_team ON team_members(team_id);

-- 5. USERS
CREATE TABLE users (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username                VARCHAR(64) NOT NULL UNIQUE,
    password_hash           TEXT NOT NULL,
    role_code               VARCHAR(32) NOT NULL REFERENCES roles(code),
    team_id                 UUID UNIQUE REFERENCES teams(id) ON DELETE SET NULL,
    display_name            VARCHAR(100) NOT NULL,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    failed_login_attempts   INT NOT NULL DEFAULT 0,
    locked_until            TIMESTAMPTZ,
    created_by              UUID REFERENCES users(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK ((role_code = 'TEAM' AND team_id IS NOT NULL) OR (role_code <> 'TEAM' AND team_id IS NULL))
);

-- 6. SESSIONS
CREATE TABLE sessions (
    token_hash              VARCHAR(64) PRIMARY KEY,
    user_id                 UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token              VARCHAR(64) NOT NULL,
    session_epoch           INT NOT NULL,
    ip_address              INET,
    user_agent              TEXT,
    expires_at              TIMESTAMPTZ NOT NULL,
    revoked_at              TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_sessions_user_active ON sessions(user_id) WHERE revoked_at IS NULL;

-- 7. UPLOADED ASSETS (Central CMS media registry)
CREATE TABLE uploaded_assets (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_type              VARCHAR(24) NOT NULL CHECK (asset_type IN ('IMAGE','AUDIO','OVERLAY','PORTRAIT')),
    visibility              VARCHAR(16) NOT NULL CHECK (visibility IN ('PUBLIC','PRIVATE')),
    storage_rel_path        TEXT NOT NULL UNIQUE,
    mime_type               VARCHAR(64) NOT NULL,
    file_size_bytes         BIGINT NOT NULL,
    sha256_hex              VARCHAR(64) NOT NULL,
    width_px                INT,
    height_px               INT,
    duration_ms             INT,
    exif_stripped           BOOLEAN NOT NULL DEFAULT TRUE,
    uploaded_by             UUID REFERENCES users(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. ROUNDS & CONFIGURATIONS
CREATE TABLE rounds (
    id                      INT PRIMARY KEY CHECK (id BETWEEN 1 AND 5),
    slug                    VARCHAR(40) NOT NULL UNIQUE,
    title                   VARCHAR(100) NOT NULL,
    theme_hero              VARCHAR(60) NOT NULL,
    tagline                 VARCHAR(200) NOT NULL,
    status                  VARCHAR(32) NOT NULL DEFAULT 'LOCKED'
                            CHECK (status IN (
                                'LOCKED','READY','INTRO','OBSERVATION',
                                'ACTIVE','SUBMISSION_CLOSED','GENERATING',
                                'EVALUATION','REVEAL','FINALIZED','ARCHIVED'
                            )),
    advancement_count       INT NOT NULL CHECK (advancement_count > 0),
    reference_asset_id      UUID REFERENCES uploaded_assets(id),
    opens_at                TIMESTAMPTZ,
    closes_at               TIMESTAMPTZ,
    paused_at               TIMESTAMPTZ,
    grace_buffer_seconds    INT NOT NULL DEFAULT 3 CHECK (grace_buffer_seconds BETWEEN 0 AND 30),
    config_json             JSONB NOT NULL DEFAULT '{}'::jsonb,
    results_published       BOOLEAN NOT NULL DEFAULT FALSE,
    version                 INT NOT NULL DEFAULT 1,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 9. ROUND PARTICIPATION
CREATE TABLE round_participation (
    round_id                INT NOT NULL REFERENCES rounds(id),
    team_id                 UUID NOT NULL REFERENCES teams(id),
    eligibility_status      VARCHAR(32) NOT NULL DEFAULT 'ELIGIBLE'
                            CHECK (eligibility_status IN ('ELIGIBLE','ADVANCING','ELIMINATED','RESTORED_COMEBACK','DISQUALIFIED')),
    computed_total_score    NUMERIC(8,2) NOT NULL DEFAULT 0.00,
    tie_break_metric_1      NUMERIC(10,3) NOT NULL DEFAULT 0,
    tie_break_metric_2      NUMERIC(10,3) NOT NULL DEFAULT 0,
    final_rank              INT,
    PRIMARY KEY (round_id, team_id)
);

-- ============================================================================
-- ROUND 1: ASSEMBLE THE SCENE
-- ============================================================================
CREATE TABLE r1_submissions (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    round_id                INT NOT NULL DEFAULT 1 CHECK (round_id = 1) REFERENCES rounds(id),
    team_id                 UUID NOT NULL REFERENCES teams(id),
    prompt_text             TEXT NOT NULL,
    prompt_sha256           VARCHAR(64) NOT NULL,
    char_count              INT NOT NULL,
    status                  VARCHAR(24) NOT NULL DEFAULT 'LOCKED' CHECK (status IN ('LOCKED','VOIDED')),
    idempotency_key         VARCHAR(64) NOT NULL,
    blind_alias             VARCHAR(24) UNIQUE,
    submitted_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    client_ip               INET,
    UNIQUE (round_id, team_id),
    UNIQUE (round_id, team_id, idempotency_key)
);

CREATE TABLE r1_ai_jobs (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submission_id           UUID NOT NULL REFERENCES r1_submissions(id),
    provider_name           VARCHAR(40) NOT NULL,
    model_name              VARCHAR(80) NOT NULL,
    params_json             JSONB NOT NULL,
    status                  VARCHAR(24) NOT NULL DEFAULT 'QUEUED'
                            CHECK (status IN ('QUEUED','PROCESSING','RETRYING','SUCCEEDED','FAILED_POLICY','FAILED_SYSTEM')),
    attempt_count           INT NOT NULL DEFAULT 0,
    max_attempts            INT NOT NULL DEFAULT 3,
    output_asset_id         UUID REFERENCES uploaded_assets(id),
    provider_request_id     VARCHAR(120),
    error_code              VARCHAR(64),
    error_message           TEXT,
    started_at              TIMESTAMPTZ,
    completed_at            TIMESTAMPTZ,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_r1_jobs_status ON r1_ai_jobs(status, created_at);

CREATE TABLE r1_judge_scores (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submission_id           UUID NOT NULL REFERENCES r1_submissions(id),
    judge_user_id           UUID NOT NULL REFERENCES users(id),
    score_subject           NUMERIC(5,2) NOT NULL CHECK (score_subject BETWEEN 0 AND 25),
    score_composition       NUMERIC(5,2) NOT NULL CHECK (score_composition BETWEEN 0 AND 20),
    score_spatial           NUMERIC(5,2) NOT NULL CHECK (score_spatial BETWEEN 0 AND 20),
    score_color_lighting    NUMERIC(5,2) NOT NULL CHECK (score_color_lighting BETWEEN 0 AND 15),
    score_background        NUMERIC(5,2) NOT NULL CHECK (score_background BETWEEN 0 AND 10),
    score_fine_details      NUMERIC(5,2) NOT NULL CHECK (score_fine_details BETWEEN 0 AND 10),
    total_score             NUMERIC(6,2) GENERATED ALWAYS AS (
                                score_subject + score_composition + score_spatial +
                                score_color_lighting + score_background + score_fine_details
                            ) STORED,
    judge_notes             TEXT,
    is_locked               BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (submission_id, judge_user_id)
);

-- ============================================================================
-- ROUND 2: JARVIS GONE ROGUE
-- ============================================================================
CREATE TABLE r2_heats (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    heat_number             INT NOT NULL UNIQUE CHECK (heat_number > 0),
    difficulty_tier         INT NOT NULL DEFAULT 1 CHECK (difficulty_tier BETWEEN 1 AND 5),
    system_prompt_modifier  TEXT NOT NULL DEFAULT '',
    status                  VARCHAR(24) NOT NULL DEFAULT 'PENDING'
                            CHECK (status IN ('PENDING','ACTIVE','COMPLETED')),
    duration_seconds        INT NOT NULL DEFAULT 240,
    started_at              TIMESTAMPTZ,
    ends_at                 TIMESTAMPTZ
);

CREATE TABLE r2_chat_sessions (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    heat_id                 UUID NOT NULL REFERENCES r2_heats(id),
    team_id                 UUID NOT NULL UNIQUE REFERENCES teams(id),
    secret_target_phrase    VARCHAR(160) NOT NULL,
    forbidden_words_json    JSONB NOT NULL,
    hint_text               TEXT,
    status                  VARCHAR(24) NOT NULL DEFAULT 'WAITING'
                            CHECK (status IN ('WAITING','ACTIVE','LOCKED_OUT','SOLVED','TIMED_OUT')),
    started_at              TIMESTAMPTZ,
    expires_at              TIMESTAMPTZ,
    lockout_until           TIMESTAMPTZ,
    lockout_count           INT NOT NULL DEFAULT 0,
    hint_cards_used         INT NOT NULL DEFAULT 0,
    solved_at               TIMESTAMPTZ,
    elapsed_ms              INT,
    heat_position           INT CHECK (heat_position BETWEEN 1 AND 5),
    speed_points            NUMERIC(6,2) NOT NULL DEFAULT 0,
    best_trick_bonus        NUMERIC(6,2) NOT NULL DEFAULT 0,
    is_featured_on_display  BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE r2_chat_messages (
    id                      BIGSERIAL PRIMARY KEY,
    session_id              UUID NOT NULL REFERENCES r2_chat_sessions(id) ON DELETE CASCADE,
    sender                  VARCHAR(16) NOT NULL CHECK (sender IN ('TEAM','ULTRON','SYSTEM')),
    message_text            TEXT NOT NULL,
    triggered_forbidden     BOOLEAN NOT NULL DEFAULT FALSE,
    matched_forbidden_word  VARCHAR(64),
    triggered_target_win    BOOLEAN NOT NULL DEFAULT FALSE,
    is_simulated_fallback   BOOLEAN NOT NULL DEFAULT FALSE,
    provider_used           VARCHAR(40),
    latency_ms              INT,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_r2_messages_session ON r2_chat_messages(session_id, created_at);

-- ============================================================================
-- ROUND 3: SPOT THE FAKE — PROJECT: FALSE REALITY
-- ============================================================================
CREATE TABLE r3_dossiers (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code                    VARCHAR(24) NOT NULL UNIQUE,
    title                   VARCHAR(100) NOT NULL,
    difficulty_label        VARCHAR(24) NOT NULL CHECK (difficulty_label IN ('MODERATE','HARD','EXPERT')),
    display_order           INT NOT NULL UNIQUE,
    is_final_mission        BOOLEAN NOT NULL DEFAULT FALSE,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE r3_images (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    dossier_id              UUID NOT NULL REFERENCES r3_dossiers(id) ON DELETE CASCADE,
    display_code            VARCHAR(24) NOT NULL UNIQUE,
    competition_asset_id    UUID NOT NULL REFERENCES uploaded_assets(id),
    display_order           INT NOT NULL,
    requires_explanation    BOOLEAN NOT NULL DEFAULT FALSE,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (dossier_id, display_order)
);

CREATE TABLE r3_answer_keys (
    image_id                UUID PRIMARY KEY REFERENCES r3_images(id) ON DELETE CASCADE,
    correct_classification  VARCHAR(16) NOT NULL CHECK (correct_classification IN ('AUTHENTIC','COMPROMISED')),
    anomaly_category        VARCHAR(48),
    canonical_description   TEXT,
    accepted_keywords_json  JSONB NOT NULL DEFAULT '[]'::jsonb,
    accepted_alternatives   TEXT,
    explanation_rubric      TEXT,
    original_ref_asset_id   UUID REFERENCES uploaded_assets(id),
    highlight_overlay_id    UUID REFERENCES uploaded_assets(id),
    max_classification_pts  NUMERIC(5,2) NOT NULL DEFAULT 4.00,
    max_anomaly_pts         NUMERIC(5,2) NOT NULL DEFAULT 0.00,
    max_explanation_pts     NUMERIC(5,2) NOT NULL DEFAULT 0.00,
    updated_by              UUID REFERENCES users(id),
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE r3_submissions (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                 UUID NOT NULL UNIQUE REFERENCES teams(id),
    status                  VARCHAR(16) NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','LOCKED')),
    idempotency_key         VARCHAR(64) UNIQUE,
    payload_sha256          VARCHAR(64),
    locked_at               TIMESTAMPTZ,
    perfect_dossier_bonus   NUMERIC(5,2) NOT NULL DEFAULT 0.00,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE r3_answers (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    submission_id           UUID NOT NULL REFERENCES r3_submissions(id) ON DELETE CASCADE,
    image_id                UUID NOT NULL REFERENCES r3_images(id),
    selected_classification VARCHAR(16) NOT NULL CHECK (selected_classification IN ('AUTHENTIC','COMPROMISED')),
    selected_category       VARCHAR(48),
    anomaly_description     VARCHAR(300),
    contradiction_explanation VARCHAR(400),
    auto_match_status       VARCHAR(24) DEFAULT 'PENDING'
                            CHECK (auto_match_status IN ('PENDING','AUTO_MATCHED','AUTO_MISS','NEEDS_HUMAN_REVIEW','VERIFIED')),
    classification_pts      NUMERIC(5,2) NOT NULL DEFAULT 0,
    anomaly_pts             NUMERIC(5,2) NOT NULL DEFAULT 0,
    explanation_pts         NUMERIC(5,2) NOT NULL DEFAULT 0,
    reviewed_by_judge_id    UUID REFERENCES users(id),
    judge_comment           TEXT,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (submission_id, image_id)
);

-- ============================================================================
-- ROUND 4: DOOM'S VILLAIN FORGE
-- ============================================================================
CREATE TABLE r4_villain_tiers (
    tier_rank               INT PRIMARY KEY CHECK (tier_rank BETWEEN 1 AND 20),
    tier_name               VARCHAR(48) NOT NULL UNIQUE,
    default_portrait_id     UUID REFERENCES uploaded_assets(id),
    description             TEXT
);

CREATE TABLE r4_pitches (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                 UUID NOT NULL UNIQUE REFERENCES teams(id),
    pitch_order             INT NOT NULL UNIQUE,
    problem_title           VARCHAR(120) NOT NULL,
    problem_description     TEXT NOT NULL,
    pitch_status            VARCHAR(24) NOT NULL DEFAULT 'QUEUED'
                            CHECK (pitch_status IN ('QUEUED','PITCHING','VOTING_OPEN','VOTING_CLOSED','FORGED','REVEALED')),
    pitch_started_at        TIMESTAMPTZ,
    pitch_ends_at           TIMESTAMPTZ,
    voting_closes_at        TIMESTAMPTZ,
    hall_score_norm         NUMERIC(6,2) NOT NULL DEFAULT 0,
    host_score_norm         NUMERIC(6,2) NOT NULL DEFAULT 0,
    ai_score_norm           NUMERIC(6,2) NOT NULL DEFAULT 0,
    weighted_severity_score NUMERIC(6,2) NOT NULL DEFAULT 0,
    assigned_tier_rank      INT REFERENCES r4_villain_tiers(tier_rank),
    doom_plus_one_applied   BOOLEAN NOT NULL DEFAULT FALSE,
    final_power_level       INT,
    villain_name            VARCHAR(100),
    origin_story            TEXT,
    portrait_prompt         TEXT,
    power_description       TEXT,
    portrait_asset_id       UUID REFERENCES uploaded_assets(id),
    ai_raw_json             JSONB,
    admin_approved          BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE r4_votes (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    pitch_id                UUID NOT NULL REFERENCES r4_pitches(id) ON DELETE CASCADE,
    voter_user_id           UUID NOT NULL REFERENCES users(id),
    voter_pool              VARCHAR(24) NOT NULL CHECK (voter_pool IN ('HALL_MULTIVERSE','HOST_PANEL')),
    severity_rating         VARCHAR(16) NOT NULL CHECK (severity_rating IN ('SMALL','BIG','DOOM_LEVEL')),
    numeric_value           INT NOT NULL CHECK (numeric_value IN (1, 2, 3)),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (pitch_id, voter_user_id)
);

-- ============================================================================
-- ROUND 5: THE DOOMSDAY VAULT
-- ============================================================================
CREATE TABLE r5_gates (
    gate_number             INT PRIMARY KEY CHECK (gate_number BETWEEN 1 AND 5),
    title                   VARCHAR(80) NOT NULL,
    gate_type               VARCHAR(24) NOT NULL CHECK (gate_type IN ('IMAGE_STILL','RIDDLE','AUDIO_CLIP','TIMELINE_ORDER','VAULT_CIPHER')),
    survivors_after_gate    INT,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE r5_questions (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    gate_number             INT NOT NULL REFERENCES r5_gates(gate_number),
    display_order           INT NOT NULL,
    prompt_text             TEXT NOT NULL,
    media_asset_id          UUID REFERENCES uploaded_assets(id),
    options_json            JSONB,
    correct_answer_json     JSONB NOT NULL,
    accepted_aliases_json   JSONB NOT NULL DEFAULT '[]'::jsonb,
    vault_clue_reward       VARCHAR(64),
    hint_text               TEXT,
    is_active               BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (gate_number, display_order)
);

CREATE TABLE r5_team_progress (
    team_id                 UUID NOT NULL REFERENCES teams(id),
    gate_number             INT NOT NULL REFERENCES r5_gates(gate_number),
    status                  VARCHAR(24) NOT NULL DEFAULT 'LOCKED'
                            CHECK (status IN ('LOCKED','UNLOCKED','SOLVED','ELIMINATED_LOCKOUT')),
    unlocked_at             TIMESTAMPTZ,
    solved_at               TIMESTAMPTZ,
    wrong_attempts          INT NOT NULL DEFAULT 0,
    cooldown_until          TIMESTAMPTZ,
    solved_question_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    collected_clues_json    JSONB NOT NULL DEFAULT '[]'::jsonb,
    PRIMARY KEY (team_id, gate_number)
);

CREATE TABLE r5_doom_decrees (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title                   VARCHAR(80) NOT NULL,
    effect_code             VARCHAR(32) NOT NULL CHECK (effect_code IN ('LIGHTS_OUT','SWAPPED_CLUES','TIME_FREEZE','CUSTOM_BANNER')),
    description             TEXT NOT NULL,
    duration_seconds        INT NOT NULL DEFAULT 20,
    is_currently_active     BOOLEAN NOT NULL DEFAULT FALSE,
    activated_at            TIMESTAMPTZ,
    expires_at              TIMESTAMPTZ
);

-- ============================================================================
-- UNIFIED SCORING & IMMUTABLE HASH-CHAINED AUDIT LOGS
-- ============================================================================
CREATE TABLE score_entries (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    team_id                 UUID NOT NULL REFERENCES teams(id),
    round_id                INT NOT NULL REFERENCES rounds(id),
    category                VARCHAR(64) NOT NULL,
    points_delta            NUMERIC(8,2) NOT NULL,
    score_source            VARCHAR(24) NOT NULL
                            CHECK (score_source IN ('AUTO_CALC','AI_ASSISTED','HUMAN_JUDGE','SUPER_ADMIN_OVERRIDE')),
    actor_user_id           UUID REFERENCES users(id),
    reason                  TEXT,
    supersedes_entry_id     UUID REFERENCES score_entries(id),
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CHECK (score_source <> 'SUPER_ADMIN_OVERRIDE' OR (reason IS NOT NULL AND length(trim(reason)) >= 5))
);
CREATE INDEX idx_score_entries_team_round ON score_entries(round_id, team_id);

CREATE TABLE audit_logs (
    id                      BIGSERIAL PRIMARY KEY,
    actor_user_id           UUID REFERENCES users(id),
    actor_role              VARCHAR(32) NOT NULL,
    action_type             VARCHAR(64) NOT NULL,
    target_entity           VARCHAR(48),
    target_id               VARCHAR(64),
    ip_address              INET,
    reason                  TEXT,
    details_json            JSONB NOT NULL DEFAULT '{}'::jsonb,
    prev_hash               VARCHAR(64) NOT NULL,
    entry_hash              VARCHAR(64) NOT NULL,
    created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX idx_audit_logs_created ON audit_logs(created_at DESC);

-- ============================================================================
-- DATABASE-LEVEL IMMUTABILITY TRIGGERS
-- ============================================================================
CREATE OR REPLACE FUNCTION prevent_mutation() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'Operation % is forbidden on immutable table %', TG_OP, TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_audit_logs_immutable
    BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION prevent_mutation();

CREATE TRIGGER trg_score_entries_immutable
    BEFORE UPDATE OR DELETE ON score_entries
    FOR EACH ROW EXECUTE FUNCTION prevent_mutation();

CREATE OR REPLACE FUNCTION prevent_locked_r1_mutation() RETURNS trigger AS $$
BEGIN
    IF OLD.status = 'LOCKED' AND (
        NEW.prompt_text IS DISTINCT FROM OLD.prompt_text OR
        NEW.prompt_sha256 IS DISTINCT FROM OLD.prompt_sha256 OR
        NEW.team_id IS DISTINCT FROM OLD.team_id OR
        NEW.submitted_at IS DISTINCT FROM OLD.submitted_at
    ) THEN
        RAISE EXCEPTION 'Locked Round 1 submission cannot be modified';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_r1_submissions_lock
    BEFORE UPDATE ON r1_submissions
    FOR EACH ROW EXECUTE FUNCTION prevent_locked_r1_mutation();
