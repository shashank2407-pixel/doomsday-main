import fs from 'fs';
import path from 'path';
import multer from 'multer';
import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireRole } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import { hashPassword } from '../services/shared/authService';
import { writeAuditLog } from '../services/shared/auditService';
import { deleteTeamAccount } from '../services/shared/resetService';
import {
  clearCloudflareCredentials,
  getCloudflarePublicStatus,
  saveAndVerifyCloudflareCredentials,
} from '../services/shared/cloudflareImageService';
import { listParticipantOnboardingStatuses } from '../services/shared/geminiOnboardingService';
import { clearMediaCache } from './mediaRoutes';
import { finalizeRoundKnockout } from '../services/shared/knockoutService';
import { ingestAudioClip, ingestSanitizedImage } from '../services/shared/mediaService';
import { getRoundLeaderboard } from '../services/shared/scoringService';
import { sseHub } from '../services/shared/sseHubService';
import { getPublicEventSnapshot, invalidateSnapshotCache, transitionEventState } from '../services/shared/stateMachineService';
import {
  aggregateRound1Scores,
  assignBlindAliasesForRound1,
  enqueueAndProcessRound1Batch,
} from '../services/round1Service';
import {
  adminAllowRound1Resubmission,
  analyzeRound1ExceptionalQueue,
} from '../services/round1OverhaulService';
import {
  awardBestTrickBonus,
  bulkAssignRound2Sessions,
  resetRound2Heat,
  startRound2Heat,
  stopRound2Heat,
} from '../services/round2Service';
import {
  getRound2CmsConfig,
  previewRound2CmsFlow,
  updateRound2CmsConfig,
} from '../services/round2OverhaulService';
import {
  getAiGatewayStatus,
  syncAiPolicyFromRoundConfig,
  updateAiGatewayPolicy,
} from '../services/ai/aiRouter';
import { ensureDefaultRound3DossierArchive, getRound3CinematicRevealPackage, scoreRound3Auto } from '../services/round3Service';
import {
  autoSubmitExpiredRound3Workspaces,
  configureAcceleratedTestMode,
  getOperationFalseHorizonDraftPreview,
  getRound3BureauCmsState,
  publishOperationFalseHorizonCms,
  replaceRound3MediaAsset,
  resetRound3Session,
  restoreOperationFalseHorizonVersion,
  updateOperationFalseHorizonDraft,
  updateRound3BureauCase,
  updateRound3BureauCmsConfig,
  updateRound3BureauEvidence,
} from '../services/round3BureauService';
import { applyDoomPlusOneTwist, forgeVillainForPitch, openPitchVoting } from '../services/round4Service';
import {
  assignRound4VillainsToTeams,
  deleteRound4VillainPortrait,
  getRound4VillainAdminOverview,
  reopenRound4VillainAssignments,
  revealRound4Villains,
  uploadRound4VillainPortrait,
} from '../services/round4VillainAssignmentService';
import { activateDoomDecree } from '../services/round5Service';
import {
  autoFinalizeExpiredRound5Runs,
  getRound5AdminCmsBundle,
  setRound5TestClockMultiplier,
  toggleRound5PostGameRecap,
  validateRound5NarrativeIntegrity,
} from '../services/round5OverhaulService';

export const adminRouter = Router();
adminRouter.use(authMiddleware, requireRole(['ADMIN', 'SUPER_ADMIN']));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// 1. State Machine & Projector Remote
const transitionSchema = z.object({
  targetStatus: z.enum([
    'SETUP', 'READY', 'ROUND_INTRO', 'ROUND_ACTIVE', 'ROUND_LOCKED',
    'EVALUATION', 'RESULTS', 'ELIMINATION', 'EMERGENCY_PAUSED', 'COMPLETED',
  ]),
  roundNumber: z.number().int().min(1).max(5).optional(),
  expectedVersion: z.number().int().optional(),
  reason: z.string().max(300).optional(),
}).strict();

adminRouter.post('/event/transition', validateBody(transitionSchema), async (req, res, next) => {
  try {
    const out = await transitionEventState({
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role as 'ADMIN' | 'SUPER_ADMIN',
      ...req.body,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/event/skip-intro', async (req, res, next) => {
  try {
    await pool.query(`UPDATE event_state SET intro_skip_requested = TRUE, version = version + 1, updated_at = NOW() WHERE id = 1`);
    invalidateSnapshotCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round2/heats/:id', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_HEAT_ID' });
    await pool.query(`DELETE FROM r2_chat_sessions WHERE heat_id = $1`, [idCheck.data]);
    const del = await pool.query(`DELETE FROM r2_heats WHERE id = $1 RETURNING id`, [idCheck.data]);
    if (del.rows.length === 0) return res.status(404).json({ error: 'HEAT_NOT_FOUND' });
    invalidateSnapshotCache();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round2/sessions/:id', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_SESSION_ID' });
    const del = await pool.query(`DELETE FROM r2_chat_sessions WHERE id = $1 RETURNING id`, [idCheck.data]);
    if (del.rows.length === 0) return res.status(404).json({ error: 'SESSION_NOT_FOUND' });
    invalidateSnapshotCache();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

const projectorSchema = z.object({
  scene: z.string().min(2).max(64),
  payload: z.record(z.unknown()).optional(),
  bannerMessage: z.string().max(160).nullable().optional(),
  bannerSeverity: z.enum(['INFO', 'WARN', 'ALERT']).optional(),
}).strict();

adminRouter.post('/projector/scene', validateBody(projectorSchema), async (req, res, next) => {
  try {
    const nextPayload = req.body.payload ? { ...req.body.payload } : null;
    const payloadPatch =
      req.body.scene === 'R1_REFERENCE_15S'
        ? { ...(nextPayload ?? {}), r1RevealStartedAtMs: Date.now() }
        : nextPayload;

    await pool.query(
      `UPDATE event_state
          SET projector_scene = $1,
              projector_payload_json = CASE
                WHEN $2::jsonb IS NOT NULL THEN COALESCE(projector_payload_json, '{}'::jsonb) || $2::jsonb
                ELSE projector_payload_json
              END,
              banner_message = CASE WHEN $3::text IS NOT NULL THEN NULLIF($3, '') ELSE banner_message END,
              banner_severity = COALESCE($4, banner_severity),
              version = version + 1,
              updated_at = NOW()
        WHERE id = 1`,
      [
        req.body.scene,
        payloadPatch ? JSON.stringify(payloadPatch) : null,
        req.body.bannerMessage === undefined ? null : (req.body.bannerMessage ?? ''),
        req.body.bannerSeverity ?? null,
      ]
    );
    invalidateSnapshotCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.json({ ok: true, scene: req.body.scene });
  } catch (err) {
    next(err);
  }
});

// 2. Round Config & Knockout Finalization
const roundConfigSchema = z.object({
  advancementCount: z.number().int().min(1).max(200).optional(),
  graceBufferSeconds: z.number().int().min(0).max(30).optional(),
  extendSeconds: z.number().int().min(10).max(3600).optional(),
  referenceAssetId: z.string().uuid().optional(),
  // Round 1 CMS Controls (Part 8 + 6-Slot Schedule)
  slotCount: z.number().int().min(1).max(6).optional(),
  slotDurationSeconds: z.number().int().min(10).max(900).optional(),
  durationSeconds: z.number().int().min(30).max(7200).optional(),
  maxGenerationsPerSlot: z.number().int().min(1).max(20).optional(),
  maxGenerations: z.number().int().min(1).max(120).nullable().optional(),
  imageProvider: z.enum(['cloudflare', 'gemini', 'auto']).optional(),
  cloudflareImageModel: z.string().min(3).max(120).optional(),
  requiredTextModel: z.string().min(3).max(96).optional(),
  textModelMode: z.enum(['COMPATIBLE', 'STRICT']).optional(),
  requiredImageModel: z.string().min(3).max(96).optional(),
  imageModelMode: z.enum(['COMPATIBLE', 'STRICT']).optional(),
  aiAssistantEnabled: z.boolean().optional(),
  bonusPointsEnabled: z.boolean().optional(),
  maxBonusPoints: z.number().min(1).max(50).optional(),
  firstFinisherEnabled: z.boolean().optional(),
  submissionLocked: z.boolean().optional(),
  blindJudging: z.boolean().optional(),
  challengeBrief: z.string().max(4000).optional(),
  maxPromptChars: z.number().int().min(200).max(20000).optional(),
  rubricDimensions: z
    .array(
      z.object({
        key: z.enum(['subject', 'composition', 'spatial', 'color_lighting', 'background', 'fine_details']),
        label: z.string().min(2).max(120),
        description: z.string().min(2).max(300),
        maxPoints: z.number().positive().max(100),
      })
    )
    .length(6)
    .optional(),
}).strict();

adminRouter.patch('/rounds/:id/config', validateBody(roundConfigSchema), async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1 || id > 5) {
      return res.status(400).json({ error: 'INVALID_ROUND_ID', message: 'Round ID must be an integer between 1 and 5.' });
    }

    const body = req.body as Record<string, any>;
    const touchesScoringRules =
      body.bonusPointsEnabled !== undefined ||
      body.maxBonusPoints !== undefined ||
      body.rubricDimensions !== undefined;
    if (touchesScoringRules && req.auth!.role !== 'SUPER_ADMIN') {
      return res.status(403).json({
        error: 'SUPER_ADMIN_ONLY',
        message: 'Bonus-point eligibility and evaluation rubric rules may only be configured by a Super Admin.',
      });
    }

    if (Array.isArray(body.rubricDimensions)) {
      const totalWeight = body.rubricDimensions.reduce((sum: number, d: any) => sum + Number(d.maxPoints || 0), 0);
      if (Math.abs(totalWeight - 100) > 0.01) {
        return res.status(422).json({
          error: 'INVALID_RUBRIC_SUM',
          message: `Rubric dimension weights must sum to 100 points (received ${totalWeight}).`,
        });
      }
    }

    const configPatch: Record<string, any> = {};
    if (body.slotCount !== undefined) configPatch.slot_count = body.slotCount;
    if (body.slotDurationSeconds !== undefined) configPatch.slot_duration_seconds = body.slotDurationSeconds;
    if (body.maxGenerationsPerSlot !== undefined) configPatch.max_generations_per_slot = body.maxGenerationsPerSlot;
    if (body.durationSeconds !== undefined) configPatch.duration_seconds = body.durationSeconds;
    if (body.maxGenerations !== undefined) configPatch.max_generations = body.maxGenerations;
    if (id === 1 && (body.slotCount !== undefined || body.slotDurationSeconds !== undefined || body.maxGenerationsPerSlot !== undefined)) {
      const existingR1 = (await pool.query(`SELECT config_json FROM rounds WHERE id = 1`)).rows[0]?.config_json ?? {};
      const nextSlotCount = body.slotCount ?? Number(existingR1.slot_count ?? 6);
      const nextSlotDur = body.slotDurationSeconds ?? Number(existingR1.slot_duration_seconds ?? 300);
      const nextPerSlot = body.maxGenerationsPerSlot ?? Number(existingR1.max_generations_per_slot ?? 3);
      if (body.durationSeconds === undefined) configPatch.duration_seconds = nextSlotCount * nextSlotDur;
      if (body.maxGenerations === undefined) configPatch.max_generations = nextSlotCount * nextPerSlot;
    }
    if (body.imageProvider !== undefined) configPatch.image_provider = body.imageProvider;
    if (body.cloudflareImageModel !== undefined) configPatch.cloudflare_image_model = body.cloudflareImageModel;
    if (body.requiredTextModel !== undefined) configPatch.required_text_model = body.requiredTextModel;
    if (body.textModelMode !== undefined) configPatch.text_model_mode = body.textModelMode;
    if (body.requiredImageModel !== undefined) configPatch.required_image_model = body.requiredImageModel;
    if (body.imageModelMode !== undefined) configPatch.image_model_mode = body.imageModelMode;
    if (body.aiAssistantEnabled !== undefined) configPatch.ai_assistant_enabled = body.aiAssistantEnabled;
    if (body.bonusPointsEnabled !== undefined) configPatch.bonus_points_enabled = body.bonusPointsEnabled;
    if (body.maxBonusPoints !== undefined) configPatch.max_bonus_points = body.maxBonusPoints;
    if (body.firstFinisherEnabled !== undefined) configPatch.first_finisher_enabled = body.firstFinisherEnabled;
    if (body.submissionLocked !== undefined) configPatch.submission_locked = body.submissionLocked;
    if (body.blindJudging !== undefined) configPatch.blind_judging = body.blindJudging;
    if (body.challengeBrief !== undefined) configPatch.challenge_brief = body.challengeBrief;
    if (body.maxPromptChars !== undefined) configPatch.max_prompt_chars = body.maxPromptChars;
    if (body.rubricDimensions !== undefined) configPatch.rubric_dimensions = body.rubricDimensions;

    const hasPatch = Object.keys(configPatch).length > 0;

    const upd = await pool.query(
      `UPDATE rounds
          SET advancement_count = COALESCE($2, advancement_count),
              grace_buffer_seconds = COALESCE($3, grace_buffer_seconds),
              reference_asset_id = COALESCE($4, reference_asset_id),
              closes_at = CASE WHEN $5::int IS NOT NULL AND closes_at IS NOT NULL THEN closes_at + ($5 || ' seconds')::interval ELSE closes_at END,
              config_json = CASE WHEN $6::boolean THEN COALESCE(config_json, '{}'::jsonb) || $7::jsonb ELSE config_json END,
              version = version + 1,
              updated_at = NOW()
        WHERE id = $1
        RETURNING *`,
      [
        id,
        body.advancementCount ?? null,
        body.graceBufferSeconds ?? null,
        body.referenceAssetId ?? null,
        body.extendSeconds ?? null,
        hasPatch,
        JSON.stringify(configPatch),
      ]
    );
    if (upd.rows.length === 0) return res.status(404).json({ error: 'ROUND_NOT_FOUND' });

    if (hasPatch || body.advancementCount !== undefined || body.extendSeconds !== undefined || body.referenceAssetId !== undefined) {
      await writeAuditLog({
        actorUserId: req.auth!.userId,
        actorRole: req.auth!.role,
        actionType: 'ROUND_CONFIG_UPDATED',
        targetEntity: 'ROUND',
        targetId: String(id),
        details: {
          ...configPatch,
          advancementCount: body.advancementCount,
          extendSeconds: body.extendSeconds,
        },
      }).catch(() => {});
    }

    invalidateSnapshotCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.json({ round: upd.rows[0] });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/rounds/:id/finalize', async (req, res, next) => {
  try {
    const out = await finalizeRoundKnockout({
      roundId: Number(req.params.id),
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role as 'ADMIN' | 'SUPER_ADMIN',
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/rounds/:id/leaderboard', async (req, res, next) => {
  try {
    const board = await getRoundLeaderboard(Number(req.params.id), true);
    res.json(board);
  } catch (err) {
    next(err);
  }
});

async function hasDesignatedSubmitterColumn(): Promise<boolean> {
  const colRes = await pool.query(
    `SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'teams'
        AND column_name = 'designated_submitter_user_id'
      LIMIT 1`
  );
  return (colRes.rowCount ?? 0) > 0;
}

// 3. Team Roster & Credentials
adminRouter.get('/teams', async (_req, res, next) => {
  try {
    const hasSubmitterCol = await hasDesignatedSubmitterColumn();
    const { rows } = await pool.query(
      hasSubmitterCol
        ? `SELECT DISTINCT ON (t.id)
                  t.*,
                  u.id AS user_id,
                  u.username,
                  u.display_name AS participant_name,
                  u.is_active AS user_active,
                  u.api_onboarding_completed,
                  u.api_key_status,
                  u.api_key_verified_at,
                  u.api_key_updated_at,
                  u.api_key_last_error,
                  u.api_key_replacement_count,
                  u.gemini_image_verified,
                  u.gemini_image_model,
                  u.gemini_image_error_code,
                  COALESCE(
                    (SELECT json_agg(json_build_object(
                       'userId', mu.id,
                       'username', mu.username,
                       'displayName', mu.display_name,
                       'isDesignatedSubmitter', (mu.id = t.designated_submitter_user_id),
                       'apiOnboardingCompleted', mu.api_onboarding_completed
                     ) ORDER BY mu.created_at ASC)
                     FROM users mu WHERE mu.team_id = t.id AND mu.role_code = 'TEAM'),
                    '[]'::json
                  ) AS members
             FROM teams t
             LEFT JOIN users u ON u.team_id = t.id
            ORDER BY t.id, (u.id = t.designated_submitter_user_id) DESC NULLS LAST, u.created_at ASC`
        : `SELECT DISTINCT ON (t.id)
                  t.*,
                  u.id AS user_id,
                  u.username,
                  u.display_name AS participant_name,
                  u.is_active AS user_active,
                  u.api_onboarding_completed,
                  u.api_key_status,
                  u.api_key_verified_at,
                  u.api_key_updated_at,
                  u.api_key_last_error,
                  u.api_key_replacement_count,
                  u.gemini_image_verified,
                  u.gemini_image_model,
                  u.gemini_image_error_code,
                  '[]'::json AS members
             FROM teams t
             LEFT JOIN users u ON u.team_id = t.id
            ORDER BY t.id, u.created_at ASC`
    );
    const sorted = rows.sort((a, b) => String(a.team_code).localeCompare(String(b.team_code)));
    res.json({ teams: sorted });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/onboarding-status', async (_req, res, next) => {
  try {
    const data = await listParticipantOnboardingStatuses();
    res.json(data);
  } catch (err) {
    next(err);
  }
});

const createTeamSchema = z.object({
  teamCode: z.string().min(2).max(24),
  teamName: z.string().min(2).max(60),
  username: z.string().min(3).max(64),
  password: z.string().min(6).max(64),
  activateImmediately: z.boolean().default(true),
}).strict();

adminRouter.post('/teams', validateBody(createTeamSchema), async (req, res, next) => {
  try {
    const pwHash = await hashPassword(req.body.password);
    const teamRes = await pool.query(
      `INSERT INTO teams (team_code, team_name, status, is_checked_in)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.body.teamCode.trim(), req.body.teamName.trim(), req.body.activateImmediately ? 'ACTIVE' : 'REGISTERED', req.body.activateImmediately]
    );
    const team = teamRes.rows[0];
    const userIns = await pool.query(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name, created_by)
       VALUES ($1, $2, 'TEAM', $3, $4, $5)
       RETURNING id`,
      [req.body.username.trim(), pwHash, team.id, team.team_name, req.auth!.userId]
    );
    const submitterId = userIns.rows[0].id;
    const hasSubmitterCol = await hasDesignatedSubmitterColumn();
    if (hasSubmitterCol) {
      await pool.query(`UPDATE teams SET designated_submitter_user_id = $1 WHERE id = $2`, [submitterId, team.id]);
    }
    await writeAuditLog({
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      actionType: 'TEAM_CREATED',
      targetEntity: 'TEAM',
      targetId: team.id,
      details: { teamCode: team.team_code, designatedSubmitterUserId: submitterId },
    });
    res.status(201).json({ team: hasSubmitterCol ? { ...team, designated_submitter_user_id: submitterId } : team });
  } catch (err) {
    next(err);
  }
});

const addTeamMemberSchema = z.object({
  username: z.string().min(3).max(64),
  displayName: z.string().min(2).max(100),
  password: z.string().min(6).max(64),
  makeDesignatedSubmitter: z.boolean().optional(),
}).strict();

adminRouter.post('/teams/:teamId/members', validateBody(addTeamMemberSchema), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.teamId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_TEAM_ID' });
    const teamRow = (await pool.query(`SELECT * FROM teams WHERE id = $1`, [idCheck.data])).rows[0];
    if (!teamRow) return res.status(404).json({ error: 'TEAM_NOT_FOUND' });

    const pwHash = await hashPassword(req.body.password);
    const ins = await pool.query(
      `INSERT INTO users (username, password_hash, role_code, team_id, display_name, created_by)
       VALUES ($1, $2, 'TEAM', $3, $4, $5)
       RETURNING id, username, display_name, team_id, created_at`,
      [req.body.username.trim(), pwHash, idCheck.data, req.body.displayName.trim(), req.auth!.userId]
    );
    const newMember = ins.rows[0];
    if (req.body.makeDesignatedSubmitter || !teamRow.designated_submitter_user_id) {
      await pool.query(`UPDATE teams SET designated_submitter_user_id = $1, updated_at = NOW() WHERE id = $2`, [
        newMember.id,
        idCheck.data,
      ]);
      await pool.query(
        `INSERT INTO team_submitter_audits (team_id, previous_submitter_user_id, new_submitter_user_id, actor_user_id, reason)
         VALUES ($1, $2, $3, $4, $5)`,
        [idCheck.data, teamRow.designated_submitter_user_id ?? null, newMember.id, req.auth!.userId, 'Assigned during teammate registration']
      );
    }
    res.status(201).json({ member: newMember });
  } catch (err) {
    next(err);
  }
});

const reassignSubmitterSchema = z.object({
  newSubmitterUserId: z.string().uuid(),
  reason: z.string().min(5).max(300),
}).strict();

adminRouter.patch('/teams/:teamId/submitter', validateBody(reassignSubmitterSchema), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.teamId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_TEAM_ID' });
    const teamRow = (await pool.query(`SELECT * FROM teams WHERE id = $1`, [idCheck.data])).rows[0];
    if (!teamRow) return res.status(404).json({ error: 'TEAM_NOT_FOUND' });

    const targetUser = (
      await pool.query(`SELECT id, username, display_name FROM users WHERE id = $1 AND team_id = $2 AND role_code = 'TEAM'`, [
        req.body.newSubmitterUserId,
        idCheck.data,
      ])
    ).rows[0];
    if (!targetUser) {
      return res.status(404).json({ error: 'MEMBER_NOT_IN_TEAM', message: 'Selected user does not belong to this squad.' });
    }

    const prevId = teamRow.designated_submitter_user_id ?? null;
    await pool.query(`UPDATE teams SET designated_submitter_user_id = $1, updated_at = NOW() WHERE id = $2`, [
      targetUser.id,
      idCheck.data,
    ]);
    await pool.query(
      `INSERT INTO team_submitter_audits (team_id, previous_submitter_user_id, new_submitter_user_id, actor_user_id, reason)
       VALUES ($1, $2, $3, $4, $5)`,
      [idCheck.data, prevId, targetUser.id, req.auth!.userId, req.body.reason.trim()]
    );
    await writeAuditLog({
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      actionType: 'TEAM_SUBMITTER_REASSIGNED',
      targetEntity: 'TEAM',
      targetId: idCheck.data,
      reason: req.body.reason.trim(),
      details: { previousSubmitterUserId: prevId, newSubmitterUserId: targetUser.id },
    });
    res.json({ ok: true, designatedSubmitterUserId: targetUser.id });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/teams/:teamId', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.teamId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_TEAM_ID' });
    const deleted = await deleteTeamAccount(idCheck.data, req.auth!.userId, req.auth!.role);
    res.json({ deleted });
  } catch (err) {
    next(err);
  }
});

// 4. Media Upload (Sanitized EXIF-stripped Image & Audio)
adminRouter.post('/media/upload-image', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'FILE_REQUIRED' });
    const visibility = req.body.visibility === 'PUBLIC' ? 'PUBLIC' : 'PRIVATE';
    const assetType = ['IMAGE', 'OVERLAY', 'PORTRAIT'].includes(req.body.assetType) ? req.body.assetType : 'IMAGE';
    const subfolder = String(req.body.subfolder || 'cms').replace(/[^a-zA-Z0-9_-]/g, '');
    const asset = await ingestSanitizedImage({
      buffer: req.file.buffer,
      originalMime: req.file.mimetype,
      assetType,
      visibility,
      subfolder,
      uploadedBy: req.auth!.userId,
    });
    res.status(201).json({ asset });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/media/upload-audio', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'FILE_REQUIRED' });
    const asset = await ingestAudioClip({
      buffer: req.file.buffer,
      originalMime: req.file.mimetype,
      subfolder: 'r5-audio',
      uploadedBy: req.auth!.userId,
    });
    res.status(201).json({ asset });
  } catch (err) {
    next(err);
  }
});

// 5. Round 1 Operations
adminRouter.get('/round1/submissions', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT s.id AS submission_id, t.team_code, t.team_name, s.prompt_text,
              s.char_count, s.blind_alias, s.submitted_at,
              s.submission_order, s.time_taken_ms, s.generation_count_used,
              s.max_generations_allowance, s.generation_number_used, s.is_first_finisher,
              s.ai_flag_status, s.ai_flag_json, s.resubmission_count,
              j.id AS job_id,
              CASE WHEN s.final_asset_id IS NOT NULL THEN 'SUCCEEDED' ELSE j.status END AS job_status,
              COALESCE(s.final_asset_id, j.output_asset_id) AS output_asset_id,
              j.error_message,
              COALESCE(b.bonus_total, 0)::numeric AS bonus_total
         FROM r1_submissions s
         JOIN teams t ON t.id = s.team_id
         LEFT JOIN LATERAL (
           SELECT * FROM r1_ai_jobs WHERE submission_id = s.id ORDER BY created_at DESC LIMIT 1
         ) j ON TRUE
         LEFT JOIN (
           SELECT submission_id, COALESCE(SUM(points), 0) AS bonus_total
             FROM r1_bonus_point_awards
            GROUP BY submission_id
         ) b ON b.submission_id = s.id
        WHERE s.status = 'LOCKED'
        ORDER BY COALESCE(s.submission_order, 999999) ASC, s.submitted_at ASC`
    );
    res.json({ submissions: rows });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round1/submissions/:submissionId/upload-image', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'FILE_REQUIRED' });
    const subCheck = await pool.query(`SELECT id FROM r1_submissions WHERE id = $1`, [req.params.submissionId]);
    if (subCheck.rows.length === 0) return res.status(404).json({ error: 'SUBMISSION_NOT_FOUND' });
    const asset = await ingestSanitizedImage({
      buffer: req.file.buffer,
      originalMime: req.file.mimetype,
      assetType: 'IMAGE',
      visibility: 'PRIVATE',
      subfolder: 'r1-generated',
      uploadedBy: req.auth!.userId,
    });
    await pool.query(
      `INSERT INTO r1_ai_jobs (submission_id, provider_name, model_name, params_json, status, attempt_count, output_asset_id, completed_at)
       VALUES ($1, 'manual', 'admin-upload', '{}'::jsonb, 'SUCCEEDED', 1, $2, NOW())`,
      [req.params.submissionId, asset.id]
    );
    sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
    res.status(201).json({ assetId: asset.id });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round1/generate', async (req, res, next) => {
  try {
    const out = await enqueueAndProcessRound1Batch(req.auth!.userId);
    sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round1/assign-aliases', async (_req, res, next) => {
  try {
    const out = await assignBlindAliasesForRound1();
    sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round1/aggregate', async (req, res, next) => {
  try {
    const out = await aggregateRound1Scores(req.auth!.userId);
    sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const r1ResubmitSchema = z.object({
  reason: z.string().min(5).max(500),
}).strict();

adminRouter.post('/round1/submissions/:submissionId/allow-resubmit', validateBody(r1ResubmitSchema), async (req, res, next) => {
  try {
    const out = await adminAllowRound1Resubmission({
      submissionId: String(req.params.submissionId),
      adminUserId: req.auth!.userId,
      adminRole: req.auth!.role,
      reason: req.body.reason,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round1/analyze-exceptional', async (req, res, next) => {
  try {
    const out = await analyzeRound1ExceptionalQueue(req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

export async function ensureDefaultRound1CuratedScene(actorUserId?: string) {
  let uploaderId = actorUserId ?? null;
  if (!uploaderId) {
    const adminUser = (await pool.query(`SELECT id FROM users WHERE role_code IN ('SUPER_ADMIN','ADMIN') ORDER BY created_at ASC LIMIT 1`)).rows[0];
    uploaderId = adminUser?.id ?? null;
  }
  if (!uploaderId) return null;

  const rooftopPath = path.resolve(__dirname, '../../assets/competition/r1_scene_rooftop.webp');
  const labPath = path.resolve(__dirname, '../../assets/competition/r1_scene_lab.webp');

  let rooftopAssetId: string | null = null;
  let labAssetId: string | null = null;

  const r1 = (await pool.query(`SELECT reference_asset_id FROM rounds WHERE id = 1`)).rows[0];
  if (!r1?.reference_asset_id && fs.existsSync(rooftopPath)) {
    const asset = await ingestSanitizedImage({
      buffer: fs.readFileSync(rooftopPath),
      originalMime: 'image/webp',
      assetType: 'IMAGE',
      visibility: 'PUBLIC',
      subfolder: 'round1_ref',
      uploadedBy: uploaderId,
    });
    rooftopAssetId = asset.id;
    await pool.query(
      `UPDATE rounds SET reference_asset_id = $1, version = version + 1, updated_at = NOW() WHERE id = 1 AND reference_asset_id IS NULL`,
      [asset.id]
    );
  } else {
    rooftopAssetId = r1?.reference_asset_id ?? null;
  }

  // Ensure all 6 r1_reference_slots have a curated image if still blank (never overwrite Admin uploads)
  const emptySlots = await pool
    .query<{ slot_number: number }>(`SELECT slot_number FROM r1_reference_slots WHERE reference_asset_id IS NULL ORDER BY slot_number ASC`)
    .catch(() => ({ rows: [] as { slot_number: number }[] }));

  if (emptySlots.rows.length > 0) {
    if (!rooftopAssetId && fs.existsSync(rooftopPath)) {
      const a = await ingestSanitizedImage({
        buffer: fs.readFileSync(rooftopPath),
        originalMime: 'image/webp',
        assetType: 'IMAGE',
        visibility: 'PUBLIC',
        subfolder: 'round1_ref',
        uploadedBy: uploaderId,
      });
      rooftopAssetId = a.id;
    }
    if (!labAssetId && fs.existsSync(labPath)) {
      const b = await ingestSanitizedImage({
        buffer: fs.readFileSync(labPath),
        originalMime: 'image/webp',
        assetType: 'IMAGE',
        visibility: 'PUBLIC',
        subfolder: 'round1_ref',
        uploadedBy: uploaderId,
      });
      labAssetId = b.id;
    }
    for (const { slot_number } of emptySlots.rows) {
      const targetAsset = slot_number % 2 === 1 ? rooftopAssetId : (labAssetId ?? rooftopAssetId);
      if (targetAsset) {
        await pool.query(
          `UPDATE r1_reference_slots SET reference_asset_id = $2, updated_at = NOW() WHERE slot_number = $1 AND reference_asset_id IS NULL`,
          [slot_number, targetAsset]
        );
      }
    }
    invalidateSnapshotCache();
    clearMediaCache();
  }

  return rooftopAssetId ? { id: rooftopAssetId } : null;
}

adminRouter.get('/round1/slots', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT slot_number, title, reference_asset_id, observation_seconds, updated_at
         FROM r1_reference_slots
        ORDER BY slot_number ASC`
    );
    res.json({ slots: rows });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch(
  '/round1/slots/:slotNumber',
  validateBody(
    z.object({
      title: z.string().min(1).max(120).optional(),
      referenceAssetId: z.string().uuid().nullable().optional(),
      observationSeconds: z.number().int().min(5).max(300).optional(),
    }).strict()
  ),
  async (req, res, next) => {
    try {
      const slotNumber = Number(req.params.slotNumber);
      if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > 6) {
        return res.status(400).json({ error: 'INVALID_SLOT_NUMBER' });
      }
      const { rows } = await pool.query(
        `UPDATE r1_reference_slots
            SET title = COALESCE($2, title),
                reference_asset_id = CASE WHEN $3::boolean THEN $4 ELSE reference_asset_id END,
                observation_seconds = COALESCE($5, observation_seconds),
                updated_at = NOW()
          WHERE slot_number = $1
          RETURNING *`,
        [
          slotNumber,
          req.body.title ?? null,
          req.body.referenceAssetId !== undefined,
          req.body.referenceAssetId ?? null,
          req.body.observationSeconds ?? null,
        ]
      );
      if (slotNumber === 1 && req.body.referenceAssetId !== undefined) {
        await pool.query(
          `UPDATE rounds SET reference_asset_id = $1, version = version + 1, updated_at = NOW() WHERE id = 1`,
          [req.body.referenceAssetId]
        );
      }
      invalidateSnapshotCache();
      clearMediaCache();
      const snapshot = await getPublicEventSnapshot();
      sseHub.broadcastPublicState(snapshot);
      res.json({ slot: rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post('/round1/slots/:slotNumber/upload', upload.single('file'), async (req, res, next) => {
  try {
    const slotNumber = Number(req.params.slotNumber);
    if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > 6) {
      return res.status(400).json({ error: 'INVALID_SLOT_NUMBER' });
    }
    if (!req.file) return res.status(400).json({ error: 'FILE_REQUIRED' });
    const asset = await ingestSanitizedImage({
      buffer: req.file.buffer,
      originalMime: req.file.mimetype,
      assetType: 'IMAGE',
      visibility: 'PUBLIC',
      subfolder: 'round1_ref',
      uploadedBy: req.auth!.userId,
    });
    const { rows } = await pool.query(
      `UPDATE r1_reference_slots
          SET reference_asset_id = $2,
              title = COALESCE(NULLIF($3, ''), title),
              updated_at = NOW()
        WHERE slot_number = $1
        RETURNING *`,
      [slotNumber, asset.id, String((req.body as any)?.title || '').trim()]
    );
    if (slotNumber === 1) {
      await pool.query(`UPDATE rounds SET reference_asset_id = $1, version = version + 1, updated_at = NOW() WHERE id = 1`, [asset.id]);
    }
    invalidateSnapshotCache();
    clearMediaCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.status(201).json({ slot: rows[0], referenceAssetId: asset.id });
  } catch (err) {
    next(err);
  }
});

adminRouter.post(
  '/round1/slots/:slotNumber/use-curated',
  validateBody(z.object({ sceneId: z.enum(['rooftop', 'lab']) }).strict()),
  async (req, res, next) => {
    try {
      const slotNumber = Number(req.params.slotNumber);
      if (!Number.isInteger(slotNumber) || slotNumber < 1 || slotNumber > 6) {
        return res.status(400).json({ error: 'INVALID_SLOT_NUMBER' });
      }
      const filename = req.body.sceneId === 'lab' ? 'r1_scene_lab.webp' : 'r1_scene_rooftop.webp';
      const absPath = path.resolve(__dirname, '../../assets/competition', filename);
      if (!fs.existsSync(absPath)) {
        return res.status(404).json({ error: 'CURATED_ASSET_MISSING' });
      }
      const asset = await ingestSanitizedImage({
        buffer: fs.readFileSync(absPath),
        originalMime: 'image/webp',
        assetType: 'IMAGE',
        visibility: 'PUBLIC',
        subfolder: 'round1_ref',
        uploadedBy: req.auth!.userId,
      });
      const { rows } = await pool.query(
        `UPDATE r1_reference_slots SET reference_asset_id = $2, updated_at = NOW() WHERE slot_number = $1 RETURNING *`,
        [slotNumber, asset.id]
      );
      if (slotNumber === 1) {
        await pool.query(`UPDATE rounds SET reference_asset_id = $1, version = version + 1, updated_at = NOW() WHERE id = 1`, [asset.id]);
      }
      invalidateSnapshotCache();
      clearMediaCache();
      const snapshot = await getPublicEventSnapshot();
      sseHub.broadcastPublicState(snapshot);
      res.json({ slot: rows[0], referenceAssetId: asset.id });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post('/round1/use-curated-scene', validateBody(z.object({ sceneId: z.enum(['rooftop', 'lab']) }).strict()), async (req, res, next) => {
  try {
    const filename = req.body.sceneId === 'lab' ? 'r1_scene_lab.webp' : 'r1_scene_rooftop.webp';
    const absPath = path.resolve(__dirname, '../../assets/competition', filename);
    if (!fs.existsSync(absPath)) {
      return res.status(404).json({ error: 'CURATED_ASSET_MISSING', message: `Curated scene file ${filename} not found.` });
    }
    const asset = await ingestSanitizedImage({
      buffer: fs.readFileSync(absPath),
      originalMime: 'image/webp',
      assetType: 'IMAGE',
      visibility: 'PUBLIC',
      subfolder: 'round1_ref',
      uploadedBy: req.auth!.userId,
    });
    await pool.query(
      `UPDATE rounds SET reference_asset_id = $1, version = version + 1, updated_at = NOW() WHERE id = 1`,
      [asset.id]
    );
    invalidateSnapshotCache();
    clearMediaCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.json({ ok: true, referenceAssetId: asset.id, sceneId: req.body.sceneId });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round1/reference', async (_req, res, next) => {
  try {
    await pool.query(`UPDATE rounds SET reference_asset_id = NULL, version = version + 1, updated_at = NOW() WHERE id = 1`);
    invalidateSnapshotCache();
    clearMediaCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/round1/cloudflare-status', async (_req, res, next) => {
  try {
    const status = await getCloudflarePublicStatus();
    res.json(status);
  } catch (err) {
    next(err);
  }
});

const cloudflareCredsSchema = z.object({
  accountId: z.string().min(16).max(64),
  apiToken: z.string().min(16).max(256),
  model: z.string().min(3).max(120).optional(),
}).strict();

adminRouter.post('/round1/cloudflare-credentials', validateBody(cloudflareCredsSchema), async (req, res, next) => {
  try {
    const status = await saveAndVerifyCloudflareCredentials({
      accountId: req.body.accountId,
      apiToken: req.body.apiToken,
      model: req.body.model,
      adminUserId: req.auth!.userId,
      adminRole: req.auth!.role,
      ipAddress: req.ip,
    });
    invalidateSnapshotCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.json(status);
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round1/cloudflare-credentials', async (req, res, next) => {
  try {
    const status = await clearCloudflareCredentials({
      adminUserId: req.auth!.userId,
      adminRole: req.auth!.role,
      ipAddress: req.ip,
    });
    invalidateSnapshotCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.json(status);
  } catch (err) {
    next(err);
  }
});

// 6. Round 2 Heats, Multi-Squad Sessions & AI Rate-Limit Gateway
adminRouter.get('/round2/heats', async (_req, res, next) => {
  try {
    const [heats, sessions, r2Round] = await Promise.all([
      pool.query(
        `SELECT h.*,
                COUNT(cs.id)::int AS total_sessions,
                COUNT(cs.id) FILTER (WHERE cs.status = 'ACTIVE')::int AS active_sessions,
                COUNT(cs.id) FILTER (WHERE cs.status = 'SOLVED')::int AS solved_sessions,
                COUNT(cs.id) FILTER (WHERE cs.status = 'WAITING')::int AS waiting_sessions
           FROM r2_heats h
           LEFT JOIN r2_chat_sessions cs ON cs.heat_id = h.id
          GROUP BY h.id
          ORDER BY h.heat_number ASC`
      ),
      pool.query(
        `SELECT cs.*, t.team_code, t.team_name, h.heat_number
           FROM r2_chat_sessions cs
           JOIN teams t ON t.id = cs.team_id
           JOIN r2_heats h ON h.id = cs.heat_id
          ORDER BY h.heat_number ASC, t.team_code ASC`
      ),
      pool.query(`SELECT config_json FROM rounds WHERE id = 2`),
    ]);
    if (r2Round.rows[0]?.config_json) {
      syncAiPolicyFromRoundConfig(r2Round.rows[0].config_json);
    }
    res.json({ heats: heats.rows, sessions: sessions.rows, aiStatus: getAiGatewayStatus() });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/round2/ai-status', async (_req, res, next) => {
  try {
    const r2Round = await pool.query(`SELECT config_json FROM rounds WHERE id = 2`);
    if (r2Round.rows[0]?.config_json) {
      syncAiPolicyFromRoundConfig(r2Round.rows[0].config_json);
    }
    res.json(getAiGatewayStatus());
  } catch (err) {
    next(err);
  }
});

const aiConfigSchema = z.object({
  primaryProvider: z.enum(['gemini', 'groq', 'ollama', 'simulation']).optional(),
  fallbackProvider: z.enum(['gemini', 'groq', 'ollama', 'simulation']).optional(),
  maxConcurrency: z.number().int().min(1).max(100).optional(),
  geminiRpmLimit: z.number().int().min(0).max(10000).optional(),
  groqRpmLimit: z.number().int().min(0).max(10000).optional(),
  squadCooldownMs: z.number().int().min(500).max(30000).optional(),
  exhaustedMode: z.enum(['RETRY_429', 'SIMULATION_FALLBACK']).optional(),
}).strict();

adminRouter.patch('/round2/ai-config', validateBody(aiConfigSchema), async (req, res, next) => {
  try {
    const updatedPolicy = updateAiGatewayPolicy(req.body);
    await pool.query(
      `UPDATE rounds
          SET config_json = COALESCE(config_json, '{}'::jsonb) || jsonb_build_object(
                'chat_cooldown_ms', $1::int,
                'ai_policy', $2::jsonb
              ),
              version = version + 1,
              updated_at = NOW()
        WHERE id = 2`,
      [updatedPolicy.squadCooldownMs, JSON.stringify(updatedPolicy)]
    );
    await writeAuditLog({
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      actionType: 'R2_AI_CONFIG_UPDATED',
      targetEntity: 'ROUND_2',
      targetId: '2',
      details: updatedPolicy as any,
    });
    invalidateSnapshotCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState(snapshot);
    res.json({ ok: true, status: getAiGatewayStatus() });
  } catch (err) {
    next(err);
  }
});

const r2HeatSchema = z.object({
  heatNumber: z.number().int().min(1).max(20),
  difficultyTier: z.number().int().min(1).max(5).default(1),
  systemPromptModifier: z.string().max(500).default(''),
  durationSeconds: z.number().int().min(30).max(7200).default(1800),
}).strict();

adminRouter.post('/round2/heats', validateBody(r2HeatSchema), async (req, res, next) => {
  try {
    const { heatNumber, difficultyTier, systemPromptModifier, durationSeconds } = req.body;
    const ins = await pool.query(
      `INSERT INTO r2_heats (heat_number, difficulty_tier, system_prompt_modifier, duration_seconds)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [heatNumber, difficultyTier, systemPromptModifier, durationSeconds]
    );
    res.status(201).json({ heat: ins.rows[0] });
  } catch (err) {
    next(err);
  }
});

const r2SessionSchema = z.object({
  heatId: z.string().uuid(),
  teamId: z.string().uuid(),
  secretTargetPhrase: z.string().min(2).max(160),
  forbiddenWords: z.array(z.string().min(1).max(40)).min(1).max(10),
  hintText: z.string().max(300).nullable().optional(),
}).strict();

adminRouter.post('/round2/sessions', validateBody(r2SessionSchema), async (req, res, next) => {
  try {
    const { heatId, teamId, secretTargetPhrase, forbiddenWords, hintText } = req.body;
    const ins = await pool.query(
      `INSERT INTO r2_chat_sessions (heat_id, team_id, secret_target_phrase, forbidden_words_json, hint_text)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (team_id) DO UPDATE
       SET heat_id = EXCLUDED.heat_id, secret_target_phrase = EXCLUDED.secret_target_phrase,
           forbidden_words_json = EXCLUDED.forbidden_words_json, hint_text = EXCLUDED.hint_text
       RETURNING *`,
      [heatId, teamId, secretTargetPhrase, JSON.stringify(forbiddenWords), hintText ?? null]
    );
    res.status(201).json({ session: ins.rows[0] });
  } catch (err) {
    next(err);
  }
});

const r2PresetSchema = z.object({
  secretTargetPhrase: z.string().min(2).max(160),
  forbiddenWords: z.array(z.string().min(1).max(40)).min(1).max(10),
  hintText: z.string().max(300).nullable().optional(),
}).strict();

const r2BulkSessionsSchema = z.object({
  mode: z.enum(['SINGLE_BATCH', 'AUTO_SPLIT']),
  heatId: z.string().uuid().optional(),
  batchSize: z.number().int().min(1).max(200).optional(),
  durationSeconds: z.number().int().min(30).max(7200).optional(),
  systemPromptModifier: z.string().max(500).optional(),
  targetScope: z.enum(['SELECTED', 'ALL_ACTIVE', 'UNASSIGNED_ACTIVE']),
  teamIds: z.array(z.string().uuid()).max(500).optional(),
  presets: z.array(r2PresetSchema).min(1).max(25),
}).strict();

adminRouter.post('/round2/sessions/bulk', validateBody(r2BulkSessionsSchema), async (req, res, next) => {
  try {
    const out = await bulkAssignRound2Sessions({
      actorUserId: req.auth!.userId,
      ...req.body,
    });
    res.status(201).json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round2/heats/:id/start', async (req, res, next) => {
  try {
    const out = await startRound2Heat(req.params.id, req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round2/heats/:id/stop', async (req, res, next) => {
  try {
    const out = await stopRound2Heat(req.params.id, req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round2/heats/:id/reset', async (req, res, next) => {
  try {
    const out = await resetRound2Heat(req.params.id, req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round2/sessions/:id/best-trick', async (req, res, next) => {
  try {
    const bonus = Number(req.body?.bonusPoints ?? 5);
    const out = await awardBestTrickBonus(req.params.id, bonus, req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round2/sessions/:id/feature', async (req, res, next) => {
  try {
    const check = await pool.query(`SELECT id FROM r2_chat_sessions WHERE id = $1`, [req.params.id]);
    if (check.rows.length === 0) return res.status(404).json({ error: 'SESSION_NOT_FOUND' });
    await pool.query(`UPDATE r2_chat_sessions SET is_featured_on_display = (id = $1)`, [req.params.id]);
    sseHub.broadcastPublicState({ type: 'R2_FEATURED_CHANGED', sessionId: req.params.id });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round2/heats/:id', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_HEAT_ID' });
    await pool.query(`DELETE FROM r2_chat_sessions WHERE heat_id = $1`, [idCheck.data]);
    const del = await pool.query(`DELETE FROM r2_heats WHERE id = $1 RETURNING id`, [idCheck.data]);
    if (del.rows.length === 0) return res.status(404).json({ error: 'HEAT_NOT_FOUND' });
    invalidateSnapshotCache();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round2/sessions/:id', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_SESSION_ID' });
    const del = await pool.query(`DELETE FROM r2_chat_sessions WHERE id = $1 RETURNING id`, [idCheck.data]);
    if (del.rows.length === 0) return res.status(404).json({ error: 'SESSION_NOT_FOUND' });
    invalidateSnapshotCache();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

const r2CmsUpdateSchema = z.object({
  durationSeconds: z.number().int().min(180).max(7200).optional(),
  published: z.boolean(),
}).strict();

adminRouter.get('/round2/cms', async (_req, res, next) => {
  try {
    const out = await getRound2CmsConfig();
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.put('/round2/cms', validateBody(r2CmsUpdateSchema), async (req, res, next) => {
  try {
    const out = await updateRound2CmsConfig(req.body, req.auth!.userId, req.auth!.role);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/round2/cms/preview', async (_req, res, next) => {
  try {
    const preview = await previewRound2CmsFlow();
    res.json({ preview });
  } catch (err) {
    next(err);
  }
});

// 7. Round 3 CMS, Auto-Score & Reveal
adminRouter.get('/round3/bureau/cms', async (_req, res, next) => {
  try {
    const out = await getRound3BureauCmsState();
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const r3BureauCmsUpdateSchema = z.object({
  title: z.string().min(3).max(120),
  tagline: z.string().min(3).max(200),
  durationSeconds: z.number().int().min(30).max(7200),
  aiEnabled: z.boolean(),
  aiAssistanceLevel: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  userRateLimitPerMin: z.number().int().min(1).max(60),
  teamRateLimitPerMin: z.number().int().min(1).max(200),
  published: z.boolean(),
}).strict();

adminRouter.put('/round3/bureau/cms', validateBody(r3BureauCmsUpdateSchema), async (req, res, next) => {
  try {
    const out = await updateRound3BureauCmsConfig({
      ...req.body,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const r3TestModeSchema = z.object({
  enabled: z.boolean(),
  acceleratedDurationSeconds: z.number().int().min(5).max(600),
  resetExistingWorkspaces: z.boolean().optional(),
}).strict();

adminRouter.post('/round3/bureau/test-mode', validateBody(r3TestModeSchema), async (req, res, next) => {
  try {
    const out = await configureAcceleratedTestMode({
      ...req.body,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round3/bureau/auto-close', async (_req, res, next) => {
  try {
    const count = await autoSubmitExpiredRound3Workspaces('DEADLINE_EXPIRED');
    res.json({ ok: true, autoSubmittedCount: count });
  } catch (err) {
    next(err);
  }
});

const r3ResetSessionSchema = z.object({
  reopenActive: z.boolean().optional(),
}).strict();

adminRouter.post('/round3/bureau/reset-session', validateBody(r3ResetSessionSchema), async (req, res, next) => {
  try {
    const out = await resetRound3Session({
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
      reopenActive: req.body?.reopenActive ?? true,
    });
    res.json({ ok: true, cms: out });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/round3/bureau/cms/preview', async (_req, res, next) => {
  try {
    const preview = await getOperationFalseHorizonDraftPreview();
    res.json(preview);
  } catch (err) {
    next(err);
  }
});

const r3StoryDraftSchema = z.object({
  draftDocument: z.object({
    story: z.any(),
    characters: z.array(z.any()),
    dialogues: z.record(z.string(), z.array(z.any())),
    masterTimeline: z.array(z.any()),
    case1JudgeRubric: z.any(),
    privateAnswerKeyMeta: z.record(z.string(), z.any()),
  }),
}).strict();

adminRouter.put('/round3/bureau/cms/story', validateBody(r3StoryDraftSchema), async (req, res, next) => {
  try {
    const out = await updateOperationFalseHorizonDraft({
      draftDocument: req.body.draftDocument,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const r3CasePatchSchema = z.object({
  title: z.string().min(2).max(160).optional(),
  category: z.string().min(2).max(80).optional(),
  suggestedSeconds: z.number().int().min(5).max(1800).optional(),
  briefing: z.string().min(4).max(3000).optional(),
  objective: z.string().min(4).max(1200).optional(),
  publicRubric: z.array(z.any()).optional(),
  answerKey: z.record(z.string(), z.any()).optional(),
  isActive: z.boolean().optional(),
}).strict();

adminRouter.put('/round3/bureau/cms/cases/:caseNumber', validateBody(r3CasePatchSchema), async (req, res, next) => {
  try {
    const caseNumber = Number(req.params.caseNumber);
    if (!Number.isInteger(caseNumber) || caseNumber < 1 || caseNumber > 4) {
      return res.status(400).json({ error: 'INVALID_CASE_NUMBER', message: 'Case number must be 1 through 4.' });
    }
    const updated = await updateRound3BureauCase({
      caseNumber,
      ...req.body,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
    });
    res.json({ caseRow: updated });
  } catch (err) {
    next(err);
  }
});

const r3EvidencePatchSchema = z.object({
  title: z.string().min(2).max(200).optional(),
  subtitle: z.string().max(300).optional(),
  contentBody: z.string().min(2).max(3000).optional(),
  metadata: z.record(z.string(), z.any()).optional(),
  displayOrder: z.number().int().min(1).max(100).optional(),
  isActive: z.boolean().optional(),
}).strict();

adminRouter.put('/round3/bureau/cms/evidence/:evidenceCode', validateBody(r3EvidencePatchSchema), async (req, res, next) => {
  try {
    const code = String(req.params.evidenceCode || '').trim();
    if (!code) return res.status(400).json({ error: 'INVALID_EVIDENCE_CODE' });
    const updated = await updateRound3BureauEvidence({
      evidenceCode: code,
      ...req.body,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
    });
    res.json({ evidence: updated });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round3/bureau/cms/media/:assetKey/replace', upload.single('file'), async (req, res, next) => {
  try {
    const assetKey = String(req.params.assetKey || '').trim();
    if (!assetKey) return res.status(400).json({ error: 'INVALID_ASSET_KEY' });
    const updated = await replaceRound3MediaAsset({
      assetKey,
      fileBuffer: req.file?.buffer,
      mimeType: req.file?.mimetype,
      filename: req.file?.originalname,
      title: typeof req.body.title === 'string' && req.body.title.trim() ? req.body.title.trim() : undefined,
      description: typeof req.body.description === 'string' && req.body.description.trim() ? req.body.description.trim() : undefined,
      authenticityStatus:
        typeof req.body.authenticityStatus === 'string' && req.body.authenticityStatus.trim()
          ? req.body.authenticityStatus.trim()
          : undefined,
      participantVisible:
        typeof req.body.participantVisible === 'string'
          ? req.body.participantVisible === 'true'
          : undefined,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
    });
    res.json({ asset: updated });
  } catch (err) {
    next(err);
  }
});

const r3PublishSchema = z.object({
  changeSummary: z.string().max(300).optional(),
}).strict();

adminRouter.post('/round3/bureau/cms/publish', validateBody(r3PublishSchema), async (req, res, next) => {
  try {
    const out = await publishOperationFalseHorizonCms({
      changeSummary: req.body?.changeSummary,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const r3RestoreVersionSchema = z.object({
  alsoPublish: z.boolean().optional(),
}).strict();

adminRouter.post('/round3/bureau/cms/versions/:versionId/restore', validateBody(r3RestoreVersionSchema), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.versionId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_VERSION_ID' });
    const out = await restoreOperationFalseHorizonVersion({
      versionId: idCheck.data,
      alsoPublish: req.body?.alsoPublish ?? false,
      actorUserId: req.auth!.userId,
      actorRole: req.auth!.role,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/round3/cms', async (_req, res, next) => {
  try {
    const dossiers = await pool.query(`SELECT * FROM r3_dossiers ORDER BY display_order ASC`);
    const images = await pool.query(
      `SELECT i.*, k.correct_classification, k.anomaly_category, k.canonical_description,
              k.accepted_keywords_json, k.max_classification_pts, k.max_anomaly_pts, k.max_explanation_pts
         FROM r3_images i
         LEFT JOIN r3_answer_keys k ON k.image_id = i.id
        ORDER BY i.display_order ASC`
    );
    res.json({ dossiers: dossiers.rows, images: images.rows });
  } catch (err) {
    next(err);
  }
});

const r3DossierSchema = z.object({
  code: z.string().min(2).max(24),
  title: z.string().min(2).max(100),
  difficultyLabel: z.enum(['MODERATE', 'HARD', 'EXPERT']),
  displayOrder: z.number().int().min(1).max(20),
  isFinalMission: z.boolean().optional(),
}).strict();

adminRouter.post('/round3/dossiers', validateBody(r3DossierSchema), async (req, res, next) => {
  try {
    const { code, title, difficultyLabel, displayOrder, isFinalMission } = req.body;
    const ins = await pool.query(
      `INSERT INTO r3_dossiers (code, title, difficulty_label, display_order, is_final_mission)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [code, title, difficultyLabel, displayOrder, Boolean(isFinalMission)]
    );
    invalidateSnapshotCache();
    res.status(201).json({ dossier: ins.rows[0] });
  } catch (err) {
    next(err);
  }
});

const r3ImageSchema = z.object({
  dossierId: z.string().uuid(),
  displayCode: z.string().min(2).max(24),
  competitionAssetId: z.string().uuid(),
  displayOrder: z.number().int().min(1).max(100),
  requiresExplanation: z.boolean().optional(),
  correctClassification: z.enum(['AUTHENTIC', 'COMPROMISED']),
  anomalyCategory: z.string().max(48).nullable().optional(),
  canonicalDescription: z.string().max(1000).nullable().optional(),
  acceptedKeywords: z.array(z.array(z.string())).optional(),
  maxClassificationPts: z.number().min(0).max(100).optional(),
  maxAnomalyPts: z.number().min(0).max(100).optional(),
  maxExplanationPts: z.number().min(0).max(100).optional(),
  originalRefAssetId: z.string().uuid().nullable().optional(),
  highlightOverlayId: z.string().uuid().nullable().optional(),
}).strict();

adminRouter.post('/round3/images', validateBody(r3ImageSchema), async (req, res, next) => {
  try {
    const {
      dossierId, displayCode, competitionAssetId, displayOrder, requiresExplanation,
      correctClassification, anomalyCategory, canonicalDescription, acceptedKeywords,
      maxClassificationPts, maxAnomalyPts, maxExplanationPts, originalRefAssetId, highlightOverlayId,
    } = req.body;
    const imgRes = await pool.query(
      `INSERT INTO r3_images (dossier_id, display_code, competition_asset_id, display_order, requires_explanation)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [dossierId, displayCode, competitionAssetId, displayOrder, Boolean(requiresExplanation)]
    );
    const img = imgRes.rows[0];
    await pool.query(
      `INSERT INTO r3_answer_keys
        (image_id, correct_classification, anomaly_category, canonical_description, accepted_keywords_json,
         original_ref_asset_id, highlight_overlay_id, max_classification_pts, max_anomaly_pts, max_explanation_pts, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        img.id, correctClassification, anomalyCategory ?? null, canonicalDescription ?? null,
        JSON.stringify(acceptedKeywords ?? []), originalRefAssetId ?? null, highlightOverlayId ?? null,
        maxClassificationPts ?? 4, maxAnomalyPts ?? 0, maxExplanationPts ?? 0, req.auth!.userId,
      ]
    );
    invalidateSnapshotCache();
    res.status(201).json({ image: img });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round3/restore-default-archive', async (_req, res, next) => {
  try {
    const result = await ensureDefaultRound3DossierArchive(true);
    invalidateSnapshotCache();
    res.json({ ok: true, ...result });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round3/score-auto', async (req, res, next) => {
  try {
    const out = await scoreRound3Auto(req.auth!.userId);
    sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 3 });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/round3/reveal-package', async (_req, res, next) => {
  try {
    const items = await getRound3CinematicRevealPackage();
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round3/dossiers/:id', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_DOSSIER_ID' });
    await pool.query(`DELETE FROM r3_answers WHERE image_id IN (SELECT id FROM r3_images WHERE dossier_id = $1)`, [idCheck.data]);
    const del = await pool.query(`DELETE FROM r3_dossiers WHERE id = $1 RETURNING id`, [idCheck.data]);
    if (del.rows.length === 0) return res.status(404).json({ error: 'DOSSIER_NOT_FOUND' });
    invalidateSnapshotCache();
    clearMediaCache();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round3/images/:id', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_IMAGE_ID' });
    await pool.query(`DELETE FROM r3_answers WHERE image_id = $1`, [idCheck.data]);
    const del = await pool.query(`DELETE FROM r3_images WHERE id = $1 RETURNING id`, [idCheck.data]);
    if (del.rows.length === 0) return res.status(404).json({ error: 'IMAGE_NOT_FOUND' });
    invalidateSnapshotCache();
    clearMediaCache();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 8. Round 4 Villain Forge Operations
adminRouter.post('/round4/pitches/:id/open-voting', async (req, res, next) => {
  try {
    const pitch = await openPitchVoting(req.params.id, Number(req.body.votingSeconds ?? 45), req.auth!.userId);
    res.json({ pitch });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round4/pitches/:id/forge', async (req, res, next) => {
  try {
    const pitch = await forgeVillainForPitch(req.params.id, req.auth!.userId);
    res.json({ pitch });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round4/pitches/:id/doom-plus-one', async (req, res, next) => {
  try {
    const out = await applyDoomPlusOneTwist(req.params.id, req.auth!.userId);
    res.json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round4/pitches/:id/approve', async (req, res, next) => {
  try {
    const check = await pool.query(`SELECT villain_name FROM r4_pitches WHERE id = $1`, [req.params.id]);
    if (check.rows.length === 0) return res.status(404).json({ error: 'PITCH_NOT_FOUND' });
    if (!check.rows[0].villain_name) {
      return res.status(409).json({ error: 'VILLAIN_NOT_FORGED', message: 'Click "Forge Villain" before approving reveal.' });
    }
    const upd = await pool.query(
      `UPDATE r4_pitches SET admin_approved = TRUE, pitch_status = 'REVEALED', updated_at = NOW() WHERE id = $1 RETURNING *`,
      [req.params.id]
    );
    invalidateSnapshotCache();
    const snapshot = await getPublicEventSnapshot();
    sseHub.broadcastPublicState({ type: 'R4_VILLAIN_APPROVED', pitch: upd.rows[0], snapshot });
    res.json({ pitch: upd.rows[0] });
  } catch (err) {
    next(err);
  }
});

// Round 4 Villain Assignment System (Team Count Detection, Portraits, Mapping & Reveal)
adminRouter.get('/round4/villains', async (_req, res, next) => {
  try {
    const overview = await getRound4VillainAdminOverview();
    res.json(overview);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round4/villains/portraits', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'FILE_REQUIRED', message: 'Portrait image file is required.' });
    const replacePortraitId =
      typeof req.body.replacePortraitId === 'string' && req.body.replacePortraitId.trim()
        ? req.body.replacePortraitId.trim()
        : undefined;
    if (replacePortraitId && !z.string().uuid().safeParse(replacePortraitId).success) {
      return res.status(400).json({ error: 'INVALID_PORTRAIT_ID' });
    }
    const out = await uploadRound4VillainPortrait({
      fileBuffer: req.file.buffer,
      mimeType: req.file.mimetype,
      villainName: String(req.body.villainName ?? ''),
      villainTitle: typeof req.body.villainTitle === 'string' ? req.body.villainTitle : '',
      actorUserId: req.auth!.userId,
      replacePortraitId,
    });
    res.status(replacePortraitId ? 200 : 201).json(out);
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round4/villains/portraits/:portraitId', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.portraitId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_PORTRAIT_ID' });
    const overview = await deleteRound4VillainPortrait(idCheck.data, req.auth!.userId);
    res.json(overview);
  } catch (err) {
    next(err);
  }
});

const r4AssignSchema = z.object({
  mode: z.enum(['RANDOM', 'MANUAL']).default('RANDOM'),
  assignments: z
    .array(z.object({ teamId: z.string().uuid(), portraitId: z.string().uuid() }))
    .optional(),
  allowDuplicates: z.boolean().default(false),
  finalize: z.boolean().default(true),
}).strict();

adminRouter.post('/round4/villains/assign', validateBody(r4AssignSchema), async (req, res, next) => {
  try {
    const overview = await assignRound4VillainsToTeams({
      mode: req.body.mode,
      assignments: req.body.assignments,
      allowDuplicates: req.body.allowDuplicates,
      finalize: req.body.finalize,
      actorUserId: req.auth!.userId,
    });
    res.json(overview);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round4/villains/reopen', async (req, res, next) => {
  try {
    const overview = await reopenRound4VillainAssignments(req.auth!.userId);
    res.json(overview);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round4/villains/reveal', async (req, res, next) => {
  try {
    const overview = await revealRound4Villains(req.auth!.userId);
    res.json(overview);
  } catch (err) {
    next(err);
  }
});

// 9. Round 5 CMS & Doom Decrees
adminRouter.get('/round5/cms', async (_req, res, next) => {
  try {
    const gates = await pool.query(`SELECT * FROM r5_gates ORDER BY gate_number ASC`);
    const questions = await pool.query(`SELECT * FROM r5_questions ORDER BY gate_number ASC, display_order ASC`);
    const decrees = await pool.query(`SELECT * FROM r5_doom_decrees ORDER BY title ASC`);
    res.json({ gates: gates.rows, questions: questions.rows, decrees: decrees.rows });
  } catch (err) {
    next(err);
  }
});

const r5QuestionSchema = z.object({
  gateNumber: z.number().int().min(1).max(5),
  displayOrder: z.number().int().min(1).max(50),
  promptText: z.string().min(3).max(1000),
  mediaAssetId: z.string().uuid().nullable().optional(),
  options: z.array(z.object({ id: z.string(), label: z.string() })).nullable().optional(),
  correctAnswer: z.union([z.string().min(1), z.array(z.string().min(1))]),
  acceptedAliases: z.array(z.string()).optional(),
  vaultClueReward: z.string().max(64).nullable().optional(),
}).strict();

adminRouter.post('/round5/questions', validateBody(r5QuestionSchema), async (req, res, next) => {
  try {
    const { gateNumber, displayOrder, promptText, mediaAssetId, options, correctAnswer, acceptedAliases, vaultClueReward } = req.body;
    const ins = await pool.query(
      `INSERT INTO r5_questions
        (gate_number, display_order, prompt_text, media_asset_id, options_json, correct_answer_json, accepted_aliases_json, vault_clue_reward)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        gateNumber, displayOrder, promptText, mediaAssetId ?? null,
        options ? JSON.stringify(options) : null,
        JSON.stringify(correctAnswer),
        JSON.stringify(acceptedAliases ?? []),
        vaultClueReward ?? null,
      ]
    );
    invalidateSnapshotCache();
    res.status(201).json({ question: ins.rows[0] });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round5/decrees/:id/activate', async (req, res, next) => {
  try {
    const decree = await activateDoomDecree(req.params.id, req.auth!.userId);
    res.json({ decree });
  } catch (err) {
    next(err);
  }
});

adminRouter.delete('/round5/questions/:id', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.id);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_QUESTION_ID' });
    const del = await pool.query(`DELETE FROM r5_questions WHERE id = $1 RETURNING id`, [idCheck.data]);
    if (del.rows.length === 0) return res.status(404).json({ error: 'QUESTION_NOT_FOUND' });
    invalidateSnapshotCache();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 9b. Round 5 Overhaul Narrative CMS, Pre-Publish Validator & Accelerated Simulation
adminRouter.get('/round5/overhaul/cms', async (_req, res, next) => {
  try {
    const data = await getRound5AdminCmsBundle();
    res.json(data);
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/round5/overhaul/validate', async (_req, res, next) => {
  try {
    const validation = await validateRound5NarrativeIntegrity();
    res.json({ validation });
  } catch (err) {
    next(err);
  }
});

const r5PolicySchema = z.object({
  durationSeconds: z.number().int().min(30).max(7200).optional(),
  freeAttemptsBeforeCooldown: z.number().int().min(0).max(10).optional(),
  bypassAttemptThreshold: z.number().int().min(1).max(25).optional(),
  bypassTimeThresholdSeconds: z.number().int().min(5).max(3600).optional(),
  escalationCooldownsSeconds: z.array(z.number().int().min(1).max(300)).min(1).max(5).optional(),
  checkpointLockoutsEnabled: z.boolean().optional(),
  aiTutorEnabled: z.boolean().optional(),
}).strict();

adminRouter.patch('/round5/overhaul/policy', validateBody(r5PolicySchema), async (req, res, next) => {
  try {
    const check = await validateRound5NarrativeIntegrity();
    if (!check.valid) {
      return res.status(400).json({ error: 'NARRATIVE_INTEGRITY_FAILED', validation: check });
    }
    const patchCfg: Record<string, unknown> = {};
    if (req.body.durationSeconds !== undefined) patchCfg.duration_seconds = req.body.durationSeconds;
    if (req.body.freeAttemptsBeforeCooldown !== undefined) patchCfg.free_attempts_before_cooldown = req.body.freeAttemptsBeforeCooldown;
    if (req.body.bypassAttemptThreshold !== undefined) patchCfg.bypass_attempt_threshold = req.body.bypassAttemptThreshold;
    if (req.body.bypassTimeThresholdSeconds !== undefined) patchCfg.bypass_time_threshold_seconds = req.body.bypassTimeThresholdSeconds;
    if (req.body.escalationCooldownsSeconds !== undefined) patchCfg.escalation_cooldowns_seconds = req.body.escalationCooldownsSeconds;
    if (req.body.checkpointLockoutsEnabled !== undefined) patchCfg.checkpoint_lockouts_enabled = req.body.checkpointLockoutsEnabled;
    if (req.body.aiTutorEnabled !== undefined) patchCfg.ai_tutor_enabled = req.body.aiTutorEnabled;

    const upd = await pool.query(
      `UPDATE rounds
          SET config_json = COALESCE(config_json, '{}'::jsonb) || $1::jsonb,
              updated_at = NOW()
        WHERE id = 5
        RETURNING *`,
      [JSON.stringify(patchCfg)]
    );
    invalidateSnapshotCache();
    res.json({ round: upd.rows[0], validation: check });
  } catch (err) {
    next(err);
  }
});

const r5GateUpdateSchema = z.object({
  title: z.string().min(2).max(80).optional(),
  chapterSubtitle: z.string().min(2).max(120).optional(),
  storyIntro: z.string().min(10).max(2000).optional(),
  survivorsAfterGate: z.number().int().min(1).max(100).nullable().optional(),
}).strict();

adminRouter.patch('/round5/gates/:gateNumber', validateBody(r5GateUpdateSchema), async (req, res, next) => {
  try {
    const gateNum = Number(req.params.gateNumber);
    if (!Number.isInteger(gateNum) || gateNum < 1 || gateNum > 5) {
      return res.status(400).json({ error: 'INVALID_GATE_NUMBER' });
    }
    const upd = await pool.query(
      `UPDATE r5_gates
          SET title = COALESCE($2, title),
              chapter_subtitle = COALESCE($3, chapter_subtitle),
              story_intro = COALESCE($4, story_intro),
              survivors_after_gate = CASE WHEN $5::boolean THEN $6::int ELSE survivors_after_gate END
        WHERE gate_number = $1
        RETURNING *`,
      [
        gateNum,
        req.body.title ?? null,
        req.body.chapterSubtitle ?? null,
        req.body.storyIntro ?? null,
        req.body.survivorsAfterGate !== undefined,
        req.body.survivorsAfterGate ?? null,
      ]
    );
    invalidateSnapshotCache();
    res.json({ gate: upd.rows[0] });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch(
  '/round5/overhaul/questions/:gateNumber',
  validateBody(
    z.object({
      questionId: z.string().uuid().optional(),
      promptText: z.string().min(5).max(3000).optional(),
      correctAnswer: z.string().min(1).max(300).optional(),
      acceptedAliases: z.array(z.string().min(1).max(160)).max(20).optional(),
      unlockedClueText: z.string().max(1500).optional(),
      hintText: z.string().max(1000).optional(),
    }).strict()
  ),
  async (req, res, next) => {
    try {
      const gateNum = Number(req.params.gateNumber);
      if (!Number.isInteger(gateNum) || gateNum < 1 || gateNum > 5) {
        return res.status(400).json({ error: 'INVALID_GATE_NUMBER' });
      }
      if (gateNum === 3 && req.body.correctAnswer !== undefined) {
        const cleanDigits = req.body.correctAnswer.replace(/[^0-9]/g, '');
        if (cleanDigits.length !== 6) {
          return res.status(422).json({
            error: 'INVALID_KEYPAD_CODE',
            message: 'Gate 3 Sound of the Multiverse requires an exact 6-digit numeric code.',
          });
        }
      }
      const qRes = req.body.questionId
        ? await pool.query(`SELECT id FROM r5_questions WHERE id = $1 AND gate_number = $2`, [req.body.questionId, gateNum])
        : await pool.query(
            `SELECT id FROM r5_questions WHERE gate_number = $1 AND COALESCE(question_role, 'CORE') = 'CORE' AND is_active = TRUE ORDER BY display_order ASC LIMIT 1`,
            [gateNum]
          );
      if (qRes.rows.length === 0) return res.status(404).json({ error: 'QUESTION_NOT_FOUND' });
      const qId = qRes.rows[0].id;
      const upd = await pool.query(
        `UPDATE r5_questions
            SET prompt_text = COALESCE($2, prompt_text),
                correct_answer_json = CASE WHEN $3::boolean THEN to_jsonb($4::text) ELSE correct_answer_json END,
                accepted_aliases_json = CASE WHEN $5::boolean THEN $6::jsonb ELSE accepted_aliases_json END,
                unlocked_clue_text = COALESCE($7, unlocked_clue_text),
                hint_text = COALESCE($8, hint_text)
          WHERE id = $1
          RETURNING *`,
        [
          qId,
          req.body.promptText ?? null,
          req.body.correctAnswer !== undefined,
          req.body.correctAnswer !== undefined
            ? gateNum === 3
              ? req.body.correctAnswer.replace(/[^0-9]/g, '').slice(0, 6)
              : req.body.correctAnswer.trim()
            : '',
          req.body.acceptedAliases !== undefined,
          JSON.stringify(req.body.acceptedAliases ?? []),
          req.body.unlockedClueText ?? null,
          req.body.hintText ?? null,
        ]
      );
      const { invalidateRound5MediaCache } = await import('../services/round5MediaAssets');
      invalidateRound5MediaCache();
      invalidateSnapshotCache();
      res.json({ question: upd.rows[0] });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.put(
  '/round5/overhaul/characters',
  validateBody(
    z.object({
      characters: z.array(z.object({ id: z.string().min(1).max(64), name: z.string().min(2).max(120) })).min(2).max(12),
      culpritCharacterId: z.string().min(1).max(64).optional(),
    }).strict()
  ),
  async (req, res, next) => {
    try {
      const cleanChars = req.body.characters.map((c: { id: string; name: string }) => ({ id: c.id.trim(), name: c.name.trim() }));
      await pool.query(
        `UPDATE r5_narrative_versions
            SET characters_json = $1::jsonb
          WHERE version_number = (SELECT MAX(version_number) FROM r5_narrative_versions)`,
        [JSON.stringify(cleanChars)]
      );
      if (req.body.culpritCharacterId) {
        const chosen = cleanChars.find((c: { id: string; name: string }) => c.id === req.body.culpritCharacterId);
        if (!chosen) {
          return res.status(422).json({ error: 'INVALID_CULPRIT_ID', message: 'Culprit ID must exist in characters roster.' });
        }
        await pool.query(
          `UPDATE r5_questions
              SET correct_answer_json = to_jsonb($1::text),
                  accepted_aliases_json = $2::jsonb
            WHERE gate_number = 5 AND COALESCE(question_role, 'CORE') = 'CORE' AND is_active = TRUE`,
          [chosen.id, JSON.stringify([chosen.id, chosen.name])]
        );
      }
      invalidateSnapshotCache();
      res.json({ ok: true, characters: cleanChars });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post('/round5/overhaul/recap-toggle', validateBody(z.object({ released: z.boolean() }).strict()), async (req, res, next) => {
  try {
    const round = await toggleRound5PostGameRecap(req.body.released, req.auth!.userId);
    res.json({ round });
  } catch (err) {
    next(err);
  }
});

adminRouter.post(
  '/round5/overhaul/test-clock',
  validateBody(
    z.object({
      multiplier: z.number().min(1).max(360),
      durationSeconds: z.number().int().min(15).max(3600).optional(),
      bypassTimeThresholdSeconds: z.number().int().min(2).max(1800).optional(),
    }).strict()
  ),
  async (req, res, next) => {
    try {
      const round = await setRound5TestClockMultiplier({
        ...req.body,
        actorUserId: req.auth!.userId,
      });
      res.json({ round });
    } catch (err) {
      next(err);
    }
  }
);

adminRouter.post('/round5/overhaul/finalize-expired', async (_req, res, next) => {
  try {
    const finalizedCount = await autoFinalizeExpiredRound5Runs('ADMIN_MANUAL_SWEEP');
    res.json({ finalizedCount });
  } catch (err) {
    next(err);
  }
});

// 10. Official JSON/CSV Export
adminRouter.get('/export/round/:roundId', async (req, res, next) => {
  try {
    const board = await getRoundLeaderboard(Number(req.params.roundId), true);
    res.json({ exportedAt: new Date().toISOString(), roundId: Number(req.params.roundId), standings: board.standings });
  } catch (err) {
    next(err);
  }
});
