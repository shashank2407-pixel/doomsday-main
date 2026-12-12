import { DbQueryable, pool, withTransaction } from '../../db/pool';
import { writeAuditLog } from './auditService';
import { sseHub } from './sseHubService';
import { clearSessionCache } from '../../middleware/authMiddleware';

/**
 * Verifies a round is ACTIVE and the event is NOT currently in EMERGENCY_PAUSED.
 */
export async function assertRoundActiveAndUnpaused(db: DbQueryable, roundId: number) {
  const res = await db.query(
    `SELECT r.*, e.global_status, NOW() AS server_now
       FROM rounds r
       CROSS JOIN event_state e
      WHERE r.id = $1 AND e.id = 1`,
    [roundId]
  );
  const row = res.rows[0];
  if (!row) {
    throw Object.assign(new Error(`Round ${roundId} not found.`), { statusCode: 404, code: 'NOT_FOUND' });
  }
  if (row.global_status === 'EMERGENCY_PAUSED' || row.paused_at !== null) {
    throw Object.assign(new Error('Event is temporarily paused by Command.'), { statusCode: 403, code: 'EVENT_PAUSED' });
  }
  if (row.status !== 'ACTIVE') {
    throw Object.assign(new Error(`Round ${roundId} is not currently active.`), { statusCode: 403, code: 'ROUND_NOT_ACTIVE' });
  }
  return row;
}

export type GlobalStatus =
  | 'SETUP'
  | 'READY'
  | 'ROUND_INTRO'
  | 'ROUND_ACTIVE'
  | 'ROUND_LOCKED'
  | 'EVALUATION'
  | 'RESULTS'
  | 'ELIMINATION'
  | 'EMERGENCY_PAUSED'
  | 'COMPLETED';

const ALLOWED_TRANSITIONS: Record<GlobalStatus, GlobalStatus[]> = {
  SETUP: ['READY'],
  READY: ['ROUND_INTRO', 'ROUND_ACTIVE', 'SETUP'],
  ROUND_INTRO: ['ROUND_ACTIVE', 'READY'],
  ROUND_ACTIVE: ['EMERGENCY_PAUSED', 'ROUND_LOCKED'],
  EMERGENCY_PAUSED: ['ROUND_ACTIVE', 'ROUND_LOCKED', 'READY'],
  ROUND_LOCKED: ['EVALUATION', 'ROUND_ACTIVE'],
  EVALUATION: ['RESULTS'],
  RESULTS: ['ELIMINATION', 'COMPLETED'],
  ELIMINATION: ['READY', 'ROUND_INTRO', 'COMPLETED'],
  COMPLETED: ['READY'],
};

let cachedSnapshot: { data: any; expiresAtMs: number } | null = null;
let inFlightSnapshot: Promise<any> | null = null;
let snapshotGeneration = 0;
const cacheInvalidateListeners = new Set<() => void>();

export function onSnapshotInvalidate(fn: () => void) {
  cacheInvalidateListeners.add(fn);
}

export function invalidateSnapshotCache() {
  snapshotGeneration += 1;
  cachedSnapshot = null;
  inFlightSnapshot = null;
  for (const fn of cacheInvalidateListeners) fn();
}

export interface Round1SlotRow {
  slot_number: number;
  title: string;
  reference_asset_id: string | null;
  observation_seconds: number;
}

export interface Round1ScheduleState {
  slotCount: number;
  slotDurationSeconds: number;
  totalDurationSeconds: number;
  observationSeconds: number;
  referenceRemainingSeconds: number;
  isReferenceVisibleNow: boolean;
  roundStatus: string;
  activeSlotNumber: number;
  slotElapsedSeconds: number;
  slotRemainingSeconds: number;
  roundRemainingSeconds: number;
  allSlotsExpired: boolean;
  activeReferenceAssetId: string | null;
  activeSlotTitle: string;
  slots: Array<Round1SlotRow & { status: 'UPCOMING' | 'ACTIVE' | 'EXPIRED' }>;
}

export function computeRound1Schedule(
  roundRow: any | undefined,
  slotRows: Round1SlotRow[],
  referenceNowMs = Date.now(),
  eventRow?: { projector_scene?: string | null; projector_payload_json?: any } | null
): Round1ScheduleState {
  const cfg = roundRow?.config_json && typeof roundRow.config_json === 'object' ? roundRow.config_json : {};
  const slotCount = Math.min(6, Math.max(1, Number(cfg.slot_count ?? 6) || 6));
  const slotDurationSeconds = Math.max(10, Number(cfg.slot_duration_seconds ?? 300) || 300);
  const totalDurationSeconds = Math.max(slotCount * slotDurationSeconds, Number(cfg.duration_seconds ?? slotCount * slotDurationSeconds) || slotCount * slotDurationSeconds);
  const roundStatus = String(roundRow?.status ?? 'LOCKED');

  const slotMap = new Map<number, Round1SlotRow>();
  for (const row of slotRows) {
    slotMap.set(Number(row.slot_number), row);
  }
  const normalizedSlots: Round1SlotRow[] = [];
  for (let i = 1; i <= slotCount; i++) {
    const existing = slotMap.get(i);
    normalizedSlots.push(
      existing ?? {
        slot_number: i,
        title: `Reference Scene ${String(i).padStart(2, '0')}`,
        reference_asset_id: i === 1 ? roundRow?.reference_asset_id ?? null : null,
        observation_seconds: 15,
      }
    );
  }

  let activeSlotNumber = 1;
  let slotElapsedSeconds = 0;
  let slotRemainingSeconds = slotDurationSeconds;
  let roundRemainingSeconds = totalDurationSeconds;
  let allSlotsExpired = false;

  if (['SUBMISSION_CLOSED', 'EVALUATION', 'REVEAL', 'FINALIZED'].includes(roundStatus)) {
    activeSlotNumber = slotCount;
    slotElapsedSeconds = slotDurationSeconds;
    slotRemainingSeconds = 0;
    roundRemainingSeconds = 0;
    allSlotsExpired = true;
  } else if (roundStatus === 'ACTIVE' && roundRow?.closes_at) {
    const pausedMs = roundRow.paused_at ? new Date(roundRow.paused_at).getTime() : null;
    const effectiveNowMs = pausedMs ?? referenceNowMs;
    const closesAtMs = new Date(roundRow.closes_at).getTime();
    roundRemainingSeconds = Math.max(0, Math.ceil((closesAtMs - effectiveNowMs) / 1000));
    const elapsedTotal = Math.max(0, totalDurationSeconds - roundRemainingSeconds);
    if (roundRemainingSeconds <= 0) {
      activeSlotNumber = slotCount;
      slotElapsedSeconds = slotDurationSeconds;
      slotRemainingSeconds = 0;
      allSlotsExpired = true;
    } else {
      const zeroIdx = Math.min(slotCount - 1, Math.floor(elapsedTotal / slotDurationSeconds));
      activeSlotNumber = zeroIdx + 1;
      slotElapsedSeconds = elapsedTotal - zeroIdx * slotDurationSeconds;
      slotRemainingSeconds = Math.max(0, slotDurationSeconds - slotElapsedSeconds);
    }
  }

  const activeSlotObj = normalizedSlots.find((s) => s.slot_number === activeSlotNumber);
  const configuredObsSec = Math.max(5, Number(activeSlotObj?.observation_seconds ?? cfg.observation_seconds ?? 15) || 15);
  const observationSeconds = Math.min(slotDurationSeconds, configuredObsSec);
  const rawRevealStartMs = Number(eventRow?.projector_payload_json?.r1RevealStartedAtMs ?? 0);
  const manualRevealActive =
    Number.isFinite(rawRevealStartMs) &&
    rawRevealStartMs > 0 &&
    eventRow?.projector_scene === 'R1_REFERENCE_15S' &&
    referenceNowMs - rawRevealStartMs >= 0 &&
    referenceNowMs - rawRevealStartMs < observationSeconds * 1000;
  const manualRefRem = manualRevealActive
    ? Math.max(0, Math.ceil((observationSeconds * 1000 - (referenceNowMs - rawRevealStartMs)) / 1000))
    : 0;

  let referenceRemainingSeconds = 0;
  let isReferenceVisibleNow = false;
  if (['REVEAL', 'FINALIZED'].includes(roundStatus)) {
    isReferenceVisibleNow = true;
    referenceRemainingSeconds = 0;
  } else if (roundStatus === 'ACTIVE' && !allSlotsExpired) {
    if (slotElapsedSeconds < observationSeconds) {
      isReferenceVisibleNow = true;
      referenceRemainingSeconds = Math.max(0, observationSeconds - slotElapsedSeconds);
    } else if (manualRevealActive) {
      // Allow deliberate Admin "Flash 15s Reference Now" override if triggered after slot reveal ended
      const closesAtMs = roundRow?.closes_at ? new Date(roundRow.closes_at).getTime() : 0;
      const slotStartMs = closesAtMs - (slotCount - activeSlotNumber + 1) * slotDurationSeconds * 1000;
      if (rawRevealStartMs >= slotStartMs) {
        isReferenceVisibleNow = true;
        referenceRemainingSeconds = manualRefRem;
      }
    }
  } else if (roundStatus === 'OBSERVATION' || manualRevealActive) {
    isReferenceVisibleNow = manualRevealActive || roundStatus === 'OBSERVATION';
    referenceRemainingSeconds = manualRevealActive ? manualRefRem : observationSeconds;
  }

  const annotatedSlots = normalizedSlots.map((s) => {
    let status: 'UPCOMING' | 'ACTIVE' | 'EXPIRED' = 'UPCOMING';
    if (allSlotsExpired) status = 'EXPIRED';
    else if (roundStatus !== 'ACTIVE') status = 'UPCOMING';
    else if (s.slot_number < activeSlotNumber) status = 'EXPIRED';
    else if (s.slot_number === activeSlotNumber) status = 'ACTIVE';
    return { ...s, status };
  });

  return {
    slotCount,
    slotDurationSeconds,
    totalDurationSeconds,
    observationSeconds,
    referenceRemainingSeconds,
    isReferenceVisibleNow,
    roundStatus,
    activeSlotNumber,
    slotElapsedSeconds,
    slotRemainingSeconds,
    roundRemainingSeconds,
    allSlotsExpired,
    activeReferenceAssetId:
      activeSlotObj?.reference_asset_id ?? (activeSlotNumber === 1 ? roundRow?.reference_asset_id ?? null : null),
    activeSlotTitle: activeSlotObj?.title ?? `Reference Scene ${String(activeSlotNumber).padStart(2, '0')}`,
    slots: annotatedSlots,
  };
}

export async function getPublicEventSnapshot() {
  const now = Date.now();
  if (cachedSnapshot && now < cachedSnapshot.expiresAtMs) {
    const r1 = cachedSnapshot.data.rounds?.find((r: any) => Number(r.id) === 1);
    const round1Schedule = computeRound1Schedule(r1, cachedSnapshot.data.round1Slots ?? [], now, cachedSnapshot.data.event);
    return { ...cachedSnapshot.data, round1Schedule, serverNowMs: now };
  }
  if (inFlightSnapshot) {
    const data = await inFlightSnapshot;
    const nowInFlight = Date.now();
    const r1 = data.rounds?.find((r: any) => Number(r.id) === 1);
    const round1Schedule = computeRound1Schedule(r1, data.round1Slots ?? [], nowInFlight, data.event);
    return { ...data, round1Schedule, serverNowMs: nowInFlight };
  }

  const gen = snapshotGeneration;
  const loader = (async () => {
    const [stateRes, roundsRes, countsRes, activeDecreeRes, r1SlotsRes] = await Promise.all([
      pool.query(
        `SELECT event_title, global_status, active_round_number, initial_squad_count,
                projector_scene, projector_payload_json, round_intro_version,
                intro_skip_requested, banner_message, banner_severity, version, updated_at
           FROM event_state WHERE id = 1`
      ),
      pool.query(
        `SELECT id, slug, title, theme_hero, tagline, status, advancement_count,
                reference_asset_id, opens_at, closes_at, paused_at, grace_buffer_seconds,
                config_json, results_published, version
           FROM rounds ORDER BY id ASC`
      ),
      pool.query(
        `SELECT status, COUNT(*)::int AS count FROM teams GROUP BY status`
      ),
      pool.query(
        `SELECT id, title, effect_code, description, expires_at
           FROM r5_doom_decrees
          WHERE is_currently_active = TRUE AND expires_at > NOW()
          ORDER BY activated_at DESC LIMIT 1`
      ),
      pool.query(
        `SELECT slot_number, title, reference_asset_id, observation_seconds
           FROM r1_reference_slots
          ORDER BY slot_number ASC`
      ).catch(() => ({ rows: [] as Round1SlotRow[] })),
    ]);
    const nowSnap = Date.now();
    const r1Row = roundsRes.rows.find((r: any) => Number(r.id) === 1);
    const round1Slots = r1SlotsRes.rows as Round1SlotRow[];
    const payload = {
      serverNowMs: nowSnap,
      event: stateRes.rows[0],
      rounds: roundsRes.rows,
      teamCounts: countsRes.rows,
      activeDoomDecree: activeDecreeRes.rows[0] ?? null,
      round1Slots,
      round1Schedule: computeRound1Schedule(r1Row, round1Slots, nowSnap, stateRes.rows[0]),
    };
    if (snapshotGeneration === gen) {
      cachedSnapshot = { data: payload, expiresAtMs: Date.now() + 1000 };
    }
    return payload;
  })().finally(() => {
    if (inFlightSnapshot === loader) inFlightSnapshot = null;
  });

  inFlightSnapshot = loader;
  return loader;
}

export async function transitionEventState(params: {
  actorUserId: string;
  actorRole: 'ADMIN' | 'SUPER_ADMIN';
  targetStatus: GlobalStatus;
  roundNumber?: number;
  expectedVersion?: number;
  reason?: string;
  forceSuperAdmin?: boolean;
}) {
  const result = await withTransaction(async (client) => {
    const stateRes = await client.query('SELECT * FROM event_state WHERE id = 1 FOR UPDATE');
    const current = stateRes.rows[0];
    const fromStatus = current.global_status as GlobalStatus;

    if (params.expectedVersion !== undefined && current.version !== params.expectedVersion) {
      throw Object.assign(new Error('State was modified by another operator. Refresh and retry.'), {
        statusCode: 409,
        code: 'VERSION_CONFLICT',
      });
    }

    if (params.forceSuperAdmin) {
      if (params.actorRole !== 'SUPER_ADMIN') {
        throw Object.assign(new Error('Only SUPER_ADMIN may perform emergency state overrides.'), {
          statusCode: 403,
          code: 'FORBIDDEN',
        });
      }
      if (!params.reason || params.reason.trim().length < 5) {
        throw Object.assign(new Error('Mandatory reason (min 5 chars) required for override.'), {
          statusCode: 400,
          code: 'REASON_REQUIRED',
        });
      }
    } else {
      const allowed = ALLOWED_TRANSITIONS[fromStatus] ?? [];
      if (!allowed.includes(params.targetStatus)) {
        throw Object.assign(new Error(`Invalid transition from ${fromStatus} to ${params.targetStatus}.`), {
          statusCode: 409,
          code: 'INVALID_STATE_TRANSITION',
        });
      }
    }

    const roundId = params.roundNumber ?? current.active_round_number ?? 1;
    let nextIntroVersion = current.round_intro_version;
    let skipIntro = current.intro_skip_requested;
    let nextProjectorScene = current.projector_scene;
    let nextProjectorPayload =
      current.projector_payload_json && typeof current.projector_payload_json === 'object'
        ? { ...current.projector_payload_json }
        : {};

    if (params.targetStatus === 'ROUND_INTRO') {
      if (roundId > 1 && !params.forceSuperAdmin) {
        const prevRound = await client.query('SELECT status FROM rounds WHERE id = $1', [roundId - 1]);
        if (prevRound.rows[0]?.status !== 'FINALIZED') {
          throw Object.assign(new Error(`Round ${roundId - 1} must be finalized before starting Round ${roundId}.`), {
            statusCode: 409,
            code: 'PRIOR_ROUND_NOT_FINALIZED',
          });
        }
      }
      nextIntroVersion += 1;
      skipIntro = false;
      nextProjectorScene = 'ROUND_INTRO';
      await client.query(`UPDATE rounds SET status = 'INTRO', version = version + 1, updated_at = NOW() WHERE id = $1`, [roundId]);
    } else if (params.targetStatus === 'ROUND_ACTIVE') {
      const roundRow = (await client.query('SELECT * FROM rounds WHERE id = $1 FOR UPDATE', [roundId])).rows[0];
      const cfgCheck = roundRow?.config_json ?? {};
      if (roundId === 2 && cfgCheck.published === false && !params.forceSuperAdmin) {
        throw Object.assign(new Error('Round 2 configuration is marked unpublished/draft in CMS. Validate and publish before activating.'), {
          statusCode: 400,
          code: 'ROUND2_NOT_PUBLISHED',
        });
      }
      if (fromStatus === 'EMERGENCY_PAUSED' && roundRow.paused_at && roundRow.closes_at) {
        await client.query(
          `UPDATE rounds
              SET status = 'ACTIVE',
                  closes_at = closes_at + (NOW() - paused_at),
                  paused_at = NULL,
                  version = version + 1,
                  updated_at = NOW()
            WHERE id = $1`,
          [roundId]
        );
      } else {
        const cfg = roundRow.config_json ?? {};
        const r1SlotCount = Math.min(6, Math.max(1, Number(cfg.slot_count ?? 6) || 6));
        const r1SlotDur = Math.max(10, Number(cfg.slot_duration_seconds ?? 300) || 300);
        const r1Duration = Number(cfg.duration_seconds ?? r1SlotCount * r1SlotDur);
        const r3Duration = cfg.test_mode?.enabled
          ? Number(cfg.test_mode.accelerated_duration_seconds ?? 30)
          : Number(cfg.duration_seconds ?? 1800);
        const durationSec =
          roundId === 1
            ? r1Duration
            : roundId === 3
            ? r3Duration
            : roundId === 2
            ? (cfg.duration_seconds ?? 1800)
            : roundId === 5
            ? Number(cfg.duration_seconds ?? 3600)
            : 3600;
        await client.query(
          `UPDATE rounds
              SET status = 'ACTIVE',
                  opens_at = NOW(),
                  closes_at = NOW() + ($2 || ' seconds')::interval,
                  paused_at = NULL,
                  version = version + 1,
                  updated_at = NOW()
            WHERE id = $1`,
          [roundId, String(durationSec)]
        );

        // When opening a fresh Round 3 session (not resuming from EMERGENCY_PAUSED),
        // clear stale AUTO_SUBMITTED_PARTIAL / test-run locks left over from expired runs so squads aren't locked out.
        if (roundId === 3) {
          const hasBureauRes = await client.query<{ ok: boolean }>(
            `SELECT to_regclass('public.r3_bureau_submissions') IS NOT NULL AS ok`
          );
          if (hasBureauRes.rows[0]?.ok) {
            await client.query(`SET LOCAL app.allow_admin_purge = 'on'`);
            await client.query(
              `DELETE FROM r3_bureau_judge_audits
                WHERE submission_id IN (
                  SELECT id FROM r3_bureau_submissions WHERE submission_type = 'AUTO_SUBMITTED_PARTIAL' OR is_test_record = TRUE
                )`
            );
            await client.query(
              `DELETE FROM r3_bureau_ai_grading_jobs
                WHERE submission_id IN (
                  SELECT id FROM r3_bureau_submissions WHERE submission_type = 'AUTO_SUBMITTED_PARTIAL' OR is_test_record = TRUE
                )`
            );
            await client.query(
              `DELETE FROM r3_bureau_submissions WHERE submission_type = 'AUTO_SUBMITTED_PARTIAL' OR is_test_record = TRUE`
            );
            await client.query(
              `UPDATE r3_bureau_team_workspaces
                  SET submission_status = 'IN_PROGRESS',
                      submitted_at = NULL,
                      updated_at = NOW()
                WHERE submission_status = 'AUTO_SUBMITTED_PARTIAL'`
            );
          }
          await client.query(
            `UPDATE r3_submissions
                SET status = 'DRAFT',
                    locked_at = NULL
              WHERE status = 'LOCKED' AND idempotency_key IS NULL`
          );
        }
      }

      // Auto-start Round 2 Heat #1 if no heat is active yet so participants can chat immediately
      if (roundId === 2) {
        const activeHeat = await client.query(`SELECT id FROM r2_heats WHERE status = 'ACTIVE' LIMIT 1`);
        if (activeHeat.rows.length === 0) {
          const heat1 = await client.query(
            `SELECT id, duration_seconds FROM r2_heats WHERE status = 'PENDING' ORDER BY heat_number ASC LIMIT 1 FOR UPDATE`
          );
          if (heat1.rows.length > 0) {
            const hId = heat1.rows[0].id;
            const hDur = heat1.rows[0].duration_seconds ?? Number((roundRow?.config_json as any)?.duration_seconds ?? 1800);
            await client.query(
              `UPDATE r2_heats SET status = 'ACTIVE', started_at = NOW(), ends_at = NOW() + ($2 || ' seconds')::interval WHERE id = $1`,
              [hId, String(hDur)]
            );
            await client.query(
              `UPDATE r2_chat_sessions
                  SET status = 'ACTIVE', started_at = NOW(), expires_at = NOW() + ($2 || ' seconds')::interval
                WHERE heat_id = $1 AND status = 'WAITING'`,
              [hId, String(hDur)]
            );
          }
        }
      }

      // Initialize Round 5 gates for finalist/active squads on Round 5 start
      if (roundId === 5) {
        const eligibleTeams = await client.query(
          `SELECT id FROM teams WHERE status IN ('ACTIVE', 'FINALIST')`
        );
        for (const t of eligibleTeams.rows) {
          await client.query(`UPDATE teams SET status = 'FINALIST', updated_at = NOW() WHERE id = $1 AND status = 'ACTIVE'`, [t.id]);
          for (let g = 1; g <= 5; g++) {
            await client.query(
              `INSERT INTO r5_team_progress (team_id, gate_number, status, unlocked_at)
               VALUES ($1, $2, $3, CASE WHEN $2 = 1 THEN NOW() ELSE NULL END)
               ON CONFLICT (team_id, gate_number) DO NOTHING`,
              [t.id, g, g === 1 ? 'UNLOCKED' : 'LOCKED']
            );
          }
        }
      }

      // Ensure round_participation records exist for active squads
      await client.query(
        `INSERT INTO round_participation (round_id, team_id, eligibility_status)
         SELECT $1, id, 'ELIGIBLE' FROM teams WHERE status IN ('ACTIVE', 'FINALIST')
         ON CONFLICT (round_id, team_id) DO NOTHING`,
        [roundId]
      );
      if (fromStatus !== 'EMERGENCY_PAUSED') {
        if (roundId === 1) {
          nextProjectorScene = 'R1_REFERENCE_15S';
          nextProjectorPayload = {
            ...nextProjectorPayload,
            r1RevealStartedAtMs: Date.now(),
          };
        } else if (roundId === 2) {
          nextProjectorScene = 'R2_LIVE_CHAT';
        } else if (roundId === 5) {
          nextProjectorScene = 'R5_VAULT_BOARD';
        } else {
          nextProjectorScene = 'EVENT_OPENING';
        }
      }
    } else if (params.targetStatus === 'EMERGENCY_PAUSED') {
      if (!params.reason || params.reason.trim().length < 5) {
        throw Object.assign(new Error('Mandatory reason (min 5 chars) required to pause.'), { statusCode: 400, code: 'REASON_REQUIRED' });
      }
      await client.query(
        `UPDATE rounds SET paused_at = NOW(), version = version + 1, updated_at = NOW() WHERE id = $1`,
        [roundId]
      );
    } else if (params.targetStatus === 'ROUND_LOCKED') {
      await client.query(
        `UPDATE rounds SET status = 'SUBMISSION_CLOSED', version = version + 1, updated_at = NOW() WHERE id = $1`,
        [roundId]
      );
      if (roundId === 1) {
        const { reconcileAllRound1SlotsWithClient } = await import('../round1OverhaulService');
        await reconcileAllRound1SlotsWithClient(client, true);
        const { assignBlindAliasesForRound1WithClient } = await import('../round1Service');
        await assignBlindAliasesForRound1WithClient(client);
      }
      // Auto-lock Round 3 drafts if configured
      if (roundId === 3) {
        await client.query(
          `UPDATE r3_submissions SET status = 'LOCKED', locked_at = NOW() WHERE status = 'DRAFT'`
        );
      }
      if (roundId === 5) {
        await client.query(`UPDATE rounds SET closes_at = LEAST(COALESCE(closes_at, NOW()), NOW()) WHERE id = 5`);
      }
    } else if (params.targetStatus === 'EVALUATION') {
      await client.query(
        `UPDATE rounds SET status = 'EVALUATION', version = version + 1, updated_at = NOW() WHERE id = $1`,
        [roundId]
      );
      if (roundId === 1) {
        const { reconcileAllRound1SlotsWithClient } = await import('../round1OverhaulService');
        await reconcileAllRound1SlotsWithClient(client, true);
        const { assignBlindAliasesForRound1WithClient } = await import('../round1Service');
        await assignBlindAliasesForRound1WithClient(client);
      }
      if (roundId === 3) {
        await client.query(
          `UPDATE r3_submissions SET status = 'LOCKED', locked_at = NOW() WHERE status = 'DRAFT'`
        );
      }
    } else if (params.targetStatus === 'RESULTS') {
      await client.query(
        `UPDATE rounds SET status = 'REVEAL', results_published = TRUE, version = version + 1, updated_at = NOW() WHERE id = $1`,
        [roundId]
      );
      nextProjectorScene = 'LEADERBOARD';
    } else if (params.targetStatus === 'ELIMINATION') {
      nextProjectorScene = 'ELIMINATION_CEREMONY';
    } else if (params.targetStatus === 'READY') {
      await client.query(
        `UPDATE rounds SET status = 'READY', version = version + 1, updated_at = NOW() WHERE id = $1 AND status = 'LOCKED'`,
        [roundId]
      );
      nextProjectorScene = 'EVENT_OPENING';
    } else if (params.targetStatus === 'COMPLETED') {
      await client.query(
        `UPDATE rounds
            SET status = 'FINALIZED',
                paused_at = NULL,
                version = version + 1,
                updated_at = NOW()
          WHERE status IN ('INTRO', 'ACTIVE', 'SUBMISSION_CLOSED', 'EVALUATION', 'REVEAL')`
      );
      nextProjectorScene = 'LEADERBOARD';
    }

    await client.query(
      `UPDATE event_state
          SET global_status = $1,
              active_round_number = $2,
              round_intro_version = $3,
              intro_skip_requested = $4,
              projector_scene = $5,
              projector_payload_json = $6,
              version = version + 1,
              updated_at = NOW()
        WHERE id = 1`,
      [
        params.targetStatus,
        roundId,
        nextIntroVersion,
        skipIntro,
        nextProjectorScene,
        JSON.stringify(nextProjectorPayload),
      ]
    );

    await writeAuditLog({
      actorUserId: params.actorUserId,
      actorRole: params.actorRole,
      actionType: params.forceSuperAdmin ? 'SUPER_ADMIN_STATE_OVERRIDE' : 'EVENT_STATE_TRANSITION',
      targetEntity: 'EVENT_STATE',
      targetId: String(roundId),
      reason: params.reason,
      details: { fromStatus, toStatus: params.targetStatus, roundId },
    }, client);

    return { fromStatus, toStatus: params.targetStatus, roundId };
  });

  invalidateSnapshotCache();
  if (params.targetStatus === 'ROUND_ACTIVE' && result.roundId === 5) {
    // Teams promote from ACTIVE -> FINALIST on Round 5 open; flush cached teamStatus immediately.
    clearSessionCache();
  }
  if (params.targetStatus === 'RESULTS') {
    if (result.roundId === 1) {
      const { aggregateRound1Scores } = await import('../round1Service');
      await aggregateRound1Scores(params.actorUserId).catch(() => {});
    } else if (result.roundId === 3) {
      const { recomputeRound3Totals } = await import('../round3Service');
      await recomputeRound3Totals(params.actorUserId).catch(() => {});
    }
  }
  const snapshot = await getPublicEventSnapshot();
  sseHub.broadcastPublicState(snapshot);

  if (params.targetStatus === 'RESULTS') {
    const { notifyLeaderboardUpdate } = await import('./scoringService');
    await notifyLeaderboardUpdate(result.roundId).catch(() => {});
  }

  if (params.targetStatus === 'ROUND_LOCKED' && result.roundId === 3) {
    const { autoSubmitExpiredRound3Workspaces } = await import('../round3BureauService');
    await autoSubmitExpiredRound3Workspaces('ADMIN_LOCK').catch(() => {});
  }
  if (result.roundId === 5 && ['ROUND_LOCKED', 'EVALUATION', 'RESULTS'].includes(params.targetStatus)) {
    const { autoFinalizeExpiredRound5Runs } = await import('../round5OverhaulService');
    await autoFinalizeExpiredRound5Runs('ADMIN_CLOSED_ROUND').catch(() => {});
  }

  if (params.targetStatus === 'EVALUATION') {
    if (result.roundId === 1) {
      const { enqueueAndProcessRound1Batch } = await import('../round1Service');
      await enqueueAndProcessRound1Batch(params.actorUserId).catch(() => {});
    } else if (result.roundId === 3) {
      const existingReviewed = await pool.query(
        `SELECT 1
           FROM r3_answers a
           JOIN r3_submissions s ON s.id = a.submission_id
          WHERE s.status = 'LOCKED'
            AND (a.reviewed_by_judge_id IS NOT NULL OR a.auto_match_status <> 'PENDING')
          LIMIT 1`
      );
      if (existingReviewed.rows.length === 0) {
        const { scoreRound3Auto } = await import('../round3Service');
        await scoreRound3Auto(params.actorUserId).catch(() => {});
      }
    }
    sseHub.emit('event:auth', 'state_update', {
      type: 'EVALUATION_DATA_UPDATED',
      roundId: result.roundId,
      snapshot,
    });
  }

  return result;
}
