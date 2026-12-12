import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { authMiddleware } from '../middleware/authMiddleware';
import { requireActiveTeam, requireApiOnboarding } from '../middleware/rbacMiddleware';
import { validateBody } from '../middleware/validateMiddleware';
import { castRound4Vote, submitRound4Pitch } from '../services/round4Service';
import { getRound4RevealedAssignmentsForConsumer } from '../services/round4VillainAssignmentService';

export const round4Router = Router();

const pitchSchema = z.object({
  problemTitle: z.string().min(4).max(120),
  problemDescription: z.string().min(10).max(800),
}).strict();

round4Router.post('/pitch', authMiddleware, requireActiveTeam(), validateBody(pitchSchema), async (req, res, next) => {
  try {
    const pitch = await submitRound4Pitch({
      teamId: req.auth!.teamId!,
      problemTitle: req.body.problemTitle,
      problemDescription: req.body.problemDescription,
    });
    res.status(201).json({ pitch });
  } catch (err) {
    next(err);
  }
});

round4Router.get('/arena', authMiddleware, requireApiOnboarding(), async (req, res, next) => {
  try {
    const pitches = await pool.query(
      `SELECT p.id, p.team_id, t.team_code, t.team_name, p.pitch_order, p.problem_title,
              p.problem_description, p.pitch_status, p.voting_closes_at,
              CASE WHEN p.admin_approved THEN p.villain_name ELSE NULL END AS villain_name,
              CASE WHEN p.admin_approved THEN p.origin_story ELSE NULL END AS origin_story,
              CASE WHEN p.admin_approved THEN p.power_description ELSE NULL END AS power_description,
              CASE WHEN p.admin_approved THEN p.final_power_level ELSE NULL END AS final_power_level,
              CASE WHEN p.admin_approved THEN p.doom_plus_one_applied ELSE FALSE END AS doom_plus_one_applied,
              CASE WHEN p.admin_approved THEN p.portrait_asset_id ELSE NULL END AS portrait_asset_id,
              p.admin_approved
         FROM r4_pitches p
         JOIN teams t ON t.id = p.team_id
        ORDER BY p.pitch_order ASC`
    );
    const tiers = await pool.query(`SELECT * FROM r4_villain_tiers ORDER BY tier_rank ASC`);
    const myVotesRes = await pool.query(
      `SELECT pitch_id, severity_rating FROM r4_votes WHERE voter_user_id = $1`,
      [req.auth!.userId]
    );
    const myVotes: Record<string, string> = {};
    for (const v of myVotesRes.rows) {
      myVotes[v.pitch_id] = v.severity_rating;
    }
    const villainAssignments = await getRound4RevealedAssignmentsForConsumer(req.auth!.teamId);
    res.json({
      pitches: pitches.rows,
      tiers: tiers.rows,
      myVotes,
      villainAssignmentsRevealed: villainAssignments.villainAssignmentsRevealed,
      myAssignedVillain: villainAssignments.myAssignedVillain,
      assignedVillains: villainAssignments.assignedVillains,
    });
  } catch (err) {
    next(err);
  }
});

const voteSchema = z.object({
  pitchId: z.string().uuid(),
  severityRating: z.enum(['SMALL', 'BIG', 'DOOM_LEVEL']),
}).strict();

round4Router.post('/vote', authMiddleware, requireApiOnboarding(), validateBody(voteSchema), async (req, res, next) => {
  try {
    if (req.auth!.role === 'TEAM' && req.auth!.teamStatus === 'DISQUALIFIED') {
      return res.status(403).json({ error: 'DISQUALIFIED', message: 'Disqualified squads cannot vote.' });
    }
    const vote = await castRound4Vote({
      pitchId: req.body.pitchId,
      userId: req.auth!.userId,
      teamId: req.auth!.teamId,
      role: req.auth!.role,
      severityRating: req.body.severityRating,
    });
    res.status(201).json(vote);
  } catch (err) {
    next(err);
  }
});
