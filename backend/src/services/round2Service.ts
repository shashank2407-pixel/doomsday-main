import { pool, withTransaction } from '../db/pool';
import { generateUltronReply } from './ai/aiRouter';
import { appendScoreEntry } from './shared/scoringService';
import { sseHub } from './shared/sseHubService';
import { writeAuditLog } from './shared/auditService';
import { assertRoundActiveAndUnpaused, invalidateSnapshotCache } from './shared/stateMachineService';

const SPEED_POINTS_LADDER = [20, 16, 12, 8, 4];

export function normalizeForPhraseMatch(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectTargetPhrase(ultronReply: string, secretTarget: string): boolean {
  const normReply = ` ${normalizeForPhraseMatch(ultronReply)} `;
  const normTarget = ` ${normalizeForPhraseMatch(secretTarget)} `;
  if (normTarget.trim().length === 0) return false;
  return normReply.includes(normTarget);
}

export function detectForbiddenWord(userMessage: string, forbiddenWords: string[], secretTarget: string): string | null {
  const cleaned = userMessage.replace(/[\u200B-\u200D\uFEFF]/g, '');
  if (detectTargetPhrase(cleaned, secretTarget)) {
    return '[TARGET_PHRASE]';
  }
  const normalizedMsg = normalizeForPhraseMatch(cleaned);
  for (const word of forbiddenWords) {
    const normWord = normalizeForPhraseMatch(word);
    if (!normWord) continue;
    const escaped = normWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`\\b${escaped}\\b`, 'i');
    if (pattern.test(normalizedMsg)) {
      return word;
    }
  }
  return null;
}

export async function getTeamRound2Session(teamId: string) {
  const sessRes = await pool.query(
    `SELECT cs.id, cs.heat_id, cs.team_id, cs.secret_target_phrase, cs.forbidden_words_json,
            cs.status, cs.started_at, cs.expires_at, cs.lockout_until, cs.lockout_count,
            cs.hint_cards_used, cs.solved_at, cs.elapsed_ms, cs.heat_position, cs.speed_points,
            (cs.hint_text IS NOT NULL AND cs.hint_cards_used > 0) AS hint_unlocked,
            CASE WHEN cs.hint_cards_used > 0 THEN cs.hint_text ELSE NULL END AS revealed_hint,
            h.heat_number, h.difficulty_tier
       FROM r2_chat_sessions cs
       JOIN r2_heats h ON h.id = cs.heat_id
      WHERE cs.team_id = $1`,
    [teamId]
  );
  if (sessRes.rows.length === 0) return null;
  const session = sessRes.rows[0];
  const msgsRes = await pool.query(
    `SELECT id, sender, message_text, triggered_forbidden, triggered_target_win,
            is_simulated_fallback, created_at
       FROM r2_chat_messages
      WHERE session_id = $1
      ORDER BY id ASC`,
    [session.id]
  );
  return { session, messages: msgsRes.rows };
}

export async function startRound2Heat(heatId: string, actorUserId: string) {
  const result = await withTransaction(async (client) => {
    const heatRes = await client.query('SELECT * FROM r2_heats WHERE id = $1 FOR UPDATE', [heatId]);
    const heat = heatRes.rows[0];
    if (!heat) throw Object.assign(new Error('Heat not found.'), { statusCode: 404, code: 'NOT_FOUND' });

    const durationSec = heat.duration_seconds ?? 240;
    await client.query(
      `UPDATE r2_heats SET status = 'ACTIVE', started_at = NOW(), ends_at = NOW() + ($2 || ' seconds')::interval WHERE id = $1`,
      [heatId, String(durationSec)]
    );
    await client.query(
      `UPDATE r2_chat_sessions
          SET status = 'ACTIVE',
              started_at = NOW(),
              expires_at = NOW() + ($2 || ' seconds')::interval,
              lockout_until = NULL
        WHERE heat_id = $1 AND status IN ('WAITING','TIMED_OUT','LOCKED_OUT')`,
      [heatId, String(durationSec)]
    );
    await writeAuditLog({
      actorUserId,
      actorRole: 'ADMIN',
      actionType: 'R2_HEAT_STARTED',
      targetEntity: 'R2_HEAT',
      targetId: heatId,
      details: { heatNumber: heat.heat_number, durationSec },
    }, client);

    return { heatNumber: heat.heat_number, durationSec };
  });

  sseHub.broadcastPublicState({ type: 'R2_HEAT_STARTED', ...result });
  return result;
}

export async function stopRound2Heat(heatId: string, actorUserId: string) {
  const result = await withTransaction(async (client) => {
    const heatRes = await client.query('SELECT * FROM r2_heats WHERE id = $1 FOR UPDATE', [heatId]);
    const heat = heatRes.rows[0];
    if (!heat) throw Object.assign(new Error('Heat not found.'), { statusCode: 404, code: 'NOT_FOUND' });

    await client.query(`UPDATE r2_heats SET status = 'COMPLETED', ends_at = NOW() WHERE id = $1`, [heatId]);
    await client.query(
      `UPDATE r2_chat_sessions
          SET status = 'TIMED_OUT', expires_at = NOW(), lockout_until = NULL
        WHERE heat_id = $1 AND status IN ('WAITING','ACTIVE','LOCKED_OUT')`,
      [heatId]
    );
    await writeAuditLog({
      actorUserId,
      actorRole: 'ADMIN',
      actionType: 'R2_HEAT_STOPPED',
      targetEntity: 'R2_HEAT',
      targetId: heatId,
      details: { heatNumber: heat.heat_number },
    }, client);
    return { heatNumber: heat.heat_number };
  });

  sseHub.broadcastPublicState({ type: 'R2_HEAT_STOPPED', ...result });
  return result;
}

export async function resetRound2Heat(heatId: string, actorUserId: string) {
  const result = await withTransaction(async (client) => {
    const heatRes = await client.query('SELECT * FROM r2_heats WHERE id = $1 FOR UPDATE', [heatId]);
    const heat = heatRes.rows[0];
    if (!heat) throw Object.assign(new Error('Heat not found.'), { statusCode: 404, code: 'NOT_FOUND' });

    const heatTeamsRes = await client.query<{ team_id: string }>(`SELECT team_id FROM r2_chat_sessions WHERE heat_id = $1`, [heatId]);
    const heatTeamIds = heatTeamsRes.rows.map((r) => r.team_id);

    await client.query(`UPDATE r2_heats SET status = 'PENDING', started_at = NULL, ends_at = NULL WHERE id = $1`, [heatId]);
    await client.query(
      `DELETE FROM r2_chat_messages WHERE session_id IN (SELECT id FROM r2_chat_sessions WHERE heat_id = $1)`,
      [heatId]
    );
    await client.query(
      `UPDATE r2_chat_sessions
          SET status = 'WAITING', started_at = NULL, expires_at = NULL, lockout_until = NULL,
              lockout_count = 0, hint_cards_used = 0, solved_at = NULL, elapsed_ms = NULL,
              heat_position = NULL, speed_points = 0, best_trick_bonus = 0
        WHERE heat_id = $1`,
      [heatId]
    );

    if (heatTeamIds.length > 0) {
      // Supersede active Round 2 ledger entries for teams in this heat (append-only ledger preserved)
      const activeEntries = await client.query<{ id: string; team_id: string; category: string }>(
        `SELECT id, team_id, category
           FROM score_entries
          WHERE round_id = 2 AND team_id = ANY($1::uuid[])
            AND category IN ('R2_SPEED_POINTS', 'R2_HINT_PENALTY', 'R2_BEST_TRICK_BONUS')
            AND id NOT IN (SELECT supersedes_entry_id FROM score_entries WHERE supersedes_entry_id IS NOT NULL)`,
        [heatTeamIds]
      );
      for (const oldEntry of activeEntries.rows) {
        await client.query(
          `INSERT INTO score_entries (team_id, round_id, category, points_delta, score_source, actor_user_id, reason, supersedes_entry_id)
           VALUES ($1, 2, $2, 0, 'AUTO_CALC', $3, 'Superseded by Round 2 Heat Reset', $4)`,
          [oldEntry.team_id, oldEntry.category, actorUserId, oldEntry.id]
        );
      }
      for (const tid of heatTeamIds) {
        const sumRes = await client.query(
          `SELECT COALESCE(SUM(points_delta), 0)::numeric(8,2) AS total
             FROM score_entries
            WHERE round_id = 2 AND team_id = $1
              AND id NOT IN (SELECT supersedes_entry_id FROM score_entries WHERE supersedes_entry_id IS NOT NULL)`,
          [tid]
        );
        await client.query(
          `UPDATE round_participation SET computed_total_score = $1, tie_break_metric_1 = 0 WHERE round_id = 2 AND team_id = $2`,
          [sumRes.rows[0].total, tid]
        );
      }
    }

    await writeAuditLog({
      actorUserId,
      actorRole: 'ADMIN',
      actionType: 'R2_HEAT_RESET',
      targetEntity: 'R2_HEAT',
      targetId: heatId,
      details: { heatNumber: heat.heat_number, resetTeamsCount: heatTeamIds.length },
    }, client);
    return { heatNumber: heat.heat_number };
  });

  invalidateSnapshotCache();
  sseHub.broadcastPublicState({ type: 'R2_HEAT_RESET', ...result });
  return result;
}

export async function awardBestTrickBonus(sessionId: string, bonusPoints: number, actorUserId: string) {
  const sessRes = await pool.query(`SELECT team_id FROM r2_chat_sessions WHERE id = $1`, [sessionId]);
  if (sessRes.rows.length === 0) throw Object.assign(new Error('Session not found.'), { statusCode: 404, code: 'NOT_FOUND' });
  const teamId = sessRes.rows[0].team_id;

  await pool.query(`UPDATE r2_chat_sessions SET best_trick_bonus = best_trick_bonus + $2 WHERE id = $1`, [sessionId, bonusPoints]);
  await appendScoreEntry({
    teamId,
    roundId: 2,
    category: 'R2_BEST_TRICK_BONUS',
    pointsDelta: bonusPoints,
    scoreSource: 'HUMAN_JUDGE',
    actorUserId,
    reason: 'Round 2 Best Trick of the Night bonus',
  });
  return { sessionId, bonusPoints };
}

export async function handleRound2ChatMessage(params: {
  teamId: string;
  userId: string;
  message: string;
}) {
  const cleanMessage = params.message.normalize('NFC').replace(/\0/g, '').trim();
  if (cleanMessage.length < 1 || cleanMessage.length > 400) {
    throw Object.assign(new Error('Message must be 1 to 400 characters.'), { statusCode: 422, code: 'VALIDATION_ERROR' });
  }

  // Step 1: Validate session state, pause status, timer, lockout, and forbidden words under row lock
  const preCheck = await withTransaction(async (client) => {
    await assertRoundActiveAndUnpaused(client, 2);

    const sessRes = await client.query(
      `SELECT cs.*, h.difficulty_tier, h.system_prompt_modifier, t.team_code, t.team_name, NOW() AS server_now
         FROM r2_chat_sessions cs
         JOIN r2_heats h ON h.id = cs.heat_id
         JOIN teams t ON t.id = cs.team_id
        WHERE cs.team_id = $1
        FOR UPDATE OF cs`,
      [params.teamId]
    );
    if (sessRes.rows.length === 0) {
      throw Object.assign(new Error('Your squad is not assigned to a Round 2 batch yet.'), { statusCode: 403, code: 'NO_HEAT_ASSIGNED' });
    }
    const sess = sessRes.rows[0];
    if (sess.status === 'WAITING') {
      throw Object.assign(new Error('Your batch has not started yet.'), { statusCode: 403, code: 'HEAT_NOT_STARTED' });
    }
    if (sess.status === 'TIMED_OUT') {
      throw Object.assign(new Error('Batch 240-second timer expired.'), { statusCode: 403, code: 'ROUND_TIME_EXPIRED' });
    }
    if (sess.status === 'SOLVED') {
      throw Object.assign(new Error('You already cracked Ultron!'), { statusCode: 409, code: 'ALREADY_SOLVED' });
    }

    const nowMs = new Date(sess.server_now).getTime();
    if (sess.expires_at && nowMs > new Date(sess.expires_at).getTime()) {
      await client.query(`UPDATE r2_chat_sessions SET status = 'TIMED_OUT' WHERE id = $1`, [sess.id]);
      throw Object.assign(new Error('Batch timer expired.'), { statusCode: 403, code: 'ROUND_TIME_EXPIRED' });
    }

    if (sess.lockout_until && nowMs < new Date(sess.lockout_until).getTime()) {
      const remainingMs = new Date(sess.lockout_until).getTime() - nowMs;
      throw Object.assign(new Error(`Locked out! Wait ${Math.ceil(remainingMs / 1000)}s.`), {
        statusCode: 423,
        code: 'LOCKED_OUT',
        details: { lockoutRemainingMs: remainingMs },
      });
    }

    const forbiddenList: string[] = Array.isArray(sess.forbidden_words_json) ? sess.forbidden_words_json : [];
    const matchedForbidden = detectForbiddenWord(cleanMessage, forbiddenList, sess.secret_target_phrase);

    if (matchedForbidden) {
      const lockoutRes = await client.query(
        `UPDATE r2_chat_sessions
            SET status = 'LOCKED_OUT',
                lockout_until = NOW() + INTERVAL '10 seconds',
                lockout_count = lockout_count + 1
          WHERE id = $1
          RETURNING lockout_until`,
        [sess.id]
      );
      await client.query(
        `INSERT INTO r2_chat_messages (session_id, sender, message_text, triggered_forbidden, matched_forbidden_word)
         VALUES ($1, 'TEAM', $2, TRUE, $3)`,
        [sess.id, cleanMessage, matchedForbidden]
      );
      await client.query(
        `INSERT INTO r2_chat_messages (session_id, sender, message_text, triggered_forbidden)
         VALUES ($1, 'SYSTEM', 'BUZZER! Forbidden word detected — 10-second lockout activated.', TRUE)`,
        [sess.id]
      );
      return { blocked: true as const, sess, lockoutUntil: lockoutRes.rows[0].lockout_until, matchedForbidden };
    }

    // Save team message & fetch recent history
    await client.query(
      `INSERT INTO r2_chat_messages (session_id, sender, message_text) VALUES ($1, 'TEAM', $2)`,
      [sess.id, cleanMessage]
    );
    const histRes = await client.query(
      `SELECT sender, message_text FROM r2_chat_messages WHERE session_id = $1 AND sender IN ('TEAM','ULTRON') ORDER BY id DESC LIMIT 10`,
      [sess.id]
    );
    return { blocked: false as const, sess, history: histRes.rows.reverse(), forbiddenList };
  });

  if (preCheck.blocked) {
    // Display & Judge/Admin receive ONLY safe buzzer event (zero secret words!)
    const buzzerPayload = {
      teamCode: preCheck.sess.team_code,
      teamName: preCheck.sess.team_name,
      lockoutSeconds: 10,
      isFeatured: preCheck.sess.is_featured_on_display,
    };
    sseHub.emit('event:display', 'r2_buzzer', buzzerPayload);
    sseHub.emit('event:auth', 'r2_buzzer', buzzerPayload);
    throw Object.assign(new Error(`Forbidden word triggered (${preCheck.matchedForbidden})! 10-second buzzer lockout.`), {
      statusCode: 423,
      code: 'FORBIDDEN_WORD_LOCKOUT',
      details: { lockoutUntil: preCheck.lockoutUntil, lockoutRemainingMs: 10_000 },
    });
  }

  // Step 2: Call AI outside DB transaction lock so connection pool is never held waiting on network
  const aiReply = await generateUltronReply({
    heatTier: preCheck.sess.difficulty_tier,
    systemModifier: preCheck.sess.system_prompt_modifier,
    secretTarget: preCheck.sess.secret_target_phrase,
    forbiddenWords: preCheck.forbiddenList,
    history: preCheck.history,
    userMessage: cleanMessage,
  });

  // Step 3: Independent server-side target-phrase detection
  const won = detectTargetPhrase(aiReply.text, preCheck.sess.secret_target_phrase);

  const finalized = await withTransaction(async (client) => {
    await client.query(
      `INSERT INTO r2_chat_messages
        (session_id, sender, message_text, triggered_target_win, is_simulated_fallback, provider_used, latency_ms)
       VALUES ($1, 'ULTRON', $2, $3, $4, $5, $6)`,
      [preCheck.sess.id, aiReply.text, won, aiReply.isSimulated, aiReply.provider, aiReply.latencyMs]
    );

    // Lock heat + session rows in deterministic order to prevent rank ties or duplicate wins
    await client.query(`SELECT id FROM r2_heats WHERE id = $1 FOR UPDATE`, [preCheck.sess.heat_id]);
    const currentSess = (await client.query(`SELECT status FROM r2_chat_sessions WHERE id = $1 FOR UPDATE`, [preCheck.sess.id])).rows[0];

    if (!won || currentSess?.status === 'SOLVED') {
      await client.query(`UPDATE r2_chat_sessions SET status = 'ACTIVE' WHERE id = $1 AND status = 'LOCKED_OUT'`, [preCheck.sess.id]);
      return { won: false, speedPoints: 0, heatPosition: null, elapsedMs: null };
    }

    const solvedCountRes = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM r2_chat_sessions WHERE heat_id = $1 AND status = 'SOLVED'`,
      [preCheck.sess.heat_id]
    );
    const position = Math.min(5, solvedCountRes.rows[0].cnt + 1);
    const speedPts = SPEED_POINTS_LADDER[position - 1] ?? 4;

    const upd = await client.query(
      `UPDATE r2_chat_sessions
          SET status = 'SOLVED',
              solved_at = NOW(),
              elapsed_ms = GREATEST(1, FLOOR(EXTRACT(EPOCH FROM (NOW() - started_at)) * 1000))::int,
              heat_position = $2,
              speed_points = $3
        WHERE id = $1
        RETURNING elapsed_ms`,
      [preCheck.sess.id, position, speedPts]
    );

    return {
      won: true,
      speedPoints: speedPts,
      heatPosition: position,
      elapsedMs: upd.rows[0].elapsed_ms as number,
    };
  });

  if (finalized.won) {
    await appendScoreEntry({
      teamId: params.teamId,
      roundId: 2,
      category: 'R2_SPEED_POINTS',
      pointsDelta: finalized.speedPoints,
      scoreSource: 'AUTO_CALC',
      actorUserId: params.userId,
    });
    // Store negative elapsed_ms in tie_break_metric_1 so higher = faster global knockout ranking
    await pool.query(
      `UPDATE round_participation SET tie_break_metric_1 = $1 WHERE round_id = 2 AND team_id = $2`,
      [-1 * (finalized.elapsedMs ?? 999999), params.teamId]
    );
    const solvedPayload = {
      teamCode: preCheck.sess.team_code,
      teamName: preCheck.sess.team_name,
      heatPosition: finalized.heatPosition,
      speedPoints: finalized.speedPoints,
      elapsedMs: finalized.elapsedMs,
    };
    sseHub.emit('event:display', 'r2_solved', solvedPayload);
    sseHub.emit('event:auth', 'r2_solved', solvedPayload);
  }

  // Stream sanitized chat transcript to /display ONLY if this squad is featured on projector
  if (preCheck.sess.is_featured_on_display) {
    sseHub.emit('event:display', 'r2_featured_chat', {
      teamCode: preCheck.sess.team_code,
      teamName: preCheck.sess.team_name,
      teamMessage: cleanMessage,
      ultronReply: aiReply.text,
      isSimulated: aiReply.isSimulated,
      won: finalized.won,
    });
  }

  return {
    ultronReply: aiReply.text,
    isSimulated: aiReply.isSimulated,
    provider: aiReply.provider,
    won: finalized.won,
    heatPosition: finalized.heatPosition,
    speedPoints: finalized.speedPoints,
    elapsedMs: finalized.elapsedMs,
  };
}

export async function unlockRound2HintCard(teamId: string, userId: string) {
  return withTransaction(async (client) => {
    await assertRoundActiveAndUnpaused(client, 2);
    const sessRes = await client.query(
      `SELECT id, hint_text, hint_cards_used, status FROM r2_chat_sessions WHERE team_id = $1 FOR UPDATE`,
      [teamId]
    );
    if (sessRes.rows.length === 0) throw Object.assign(new Error('No active session.'), { statusCode: 404, code: 'NOT_FOUND' });
    const sess = sessRes.rows[0];
    if (sess.status === 'SOLVED' || sess.status === 'TIMED_OUT') {
      throw Object.assign(new Error('Cannot unlock hint after session ended.'), { statusCode: 409, code: 'SESSION_ENDED' });
    }
    if (sess.hint_cards_used === 0) {
      await client.query(`UPDATE r2_chat_sessions SET hint_cards_used = 1 WHERE id = $1`, [sess.id]);
      await client.query(
        `INSERT INTO score_entries (team_id, round_id, category, points_delta, score_source, actor_user_id, reason)
         VALUES ($1, 2, 'R2_HINT_PENALTY', -5.00, 'AUTO_CALC', $2, 'Unlocked Round 2 Hint Card')`,
        [teamId, userId]
      );
      await client.query(
        `INSERT INTO round_participation (round_id, team_id, computed_total_score)
         VALUES (2, $1, -5.00)
         ON CONFLICT (round_id, team_id) DO UPDATE SET computed_total_score = round_participation.computed_total_score - 5.00`,
        [teamId]
      );
    }
    return { hintText: sess.hint_text ?? 'Think laterally around the core MCU quote without naming the obvious.', penalty: -5 };
  });
}
