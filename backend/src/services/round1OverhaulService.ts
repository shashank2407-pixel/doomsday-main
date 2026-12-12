import crypto from 'crypto';
import { env } from '../config/env';
import { DbQueryable, pool, withTransaction } from '../db/pool';
import { clearSessionCache } from '../middleware/authMiddleware';
import { writeAuditLog } from './shared/auditService';
import {
  DEFAULT_CLOUDFLARE_IMAGE_MODEL,
  generateImageWithCloudflareWorkersAi,
  resolveCloudflareCredentials,
} from './shared/cloudflareImageService';
import {
  DEFAULT_COMPATIBLE_IMAGE_MODELS,
  DEFAULT_COMPATIBLE_TEXT_MODELS,
  getDecryptedParticipantGeminiContext,
  ModelPolicyMode,
  Round1ImageProviderMode,
} from './shared/geminiOnboardingService';
import { notifyLeaderboardUpdate } from './shared/scoringService';
import { sseHub } from './shared/sseHubService';
import {
  assertRoundActiveAndUnpaused,
  computeRound1Schedule,
  getPublicEventSnapshot,
  invalidateSnapshotCache,
  Round1SlotRow,
} from './shared/stateMachineService';
import { assignBlindAliasesForRound1 } from './round1Service';
import { ingestRound1GeneratedImage } from './round1MediaService';
import {
  analyzeRound1ExceptionalSubmission,
  chatRound1AssistantWithGemini,
  generateRound1ImageWithGemini,
} from './round1AiService';

export interface RubricDimensionConfig {
  key: 'subject' | 'composition' | 'spatial' | 'color_lighting' | 'background' | 'fine_details';
  label: string;
  description: string;
  maxPoints: number;
}

export const DEFAULT_R1_RUBRIC_DIMENSIONS: RubricDimensionConfig[] = [
  { key: 'subject', label: 'Subject & Challenge Interpretation', description: 'Core subjects, actions, concepts & brief fidelity', maxPoints: 25 },
  { key: 'composition', label: 'Composition & Visual Layout', description: 'Focal balance, framing, hierarchy & flow', maxPoints: 20 },
  { key: 'spatial', label: 'Spatial Depth & Creativity', description: 'Originality, perspective, scale & imaginative layout', maxPoints: 20 },
  { key: 'color_lighting', label: 'Color & Lighting Execution', description: 'Mood, atmosphere, highlights & chromatic harmony', maxPoints: 15 },
  { key: 'background', label: 'Environment & Background Coherence', description: 'Setting consistency and world-building cohesion', maxPoints: 10 },
  { key: 'fine_details', label: 'Detail Fidelity & Craft', description: 'Textures, props, clarity & technical polish', maxPoints: 10 },
];

export interface ParsedRound1Config {
  slotCount: number;
  slotDurationSeconds: number;
  durationSeconds: number;
  maxGenerationsPerSlot: number;
  maxGenerations: number | null; // Strictly null unless Admin configured in CMS (default 6*3=18)
  imageProvider: Round1ImageProviderMode;
  cloudflareImageModel: string;
  requiredTextModel: string;
  textModelMode: ModelPolicyMode;
  allowedTextModels: string[];
  requiredImageModel: string;
  imageModelMode: ModelPolicyMode;
  allowedImageModels: string[];
  aiAssistantEnabled: boolean;
  bonusPointsEnabled: boolean;
  maxBonusPoints: number;
  firstFinisherEnabled: boolean;
  submissionLocked: boolean;
  blindJudging: boolean;
  minPromptChars: number;
  maxPromptChars: number;
  rubricDimensions: RubricDimensionConfig[];
}

export function parseRound1Config(rawConfig: any): ParsedRound1Config {
  const cfg = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const slotCount = Math.min(6, Math.max(1, Number(cfg.slot_count ?? cfg.slotCount ?? 6) || 6));
  const slotDurationSeconds = Math.max(10, Number(cfg.slot_duration_seconds ?? cfg.slotDurationSeconds ?? 300) || 300);
  const maxGenerationsPerSlot = Math.max(
    1,
    Math.min(20, Number(cfg.max_generations_per_slot ?? cfg.maxGenerationsPerSlot ?? 3) || 3)
  );
  const durationSeconds = Math.max(
    slotCount * slotDurationSeconds,
    Number(cfg.duration_seconds ?? cfg.durationSeconds ?? slotCount * slotDurationSeconds) || slotCount * slotDurationSeconds
  );
  const hasExplicitNullMax = cfg.max_generations === null || cfg.maxGenerations === null;
  const rawMaxGen = cfg.max_generations ?? cfg.maxGenerations;
  const maxGenerations = hasExplicitNullMax
    ? null
    : typeof rawMaxGen === 'number' && Number.isInteger(rawMaxGen) && rawMaxGen > 0
    ? rawMaxGen
    : slotCount * maxGenerationsPerSlot;

  const rawProvider = String(cfg.image_provider ?? cfg.imageProvider ?? '').trim().toLowerCase();
  const imageProvider: Round1ImageProviderMode =
    rawProvider === 'cloudflare' || rawProvider === 'gemini' || rawProvider === 'auto'
      ? (rawProvider as Round1ImageProviderMode)
      : env.IMAGE_AI_PROVIDER === 'cloudflare'
      ? 'cloudflare'
      : 'gemini';

  const rawCfModel = cfg.cloudflare_image_model ?? cfg.cloudflareImageModel;
  const cloudflareImageModel =
    typeof rawCfModel === 'string' && rawCfModel.trim().length > 0 ? rawCfModel.trim() : DEFAULT_CLOUDFLARE_IMAGE_MODEL;

  const rawTextModel = cfg.required_text_model ?? cfg.requiredTextModel;
  const requiredTextModel =
    typeof rawTextModel === 'string' && rawTextModel.trim().length > 0 ? rawTextModel.trim() : env.GEMINI_MODEL;
  const textModelMode: ModelPolicyMode =
    String(cfg.text_model_mode ?? cfg.textModelMode ?? 'COMPATIBLE').toUpperCase() === 'STRICT' ? 'STRICT' : 'COMPATIBLE';
  const allowedTextModels =
    textModelMode === 'STRICT'
      ? [requiredTextModel]
      : Array.from(new Set([requiredTextModel, ...DEFAULT_COMPATIBLE_TEXT_MODELS]));

  const rawModel = cfg.required_image_model ?? cfg.requiredImageModel;
  const requiredImageModel =
    typeof rawModel === 'string' && rawModel.trim().length > 0 ? rawModel.trim() : env.GEMINI_IMAGE_MODEL;
  const imageModelMode: ModelPolicyMode =
    String(cfg.image_model_mode ?? cfg.imageModelMode ?? 'COMPATIBLE').toUpperCase() === 'STRICT' ? 'STRICT' : 'COMPATIBLE';
  const allowedImageModels =
    imageModelMode === 'STRICT'
      ? [requiredImageModel]
      : Array.from(new Set([requiredImageModel, ...DEFAULT_COMPATIBLE_IMAGE_MODELS]));

  const aiAssistantEnabled =
    typeof cfg.ai_assistant_enabled === 'boolean'
      ? cfg.ai_assistant_enabled
      : typeof cfg.aiAssistantEnabled === 'boolean'
      ? cfg.aiAssistantEnabled
      : true;

  const bonusPointsEnabled =
    typeof cfg.bonus_points_enabled === 'boolean'
      ? cfg.bonus_points_enabled
      : typeof cfg.bonusPointsEnabled === 'boolean'
      ? cfg.bonusPointsEnabled
      : false;

  const rawMaxBonus = Number(cfg.max_bonus_points ?? cfg.maxBonusPoints ?? 10);
  const maxBonusPoints = Number.isFinite(rawMaxBonus) && rawMaxBonus >= 1 && rawMaxBonus <= 50 ? rawMaxBonus : 10;

  const firstFinisherEnabled =
    typeof cfg.first_finisher_enabled === 'boolean'
      ? cfg.first_finisher_enabled
      : typeof cfg.firstFinisherEnabled === 'boolean'
      ? cfg.firstFinisherEnabled
      : true;

  const submissionLocked = Boolean(cfg.submission_locked ?? cfg.submissionLocked ?? false);

  const blindJudging =
    typeof cfg.blind_judging === 'boolean'
      ? cfg.blind_judging
      : typeof cfg.blindJudging === 'boolean'
      ? cfg.blindJudging
      : true;

  const minPromptChars = Math.max(1, Number(cfg.min_prompt_chars ?? 10) || 10);
  const maxPromptChars = Math.max(minPromptChars, Number(cfg.max_prompt_chars ?? 8000) || 8000);

  const rubricDimensions =
    Array.isArray(cfg.rubric_dimensions) && cfg.rubric_dimensions.length === 6
      ? cfg.rubric_dimensions
      : DEFAULT_R1_RUBRIC_DIMENSIONS;

  return {
    slotCount,
    slotDurationSeconds,
    durationSeconds,
    maxGenerationsPerSlot,
    maxGenerations,
    imageProvider,
    cloudflareImageModel,
    requiredTextModel,
    textModelMode,
    allowedTextModels,
    requiredImageModel,
    imageModelMode,
    allowedImageModels,
    aiAssistantEnabled,
    bonusPointsEnabled,
    maxBonusPoints,
    firstFinisherEnabled,
    submissionLocked,
    blindJudging,
    minPromptChars,
    maxPromptChars,
    rubricDimensions,
  };
}

async function getOrCreateSession(client: DbQueryable, teamId: string, userId: string, allowance: number | null) {
  await client.query(
    `INSERT INTO r1_generation_sessions (round_id, team_id, initiated_by_user_id, allowance_snapshot)
     VALUES (1, $1, $2, $3)
     ON CONFLICT (round_id, team_id) DO UPDATE
       SET allowance_snapshot = COALESCE($3, r1_generation_sessions.allowance_snapshot)`,
    [teamId, userId, allowance]
  );

  // Release stale in-flight reservations older than 90s (crash recovery)
  const staleRes = await client.query<{ id: string }>(
    `UPDATE r1_generations
        SET status = 'FAILED',
            error_code = 'STALE_RESERVATION_RECOVERED',
            error_message = 'Generation timed out unexpectedly; credit was automatically returned.',
            completed_at = NOW()
      WHERE team_id = $1
        AND status = 'RESERVED'
        AND created_at < NOW() - INTERVAL '90 seconds'
      RETURNING id`,
    [teamId]
  );
  if (staleRes.rows.length > 0) {
    await client.query(
      `UPDATE r1_generation_sessions
          SET reserved_generations = GREATEST(0, reserved_generations - $2),
              failed_generations = failed_generations + $2,
              updated_at = NOW()
        WHERE round_id = 1 AND team_id = $1`,
      [teamId, staleRes.rows.length]
    );
  }

  const res = await client.query(`SELECT * FROM r1_generation_sessions WHERE round_id = 1 AND team_id = $1 FOR UPDATE`, [
    teamId,
  ]);
  return res.rows[0];
}

const MAX_CONCURRENT_IMAGE_API = Math.max(4, Math.min(24, Number(process.env.R1_IMAGE_CONCURRENCY || 12)));
let activeImageCalls = 0;
const imageQueue: Array<() => void> = [];

async function withImageProviderSemaphore<T>(fn: () => Promise<T>): Promise<T> {
  if (activeImageCalls >= MAX_CONCURRENT_IMAGE_API) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = imageQueue.indexOf(wake);
        if (idx >= 0) imageQueue.splice(idx, 1);
        reject(Object.assign(new Error('Image generation queue is busy. Please retry in a few seconds.'), {
          statusCode: 503,
          code: 'IMAGE_QUEUE_TIMEOUT',
        }));
      }, 25_000);
      const wake = () => {
        clearTimeout(timer);
        resolve();
      };
      imageQueue.push(wake);
    });
  }
  activeImageCalls += 1;
  try {
    return await fn();
  } finally {
    activeImageCalls = Math.max(0, activeImageCalls - 1);
    const next = imageQueue.shift();
    if (next) next();
  }
}

async function runImageProviderWithThrottleAndRetry<T>(fn: () => Promise<T>): Promise<T> {
  return withImageProviderSemaphore(async () => {
    const maxAttempts = 3;
    const baseDelay = process.env.VITEST === 'true' ? 60 : 750;
    let lastErr: any = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (err: any) {
        lastErr = err;
        const code = String(err?.code || '');
        const status = Number(err?.statusCode || err?.status || 0);
        const transient =
          status === 429 ||
          status === 503 ||
          status === 502 ||
          status === 504 ||
          code === 'RATE_LIMITED' ||
          code === 'NETWORK_ERROR' ||
          code === 'PROVIDER_TIMEOUT';
        if (!transient || attempt >= maxAttempts) {
          throw err;
        }
        const jitter = Math.floor(Math.random() * baseDelay);
        await new Promise((r) => setTimeout(r, baseDelay * attempt + jitter));
      }
    }
    throw lastErr;
  });
}

async function fetchRound1Slots(db: DbQueryable): Promise<Round1SlotRow[]> {
  try {
    const res = await db.query<Round1SlotRow>(
      `SELECT slot_number, title, reference_asset_id, observation_seconds
         FROM r1_reference_slots
        ORDER BY slot_number ASC`
    );
    return res.rows;
  } catch {
    return [];
  }
}

export async function reconcileAllRound1SlotsWithClient(client: DbQueryable, finalizeAggregate = false) {
  const roundRes = await client.query(`SELECT * FROM rounds WHERE id = 1`);
  const roundRow = roundRes.rows[0];
  if (!roundRow) return { autoSavedCount: 0, lockedAggregateCount: 0, activeSlotNumber: 1 };

  const cfg = parseRound1Config(roundRow.config_json);
  const slotRows = await fetchRound1Slots(client);
  const schedule = computeRound1Schedule(roundRow, slotRows, Date.now());

  const eligibleMaxSlot =
    finalizeAggregate || schedule.allSlotsExpired
      ? cfg.slotCount
      : roundRow.status === 'ACTIVE'
      ? Math.max(0, schedule.activeSlotNumber - 1)
      : 0;

  let autoSavedCount = 0;
  let lockedAggregateCount = 0;

  if (eligibleMaxSlot >= 1) {
    const teamsRes = await client.query<{ team_id: string }>(
      `SELECT DISTINCT team_id FROM (
         SELECT team_id FROM r1_generations WHERE round_id = 1
         UNION
         SELECT team_id FROM r1_generation_sessions WHERE round_id = 1
       ) t`
    );

    for (const { team_id: teamId } of teamsRes.rows) {
      for (let slotNum = 1; slotNum <= eligibleMaxSlot; slotNum++) {
        const existingSlot = await client.query(
          `SELECT id FROM r1_slot_submissions WHERE team_id = $1 AND slot_number = $2`,
          [teamId, slotNum]
        );
        if (existingSlot.rows.length > 0) continue;

        const latestGenRes = await client.query(
          `SELECT id, full_asset_id, prompt_text
             FROM r1_generations
            WHERE team_id = $1 AND slot_number = $2 AND status = 'SUCCEEDED'
            ORDER BY generation_number DESC
            LIMIT 1`,
          [teamId, slotNum]
        );
        if (latestGenRes.rows.length > 0) {
          const gen = latestGenRes.rows[0];
          const ins = await client.query(
            `INSERT INTO r1_slot_submissions
               (round_id, team_id, slot_number, selected_generation_id, final_asset_id, prompt_text, status, auto_saved, submitted_at)
             VALUES (1, $1, $2, $3, $4, $5, 'AUTO_SAVED', TRUE, NOW())
             ON CONFLICT (team_id, slot_number) DO NOTHING`,
            [teamId, slotNum, gen.id, gen.full_asset_id, gen.prompt_text]
          );
          if ((ins.rowCount ?? 0) > 0) autoSavedCount += 1;
        } else if (finalizeAggregate || schedule.allSlotsExpired) {
          await client.query(
            `INSERT INTO r1_slot_submissions
               (round_id, team_id, slot_number, selected_generation_id, final_asset_id, prompt_text, status, auto_saved, submitted_at)
             VALUES (1, $1, $2, NULL, NULL, '', 'MISSING', FALSE, NOW())
             ON CONFLICT (team_id, slot_number) DO NOTHING`,
            [teamId, slotNum]
          );
        }
      }
    }
  }

  if (finalizeAggregate || (schedule.allSlotsExpired && roundRow.status === 'ACTIVE')) {
    const teamsWithSlots = await client.query<{ team_id: string }>(
      `SELECT DISTINCT team_id FROM r1_slot_submissions WHERE round_id = 1 AND status IN ('SUBMITTED', 'AUTO_SAVED')`
    );
    for (const { team_id: teamId } of teamsWithSlots.rows) {
      const existingSub = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM r1_submissions WHERE round_id = 1 AND team_id = $1`,
        [teamId]
      );
      if (existingSub.rows[0]?.status === 'LOCKED' || existingSub.rows[0]?.status === 'VOIDED') continue;

      const slotSubsRes = await client.query(
        `SELECT s.*, g.generation_number
           FROM r1_slot_submissions s
           LEFT JOIN r1_generations g ON g.id = s.selected_generation_id
          WHERE s.team_id = $1 AND s.status IN ('SUBMITTED', 'AUTO_SAVED')
          ORDER BY s.slot_number ASC`,
        [teamId]
      );
      if (slotSubsRes.rows.length === 0) continue;

      const primary = slotSubsRes.rows[0];
      const genStats = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM r1_generations WHERE team_id = $1 AND status = 'SUCCEEDED'`,
        [teamId]
      );
      const summaryPrompt = slotSubsRes.rows
        .map((r: any) => `[Slot ${r.slot_number}] ${String(r.prompt_text || '').trim()}`)
        .join('\n')
        .slice(0, 8000);
      const promptSha = crypto.createHash('sha256').update(summaryPrompt).digest('hex');

      const orderRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM r1_submissions WHERE round_id = 1 AND status = 'LOCKED'`
      );
      const submissionOrder = (orderRes.rows[0]?.cnt ?? 0) + 1;

      await client.query(
        `INSERT INTO r1_submissions
           (round_id, team_id, prompt_text, prompt_sha256, char_count, status, idempotency_key,
            submitted_at, selected_generation_id, final_asset_id, generation_number_used,
            generation_count_used, max_generations_allowance, submission_order, locked_at)
         VALUES (1, $1, $2, $3, $4, 'LOCKED', $5, NOW(), $6, $7, $8, $9, $10, $11, NOW())
         ON CONFLICT (round_id, team_id) DO UPDATE
           SET prompt_text = EXCLUDED.prompt_text,
               prompt_sha256 = EXCLUDED.prompt_sha256,
               char_count = EXCLUDED.char_count,
               status = 'LOCKED',
               selected_generation_id = EXCLUDED.selected_generation_id,
               final_asset_id = EXCLUDED.final_asset_id,
               generation_number_used = EXCLUDED.generation_number_used,
               generation_count_used = EXCLUDED.generation_count_used,
               max_generations_allowance = EXCLUDED.max_generations_allowance,
               submission_order = COALESCE(r1_submissions.submission_order, EXCLUDED.submission_order),
               locked_at = COALESCE(r1_submissions.locked_at, NOW())`,
        [
          teamId,
          summaryPrompt || 'Slot submission recorded',
          promptSha,
          summaryPrompt.length,
          `slots-auto-${teamId}`,
          primary.selected_generation_id ?? null,
          primary.final_asset_id ?? null,
          primary.generation_number ?? 1,
          Number(genStats.rows[0]?.cnt ?? 0),
          cfg.maxGenerations,
          submissionOrder,
        ]
      );
      await client.query(
        `UPDATE r1_generation_sessions SET workflow_status = 'LOCKED', locked_at = COALESCE(locked_at, NOW()), updated_at = NOW() WHERE team_id = $1`,
        [teamId]
      );
      lockedAggregateCount += 1;
    }
  }

  return { autoSavedCount, lockedAggregateCount, activeSlotNumber: schedule.activeSlotNumber };
}

let r1SweeperStarted = false;
let r1LastObservedSlot = 0;

export function startRound1SlotSweeper() {
  if (r1SweeperStarted) return;
  r1SweeperStarted = true;
  let busy = false;
  setInterval(() => {
    if (busy) return;
    busy = true;
    void (async () => {
      try {
        const roundCheck = await pool.query(`SELECT status FROM rounds WHERE id = 1`);
        if (roundCheck.rows[0]?.status !== 'ACTIVE') {
          r1LastObservedSlot = 0;
          return;
        }
        const out = await withTransaction((client) => reconcileAllRound1SlotsWithClient(client, false));
        const slotChanged = r1LastObservedSlot !== 0 && r1LastObservedSlot !== out.activeSlotNumber;
        r1LastObservedSlot = out.activeSlotNumber;
        if (slotChanged || out.autoSavedCount > 0 || out.lockedAggregateCount > 0) {
          invalidateSnapshotCache();
          const snapshot = await getPublicEventSnapshot();
          sseHub.broadcastPublicState(snapshot);
          sseHub.emit('event:auth', 'state_update', {
            type: 'R1_SLOT_ADVANCED',
            roundId: 1,
            activeSlotNumber: out.activeSlotNumber,
          });
        }
      } catch {
        // non-fatal background tick
      } finally {
        busy = false;
      }
    })();
  }, 5000).unref();
}

export async function getRound1Workspace(params: {
  teamId: string;
  userId: string;
  page?: number;
  pageSize?: number;
  slotNumber?: number;
}) {
  const page = Math.max(1, Number(params.page || 1));
  const pageSize = Math.min(36, Math.max(4, Number(params.pageSize || 18)));
  const offset = (page - 1) * pageSize;

  // Ensure any expired 5-minute slots auto-save immediately when participant loads workspace
  await withTransaction((client) => reconcileAllRound1SlotsWithClient(client, false)).catch(() => {});

  const snap = process.env.VITEST !== 'true' ? await getPublicEventSnapshot() : null;
  const round =
    snap?.rounds?.find((r: any) => r.id === 1) ??
    (await pool.query(`SELECT * FROM rounds WHERE id = 1`)).rows[0];
  const cfg = parseRound1Config(round?.config_json);
  const slotRows: Round1SlotRow[] = snap?.round1Slots ?? (await fetchRound1Slots(pool));
  const schedule = computeRound1Schedule(round, slotRows, Date.now());
  const canRevealRefs = round.status === 'OBSERVATION' || round.status === 'REVEAL' || round.status === 'FINALIZED';

  const existingSession = (
    await pool.query(`SELECT * FROM r1_generation_sessions WHERE round_id = 1 AND team_id = $1`, [params.teamId])
  ).rows[0];
  const needsSyncOrRecovery =
    !existingSession ||
    Number(existingSession.reserved_generations ?? 0) > 0 ||
    (cfg.maxGenerations !== null && existingSession.allowance_snapshot !== cfg.maxGenerations);
  const session = needsSyncOrRecovery
    ? await withTransaction((client) => getOrCreateSession(client, params.teamId, params.userId, cfg.maxGenerations))
    : existingSession;

  const slotFilter =
    Number.isInteger(params.slotNumber) && Number(params.slotNumber) >= 1 && Number(params.slotNumber) <= cfg.slotCount
      ? Number(params.slotNumber)
      : null;

  const [genCountRes, genRowsRes, allSlotUsageRes, slotSubsRes, subRes, chatRes, userModelRes, cfCreds] = await Promise.all([
    pool.query<{ total: number }>(
      slotFilter
        ? `SELECT COUNT(*)::int AS total FROM r1_generations WHERE session_id = $1 AND status <> 'RESERVED' AND slot_number = $2`
        : `SELECT COUNT(*)::int AS total FROM r1_generations WHERE session_id = $1 AND status <> 'RESERVED'`,
      slotFilter ? [session.id, slotFilter] : [session.id]
    ),
    pool.query(
      slotFilter
        ? `SELECT g.id, g.slot_number, g.generation_number, g.prompt_text, g.model_name, g.status,
                  g.full_asset_id, g.thumbnail_asset_id, g.error_code, g.error_message,
                  g.provider_latency_ms, g.created_at, g.completed_at
             FROM r1_generations g
            WHERE g.session_id = $1 AND g.status <> 'RESERVED' AND g.slot_number = $4
            ORDER BY g.generation_number DESC
            LIMIT $2 OFFSET $3`
        : `SELECT g.id, g.slot_number, g.generation_number, g.prompt_text, g.model_name, g.status,
                  g.full_asset_id, g.thumbnail_asset_id, g.error_code, g.error_message,
                  g.provider_latency_ms, g.created_at, g.completed_at
             FROM r1_generations g
            WHERE g.session_id = $1 AND g.status <> 'RESERVED'
            ORDER BY g.generation_number DESC
            LIMIT $2 OFFSET $3`,
      slotFilter ? [session.id, pageSize, offset, slotFilter] : [session.id, pageSize, offset]
    ),
    pool.query<{ slot_number: number; used: number; reserved: number; failed: number }>(
      `SELECT slot_number,
              COUNT(*) FILTER (WHERE status = 'SUCCEEDED')::int AS used,
              COUNT(*) FILTER (WHERE status = 'RESERVED')::int AS reserved,
              COUNT(*) FILTER (WHERE status = 'FAILED')::int AS failed
         FROM r1_generations
        WHERE team_id = $1
        GROUP BY slot_number`,
      [params.teamId]
    ),
    pool.query(
      `SELECT s.*, g.generation_number
         FROM r1_slot_submissions s
         LEFT JOIN r1_generations g ON g.id = s.selected_generation_id
        WHERE s.team_id = $1
        ORDER BY s.slot_number ASC`,
      [params.teamId]
    ),
    pool.query(
      `SELECT id, prompt_text, status, blind_alias, submitted_at, locked_at,
              selected_generation_id, final_asset_id, generation_number_used,
              generation_count_used, max_generations_allowance, submission_order,
              time_taken_ms, is_first_finisher, resubmission_count
         FROM r1_submissions
        WHERE round_id = 1 AND team_id = $1`,
      [params.teamId]
    ),
    pool.query(
      `SELECT id, role, content, suggested_prompt, referenced_generation_id, model_used, created_at
         FROM r1_ai_chat_messages
        WHERE session_id = $1
        ORDER BY created_at ASC
        LIMIT 80`,
      [session.id]
    ),
    pool.query<{ gemini_image_model: string | null; gemini_image_verified: boolean }>(
      `SELECT gemini_image_model, gemini_image_verified FROM users WHERE id = $1`,
      [params.userId]
    ),
    resolveCloudflareCredentials(),
  ]);
  const userVerifiedImageModel = userModelRes.rows[0]?.gemini_image_model ?? null;
  const userHasVerifiedGeminiImg = Boolean(userModelRes.rows[0]?.gemini_image_verified) && Boolean(userVerifiedImageModel);
  const cloudflareConfigured = Boolean(cfCreds);
  const activeEngineLabel =
    cfg.imageProvider === 'cloudflare' || (cfg.imageProvider === 'auto' && !userHasVerifiedGeminiImg && cloudflareConfigured)
      ? cfg.cloudflareImageModel
      : userVerifiedImageModel || cfg.requiredImageModel;

  let selectedGeneration = null;
  if (session.selected_generation_id) {
    const selRes = await pool.query(
      `SELECT id, slot_number, generation_number, prompt_text, model_name, status,
              full_asset_id, thumbnail_asset_id, created_at, completed_at
         FROM r1_generations
        WHERE id = $1 AND team_id = $2`,
      [session.selected_generation_id, params.teamId]
    );
    selectedGeneration = selRes.rows[0] ?? null;
  }

  const slotUsageMap: Record<number, { used: number; reserved: number; failed: number; remaining: number; maxPerSlot: number }> = {};
  const usageLookup = new Map<number, { used: number; reserved: number; failed: number }>();
  for (const r of allSlotUsageRes.rows) {
    usageLookup.set(Number(r.slot_number), { used: Number(r.used), reserved: Number(r.reserved), failed: Number(r.failed) });
  }
  for (let i = 1; i <= cfg.slotCount; i++) {
    const u = usageLookup.get(i) ?? { used: 0, reserved: 0, failed: 0 };
    slotUsageMap[i] = {
      used: u.used,
      reserved: u.reserved,
      failed: u.failed,
      maxPerSlot: cfg.maxGenerationsPerSlot,
      remaining: Math.max(0, cfg.maxGenerationsPerSlot - u.used - u.reserved),
    };
  }

  const finalSub = subRes.rows[0] ?? null;
  const effectiveSub = finalSub && finalSub.status === 'LOCKED' ? finalSub : null;
  const totalAllowance = cfg.maxGenerations;
  const used = Number(session.successful_generations ?? 0);
  const reserved = Number(session.reserved_generations ?? 0);
  const remaining = totalAllowance !== null ? Math.max(0, totalAllowance - used - reserved) : null;

  return {
    round: {
      id: round.id,
      title: round.title,
      tagline: round.tagline,
      status: round.status,
      opensAt: round.opens_at,
      closesAt: round.closes_at,
      pausedAt: round.paused_at,
      referenceAssetId: canRevealRefs ? schedule.activeReferenceAssetId ?? round.reference_asset_id : null,
    },
    config: {
      slotCount: cfg.slotCount,
      slotDurationSeconds: cfg.slotDurationSeconds,
      durationSeconds: cfg.durationSeconds,
      maxGenerationsPerSlot: cfg.maxGenerationsPerSlot,
      maxGenerations: totalAllowance,
      imageProvider: cfg.imageProvider,
      cloudflareImageModel: cfg.cloudflareImageModel,
      cloudflareConfigured,
      requiredImageModel: activeEngineLabel,
      configuredImageModel: cfg.requiredImageModel,
      imageModelMode: cfg.imageModelMode,
      aiAssistantEnabled: cfg.aiAssistantEnabled,
      firstFinisherEnabled: cfg.firstFinisherEnabled,
      submissionLocked: cfg.submissionLocked,
      minPromptChars: cfg.minPromptChars,
      maxPromptChars: cfg.maxPromptChars,
      challengeBrief: typeof round.config_json?.challenge_brief === 'string' ? round.config_json.challenge_brief : '',
    },
    schedule: {
      ...schedule,
      activeReferenceAssetId: canRevealRefs ? schedule.activeReferenceAssetId : null,
      slots: schedule.slots.map((s) => ({
        ...s,
        reference_asset_id: canRevealRefs ? s.reference_asset_id : null,
      })),
    },
    slotUsage: slotUsageMap,
    slotSubmissions: slotSubsRes.rows,
    session: {
      id: session.id,
      workflowStatus: effectiveSub ? 'LOCKED' : session.workflow_status,
      totalAllowance,
      successfulGenerations: used,
      reservedGenerations: reserved,
      failedGenerations: Number(session.failed_generations ?? 0),
      remainingGenerations: remaining,
      textChatTurns: Number(session.text_chat_turns ?? 0),
      selectedGenerationId: session.selected_generation_id,
      firstActivityAt: session.first_activity_at,
      submittedAt: effectiveSub?.submitted_at ?? session.submitted_at,
      lockedAt: effectiveSub?.locked_at ?? session.locked_at,
      resubmissionCount: Number(session.resubmission_count ?? 0),
      lastResubmitReason: session.last_resubmit_reason ?? null,
    },
    selectedGeneration,
    finalSubmission: effectiveSub,
    generations: genRowsRes.rows,
    pagination: {
      page,
      pageSize,
      totalItems: genCountRes.rows[0]?.total ?? 0,
      totalPages: Math.max(1, Math.ceil((genCountRes.rows[0]?.total ?? 0) / pageSize)),
    },
    chatHistory: chatRes.rows,
  };
}

/**
 * Generates an image via participant's verified Gemini API key ("gemini-2.5-flash-image")
 * using atomic two-phase quota reservation and reconciliation.
 */
export async function generateRound1ImageForTeam(params: {
  teamId: string;
  userId: string;
  promptText: string;
  idempotencyKey: string;
  slotNumber?: number;
  clientIp?: string;
}) {
  const cleanPrompt = params.promptText.trim();
  const cleanIdem = params.idempotencyKey.trim();
  if (!cleanIdem || cleanIdem.length > 120) {
    throw Object.assign(new Error('Valid Idempotency-Key header is required.'), {
      statusCode: 400,
      code: 'INVALID_IDEMPOTENCY_KEY',
    });
  }

  // Verify user's encrypted API key & image capability
  const [userCheck, preCheckedCloudflare] = await Promise.all([
    pool.query<{
      gemini_image_verified: boolean;
      gemini_image_model: string | null;
      gemini_image_error_code: string | null;
    }>(
      `SELECT gemini_image_verified, gemini_image_model, gemini_image_error_code
         FROM users
        WHERE id = $1`,
      [params.userId]
    ),
    resolveCloudflareCredentials(),
  ]);

  // Phase 1: Atomic DB Reservation (zero HTTP calls inside transaction!)
  const reservation = await withTransaction(async (client) => {
    const roundRow = await assertRoundActiveAndUnpaused(client, 1);
    const cfg = parseRound1Config(roundRow.config_json);
    const slotRows = await fetchRound1Slots(client);
    const schedule = computeRound1Schedule(roundRow, slotRows, Date.now());
    const targetSlot = params.slotNumber ?? schedule.activeSlotNumber;

    if (schedule.allSlotsExpired || targetSlot !== schedule.activeSlotNumber) {
      throw Object.assign(
        new Error(
          schedule.allSlotsExpired
            ? 'All 6 Round 1 5-minute generation slots have expired.'
            : `Slot #${targetSlot} is locked. Only the active 5-minute Reference Slot (#${schedule.activeSlotNumber}) is accepting generations.`
        ),
        {
          statusCode: 409,
          code: 'R1_SLOT_LOCKED',
          details: { activeSlotNumber: schedule.activeSlotNumber, requestedSlot: targetSlot },
        }
      );
    }

    const slotSubCheck = await client.query<{ status: string }>(
      `SELECT status FROM r1_slot_submissions WHERE team_id = $1 AND slot_number = $2`,
      [params.teamId, targetSlot]
    );
    if (slotSubCheck.rows[0]?.status === 'SUBMITTED') {
      throw Object.assign(new Error(`Slot #${targetSlot} is already submitted and locked for your squad.`), {
        statusCode: 409,
        code: 'R1_SLOT_ALREADY_SUBMITTED',
      });
    }

    if (cfg.submissionLocked) {
      throw Object.assign(new Error('Round 1 workspace has been locked by administrator.'), {
        statusCode: 403,
        code: 'R1_MANUALLY_LOCKED',
      });
    }

    const uRow = userCheck.rows[0];
    const verifiedImgModel = uRow?.gemini_image_model ?? null;
    const isGeminiPermitted =
      Boolean(uRow?.gemini_image_verified) &&
      Boolean(verifiedImgModel) &&
      (cfg.imageModelMode === 'STRICT'
        ? verifiedImgModel === cfg.requiredImageModel
        : cfg.allowedImageModels.includes(verifiedImgModel!));

    let useCloudflare = false;
    if (cfg.imageProvider === 'cloudflare') {
      useCloudflare = true;
    } else if (cfg.imageProvider === 'auto') {
      useCloudflare = !isGeminiPermitted;
    } else {
      useCloudflare = false;
    }

    if (useCloudflare) {
      if (!preCheckedCloudflare) {
        throw Object.assign(
          new Error(
            'Cloudflare Workers AI is active for Round 1 image generation, but credentials (CF_ACCOUNT_ID / CF_API_TOKEN) are not configured yet. Please notify an administrator to add them in Round 1 CMS.'
          ),
          { statusCode: 503, code: 'CLOUDFLARE_NOT_CONFIGURED' }
        );
      }
    } else if (!isGeminiPermitted || !verifiedImgModel) {
      throw Object.assign(
        new Error(
          `Your API key is not verified for Round 1 image model (${cfg.imageModelMode === 'STRICT' ? cfg.requiredImageModel : cfg.allowedImageModels.join(' / ')}). Re-verify or replace your key first.`
        ),
        {
          statusCode: 403,
          code: 'R1_IMAGE_CAPABILITY_UNVERIFIED',
          details: {
            requiredImageModel: cfg.requiredImageModel,
            allowedImageModels: cfg.allowedImageModels,
            lastImageErrorCode: uRow?.gemini_image_error_code ?? null,
          },
        }
      );
    }

    const targetImageModel = useCloudflare ? cfg.cloudflareImageModel : verifiedImgModel!;

    if (cfg.maxGenerations === null) {
      throw Object.assign(
        new Error('Round 1 generation allowance has not been configured by the administrator yet.'),
        { statusCode: 409, code: 'R1_ALLOWANCE_NOT_CONFIGURED' }
      );
    }

    if (cleanPrompt.length < cfg.minPromptChars || cleanPrompt.length > cfg.maxPromptChars) {
      throw Object.assign(
        new Error(`Prompt length must be between ${cfg.minPromptChars} and ${cfg.maxPromptChars} characters.`),
        { statusCode: 422, code: 'INVALID_PROMPT_LENGTH' }
      );
    }

    const session = await getOrCreateSession(client, params.teamId, params.userId, cfg.maxGenerations);
    if (session.workflow_status === 'SUBMITTED' || session.workflow_status === 'LOCKED') {
      throw Object.assign(new Error('Final submission is locked. No further image generations are allowed.'), {
        statusCode: 409,
        code: 'SUBMISSION_ALREADY_LOCKED',
      });
    }

    const existingSub = await client.query<{ status: string }>(
      `SELECT status FROM r1_submissions WHERE round_id = 1 AND team_id = $1`,
      [params.teamId]
    );
    if (existingSub.rows[0]?.status === 'LOCKED') {
      throw Object.assign(new Error('Final submission is already locked.'), {
        statusCode: 409,
        code: 'SUBMISSION_ALREADY_LOCKED',
      });
    }

    // Idempotency / duplicate-click guard
    const idemRes = await client.query(
      `SELECT * FROM r1_generations WHERE team_id = $1 AND idempotency_key = $2 FOR UPDATE`,
      [params.teamId, cleanIdem]
    );
    if (idemRes.rows.length > 0) {
      const prior = idemRes.rows[0];
      if (prior.status === 'SUCCEEDED') {
        return { kind: 'IDEMPOTENT_HIT' as const, generation: prior, cfg };
      }
      if (prior.status === 'RESERVED') {
        throw Object.assign(new Error('Duplicate generation request already in progress.'), {
          statusCode: 409,
          code: 'DUPLICATE_IN_FLIGHT_REQUEST',
        });
      }
      // Prior attempt with same key FAILED: require fresh idempotency key or allow retry via new key
      throw Object.assign(
        new Error('Previous attempt for this request ID failed without consuming quota. Click Generate again to retry cleanly.'),
        { statusCode: 409, code: 'PRIOR_ATTEMPT_FAILED' }
      );
    }

    const slotUsageRes = await client.query<{ used: number; reserved: number }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'SUCCEEDED')::int AS used,
              COUNT(*) FILTER (WHERE status = 'RESERVED')::int AS reserved
         FROM r1_generations
        WHERE team_id = $1 AND slot_number = $2`,
      [params.teamId, targetSlot]
    );
    const slotUsed = Number(slotUsageRes.rows[0]?.used ?? 0);
    const slotReserved = Number(slotUsageRes.rows[0]?.reserved ?? 0);
    if (slotUsed + slotReserved >= cfg.maxGenerationsPerSlot) {
      throw Object.assign(
        new Error(
          `Slot #${targetSlot} limit (${cfg.maxGenerationsPerSlot} images per 5-minute window) reached. Select & Submit one image or wait for the next reference slot.`
        ),
        {
          statusCode: 409,
          code: 'R1_SLOT_GENERATION_LIMIT_EXHAUSTED',
          details: { slotNumber: targetSlot, used: slotUsed, reserved: slotReserved, maxPerSlot: cfg.maxGenerationsPerSlot },
        }
      );
    }

    const used = Number(session.successful_generations ?? 0);
    const reserved = Number(session.reserved_generations ?? 0);
    if (used + reserved >= cfg.maxGenerations) {
      throw Object.assign(
        new Error(
          `Image generation allowance (${cfg.maxGenerations}) reached or reserved in active requests. Inspect your gallery and choose your final submission.`
        ),
        {
          statusCode: 409,
          code: 'R1_GENERATION_LIMIT_EXHAUSTED',
          details: { used, reserved, maxGenerations: cfg.maxGenerations },
        }
      );
    }

    const nextNumRes = await client.query<{ next_num: number }>(
      `SELECT COALESCE(MAX(generation_number), 0)::int + 1 AS next_num
         FROM r1_generations
        WHERE session_id = $1`,
      [session.id]
    );
    const nextNum = nextNumRes.rows[0].next_num;
    const promptSha = crypto.createHash('sha256').update(cleanPrompt).digest('hex');

    await client.query(
      `UPDATE r1_generation_sessions
          SET reserved_generations = reserved_generations + 1,
              workflow_status = CASE WHEN workflow_status = 'NOT_STARTED' THEN 'IN_PROGRESS' ELSE workflow_status END,
              first_activity_at = COALESCE(first_activity_at, NOW()),
              updated_at = NOW()
        WHERE id = $1`,
      [session.id]
    );

    const insRes = await client.query(
      `INSERT INTO r1_generations
         (session_id, round_id, team_id, user_id, slot_number, generation_number, prompt_text, prompt_sha256, idempotency_key, model_name, status)
       VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, 'RESERVED')
       RETURNING *`,
      [session.id, params.teamId, params.userId, targetSlot, nextNum, cleanPrompt, promptSha, cleanIdem, targetImageModel]
    );

    return {
      kind: 'RESERVED' as const,
      sessionId: session.id as string,
      generation: insRes.rows[0],
      targetImageModel,
      useCloudflare,
      cfg,
    };
  });

  if (reservation.kind === 'IDEMPOTENT_HIT') {
    return {
      replayed: true,
      generation: reservation.generation,
    };
  }

  // Phase 2: External Image API Call (Cloudflare Workers AI or Gemini) + Storage (zero DB locks held)
  try {
    let genOut: { buffer: Buffer; mimeType: string; model: string; latencyMs: number };

    if (reservation.useCloudflare) {
      genOut = await runImageProviderWithThrottleAndRetry(() =>
        generateImageWithCloudflareWorkersAi({
          prompt: cleanPrompt,
          model: reservation.targetImageModel,
        })
      );
    } else {
      const ctx = await getDecryptedParticipantGeminiContext(params.userId);
      if (!ctx?.apiKey) {
        throw Object.assign(new Error('Participant Gemini API key is missing or unverified.'), {
          statusCode: 403,
          code: 'API_ONBOARDING_REQUIRED',
        });
      }
      genOut = await runImageProviderWithThrottleAndRetry(() =>
        generateRound1ImageWithGemini({
          apiKey: ctx.apiKey,
          model: reservation.targetImageModel,
          prompt: cleanPrompt,
        })
      );
    }

    const stored = await ingestRound1GeneratedImage({
      rawBuffer: genOut.buffer,
      uploadedBy: params.userId,
      teamId: params.teamId,
    });

    // Phase 3A: Reconcile Success (consume 1 credit, update gallery & preview selection without submitting)
    const completedGen = await withTransaction(async (client) => {
      const updGen = await client.query(
        `UPDATE r1_generations
            SET status = 'SUCCEEDED',
                full_asset_id = $2,
                thumbnail_asset_id = $3,
                provider_latency_ms = $4,
                completed_at = NOW()
          WHERE id = $1
          RETURNING *`,
        [reservation.generation.id, stored.fullAssetId, stored.thumbnailAssetId, genOut.latencyMs]
      );

      await client.query(
        `UPDATE r1_generation_sessions
            SET reserved_generations = GREATEST(0, reserved_generations - 1),
                successful_generations = successful_generations + 1,
                selected_generation_id = $2,
                workflow_status = 'READY_TO_SUBMIT',
                updated_at = NOW()
          WHERE id = $1`,
        [reservation.sessionId, reservation.generation.id]
      );

      await writeAuditLog(
        {
          actorUserId: params.userId,
          actorRole: 'TEAM',
          actionType: 'R1_IMAGE_GENERATED',
          targetEntity: 'R1_GENERATION',
          targetId: reservation.generation.id,
          ipAddress: params.clientIp,
          details: {
            teamId: params.teamId,
            generationNumber: reservation.generation.generation_number,
            model: genOut.model,
            latencyMs: genOut.latencyMs,
          },
        },
        client
      );

      return updGen.rows[0];
    });

    return {
      replayed: false,
      generation: completedGen,
    };
  } catch (err: any) {
    // Phase 3B: Reconcile Failure (return reserved slot cleanly — zero credit charged!)
    const errCode = String(err?.code || 'GENERATION_FAILED').slice(0, 64);
    const errMessage = String(err?.message || 'Image generation failed without consuming quota.').slice(0, 500);

    await withTransaction(async (client) => {
      await client.query(
        `UPDATE r1_generations
            SET status = 'FAILED',
                error_code = $2,
                error_message = $3,
                completed_at = NOW()
          WHERE id = $1`,
        [reservation.generation.id, errCode, errMessage]
      );

      await client.query(
        `UPDATE r1_generation_sessions
            SET reserved_generations = GREATEST(0, reserved_generations - 1),
                failed_generations = failed_generations + 1,
                updated_at = NOW()
          WHERE id = $1`,
        [reservation.sessionId]
      );

      // Keep user's Gemini image verification state accurate only when Gemini itself failed on participant key
      if (!reservation.useCloudflare && ['INVALID_API_KEY', 'IMAGE_MODEL_ACCESS_DENIED', 'MODEL_UNAVAILABLE'].includes(errCode)) {
        await client.query(
          `UPDATE users
              SET gemini_image_verified = FALSE,
                  gemini_image_error_code = $2,
                  updated_at = NOW()
            WHERE id = $1`,
          [params.userId, errCode]
        );
        clearSessionCache();
      }

      await writeAuditLog(
        {
          actorUserId: params.userId,
          actorRole: 'TEAM',
          actionType: 'R1_IMAGE_GENERATION_FAILED',
          targetEntity: 'R1_GENERATION',
          targetId: reservation.generation.id,
          ipAddress: params.clientIp,
          details: {
            teamId: params.teamId,
            errorCode: errCode,
            creditConsumed: false,
          },
        },
        client
      );
    }).catch(() => {});

    throw err;
  }
}

export async function selectRound1GenerationForTeam(params: {
  teamId: string;
  userId: string;
  generationId: string;
}) {
  return withTransaction(async (client) => {
    const roundRes = await client.query(`SELECT config_json FROM rounds WHERE id = 1`);
    const cfg = parseRound1Config(roundRes.rows[0]?.config_json);
    const session = await getOrCreateSession(client, params.teamId, params.userId, cfg.maxGenerations);

    if (session.workflow_status === 'LOCKED' || session.workflow_status === 'SUBMITTED') {
      throw Object.assign(new Error('Submission is already locked; selection cannot change.'), {
        statusCode: 409,
        code: 'SUBMISSION_ALREADY_LOCKED',
      });
    }

    const genRes = await client.query(
      `SELECT * FROM r1_generations WHERE id = $1 AND team_id = $2 AND status = 'SUCCEEDED'`,
      [params.generationId, params.teamId]
    );
    if (genRes.rows.length === 0) {
      throw Object.assign(new Error('Generated image not found for your squad.'), {
        statusCode: 404,
        code: 'GENERATION_NOT_FOUND',
      });
    }

    await client.query(
      `UPDATE r1_generation_sessions
          SET selected_generation_id = $2,
              workflow_status = 'READY_TO_SUBMIT',
              updated_at = NOW()
        WHERE id = $1`,
      [session.id, params.generationId]
    );

    return { selectedGeneration: genRes.rows[0] };
  });
}

async function recomputeFirstFinisherFlags(client: DbQueryable) {
  const lockedSubs = await client.query<{ id: string; submitted_at: string }>(
    `SELECT id, submitted_at
       FROM r1_submissions
      WHERE round_id = 1 AND status = 'LOCKED'
      ORDER BY submitted_at ASC, id ASC`
  );
  await client.query(
    `UPDATE r1_submissions SET is_first_finisher = FALSE, first_finisher_tie_group = NULL WHERE round_id = 1`
  );
  if (lockedSubs.rows.length === 0) return;

  const firstTs = new Date(lockedSubs.rows[0].submitted_at).getTime();
  // Group submissions identical to the millisecond threshold
  const tiedFirstIds = lockedSubs.rows
    .filter((r) => Math.abs(new Date(r.submitted_at).getTime() - firstTs) < 1)
    .map((r) => r.id);

  if (tiedFirstIds.length > 0) {
    const tieGroup = tiedFirstIds.length > 1 ? 1 : null;
    await client.query(
      `UPDATE r1_submissions
          SET is_first_finisher = TRUE,
              first_finisher_tie_group = $2
        WHERE id = ANY($1::uuid[])`,
      [tiedFirstIds, tieGroup]
    );
  }
}

export async function submitRound1SlotSelection(params: {
  teamId: string;
  userId: string;
  slotNumber: number;
  generationId: string;
  clientIp?: string;
}) {
  const result = await withTransaction(async (client) => {
    const roundRow = await assertRoundActiveAndUnpaused(client, 1);
    const cfg = parseRound1Config(roundRow.config_json);
    const slotRows = await fetchRound1Slots(client);
    const schedule = computeRound1Schedule(roundRow, slotRows, Date.now());

    if (params.slotNumber < 1 || params.slotNumber > cfg.slotCount) {
      throw Object.assign(new Error(`Invalid Round 1 slot number ${params.slotNumber}.`), {
        statusCode: 422,
        code: 'INVALID_SLOT_NUMBER',
      });
    }

    if (schedule.allSlotsExpired || params.slotNumber !== schedule.activeSlotNumber) {
      throw Object.assign(
        new Error(
          `Slot #${params.slotNumber} 5-minute window is locked. Any generated image in a closed slot is auto-saved automatically.`
        ),
        {
          statusCode: 409,
          code: 'R1_SLOT_LOCKED',
        }
      );
    }

    const genRes = await client.query(
      `SELECT * FROM r1_generations WHERE id = $1 AND team_id = $2 AND status = 'SUCCEEDED'`,
      [params.generationId, params.teamId]
    );
    if (genRes.rows.length === 0) {
      throw Object.assign(new Error('Selected image does not exist or failed generation.'), {
        statusCode: 404,
        code: 'GENERATION_NOT_FOUND',
      });
    }
    const gen = genRes.rows[0];
    if (Number(gen.slot_number) !== params.slotNumber) {
      throw Object.assign(new Error(`Selected image belongs to Slot #${gen.slot_number}, not Slot #${params.slotNumber}.`), {
        statusCode: 422,
        code: 'SLOT_MISMATCH',
      });
    }

    const upRes = await client.query(
      `INSERT INTO r1_slot_submissions
         (round_id, team_id, slot_number, selected_generation_id, final_asset_id, prompt_text, status, auto_saved, submitted_at, submitted_by_user_id)
       VALUES (1, $1, $2, $3, $4, $5, 'SUBMITTED', FALSE, NOW(), $6)
       ON CONFLICT (team_id, slot_number) DO UPDATE
         SET selected_generation_id = EXCLUDED.selected_generation_id,
             final_asset_id = EXCLUDED.final_asset_id,
             prompt_text = EXCLUDED.prompt_text,
             status = 'SUBMITTED',
             auto_saved = FALSE,
             submitted_at = NOW(),
             submitted_by_user_id = EXCLUDED.submitted_by_user_id,
             updated_at = NOW()
       RETURNING *`,
      [params.teamId, params.slotNumber, gen.id, gen.full_asset_id, gen.prompt_text, params.userId]
    );

    await writeAuditLog(
      {
        actorUserId: params.userId,
        actorRole: 'TEAM',
        actionType: 'R1_SLOT_SUBMITTED',
        targetEntity: 'R1_SLOT_SUBMISSION',
        targetId: upRes.rows[0].id,
        ipAddress: params.clientIp,
        details: { teamId: params.teamId, slotNumber: params.slotNumber, generationId: gen.id },
      },
      client
    );

    return upRes.rows[0];
  });

  sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
  return result;
}

export async function submitFinalRound1Selection(params: {
  teamId: string;
  userId: string;
  generationId: string;
  confirmSubmission: boolean;
  clientIp?: string;
}) {
  if (!params.confirmSubmission) {
    throw Object.assign(new Error('Explicit submission confirmation is required before locking Round 1.'), {
      statusCode: 422,
      code: 'CONFIRMATION_REQUIRED',
    });
  }

  const submitted = await withTransaction(async (client) => {
    // Serialize submission ordering & first-finisher computation cleanly under concurrent finals
    await client.query(`SELECT pg_advisory_xact_lock(991001)`);

    const roundRow = await assertRoundActiveAndUnpaused(client, 1);
    const cfg = parseRound1Config(roundRow.config_json);
    if (cfg.submissionLocked) {
      throw Object.assign(new Error('Submissions are locked by administrator.'), {
        statusCode: 403,
        code: 'R1_MANUALLY_LOCKED',
      });
    }

    const session = await getOrCreateSession(client, params.teamId, params.userId, cfg.maxGenerations);
    const genRes = await client.query(
      `SELECT * FROM r1_generations WHERE id = $1 AND team_id = $2 AND status = 'SUCCEEDED'`,
      [params.generationId, params.teamId]
    );
    if (genRes.rows.length === 0) {
      throw Object.assign(new Error('Selected image does not exist or failed generation.'), {
        statusCode: 404,
        code: 'GENERATION_NOT_FOUND',
      });
    }
    const gen = genRes.rows[0];

    const existingSub = await client.query<{ id: string; status: string; resubmission_count: number }>(
      `SELECT id, status, resubmission_count FROM r1_submissions WHERE round_id = 1 AND team_id = $1 FOR UPDATE`,
      [params.teamId]
    );
    if (existingSub.rows.length > 0 && existingSub.rows[0].status === 'LOCKED') {
      throw Object.assign(new Error('Your squad already locked a final submission. Duplicate submissions are prohibited.'), {
        statusCode: 409,
        code: 'ALREADY_SUBMITTED',
      });
    }

    const orderRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM r1_submissions WHERE round_id = 1 AND status = 'LOCKED'`
    );
    const submissionOrder = (orderRes.rows[0]?.cnt ?? 0) + 1;

    const nowRes = await client.query<{ now_ts: string }>(`SELECT NOW() AS now_ts`);
    const serverNow = new Date(nowRes.rows[0].now_ts);
    const baselineStart = roundRow.opens_at ? new Date(roundRow.opens_at) : session.first_activity_at ? new Date(session.first_activity_at) : serverNow;
    const timeTakenMs = Math.max(0, serverNow.getTime() - baselineStart.getTime());

    const subRes = await client.query(
      `INSERT INTO r1_submissions
         (round_id, team_id, prompt_text, prompt_sha256, char_count, status, idempotency_key,
          submitted_at, client_ip, selected_generation_id, final_asset_id,
          generation_number_used, generation_count_used, max_generations_allowance,
          submission_order, time_taken_ms, submitted_by_user_id, locked_at, resubmission_count)
       VALUES (1, $1, $2, $3, $4, 'LOCKED', $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $6, $16)
       ON CONFLICT (round_id, team_id) DO UPDATE
         SET prompt_text = EXCLUDED.prompt_text,
             prompt_sha256 = EXCLUDED.prompt_sha256,
             char_count = EXCLUDED.char_count,
             status = 'LOCKED',
             idempotency_key = EXCLUDED.idempotency_key,
             submitted_at = EXCLUDED.submitted_at,
             client_ip = EXCLUDED.client_ip,
             selected_generation_id = EXCLUDED.selected_generation_id,
             final_asset_id = EXCLUDED.final_asset_id,
             generation_number_used = EXCLUDED.generation_number_used,
             generation_count_used = EXCLUDED.generation_count_used,
             max_generations_allowance = EXCLUDED.max_generations_allowance,
             submission_order = EXCLUDED.submission_order,
             time_taken_ms = EXCLUDED.time_taken_ms,
             submitted_by_user_id = EXCLUDED.submitted_by_user_id,
             locked_at = EXCLUDED.locked_at,
             resubmission_count = r1_submissions.resubmission_count + 1,
             ai_flag_status = 'PENDING',
             ai_flag_json = NULL,
             ai_analyzed_at = NULL
       RETURNING *`,
      [
        params.teamId,
        gen.prompt_text,
        gen.prompt_sha256,
        gen.prompt_text.length,
        `final-${params.generationId}`,
        nowRes.rows[0].now_ts,
        params.clientIp ?? null,
        gen.id,
        gen.full_asset_id,
        gen.generation_number,
        Number(session.successful_generations ?? 0),
        cfg.maxGenerations,
        submissionOrder,
        timeTakenMs,
        params.userId,
        Number(session.resubmission_count ?? 0),
      ]
    );

    await client.query(
      `UPDATE r1_generation_sessions
          SET workflow_status = 'LOCKED',
              selected_generation_id = $2,
              submitted_at = $3,
              locked_at = $3,
              updated_at = NOW()
        WHERE id = $1`,
      [session.id, gen.id, nowRes.rows[0].now_ts]
    );

    if (cfg.firstFinisherEnabled) {
      await recomputeFirstFinisherFlags(client);
    }

    const refreshed = await client.query(`SELECT * FROM r1_submissions WHERE id = $1`, [subRes.rows[0].id]);

    await writeAuditLog(
      {
        actorUserId: params.userId,
        actorRole: 'TEAM',
        actionType: 'R1_FINAL_SUBMISSION_LOCKED',
        targetEntity: 'R1_SUBMISSION',
        targetId: subRes.rows[0].id,
        ipAddress: params.clientIp,
        details: {
          teamId: params.teamId,
          generationId: gen.id,
          generationNumber: gen.generation_number,
          generationsUsed: Number(session.successful_generations ?? 0),
          submissionOrder,
          timeTakenMs,
          isFirstFinisher: refreshed.rows[0].is_first_finisher,
        },
      },
      client
    );

    return { submission: refreshed.rows[0], cfg, roundTitle: roundRow.title, roundTagline: roundRow.tagline };
  });

  // Compute AI-assisted exceptional observation synchronously or immediately post-lock cleanly
  try {
    const analysis = await analyzeRound1ExceptionalSubmission({
      promptText: submitted.submission.prompt_text,
      finalAssetId: submitted.submission.final_asset_id,
      roundTitle: submitted.roundTitle,
      roundTagline: submitted.roundTagline,
      generationCountUsed: Number(submitted.submission.generation_count_used ?? 0),
      maxGenerations: submitted.cfg.maxGenerations,
    });
    await pool.query(
      `UPDATE r1_submissions
          SET ai_flag_status = $2,
              ai_flag_json = $3::jsonb,
              ai_analyzed_at = NOW()
        WHERE id = $1`,
      [submitted.submission.id, analysis.recommendedFlag, JSON.stringify(analysis)]
    );
    submitted.submission.ai_flag_status = analysis.recommendedFlag;
    submitted.submission.ai_flag_json = analysis;
  } catch {
    // non-fatal; judge can still review and trigger scan later
  }

  sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
  return submitted.submission;
}

export async function sendRound1AssistantChat(params: {
  teamId: string;
  userId: string;
  message: string;
  currentPrompt?: string;
  selectedGenerationId?: string | null;
}) {
  const cleanMsg = params.message.trim();
  if (!cleanMsg || cleanMsg.length > 2000) {
    throw Object.assign(new Error('Chat message must be between 1 and 2000 characters.'), {
      statusCode: 422,
      code: 'INVALID_CHAT_MESSAGE',
    });
  }

  const roundRes = await pool.query(`SELECT * FROM rounds WHERE id = 1`);
  const round = roundRes.rows[0];
  const cfg = parseRound1Config(round?.config_json);
  if (!cfg.aiAssistantEnabled) {
    throw Object.assign(new Error('Round 1 AI Creative Assistant has been disabled by the administrator.'), {
      statusCode: 403,
      code: 'R1_ASSISTANT_DISABLED',
    });
  }
  if (!['OBSERVATION', 'ACTIVE', 'READY'].includes(round.status)) {
    throw Object.assign(new Error(`Round 1 assistant is available during active competition (status: ${round.status}).`), {
      statusCode: 403,
      code: 'ROUND_NOT_ACTIVE',
    });
  }

  const ctx = await getDecryptedParticipantGeminiContext(params.userId);
  if (!ctx?.apiKey) {
    throw Object.assign(new Error('Verified Gemini API key required to run Creative Assistant.'), {
      statusCode: 403,
      code: 'API_ONBOARDING_REQUIRED',
    });
  }

  const session = await withTransaction((client) =>
    getOrCreateSession(client, params.teamId, params.userId, cfg.maxGenerations)
  );

  let selectedGen: { generationNumber: number; promptText: string; fullAssetId: string } | null = null;
  const targetGenId = params.selectedGenerationId || session.selected_generation_id;
  if (targetGenId) {
    const genRes = await pool.query(
      `SELECT generation_number, prompt_text, full_asset_id
         FROM r1_generations
        WHERE id = $1 AND team_id = $2 AND status = 'SUCCEEDED' AND full_asset_id IS NOT NULL`,
      [targetGenId, params.teamId]
    );
    if (genRes.rows.length > 0) {
      selectedGen = {
        generationNumber: Number(genRes.rows[0].generation_number),
        promptText: genRes.rows[0].prompt_text,
        fullAssetId: genRes.rows[0].full_asset_id,
      };
    }
  }

  const histRes = await pool.query<{ role: 'USER' | 'ASSISTANT'; content: string }>(
    `SELECT role, content
       FROM r1_ai_chat_messages
      WHERE session_id = $1
      ORDER BY created_at ASC`,
    [session.id]
  );

  const aiReply = await chatRound1AssistantWithGemini({
    apiKey: ctx.apiKey,
    model: ctx.verifiedTextModel || cfg.requiredTextModel,
    allowCloudflareFallback: cfg.imageProvider === 'cloudflare' || cfg.imageProvider === 'auto',
    challengeTitle: round.title,
    challengeTagline: round.tagline,
    challengeBrief: typeof round.config_json?.challenge_brief === 'string' ? round.config_json.challenge_brief : undefined,
    currentPrompt: String(params.currentPrompt || ''),
    selectedGeneration: selectedGen,
    history: histRes.rows,
    userMessage: cleanMsg,
  });

  // Persist both turns and increment text_chat_turns ONLY (never image credits!)
  const persisted = await withTransaction(async (client) => {
    const userTurn = await client.query(
      `INSERT INTO r1_ai_chat_messages (session_id, team_id, user_id, role, content, referenced_generation_id)
       VALUES ($1, $2, $3, 'USER', $4, $5)
       RETURNING *`,
      [session.id, params.teamId, params.userId, cleanMsg, targetGenId ?? null]
    );

    const assistantTurn = await client.query(
      `INSERT INTO r1_ai_chat_messages
         (session_id, team_id, user_id, role, content, suggested_prompt, referenced_generation_id, model_used, token_usage_json)
       VALUES ($1, $2, $3, 'ASSISTANT', $4, $5, $6, $7, $8::jsonb)
       RETURNING *`,
      [
        session.id,
        params.teamId,
        params.userId,
        aiReply.reply,
        aiReply.suggestedPrompt,
        targetGenId ?? null,
        aiReply.model,
        aiReply.tokenUsage ? JSON.stringify(aiReply.tokenUsage) : null,
      ]
    );

    await client.query(
      `UPDATE r1_generation_sessions
          SET text_chat_turns = text_chat_turns + 1,
              updated_at = NOW()
        WHERE id = $1`,
      [session.id]
    );

    return {
      userMessage: userTurn.rows[0],
      assistantMessage: assistantTurn.rows[0],
    };
  });

  return persisted;
}

export async function adminAllowRound1Resubmission(params: {
  submissionId: string;
  adminUserId: string;
  adminRole: string;
  reason: string;
}) {
  const cleanReason = params.reason.trim();
  if (cleanReason.length < 5) {
    throw Object.assign(new Error('Written justification (min 5 chars) required to unlock a locked submission.'), {
      statusCode: 422,
      code: 'REASON_REQUIRED',
    });
  }

  const res = await withTransaction(async (client) => {
    await client.query(`SET LOCAL app.allow_admin_purge = 'on'`);
    const subRes = await client.query(`SELECT * FROM r1_submissions WHERE id = $1 FOR UPDATE`, [params.submissionId]);
    if (subRes.rows.length === 0) {
      throw Object.assign(new Error('Submission not found.'), { statusCode: 404, code: 'NOT_FOUND' });
    }
    const sub = subRes.rows[0];
    if (sub.status === 'VOIDED') {
      throw Object.assign(new Error('Submission is already unlocked/voided for resubmission.'), {
        statusCode: 409,
        code: 'ALREADY_UNLOCKED',
      });
    }

    await client.query(
      `UPDATE r1_submissions
          SET status = 'VOIDED',
              is_first_finisher = FALSE,
              first_finisher_tie_group = NULL
        WHERE id = $1`,
      [sub.id]
    );

    await client.query(
      `UPDATE r1_generation_sessions
          SET workflow_status = 'IN_PROGRESS',
              submitted_at = NULL,
              locked_at = NULL,
              resubmission_count = resubmission_count + 1,
              last_resubmit_unlocked_by = $2,
              last_resubmit_unlocked_at = NOW(),
              last_resubmit_reason = $3,
              updated_at = NOW()
        WHERE round_id = 1 AND team_id = $1`,
      [sub.team_id, params.adminUserId, cleanReason]
    );

    await recomputeFirstFinisherFlags(client);

    await writeAuditLog(
      {
        actorUserId: params.adminUserId,
        actorRole: params.adminRole,
        actionType: 'R1_ADMIN_RESUBMISSION_UNLOCKED',
        targetEntity: 'R1_SUBMISSION',
        targetId: sub.id,
        reason: cleanReason,
        details: { teamId: sub.team_id, blindAlias: sub.blind_alias },
      },
      client
    );

    return { ok: true, teamId: sub.team_id, submissionId: sub.id };
  });

  invalidateSnapshotCache();
  sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
  return res;
}

export async function analyzeRound1ExceptionalQueue(actorUserId: string) {
  const roundRes = await pool.query(`SELECT title, tagline, config_json FROM rounds WHERE id = 1`);
  const round = roundRes.rows[0];
  const cfg = parseRound1Config(round?.config_json);

  const subsRes = await pool.query(
    `SELECT s.id, s.prompt_text, COALESCE(s.final_asset_id, j.output_asset_id) AS asset_id,
            s.generation_count_used
       FROM r1_submissions s
       LEFT JOIN r1_ai_jobs j ON j.submission_id = s.id AND j.status = 'SUCCEEDED'
      WHERE s.round_id = 1 AND s.status = 'LOCKED'`
  );

  let flaggedCount = 0;
  for (const row of subsRes.rows) {
    const analysis = await analyzeRound1ExceptionalSubmission({
      promptText: row.prompt_text,
      finalAssetId: row.asset_id ?? null,
      roundTitle: round.title,
      roundTagline: round.tagline,
      generationCountUsed: Number(row.generation_count_used ?? 0),
      maxGenerations: cfg.maxGenerations,
    });
    if (analysis.recommendedFlag === 'EXCEPTIONAL') flaggedCount += 1;
    await pool.query(
      `UPDATE r1_submissions
          SET ai_flag_status = $2,
              ai_flag_json = $3::jsonb,
              ai_analyzed_at = NOW()
        WHERE id = $1`,
      [row.id, analysis.recommendedFlag, JSON.stringify(analysis)]
    );
  }

  await writeAuditLog({
    actorUserId,
    actorRole: 'ADMIN',
    actionType: 'R1_AI_EXCEPTIONAL_SCAN',
    targetEntity: 'ROUND',
    targetId: '1',
    details: { scanned: subsRes.rows.length, flaggedExceptional: flaggedCount },
  }).catch(() => {});

  sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
  return { scanned: subsRes.rows.length, flaggedExceptional: flaggedCount };
}

export async function getEnhancedRound1EntriesForJudge(judgeUserId: string) {
  const roundRes = await pool.query(`SELECT status, reference_asset_id, config_json FROM rounds WHERE id = 1`);
  const round = roundRes.rows[0];
  const cfg = parseRound1Config(round?.config_json);
  const roundStatus = String(round?.status ?? 'LOCKED');
  const showIdentities = !cfg.blindJudging || roundStatus === 'REVEAL' || roundStatus === 'FINALIZED';

  if (['SUBMISSION_CLOSED', 'GENERATING', 'EVALUATION', 'REVEAL', 'FINALIZED'].includes(roundStatus)) {
    const missingAlias = await pool.query(
      `SELECT 1 FROM r1_submissions WHERE round_id = 1 AND status = 'LOCKED' AND blind_alias IS NULL LIMIT 1`
    );
    if (missingAlias.rows.length > 0) {
      await assignBlindAliasesForRound1();
    }
  }

  const entriesRes = await pool.query(
    `WITH slot_avgs AS (
       SELECT submission_id,
              slot_number,
              AVG(total_score)::numeric AS slot_avg_total
         FROM r1_judge_scores
        GROUP BY submission_id, slot_number
     ),
     slot_summary AS (
       SELECT submission_id,
              CASE
                WHEN COUNT(*) FILTER (WHERE slot_number BETWEEN 1 AND 6) > 0
                  THEN ROUND((SUM(slot_avg_total) FILTER (WHERE slot_number BETWEEN 1 AND 6) / 6.0)::numeric, 2)
                ELSE ROUND(AVG(slot_avg_total)::numeric, 2)
              END AS avg_rubric,
              COUNT(DISTINCT slot_number) FILTER (WHERE slot_number BETWEEN 1 AND 6)::int AS scored_slots_count
         FROM slot_avgs
        GROUP BY submission_id
     ),
     judge_counts AS (
       SELECT submission_id, COUNT(DISTINCT judge_user_id)::int AS judge_count
         FROM r1_judge_scores
        GROUP BY submission_id
     )
     SELECT s.id AS submission_id,
            s.blind_alias,
            s.team_id,
            s.prompt_text,
            s.char_count,
            s.status,
            s.submitted_at,
            s.submission_order,
            s.time_taken_ms,
            s.generation_number_used,
            s.generation_count_used,
            s.max_generations_allowance,
            s.is_first_finisher,
            s.first_finisher_tie_group,
            s.ai_flag_status,
            s.ai_flag_json,
            s.ai_analyzed_at,
            s.final_asset_id,
            g.thumbnail_asset_id,
            j.output_asset_id AS job_output_asset_id,
            j.status AS job_status,
            t.team_code,
            t.team_name,
            u.display_name AS participant_name,
            js.score_subject,
            js.score_composition,
            js.score_spatial,
            js.score_color_lighting,
            js.score_background,
            js.score_fine_details,
            js.total_score,
            js.judge_notes,
            js.is_locked,
            ss.avg_rubric AS average_rubric_score,
            COALESCE(ss.scored_slots_count, 0)::int AS scored_slots_count,
            COALESCE(jc.judge_count, 0)::int AS judge_score_count,
            COALESCE(b.bonus_total, 0)::numeric AS bonus_total
       FROM r1_submissions s
       JOIN teams t ON t.id = s.team_id
       LEFT JOIN users u ON u.id = s.submitted_by_user_id
       LEFT JOIN r1_generations g ON g.id = s.selected_generation_id
       LEFT JOIN r1_ai_jobs j ON j.submission_id = s.id AND j.status = 'SUCCEEDED'
       LEFT JOIN r1_judge_scores js ON js.submission_id = s.id AND js.judge_user_id = $1 AND js.slot_number = 0
       LEFT JOIN slot_summary ss ON ss.submission_id = s.id
       LEFT JOIN judge_counts jc ON jc.submission_id = s.id
       LEFT JOIN (
         SELECT submission_id, COALESCE(SUM(points), 0) AS bonus_total
           FROM r1_bonus_point_awards
          GROUP BY submission_id
       ) b ON b.submission_id = s.id
      WHERE s.round_id = 1 AND s.status = 'LOCKED'
      ORDER BY COALESCE(s.submission_order, 999999) ASC, s.submitted_at ASC, s.blind_alias ASC NULLS LAST`,
    [judgeUserId]
  );

  const [bonusRes, slotDefsRes, slotSubsRes, allSlotScoresRes] = await Promise.all([
    pool.query(
      `SELECT a.id, a.submission_id, a.points, a.reason_code, a.justification, a.created_at, u.display_name AS judge_name
         FROM r1_bonus_point_awards a
         JOIN users u ON u.id = a.judge_user_id
        ORDER BY a.created_at DESC`
    ),
    fetchRound1Slots(pool),
    pool.query(
      `SELECT ss.*, g.generation_number, g.thumbnail_asset_id
         FROM r1_slot_submissions ss
         LEFT JOIN r1_generations g ON g.id = ss.selected_generation_id
        ORDER BY ss.slot_number ASC`
    ).catch(() => ({ rows: [] as any[] })),
    pool.query(
      `SELECT submission_id, judge_user_id, slot_number,
              score_subject, score_composition, score_spatial,
              score_color_lighting, score_background, score_fine_details,
              total_score, judge_notes, is_locked
         FROM r1_judge_scores
        WHERE slot_number BETWEEN 1 AND 6`
    ).catch(() => ({ rows: [] as any[] })),
  ]);

  const bonusBySub = new Map<string, any[]>();
  for (const row of bonusRes.rows) {
    const arr = bonusBySub.get(row.submission_id) ?? [];
    arr.push(row);
    bonusBySub.set(row.submission_id, arr);
  }

  const slotSubsByTeamSlot = new Map<string, any>();
  for (const r of slotSubsRes.rows) {
    slotSubsByTeamSlot.set(`${r.team_id}:${r.slot_number}`, r);
  }
  const slotDefsMap = new Map<number, Round1SlotRow>();
  for (const d of slotDefsRes) {
    slotDefsMap.set(Number(d.slot_number), d);
  }
  const slotScoreBySubSlot = new Map<string, any[]>();
  for (const sc of allSlotScoresRes.rows) {
    const key = `${sc.submission_id}:${sc.slot_number}`;
    const arr = slotScoreBySubSlot.get(key) ?? [];
    arr.push(sc);
    slotScoreBySubSlot.set(key, arr);
  }

  // Detect ties on average/effective total score so tie-breaker evidence lights up cleanly
  const scoreCounts = new Map<string, number>();
  const computedRows = entriesRes.rows.map((r) => {
    const baseAvg = r.average_rubric_score !== null ? Number(r.average_rubric_score) : null;
    const bonusTotal = Number(r.bonus_total ?? 0);
    const effective = baseAvg !== null ? Math.round((baseAvg + bonusTotal) * 100) / 100 : null;
    if (effective !== null) {
      const k = effective.toFixed(2);
      scoreCounts.set(k, (scoreCounts.get(k) ?? 0) + 1);
    }
    return { ...r, _effective: effective, _bonusTotal: bonusTotal };
  });

  const entries = computedRows.map((row) => {
    const effective = row._effective;
    const isTiedScore = effective !== null && (scoreCounts.get(effective.toFixed(2)) ?? 0) > 1;
    const outputAssetId = row.final_asset_id ?? row.job_output_asset_id ?? null;

    const slotsForEntry = [];
    for (let sNum = 1; sNum <= cfg.slotCount; sNum++) {
      const def = slotDefsMap.get(sNum);
      const teamSlotSub = slotSubsByTeamSlot.get(`${row.team_id}:${sNum}`);
      const slotScores = slotScoreBySubSlot.get(`${row.submission_id}:${sNum}`) ?? [];
      const mySlotScore = slotScores.find((sc) => sc.judge_user_id === judgeUserId) ?? null;
      const avgSlotScore =
        slotScores.length > 0
          ? Math.round((slotScores.reduce((acc, sc) => acc + Number(sc.total_score), 0) / slotScores.length) * 100) / 100
          : null;
      slotsForEntry.push({
        slot_number: sNum,
        slot_title: def?.title ?? `Reference Scene ${String(sNum).padStart(2, '0')}`,
        reference_asset_id: def?.reference_asset_id ?? (sNum === 1 ? round?.reference_asset_id ?? null : null),
        submission_status: teamSlotSub?.status ?? (outputAssetId && sNum === 1 ? 'SUBMITTED' : 'MISSING'),
        auto_saved: Boolean(teamSlotSub?.auto_saved),
        output_asset_id: teamSlotSub?.final_asset_id ?? (sNum === 1 ? outputAssetId : null),
        thumbnail_asset_id: teamSlotSub?.thumbnail_asset_id ?? teamSlotSub?.final_asset_id ?? (sNum === 1 ? row.thumbnail_asset_id ?? outputAssetId : null),
        prompt_text: teamSlotSub?.prompt_text ?? (sNum === 1 ? row.prompt_text : ''),
        generation_number_used: teamSlotSub?.generation_number ?? (sNum === 1 ? row.generation_number_used : null),
        submitted_at: teamSlotSub?.submitted_at ?? (sNum === 1 ? row.submitted_at : null),
        my_score: mySlotScore
          ? {
              score_subject: Number(mySlotScore.score_subject),
              score_composition: Number(mySlotScore.score_composition),
              score_spatial: Number(mySlotScore.score_spatial),
              score_color_lighting: Number(mySlotScore.score_color_lighting),
              score_background: Number(mySlotScore.score_background),
              score_fine_details: Number(mySlotScore.score_fine_details),
              total_score: Number(mySlotScore.total_score),
              judge_notes: mySlotScore.judge_notes ?? '',
              is_locked: Boolean(mySlotScore.is_locked),
            }
          : null,
        average_slot_score: avgSlotScore,
      });
    }

    const base: Record<string, any> = {
      submission_id: row.submission_id,
      blind_alias: row.blind_alias,
      prompt_text: row.prompt_text,
      char_count: Number(row.char_count ?? 0),
      status: row.status,
      submitted_at: row.submitted_at,
      submission_order: row.submission_order ? Number(row.submission_order) : null,
      time_taken_ms: row.time_taken_ms !== null ? Number(row.time_taken_ms) : null,
      generation_number_used: row.generation_number_used !== null ? Number(row.generation_number_used) : null,
      generation_count_used: Number(row.generation_count_used ?? 0),
      max_generations_allowance: row.max_generations_allowance !== null ? Number(row.max_generations_allowance) : cfg.maxGenerations,
      is_first_finisher: cfg.firstFinisherEnabled && Boolean(row.is_first_finisher),
      first_finisher_tie_group: row.first_finisher_tie_group ? Number(row.first_finisher_tie_group) : null,
      ai_flag_status: row.ai_flag_status,
      ai_flag_json: row.ai_flag_json,
      ai_analyzed_at: row.ai_analyzed_at,
      output_asset_id: outputAssetId,
      thumbnail_asset_id: row.thumbnail_asset_id ?? outputAssetId,
      job_status: row.final_asset_id ? 'SUCCEEDED' : row.job_status ?? 'PENDING',
      score_subject: row.score_subject !== null ? Number(row.score_subject) : null,
      score_composition: row.score_composition !== null ? Number(row.score_composition) : null,
      score_spatial: row.score_spatial !== null ? Number(row.score_spatial) : null,
      score_color_lighting: row.score_color_lighting !== null ? Number(row.score_color_lighting) : null,
      score_background: row.score_background !== null ? Number(row.score_background) : null,
      score_fine_details: row.score_fine_details !== null ? Number(row.score_fine_details) : null,
      total_score: row.total_score !== null ? Number(row.total_score) : null,
      average_rubric_score: row.average_rubric_score !== null ? Number(row.average_rubric_score) : null,
      scored_slots_count: Number(row.scored_slots_count ?? 0),
      bonus_total: row._bonusTotal,
      effective_total_score: effective,
      is_score_tied: isTiedScore,
      judge_score_count: Number(row.judge_score_count ?? 0),
      judge_notes: row.judge_notes ?? '',
      is_locked: Boolean(row.is_locked),
      bonus_awards: bonusBySub.get(row.submission_id) ?? [],
      slots: slotsForEntry,
    };

    // Preserve strict blind-judging guarantees during blind EVALUATION, while surfacing
    // participant & team identities once revealed or when Blind Judging is turned off in CMS.
    if (showIdentities) {
      base.team_id = row.team_id;
      base.team_code = row.team_code;
      base.team_name = row.team_name;
      base.participant_name = row.participant_name || row.team_name;
    }

    return base;
  });

  return {
    referenceAssetId: round?.reference_asset_id ?? null,
    roundStatus,
    totalLockedCount: entries.length,
    config: cfg,
    entries,
  };
}

export async function awardRound1BonusPoints(params: {
  submissionId: string;
  judgeUserId: string;
  points: number;
  reasonCode:
    | 'EXCEPTIONAL_CREATIVITY'
    | 'FIRST_FINISHER_EXCELLENCE'
    | 'TIE_BREAKER_RESOLUTION'
    | 'CHALLENGE_MASTERY'
    | 'TECHNICAL_EXECUTION';
  justification: string;
  confirmAward: boolean;
}) {
  if (!params.confirmAward) {
    throw Object.assign(new Error('Explicit judge confirmation is required to award bonus points.'), {
      statusCode: 422,
      code: 'CONFIRMATION_REQUIRED',
    });
  }
  const cleanJust = params.justification.trim();
  if (cleanJust.length < 10) {
    throw Object.assign(new Error('Written justification (min 10 characters) is required for every bonus award.'), {
      statusCode: 422,
      code: 'JUSTIFICATION_REQUIRED',
    });
  }

  const awarded = await withTransaction(async (client) => {
    const roundRes = await client.query(`SELECT status, config_json FROM rounds WHERE id = 1`);
    const cfg = parseRound1Config(roundRes.rows[0]?.config_json);
    if (!cfg.bonusPointsEnabled) {
      throw Object.assign(
        new Error('Bonus points are disabled by competition rules. Super Admin/Admin must enable them in Round 1 CMS first.'),
        { statusCode: 403, code: 'BONUS_POINTS_DISABLED' }
      );
    }

    if (!Number.isFinite(params.points) || params.points <= 0 || params.points > cfg.maxBonusPoints) {
      throw Object.assign(
        new Error(`Bonus points must be between 0.5 and ${cfg.maxBonusPoints} points.`),
        { statusCode: 422, code: 'INVALID_BONUS_POINTS' }
      );
    }

    const subRes = await client.query<{ id: string; team_id: string; status: string; blind_alias: string | null }>(
      `SELECT id, team_id, status, blind_alias FROM r1_submissions WHERE id = $1 FOR UPDATE`,
      [params.submissionId]
    );
    if (subRes.rows.length === 0 || subRes.rows[0].status !== 'LOCKED') {
      throw Object.assign(new Error('Only locked Round 1 submissions can receive bonus points.'), {
        statusCode: 404,
        code: 'SUBMISSION_NOT_FOUND',
      });
    }
    const sub = subRes.rows[0];

    const sumRes = await client.query<{ total: number }>(
      `SELECT COALESCE(SUM(points), 0)::numeric AS total FROM r1_bonus_point_awards WHERE submission_id = $1`,
      [sub.id]
    );
    const currentBonus = Number(sumRes.rows[0]?.total ?? 0);
    if (currentBonus + params.points > cfg.maxBonusPoints) {
      throw Object.assign(
        new Error(
          `Awarding +${params.points} would exceed the configured Round 1 bonus cap (${cfg.maxBonusPoints} max; currently ${currentBonus}).`
        ),
        { statusCode: 409, code: 'BONUS_CAP_EXCEEDED' }
      );
    }

    const awardIns = await client.query(
      `INSERT INTO r1_bonus_point_awards
         (submission_id, team_id, judge_user_id, points, reason_code, justification, confirmed_by_judge)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE)
       RETURNING *`,
      [sub.id, sub.team_id, params.judgeUserId, params.points, params.reasonCode, cleanJust]
    );

    await client.query(
      `INSERT INTO score_entries (team_id, round_id, category, points_delta, score_source, actor_user_id, reason)
       VALUES ($1, 1, 'ROUND1_BONUS', $2, 'HUMAN_JUDGE', $3, $4)`,
      [sub.team_id, params.points, params.judgeUserId, `${params.reasonCode}: ${cleanJust}`]
    );
    await client.query(
      `INSERT INTO round_participation (round_id, team_id, eligibility_status, computed_total_score)
       VALUES (1, $1, 'ELIGIBLE', $2)
       ON CONFLICT (round_id, team_id) DO UPDATE
         SET computed_total_score = COALESCE((
           SELECT SUM(s1.points_delta)
             FROM score_entries s1
            WHERE s1.round_id = 1
              AND s1.team_id = $1
              AND NOT EXISTS (SELECT 1 FROM score_entries s2 WHERE s2.supersedes_entry_id = s1.id)
         ), 0)`,
      [sub.team_id, params.points]
    );

    await writeAuditLog(
      {
        actorUserId: params.judgeUserId,
        actorRole: 'JUDGE',
        actionType: 'R1_JUDGE_BONUS_AWARDED',
        targetEntity: 'R1_SUBMISSION',
        targetId: sub.id,
        reason: cleanJust,
        details: {
          awardId: awardIns.rows[0].id,
          teamId: sub.team_id,
          blindAlias: sub.blind_alias,
          points: params.points,
          reasonCode: params.reasonCode,
        },
      },
      client
    );

    return {
      award: awardIns.rows[0],
      newBonusTotal: currentBonus + params.points,
    };
  });

  await notifyLeaderboardUpdate(1);
  sseHub.emit('event:auth', 'state_update', { type: 'EVALUATION_DATA_UPDATED', roundId: 1 });
  return awarded;
}
