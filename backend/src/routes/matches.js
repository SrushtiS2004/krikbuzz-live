import { Router } from 'express';
import { authenticate, requireAdmin } from '../middleware/auth.js';
import {
  getBallsSince,
  getMatchSummary,
  listMatches,
  simulateNextBall,
} from '../services/matchService.js';

const router = Router();

router.get('/', async (_req, res, next) => {
  try {
    const matches = await listMatches();
    return res.status(200).json({ matches });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const match = await getMatchSummary(req.params.id);
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }
    return res.status(200).json({ match });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/balls', async (req, res, next) => {
  try {
    const match = await getMatchSummary(req.params.id);
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const rawSince = req.query.since;
    const since = rawSince !== undefined ? Number(rawSince) : 0;
    if (!Number.isInteger(since) || since < 0) {
      return res
        .status(400)
        .json({ error: 'Query parameter "since" must be a non-negative integer' });
    }

    const balls = await getBallsSince(req.params.id, since);
    return res.status(200).json({ balls });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/simulate', authenticate, requireAdmin, async (req, res, next) => {
  try {
    const existing = await getMatchSummary(req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const preset =
      typeof req.body?.outcome === 'string' ? req.body.outcome.toUpperCase() : undefined;
    const result = await simulateNextBall(req.params.id, preset);
    return res.status(201).json({
      ball: result.ball,
      match: result.match,
    });
  } catch (err) {
    return next(err);
  }
});

export default router;
