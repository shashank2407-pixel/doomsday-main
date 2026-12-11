import { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../db/pool';
import { authMiddleware, hashSessionToken } from '../middleware/authMiddleware';
import { requireRole } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import { verifyAuditHashChain, writeAuditLog } from '../services/shared/auditService';
import { bumpGlobalSessionEpoch, hashPassword } from '../services/shared/authService';
import { restoreTeamComeback } from '../services/shared/knockoutService';
import { deleteStaffAccount, resetEventData } from '../services/shared/resetService';
import { appendScoreEntry } from '../services/shared/scoringService';
import { transitionEventState } from '../services/shared/stateMachineService';

export const superAdminRouter = Router();
superAdminRouter.use(authMiddleware, requireRole(['SUPER_ADMIN']));

superAdminRouter.get('/staff', async (_req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, username, role_code, display_name, is_active, created_at
         FROM users
        WHERE role_code IN ('JUDGE', 'ADMIN', 'SUPER_ADMIN')
        ORDER BY created_at DESC`
    );
    res.json({ staff: rows });
  } catch (err) {
    next(err);
  }
});

const createStaffSchema = z.object({
  username: z.string().min(3).max(64),
  displayName: z.string().min(2).max(100),
  password: z.string().min(8).max(128),
  roleCode: z.enum(['JUDGE', 'ADMIN', 'SUPER_ADMIN']),
}).strict();

superAdminRouter.post('/staff', validateBody(createStaffSchema), async (req, res, next) => {
  try {
    const pwHash = await hashPassword(req.body.password);
    const ins = await pool.query(
      `INSERT INTO users (username, password_hash, role_code, display_name, created_by)
       VALUES ($1,$2,$3,$4,$5)
       RETURNING id, username, role_code, display_name, is_active, created_at`,
      [req.body.username.trim(), pwHash, req.body.roleCode, req.body.displayName.trim(), req.auth!.userId]
    );
    await writeAuditLog({
      actorUserId: req.auth!.userId,
      actorRole: 'SUPER_ADMIN',
      actionType: 'STAFF_ACCOUNT_CREATED',
      targetEntity: 'USER',
      targetId: ins.rows[0].id,
      details: { username: ins.rows[0].username, roleCode: ins.rows[0].role_code },
    });
    res.status(201).json({ staff: ins.rows[0] });
  } catch (err) {
    next(err);
  }
});

superAdminRouter.delete('/staff/:userId', async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.userId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_USER_ID' });
    const deleted = await deleteStaffAccount(idCheck.data, req.auth!.userId);
    res.json({ deleted });
  } catch (err) {
    next(err);
  }
});

const resetEventSchema = z.object({
  mode: z.enum(['KEEP_STAFF', 'WIPE_EVERYTHING']),
  confirmationPhrase: z.string().min(4),
  reason: z.string().min(5).max(300),
  includeSelf: z.boolean().optional(),
  freshSuperAdmin: z.object({
    username: z.string().min(3).max(64),
    displayName: z.string().min(2).max(100),
    password: z.string().min(8).max(128),
  }).optional(),
}).strict();

superAdminRouter.post('/reset-event', validateBody(resetEventSchema), async (req, res, next) => {
  try {
    const { mode, confirmationPhrase, reason, includeSelf, freshSuperAdmin } = req.body;
    const expectedPhrase = mode === 'KEEP_STAFF' ? 'RESET EVENT' : 'WIPE EVERYTHING';
    if (confirmationPhrase.trim().toUpperCase() !== expectedPhrase) {
      return res.status(400).json({
        error: 'CONFIRMATION_MISMATCH',
        message: `Please type exact phrase "${expectedPhrase}" to confirm.`,
      });
    }
    const rawToken = req.cookies?.od_session;
    const tokenHash = typeof rawToken === 'string' && rawToken ? hashSessionToken(rawToken) : undefined;
    const result = await resetEventData({
      mode,
      includeSelf,
      freshSuperAdmin,
      actorUserId: req.auth!.userId,
      actorSessionTokenHash: tokenHash,
      reason,
    });
    res.json({ ok: true, summary: result });
  } catch (err) {
    next(err);
  }
});

const scoreOverrideSchema = z.object({
  teamId: z.string().uuid(),
  roundId: z.number().int().min(1).max(5),
  pointsDelta: z.number().min(-500).max(500),
  reason: z.string().min(5).max(300),
}).strict();

const scoreOverrideIdemCache = new Map<string, { result: any; expiresAt: number }>();

superAdminRouter.post('/override-score', validateBody(scoreOverrideSchema), async (req, res, next) => {
  try {
    const rawKey = req.header('Idempotency-Key')?.trim();
    const scopedKey = rawKey ? `${req.auth!.userId}:${rawKey}` : null;
    if (scopedKey) {
      const cached = scoreOverrideIdemCache.get(scopedKey);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json({ ...cached.result, replayed: true });
      }
    }
    const result = await appendScoreEntry({
      teamId: req.body.teamId,
      roundId: req.body.roundId,
      category: 'SUPER_ADMIN_OVERRIDE',
      pointsDelta: req.body.pointsDelta,
      scoreSource: 'SUPER_ADMIN_OVERRIDE',
      actorUserId: req.auth!.userId,
      reason: req.body.reason,
    });
    if (scopedKey) {
      if (scoreOverrideIdemCache.size >= 200) {
        const oldest = scoreOverrideIdemCache.keys().next().value;
        if (oldest) scoreOverrideIdemCache.delete(oldest);
      }
      scoreOverrideIdemCache.set(scopedKey, { result, expiresAt: Date.now() + 30_000 });
    }
    res.json(result);
  } catch (err) {
    next(err);
  }
});

const restoreSchema = z.object({
  teamId: z.string().uuid(),
  targetRoundId: z.number().int().min(1).max(5),
  reason: z.string().min(5).max(300),
}).strict();

superAdminRouter.post('/restore-team', validateBody(restoreSchema), async (req, res, next) => {
  try {
    const team = await restoreTeamComeback({
      teamId: req.body.teamId,
      targetRoundId: req.body.targetRoundId,
      actorUserId: req.auth!.userId,
      reason: req.body.reason,
    });
    res.json({ restored: team });
  } catch (err) {
    next(err);
  }
});

const emergencyStateSchema = z.object({
  targetStatus: z.enum([
    'SETUP', 'READY', 'ROUND_INTRO', 'ROUND_ACTIVE', 'ROUND_LOCKED',
    'EVALUATION', 'RESULTS', 'ELIMINATION', 'EMERGENCY_PAUSED', 'COMPLETED',
  ]),
  roundNumber: z.number().int().min(1).max(5).optional(),
  reason: z.string().min(5).max(300),
}).strict();

superAdminRouter.post('/emergency-state', validateBody(emergencyStateSchema), async (req, res, next) => {
  try {
    const out = await transitionEventState({
      actorUserId: req.auth!.userId,
      actorRole: 'SUPER_ADMIN',
      targetStatus: req.body.targetStatus,
      roundNumber: req.body.roundNumber,
      reason: req.body.reason,
      forceSuperAdmin: true,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

superAdminRouter.post('/revoke-all-sessions', async (req, res, next) => {
  try {
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 5) return res.status(400).json({ error: 'REASON_REQUIRED' });
    const epoch = await bumpGlobalSessionEpoch(req.auth!.userId, reason);
    res.json({ sessionEpoch: epoch });
  } catch (err) {
    next(err);
  }
});

superAdminRouter.get('/audit-logs', async (req, res, next) => {
  try {
    const limit = Math.min(200, Math.max(10, Number(req.query.limit ?? 100)));
    const { rows } = await pool.query(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT $1`, [limit]);
    const integrity = await withTransaction((client) => verifyAuditHashChain(client));
    res.json({ logs: rows, integrity });
  } catch (err) {
    next(err);
  }
});
