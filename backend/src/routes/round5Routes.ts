import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireActiveTeam } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import {
  activateRound5TacticalProtocol,
  evaluateRound5Submission,
  getRound5ParticipantState,
} from '../services/round5Service';

export const round5Router = Router();

round5Router.get('/gates', authMiddleware, requireActiveTeam({ finalistsOnly: true }), async (req, res, next) => {
  try {
    const data = await getRound5ParticipantState(req.auth!.teamId!);
    res.json(data);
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
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});
