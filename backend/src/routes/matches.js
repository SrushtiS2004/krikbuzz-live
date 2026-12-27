import { Router } from 'express';
import { prisma } from '../db/prisma.js';
import { matchEvents } from '../events/matchEvents.js';
import { authenticate, requireAdmin } from '../middleware/auth.js';
import { answerMatchQuestion, moderateChatMessage } from '../services/aiService.js';
import {
  getBallsSince,
  getMatchSummary,
  listMatches,
  simulateNextBall,
} from '../services/matchService.js';
import {
  getLeaderboard,
  getUserPredictionsForMatch,
  submitPrediction,
} from '../services/predictionService.js';
import { checkChatRateLimitAsync } from '../utils/rateLimit.js';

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
    const existing = await prisma.match.findUnique({
      where: { id: req.params.id },
      select: { id: true },
    });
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

// Phase 7: Predictions & Leaderboard (M4)
router.post('/:id/predictions', authenticate, async (req, res, next) => {
  try {
    const innings = Number(req.body?.innings);
    const over = Number(req.body?.over);
    const bucket = typeof req.body?.bucket === 'string' ? req.body.bucket.trim() : '';

    const prediction = await submitPrediction({
      matchId: req.params.id,
      userId: req.user.id,
      inningsNumber: innings,
      over,
      bucket,
    });

    return res.status(201).json({ prediction });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    return next(err);
  }
});

router.get('/:id/predictions/me', authenticate, async (req, res, next) => {
  try {
    const predictions = await getUserPredictionsForMatch(req.params.id, req.user.id);
    return res.status(200).json({ predictions });
  } catch (err) {
    return next(err);
  }
});

router.get('/:id/leaderboard', async (req, res, next) => {
  try {
    const match = await prisma.match.findUnique({
      where: { id: req.params.id },
      select: { id: true },
    });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const leaderboard = await getLeaderboard(req.params.id);
    return res.status(200).json({ leaderboard });
  } catch (err) {
    return next(err);
  }
});

// Phase 8 & 11: Real-Time Fan Chat + AI Moderation (M5)
router.get('/:id/chat', async (req, res, next) => {
  try {
    const match = await prisma.match.findUnique({
      where: { id: req.params.id },
      select: { id: true },
    });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const messages = await prisma.chatMessage.findMany({
      where: { matchId: req.params.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        user: { select: { id: true, name: true, role: true } },
      },
    });

    return res.status(200).json({
      messages: messages.reverse().map((m) => ({
        id: m.id,
        matchId: m.matchId,
        text: m.text,
        user: m.user,
        createdAt: m.createdAt,
      })),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/:id/chat', authenticate, async (req, res, next) => {
  try {
    const match = await prisma.match.findUnique({
      where: { id: req.params.id },
      select: { id: true },
    });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text || text.length > 500) {
      return res
        .status(400)
        .json({ error: 'Chat message must be between 1 and 500 characters' });
    }

    // Enforce rate limit (5 messages / 10 seconds per user, shared via Redis when configured) BEFORE calling AI moderation
    if (!(await checkChatRateLimitAsync(req.user.id))) {
      return res.status(429).json({
        error: 'Rate limit exceeded: maximum 5 messages per 10 seconds',
      });
    }

    const moderation = await moderateChatMessage(text);
    if (!moderation.allowed) {
      const status = moderation.mode === 'error' ? 503 : 422;
      return res.status(status).json({
        error: moderation.reason || 'Message blocked by moderation policy',
      });
    }

    const created = await prisma.chatMessage.create({
      data: {
        matchId: req.params.id,
        userId: req.user.id,
        text,
      },
      include: {
        user: { select: { id: true, name: true, role: true } },
      },
    });

    const payload = {
      type: 'chat',
      id: created.id,
      matchId: created.matchId,
      text: created.text,
      user: created.user,
      createdAt: created.createdAt,
    };

    matchEvents.publishChat(req.params.id, payload);
    return res.status(201).json({ message: payload });
  } catch (err) {
    return next(err);
  }
});

// Phase 10: Ask the Match (M6)
router.post('/:id/ask', async (req, res, next) => {
  try {
    const result = await answerMatchQuestion(req.params.id, req.body?.question);
    return res.status(200).json({
      answer: result.answer,
      source: result.source,
    });
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json({ error: err.message });
    }
    return next(err);
  }
});

export default router;
