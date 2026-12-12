import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireActiveTeam, requireRole } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import {
  activateRound5TacticalProtocol,
  evaluateRound5Submission,
  getRound5ParticipantState,
} from '../services/round5Service';
import {
  awardRound5JudgeBonus,
  bypassRound5Chapter,
  getRound5JudgeConsoleData,
  resolveFallbackFragment,
  saveRound5SquadDraft,
  unlockRound5ProgressiveHint,
} from '../services/round5OverhaulService';
import { getRound5NarrativeAsset } from '../services/round5MediaAssets';
import { askRound5VaultTutor } from '../services/round5AiService';

export const round5Router = Router();

round5Router.get('/gates', authMiddleware, requireActiveTeam({ allowPostGameRead: true }), async (req, res, next) => {
  try {
    const data = await getRound5ParticipantState(req.auth!.teamId!, req.auth!.userId);
    res.json(data);
  } catch (err) {
    next(err);
  }
});

/**
 * Chapter-gated programmatic visual/audio asset endpoint with opaque mediaKey IDs.
 */
round5Router.get('/media/:mediaKey', authMiddleware, async (req, res, next) => {
  try {
    const key = String(req.params.mediaKey || '').trim();
    if (!['vault-img-01', 'vault-aud-01', 'vault-docv-01'].includes(key)) {
      return res.status(404).json({ error: 'MEDIA_NOT_FOUND' });
    }
    if (req.auth!.role === 'TEAM') {
      if (!req.auth!.apiOnboardingCompleted || !req.auth!.teamId) {
        return res.status(403).json({ error: 'FORBIDDEN' });
      }
      const requiredGate = key === 'vault-img-01' ? 1 : key === 'vault-aud-01' ? 3 : 5;
      const prog = await pool.query(
        `SELECT status FROM r5_team_progress WHERE team_id = $1 AND gate_number = $2`,
        [req.auth!.teamId, requiredGate]
      );
      if (key === 'vault-docv-01') {
        if (prog.rows[0]?.status !== 'SOLVED') {
          return res.status(403).json({ error: 'RECORDING_LOCKED', message: 'Doctor V final recording unlocks after Final Verification.' });
        }
      } else if (!['UNLOCKED', 'SOLVED'].includes(prog.rows[0]?.status)) {
        return res.status(403).json({ error: 'CHAPTER_LOCKED', message: `Unlock Chapter ${requiredGate} to access this forensic asset.` });
      }
    }

    const asset = await getRound5NarrativeAsset(key);
    if (!asset) return res.status(404).json({ error: 'MEDIA_NOT_FOUND' });

    const etag = `"${asset.sha256}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Content-Type', asset.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('Content-Disposition', `inline; filename="${asset.opaqueFilename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    return res.send(asset.buffer);
  } catch (err) {
    next(err);
  }
});

const tacticalSchema = z.object({
  protocol: z.enum(['AEGIS_SHIELD', 'QUANTUM_ORACLE', 'CHRONO_TAX', 'DOOMS_GAMBIT']),
  questionId: z.string().uuid().optional(),
}).strict();

round5Router.post('/tactical', authMiddleware, requireActiveTeam({ finalistsOnly: true }), validateBody(tacticalSchema), async (req, res, next) => {
  try {
    const result = await activateRound5TacticalProtocol({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      protocol: req.body.protocol,
      questionId: req.body.questionId,
      idempotencyKey: req.header('Idempotency-Key') ?? undefined,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

const submitGateSchema = z.object({
  questionId: z.string().uuid(),
  answer: z.union([z.string().min(1).max(300), z.array(z.string().min(1)).min(1).max(20)]),
}).strict();

round5Router.post('/gates/:gateNumber/submit', authMiddleware, requireActiveTeam({ finalistsOnly: true }), validateBody(submitGateSchema), async (req, res, next) => {
  try {
    const gateNumber = Number(req.params.gateNumber);
    if (!Number.isInteger(gateNumber) || gateNumber < 1 || gateNumber > 5) {
      return res.status(400).json({ error: 'INVALID_GATE_NUMBER' });
    }
    const result = await evaluateRound5Submission({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      gateNumber,
      questionId: req.body.questionId,
      answerPayload: req.body.answer,
      idempotencyKey: req.header('Idempotency-Key') ?? undefined,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

const draftSchema = z.object({
  expectedVersion: z.number().int().min(1),
  payload: z.record(z.unknown()),
}).strict();

round5Router.put('/drafts/:draftKey', authMiddleware, requireActiveTeam({ finalistsOnly: true }), validateBody(draftSchema), async (req, res, next) => {
  try {
    const draftKey = String(req.params.draftKey || '').trim().slice(0, 64);
    if (!/^[a-zA-Z0-9_-]{2,64}$/.test(draftKey)) {
      return res.status(400).json({ error: 'INVALID_DRAFT_KEY' });
    }
    const saved = await saveRound5SquadDraft({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      draftKey,
      expectedVersion: req.body.expectedVersion,
      payload: req.body.payload,
    });
    res.json(saved);
  } catch (err) {
    next(err);
  }
});

round5Router.post('/hints/:questionId', authMiddleware, requireActiveTeam({ finalistsOnly: true }), async (req, res, next) => {
  try {
    const idCheck = z.string().uuid().safeParse(req.params.questionId);
    if (!idCheck.success) return res.status(400).json({ error: 'INVALID_QUESTION_ID' });
    const out = await unlockRound5ProgressiveHint({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      questionId: idCheck.data,
      idempotencyKey: req.header('Idempotency-Key') ?? undefined,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const bypassSchema = z.object({
  confirmBypass: z.boolean(),
}).strict();

round5Router.post('/gates/:gateNumber/bypass', authMiddleware, requireActiveTeam({ finalistsOnly: true }), validateBody(bypassSchema), async (req, res, next) => {
  try {
    const gateNumber = Number(req.params.gateNumber);
    if (!Number.isInteger(gateNumber) || gateNumber < 1 || gateNumber > 4) {
      return res.status(400).json({ error: 'INVALID_GATE_NUMBER' });
    }
    const out = await bypassRound5Chapter({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      gateNumber,
      confirmBypass: req.body.confirmBypass,
      idempotencyKey: req.header('Idempotency-Key') ?? undefined,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const fallbackSchema = z.object({
  fragmentId: z.enum(['FRAG-01', 'FRAG-02', 'FRAG-03', 'FRAG-04']),
  deductionInput: z.union([z.string().min(1).max(300), z.array(z.string().min(1)).min(6).max(12)]),
  contradictionChoice: z.string().max(120).optional(),
}).strict();

round5Router.post('/fallback/decrypt', authMiddleware, requireActiveTeam({ finalistsOnly: true }), validateBody(fallbackSchema), async (req, res, next) => {
  try {
    const out = await resolveFallbackFragment({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      fragmentId: req.body.fragmentId,
      deductionInput: req.body.deductionInput,
      contradictionChoice: req.body.contradictionChoice,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

const tutorSchema = z.object({
  chapterNumber: z.number().int().min(1).max(5),
  question: z.string().min(2).max(600),
}).strict();

round5Router.post('/tutor/ask', authMiddleware, requireActiveTeam({ finalistsOnly: true }), validateBody(tutorSchema), async (req, res, next) => {
  try {
    const roundRes = await pool.query(`SELECT config_json FROM rounds WHERE id = 5`);
    const cfg = roundRes.rows[0]?.config_json ?? {};
    const out = await askRound5VaultTutor({
      teamId: req.auth!.teamId!,
      userId: req.auth!.userId,
      chapterNumber: req.body.chapterNumber,
      question: req.body.question,
      aiEnabled: Boolean(cfg.ai_tutor_enabled ?? true),
      maxRequestsPerMin: Number(cfg.ai_requests_per_min ?? 6),
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});

// Judge / Admin Inspection Console for Round 5
round5Router.get('/judge/console', authMiddleware, requireRole(['JUDGE', 'ADMIN', 'SUPER_ADMIN']), async (_req, res, next) => {
  try {
    const data = await getRound5JudgeConsoleData();
    res.json(data);
  } catch (err) {
    next(err);
  }
});

const judgeBonusSchema = z.object({
  teamId: z.string().uuid(),
  points: z.number().min(0.5).max(15),
  reason: z.string().min(5).max(300),
}).strict();

round5Router.post('/judge/bonus', authMiddleware, requireRole(['JUDGE', 'ADMIN', 'SUPER_ADMIN']), validateBody(judgeBonusSchema), async (req, res, next) => {
  try {
    const out = await awardRound5JudgeBonus({
      teamId: req.body.teamId,
      judgeUserId: req.auth!.userId,
      points: req.body.points,
      reason: req.body.reason,
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});
