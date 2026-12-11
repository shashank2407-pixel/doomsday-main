import fs from 'fs';
import path from 'path';
import { withTransaction } from '../../db/pool';
import { env } from '../../config/env';
import { writeAuditLog } from './auditService';
import { hashPassword } from './authService';
import { clearSessionCache } from '../../middleware/authMiddleware';
import { clearMediaCache } from '../../routes/mediaRoutes';
import { getPublicEventSnapshot, invalidateSnapshotCache } from './stateMachineService';
import { sseHub } from './sseHubService';

function removeUploadedFiles(relPaths: string[]) {
  const rootAbs = path.resolve(env.UPLOAD_ROOT);
  for (const rel of relPaths) {
    if (!rel) continue;
    const abs = path.resolve(rootAbs, rel);
    if (abs.startsWith(rootAbs) && fs.existsSync(abs)) {
      try {
        fs.unlinkSync(abs);
      } catch {
        // ignore missing/locked file
      }
    }
  }
}

async function execIfTable(client: any, tableName: string, sql: string, params: unknown[] = []) {
  const chk = await client.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [`public.${tableName}`]);
  if (chk.rows[0]?.ok) {
    await client.query(sql, params);
  }
}

async function execIfColumn(client: any, tableName: string, columnName: string, sql: string, params: unknown[] = []) {
  const chk = await client.query(
    `SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2 LIMIT 1`,
    [tableName, columnName]
  );
  if (chk.rows.length > 0) {
    await client.query(sql, params);
  }
}

export async function deleteTeamAccount(teamId: string, actorUserId: string, actorRole: string) {
  const deleted = await withTransaction(async (client) => {
    const chk = await client.query(`SELECT id, team_code, team_name FROM teams WHERE id = $1`, [teamId]);
    if (chk.rows.length === 0) {
      const err: any = new Error('Squad not found.');
      err.statusCode = 404;
      err.code = 'TEAM_NOT_FOUND';
      throw err;
    }
    const team = chk.rows[0];

    await client.query(`SET LOCAL app.allow_admin_purge = 'on'`);
    const teamUserRes = await client.query<{ id: string }>(`SELECT id FROM users WHERE team_id = $1`, [teamId]);
    const teamUserIds = teamUserRes.rows.map((u) => u.id);

    // Round 1 complete cleanup
    await execIfTable(client, 'r1_bonus_point_awards', `DELETE FROM r1_bonus_point_awards WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r1_ai_chat_messages', `DELETE FROM r1_ai_chat_messages WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r1_generations', `DELETE FROM r1_generations WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r1_generation_sessions', `DELETE FROM r1_generation_sessions WHERE team_id = $1`, [teamId]);
    await client.query(`DELETE FROM r1_judge_scores WHERE submission_id IN (SELECT id FROM r1_submissions WHERE team_id = $1)`, [teamId]);
    await client.query(`DELETE FROM r1_ai_jobs WHERE submission_id IN (SELECT id FROM r1_submissions WHERE team_id = $1)`, [teamId]);
    await client.query(`DELETE FROM r1_submissions WHERE team_id = $1`, [teamId]);

    // Round 2 complete cleanup (both legacy batch chat & multi-stage gauntlet + score references)
    await execIfTable(client, 'r2_judge_score_audits', `DELETE FROM r2_judge_score_audits WHERE run_id IN (SELECT id FROM r2_team_runs WHERE team_id = $1)`, [teamId]);
    await execIfTable(client, 'r2_judge_evaluations', `DELETE FROM r2_judge_evaluations WHERE run_id IN (SELECT id FROM r2_team_runs WHERE team_id = $1)`, [teamId]);
    await execIfTable(client, 'r2_ai_evaluations', `DELETE FROM r2_ai_evaluations WHERE run_id IN (SELECT id FROM r2_team_runs WHERE team_id = $1)`, [teamId]);
    await execIfTable(client, 'r2_challenge_ai_turns', `DELETE FROM r2_challenge_ai_turns WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r2_challenge_responses', `DELETE FROM r2_challenge_responses WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r2_team_runs', `DELETE FROM r2_team_runs WHERE team_id = $1`, [teamId]);
    await client.query(`DELETE FROM r2_chat_messages WHERE session_id IN (SELECT id FROM r2_chat_sessions WHERE team_id = $1)`, [teamId]);
    await client.query(`DELETE FROM r2_chat_sessions WHERE team_id = $1`, [teamId]);

    // Clear designated submitter & audit references cleanly before deleting users
    await execIfTable(client, 'team_submitter_audits', `DELETE FROM team_submitter_audits WHERE team_id = $1`, [teamId]);
    await execIfColumn(client, 'teams', 'designated_submitter_user_id', `UPDATE teams SET designated_submitter_user_id = NULL WHERE id = $1`, [teamId]);
    await execIfTable(client, 'r3_bureau_judge_audits', `DELETE FROM r3_bureau_judge_audits WHERE submission_id IN (SELECT id FROM r3_bureau_submissions WHERE team_id = $1)`, [teamId]);
    await execIfTable(client, 'r3_bureau_ai_grading_jobs', `DELETE FROM r3_bureau_ai_grading_jobs WHERE submission_id IN (SELECT id FROM r3_bureau_submissions WHERE team_id = $1)`, [teamId]);
    await execIfTable(client, 'r3_bureau_ai_conversations', `DELETE FROM r3_bureau_ai_conversations WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r3_bureau_submissions', `DELETE FROM r3_bureau_submissions WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r3_bureau_team_workspaces', `DELETE FROM r3_bureau_team_workspaces WHERE team_id = $1`, [teamId]);

    // Round 3, 4, 5 complete cleanup
    await client.query(`DELETE FROM r3_answers WHERE submission_id IN (SELECT id FROM r3_submissions WHERE team_id = $1)`, [teamId]);
    await client.query(`DELETE FROM r3_submissions WHERE team_id = $1`, [teamId]);
    if (teamUserIds.length > 0) {
      await client.query(`DELETE FROM r4_votes WHERE voter_user_id = ANY($1::uuid[])`, [teamUserIds]);
    }
    await client.query(`DELETE FROM r4_votes WHERE pitch_id IN (SELECT id FROM r4_pitches WHERE team_id = $1)`, [teamId]);
    await client.query(`DELETE FROM r4_pitches WHERE team_id = $1`, [teamId]);
    await client.query(`DELETE FROM r5_team_progress WHERE team_id = $1`, [teamId]);
    await client.query(`DELETE FROM r5_tactical_state WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r5_squad_drafts', `DELETE FROM r5_squad_drafts WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r5_idempotency_keys', `DELETE FROM r5_idempotency_keys WHERE team_id = $1`, [teamId]);
    await execIfTable(client, 'r5_ai_tutor_turns', `DELETE FROM r5_ai_tutor_turns WHERE team_id = $1`, [teamId]);

    // Ledger & participation cleanup
    await client.query(`DELETE FROM round_participation WHERE team_id = $1`, [teamId]);
    await client.query(`UPDATE score_entries SET supersedes_entry_id = NULL WHERE team_id = $1 AND supersedes_entry_id IS NOT NULL`, [teamId]);
    await client.query(`DELETE FROM score_entries WHERE team_id = $1`, [teamId]);

    // Nullify remaining user audit/reference FKs cleanly before deleting team users & team
    if (teamUserIds.length > 0) {
      await execIfTable(client, 'participant_gemini_keys', `DELETE FROM participant_gemini_keys WHERE user_id = ANY($1::uuid[])`, [teamUserIds]);
      await client.query(`UPDATE audit_logs SET actor_user_id = NULL WHERE actor_user_id = ANY($1::uuid[])`, [teamUserIds]);
      await client.query(`UPDATE score_entries SET actor_user_id = NULL WHERE actor_user_id = ANY($1::uuid[])`, [teamUserIds]);
      await client.query(`UPDATE uploaded_assets SET uploaded_by = NULL WHERE uploaded_by = ANY($1::uuid[])`, [teamUserIds]);
      await client.query(`UPDATE users SET created_by = NULL WHERE created_by = ANY($1::uuid[])`, [teamUserIds]);
      await execIfTable(client, 'cloudflare_provider_settings', `UPDATE cloudflare_provider_settings SET updated_by = NULL WHERE updated_by = ANY($1::uuid[])`, [teamUserIds]);
      await execIfColumn(client, 'r1_submissions', 'submitted_by_user_id', `UPDATE r1_submissions SET submitted_by_user_id = NULL WHERE submitted_by_user_id = ANY($1::uuid[])`, [teamUserIds]);
      await execIfColumn(client, 'r1_submissions', 'last_resubmit_unlocked_by', `UPDATE r1_submissions SET last_resubmit_unlocked_by = NULL WHERE last_resubmit_unlocked_by = ANY($1::uuid[])`, [teamUserIds]);
    }
    await client.query(`DELETE FROM users WHERE team_id = $1`, [teamId]);
    await client.query(`DELETE FROM teams WHERE id = $1`, [teamId]);

    await writeAuditLog(
      {
        actorUserId,
        actorRole,
        actionType: 'TEAM_DELETED',
        targetEntity: 'TEAM',
        targetId: teamId,
        details: { teamCode: team.team_code, teamName: team.team_name },
      },
      client
    );
    return team;
  });

  clearSessionCache();
  invalidateSnapshotCache();
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState(snapshot);
  return deleted;
}

export async function deleteStaffAccount(targetUserId: string, actorUserId: string) {
  if (targetUserId === actorUserId) {
    const err: any = new Error('You cannot delete your own active Super Admin account.');
    err.statusCode = 400;
    err.code = 'CANNOT_DELETE_SELF';
    throw err;
  }

  const deleted = await withTransaction(async (client) => {
    const chk = await client.query(
      `SELECT id, username, role_code, display_name FROM users WHERE id = $1 AND role_code IN ('JUDGE','ADMIN','SUPER_ADMIN')`,
      [targetUserId]
    );
    if (chk.rows.length === 0) {
      const err: any = new Error('Staff account not found.');
      err.statusCode = 404;
      err.code = 'STAFF_NOT_FOUND';
      throw err;
    }
    const staff = chk.rows[0];

    if (staff.role_code === 'SUPER_ADMIN') {
      const saCnt = await client.query(`SELECT COUNT(*)::int AS cnt FROM users WHERE role_code = 'SUPER_ADMIN'`);
      if (Number(saCnt.rows[0].cnt) <= 1) {
        const err: any = new Error('Cannot delete the last Super Admin account.');
        err.statusCode = 409;
        err.code = 'CANNOT_DELETE_LAST_SUPER_ADMIN';
        throw err;
      }
    }

    await client.query(`SET LOCAL app.allow_admin_purge = 'on'`);
    await execIfTable(client, 'r3_bureau_judge_audits', `DELETE FROM r3_bureau_judge_audits WHERE actor_user_id = $1`, [targetUserId]);
    await execIfTable(client, 'team_submitter_audits', `DELETE FROM team_submitter_audits WHERE actor_user_id = $1`, [targetUserId]);
    await execIfTable(client, 'r1_bonus_point_awards', `DELETE FROM r1_bonus_point_awards WHERE judge_user_id = $1`, [targetUserId]);
    await client.query(`DELETE FROM r1_judge_scores WHERE judge_user_id = $1`, [targetUserId]);
    await execIfTable(client, 'r2_judge_score_audits', `DELETE FROM r2_judge_score_audits WHERE actor_user_id = $1`, [targetUserId]);
    await execIfTable(client, 'r2_judge_evaluations', `DELETE FROM r2_judge_evaluations WHERE judge_user_id = $1`, [targetUserId]);
    await client.query(`DELETE FROM r4_votes WHERE voter_user_id = $1`, [targetUserId]);
    await client.query(`UPDATE r3_answers SET reviewed_by_judge_id = NULL WHERE reviewed_by_judge_id = $1`, [targetUserId]);
    await client.query(`UPDATE r3_answer_keys SET updated_by = NULL WHERE updated_by = $1`, [targetUserId]);
    await client.query(`UPDATE uploaded_assets SET uploaded_by = NULL WHERE uploaded_by = $1`, [targetUserId]);
    await client.query(`UPDATE users SET created_by = NULL WHERE created_by = $1`, [targetUserId]);
    await client.query(`UPDATE score_entries SET actor_user_id = NULL WHERE actor_user_id = $1`, [targetUserId]);
    await client.query(`UPDATE audit_logs SET actor_user_id = NULL WHERE actor_user_id = $1`, [targetUserId]);
    await execIfTable(client, 'cloudflare_provider_settings', `UPDATE cloudflare_provider_settings SET updated_by = NULL WHERE updated_by = $1`, [targetUserId]);
    await client.query(`DELETE FROM users WHERE id = $1`, [targetUserId]);

    await writeAuditLog(
      {
        actorUserId,
        actorRole: 'SUPER_ADMIN',
        actionType: 'STAFF_ACCOUNT_DELETED',
        targetEntity: 'USER',
        targetId: targetUserId,
        details: { username: staff.username, roleCode: staff.role_code },
      },
      client
    );
    return staff;
  });

  clearSessionCache();
  return deleted;
}

export interface ResetEventInput {
  mode: 'KEEP_STAFF' | 'WIPE_EVERYTHING';
  includeSelf?: boolean;
  freshSuperAdmin?: {
    username: string;
    displayName: string;
    password: string;
  };
  actorUserId: string;
  actorSessionTokenHash?: string;
  reason: string;
}

export async function resetEventData(input: ResetEventInput) {
  const newAdminHash = input.freshSuperAdmin ? await hashPassword(input.freshSuperAdmin.password) : null;
  let removedPaths: string[] = [];

  const summary = await withTransaction(async (client) => {
    await client.query(`SET LOCAL app.allow_admin_purge = 'on'`);
      const assetRows = await client.query<{ storage_rel_path: string }>(`SELECT storage_rel_path FROM uploaded_assets`);
    removedPaths = assetRows.rows.map((r) => r.storage_rel_path);

    // Clear all round activity, CMS questions/dossiers/batches, scores & teams
    await client.query(`DELETE FROM r1_judge_scores`);
    await client.query(`DELETE FROM r1_ai_jobs`);
    await client.query(`DO $$ BEGIN DELETE FROM r1_bonus_point_awards; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r1_ai_chat_messages; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DELETE FROM r1_submissions`);
    await client.query(`DO $$ BEGIN DELETE FROM r1_generations; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r1_generation_sessions; EXCEPTION WHEN undefined_table THEN NULL; END $$`);

    await client.query(`DO $$ BEGIN DELETE FROM r2_judge_score_audits; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r2_judge_evaluations; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r2_ai_evaluations; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r2_challenge_ai_turns; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r2_challenge_responses; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r2_team_runs; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DELETE FROM r2_chat_messages`);
    await client.query(`DELETE FROM r2_chat_sessions`);
    await client.query(`DELETE FROM r2_heats`);

    await client.query(`DO $$ BEGIN DELETE FROM r3_bureau_judge_audits; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r3_bureau_ai_grading_jobs; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r3_bureau_ai_conversations; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r3_bureau_submissions; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM r3_bureau_team_workspaces; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN DELETE FROM team_submitter_audits; EXCEPTION WHEN undefined_table THEN NULL; END $$`);
    await client.query(`DO $$ BEGIN UPDATE teams SET designated_submitter_user_id = NULL; EXCEPTION WHEN undefined_column THEN NULL; END $$`);

    await client.query(`DELETE FROM r3_answers`);
    await client.query(`DELETE FROM r3_submissions`);
    await client.query(`DELETE FROM r3_answer_keys`);
    await client.query(`DELETE FROM r3_images`);
    await client.query(`DELETE FROM r3_dossiers`);

    await client.query(`DELETE FROM r4_votes`);
    await client.query(`DELETE FROM r4_pitches`);
    await client.query(`UPDATE r4_villain_tiers SET default_portrait_id = NULL`);

    await client.query(`DELETE FROM r5_team_progress`);
    await client.query(`DELETE FROM r5_tactical_state`);
    await execIfTable(client, 'r5_squad_drafts', `DELETE FROM r5_squad_drafts`);
    await execIfTable(client, 'r5_idempotency_keys', `DELETE FROM r5_idempotency_keys`);
    await execIfTable(client, 'r5_ai_tutor_turns', `DELETE FROM r5_ai_tutor_turns`);
    await client.query(`DELETE FROM r5_questions`);
    await client.query(
      `UPDATE r5_doom_decrees
          SET is_currently_active = FALSE,
              activated_at = NULL,
              expires_at = NULL`
    );

    await client.query(`UPDATE score_entries SET supersedes_entry_id = NULL WHERE supersedes_entry_id IS NOT NULL`);
    await client.query(`DELETE FROM score_entries`);
    await client.query(`DELETE FROM round_participation`);
    await client.query(`DELETE FROM team_members`);

    await client.query(
      `UPDATE rounds
          SET status = 'LOCKED',
              reference_asset_id = NULL,
              opens_at = NULL,
              closes_at = NULL,
              paused_at = NULL,
              results_published = FALSE,
              version = version + 1,
              updated_at = NOW()`
    );

    await client.query(`DELETE FROM audit_logs`);
    await client.query(`DELETE FROM participant_gemini_keys WHERE user_id IN (SELECT id FROM users WHERE role_code = 'TEAM')`);
    await client.query(`DELETE FROM users WHERE role_code = 'TEAM'`);
    await client.query(`DELETE FROM teams`);
    await client.query(`DELETE FROM uploaded_assets`);

    const stateUpd = await client.query<{ session_epoch: number }>(
      `UPDATE event_state
          SET global_status = 'SETUP',
              active_round_number = NULL,
              projector_scene = 'EVENT_OPENING',
              projector_payload_json = '{}'::jsonb,
              round_intro_version = 0,
              intro_skip_requested = FALSE,
              banner_message = NULL,
              banner_severity = 'INFO',
              session_epoch = session_epoch + 1,
              version = version + 1,
              updated_at = NOW()
        WHERE id = 1
        RETURNING session_epoch`
    );
    const newEpoch = stateUpd.rows[0].session_epoch;

    let deletedStaffCount = 0;
    let newAdminId: string | null = null;
    let remainingStaffCount = 0;

    if (input.mode === 'KEEP_STAFF') {
      if (input.actorSessionTokenHash) {
        await client.query(`DELETE FROM sessions WHERE token_hash <> $1`, [input.actorSessionTokenHash]);
        await client.query(`UPDATE sessions SET session_epoch = $1 WHERE token_hash = $2`, [
          newEpoch,
          input.actorSessionTokenHash,
        ]);
      } else {
        await client.query(`DELETE FROM sessions`);
      }
      const stRes = await client.query(`SELECT COUNT(*)::int AS cnt FROM users`);
      remainingStaffCount = Number(stRes.rows[0].cnt);

      await writeAuditLog(
        {
          actorUserId: input.actorUserId,
          actorRole: 'SUPER_ADMIN',
          actionType: 'EVENT_RESET_KEEP_STAFF',
          targetEntity: 'EVENT',
          reason: input.reason,
          details: { mode: input.mode, remainingStaffCount, assetsPurged: removedPaths.length },
        },
        client
      );
    } else {
      await client.query(`UPDATE users SET created_by = NULL`);

      if (input.freshSuperAdmin && newAdminHash) {
        await client.query(`DELETE FROM sessions`);
        const tempDel = await client.query(`DELETE FROM users`);
        deletedStaffCount = tempDel.rowCount ?? 0;

        const ins = await client.query(
          `INSERT INTO users (username, password_hash, role_code, display_name)
           VALUES ($1, $2, 'SUPER_ADMIN', $3)
           RETURNING id`,
          [input.freshSuperAdmin.username.trim(), newAdminHash, input.freshSuperAdmin.displayName.trim()]
        );
        newAdminId = ins.rows[0].id;
        remainingStaffCount = 1;

        await writeAuditLog(
          {
            actorUserId: newAdminId,
            actorRole: 'SUPER_ADMIN',
            actionType: 'EVENT_RESET_WIPE_EVERYTHING',
            targetEntity: 'EVENT',
            reason: input.reason,
            details: { mode: input.mode, recreatedSuperAdmin: input.freshSuperAdmin.username.trim(), assetsPurged: removedPaths.length },
          },
          client
        );
      } else if (input.includeSelf) {
        await client.query(`DELETE FROM sessions`);
        const delAll = await client.query(`DELETE FROM users`);
        deletedStaffCount = delAll.rowCount ?? 0;
        remainingStaffCount = 0;

        await writeAuditLog(
          {
            actorUserId: null,
            actorRole: 'SUPER_ADMIN',
            actionType: 'EVENT_RESET_WIPE_EVERYTHING',
            targetEntity: 'EVENT',
            reason: input.reason,
            details: { mode: input.mode, includeSelf: true, assetsPurged: removedPaths.length },
          },
          client
        );
      } else {
        if (input.actorSessionTokenHash) {
          await client.query(`DELETE FROM sessions WHERE token_hash <> $1`, [input.actorSessionTokenHash]);
          await client.query(`UPDATE sessions SET session_epoch = $1 WHERE token_hash = $2`, [
            newEpoch,
            input.actorSessionTokenHash,
          ]);
        } else {
          await client.query(`DELETE FROM sessions`);
        }
        const delOthers = await client.query(`DELETE FROM users WHERE id <> $1`, [input.actorUserId]);
        deletedStaffCount = delOthers.rowCount ?? 0;
        remainingStaffCount = 1;

        await writeAuditLog(
          {
            actorUserId: input.actorUserId,
            actorRole: 'SUPER_ADMIN',
            actionType: 'EVENT_RESET_WIPE_EVERYTHING',
            targetEntity: 'EVENT',
            reason: input.reason,
            details: { mode: input.mode, keptSelfOnly: true, deletedStaffCount, assetsPurged: removedPaths.length },
          },
          client
        );
      }
    }

    return {
      mode: input.mode,
      sessionEpoch: newEpoch,
      assetsPurged: removedPaths.length,
      deletedStaffCount,
      remainingStaffCount,
      newAdminCreated: Boolean(newAdminId),
      loggedOutCurrentSession: Boolean(input.freshSuperAdmin || input.includeSelf),
    };
  });

  removeUploadedFiles(removedPaths);
  clearSessionCache();
  clearMediaCache();
  invalidateSnapshotCache();
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState(snapshot);

  return summary;
}
