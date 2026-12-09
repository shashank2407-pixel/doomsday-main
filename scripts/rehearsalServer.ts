import fs from 'fs';
import path from 'path';
import express from '../backend/node_modules/express';
import { PGlite } from '../backend/node_modules/@electric-sql/pglite';

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.REHEARSAL_PORT || 4199);
const UPLOAD_DIR = '/tmp/doomsday_rehearsal_uploads';

async function main() {
  fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });

  // Configure isolated environment BEFORE importing backend app/env
  process.env.NODE_ENV = 'development';
  process.env.PORT = String(PORT);
  process.env.FRONTEND_ORIGIN = `http://localhost:${PORT}`;
  process.env.UPLOAD_ROOT = UPLOAD_DIR;
  process.env.TEXT_AI_PRIMARY = 'simulation';
  process.env.TEXT_AI_FALLBACK = 'simulation';
  process.env.IMAGE_AI_PROVIDER = 'manual';
  process.env.SESSION_SECRET = 'rehearsal_isolated_secret_key_64_chars_minimum_do_not_use_in_prod';

  const { setTestDbExecutor } = await import('../backend/src/db/pool');
  const pg = new PGlite();
  setTestDbExecutor({
    query: (text, params) => pg.query(text, params) as any,
    withTransaction: (fn) => pg.transaction((tx) => fn(tx as any)),
  });

  // Apply all migrations cleanly
  for (const mig of [
    '001_complete_schema.sql',
    '002_seed_defaults.sql',
    '003_round5_strategy.sql',
    '004_performance_indexes.sql',
    '005_admin_purge_guard.sql',
    '006_gemini_onboarding.sql',
    '007_round1_overhaul.sql',
  ]) {
    const sql = fs.readFileSync(path.join(PROJECT_ROOT, 'database/migrations', mig), 'utf8');
    await pg.exec(sql);
  }

  // Bootstrap 1 initial Super Admin (all other staff & 5 teams created via real app UI workflows)
  const { hashPassword } = await import('../backend/src/services/shared/authService');
  const saHash = await hashPassword('RehearsalSA#2026!');
  await pg.query(
    `INSERT INTO users (username, password_hash, role_code, display_name)
     VALUES ('rehearsal_sa', $1, 'SUPER_ADMIN', 'Rehearsal Director')`,
    [saHash]
  );

  const { createApp } = await import('../backend/src/app');
  const app = createApp();

  // Read-only rehearsal DB verification endpoint (strictly inside rehearsal harness)
  app.get('/api/v1/_rehearsal/audit', async (_req: any, res: any) => {
    try {
      const [ev, rounds, users, teams, assets, r1Subs, r1Jobs, r1Judge, r2Heats, r2Sess, r3Subs, r3Ans, r4Pitches, r4Votes, r5Prog, rp, se, aud] =
        await Promise.all([
          pg.query(`SELECT global_status, active_round_number, projector_scene, version, session_epoch FROM event_state WHERE id = 1`),
          pg.query(`SELECT id, status, reference_asset_id, results_published, advancement_count FROM rounds ORDER BY id`),
          pg.query(`SELECT id, username, role_code, display_name, is_active, team_id FROM users ORDER BY role_code, username`),
          pg.query(`SELECT id, team_code, team_name, status FROM teams ORDER BY team_code`),
          pg.query(`SELECT id, asset_type, visibility, mime_type, file_size_bytes FROM uploaded_assets ORDER BY created_at ASC`),
          pg.query(`SELECT id, team_id, blind_alias, char_count, status FROM r1_submissions ORDER BY blind_alias`),
          pg.query(`SELECT id, submission_id, status, output_asset_id FROM r1_ai_jobs`),
          pg.query(`SELECT submission_id, judge_user_id, total_score, is_locked FROM r1_judge_scores`),
          pg.query(`SELECT id, heat_number, status, duration_seconds FROM r2_heats ORDER BY heat_number`),
          pg.query(`SELECT id, team_id, status, heat_position, speed_points, elapsed_ms, lockout_count, hint_cards_used, best_trick_bonus FROM r2_chat_sessions`),
          pg.query(`SELECT id, team_id, status FROM r3_submissions`),
          pg.query(`SELECT a.id, s.team_id, a.selected_classification, a.auto_match_status, a.classification_pts, a.anomaly_pts, a.explanation_pts, a.reviewed_by_judge_id FROM r3_answers a JOIN r3_submissions s ON s.id = a.submission_id`),
          pg.query(`SELECT id, team_id, pitch_order, pitch_status, final_power_level, admin_approved, doom_plus_one_applied, villain_name FROM r4_pitches ORDER BY pitch_order`),
          pg.query(`SELECT id, pitch_id, voter_user_id, voter_pool, severity_rating FROM r4_votes`),
          pg.query(`SELECT p.team_id, t.team_code, p.gate_number, p.status FROM r5_team_progress p JOIN teams t ON t.id = p.team_id ORDER BY t.team_code, p.gate_number`),
          pg.query(`SELECT rp.round_id, t.team_code, rp.computed_total_score, rp.final_rank, rp.eligibility_status FROM round_participation rp JOIN teams t ON t.id = rp.team_id ORDER BY rp.round_id, rp.computed_total_score DESC`),
          pg.query(`SELECT id, team_id, round_id, category, points_delta, score_source, supersedes_entry_id FROM score_entries ORDER BY id`),
          pg.query(`SELECT COUNT(*)::int AS cnt FROM audit_logs`),
        ]);
      res.json({
        event: ev.rows[0],
        rounds: rounds.rows,
        users: users.rows,
        teams: teams.rows,
        assets: assets.rows,
        r1: { submissions: r1Subs.rows, jobs: r1Jobs.rows, judgeScores: r1Judge.rows },
        r2: { heats: r2Heats.rows, sessions: r2Sess.rows },
        r3: { submissions: r3Subs.rows, answers: r3Ans.rows },
        r4: { pitches: r4Pitches.rows, votes: r4Votes.rows },
        r5: { progress: r5Prog.rows },
        roundParticipation: rp.rows,
        scoreEntries: se.rows,
        auditCount: aud.rows[0]?.cnt ?? 0,
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  const distDir = path.join(PROJECT_ROOT, 'frontend/dist');
  app.use(express.static(distDir));
  app.get('*', (_req: any, res: any) => {
    res.sendFile(path.join(distDir, 'index.html'));
  });

  app.listen(PORT, '127.0.0.1', () => {
    console.log(`REHEARSAL_SERVER_READY url=http://localhost:${PORT}`);
  });
}

void main();
