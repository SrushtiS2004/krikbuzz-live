import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import {
  getVapidPublicKey,
  removeSubscription,
  saveSubscription,
} from '../services/pushService.js';

const router = Router();

router.get('/vapid-public-key', (_req, res) => {
  const publicKey = getVapidPublicKey();
  if (!publicKey) {
    return res.status(503).json({ error: 'Push notifications are not configured' });
  }
  return res.status(200).json({ publicKey });
});

router.post('/subscribe', authenticate, async (req, res, next) => {
  try {
    const matchId =
      typeof req.body?.matchId === 'string' && req.body.matchId.trim()
        ? req.body.matchId.trim()
        : 'demo';
    const sub = await saveSubscription({
      userId: req.user.id,
      matchId,
      subscription: req.body?.subscription,
    });
    return res.status(201).json({ subscription: sub });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

router.post('/unsubscribe', authenticate, async (req, res, next) => {
  try {
    const count = await removeSubscription({
      userId: req.user.id,
      endpoint: req.body?.endpoint,
    });
    return res.status(200).json({ removed: count });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

export default router;
