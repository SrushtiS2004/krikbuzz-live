import * as webpush from 'web-push';
import { prisma } from '../db/prisma.js';
import { getRedisClients, isRedisReady } from '../db/redis.js';

const sentWicketPushes = new Set();
let configured = false;

export function getVapidPublicKey() {
  return process.env.VAPID_PUBLIC_KEY || null;
}

function ensureConfigured() {
  if (configured) return true;
  const pub = process.env.VAPID_PUBLIC_KEY;
  const priv = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT || 'mailto:admin@krikbuzz.local';
  if (!pub || !priv) return false;

  webpush.setVapidDetails(subject, pub, priv);
  configured = true;
  return true;
}

export async function saveSubscription({ userId, matchId = 'demo', subscription }) {
  const endpoint = subscription?.endpoint;
  const p256dh = subscription?.keys?.p256dh;
  const auth = subscription?.keys?.auth;

  if (!endpoint || !p256dh || !auth) {
    const err = new Error('Invalid push subscription payload');
    err.status = 400;
    throw err;
  }

  return prisma.pushSubscription.upsert({
    where: { endpoint },
    update: { userId, matchId, p256dh, auth },
    create: { userId, matchId, endpoint, p256dh, auth },
    select: { id: true, matchId: true, endpoint: true, createdAt: true },
  });
}

export async function removeSubscription({ userId, endpoint }) {
  if (!endpoint) {
    const err = new Error('Endpoint is required');
    err.status = 400;
    throw err;
  }

  const deleted = await prisma.pushSubscription.deleteMany({
    where: { userId, endpoint },
  });
  return deleted.count;
}

async function claimWicketPush(ballId) {
  if (sentWicketPushes.has(ballId)) return false;
  if (isRedisReady()) {
    try {
      const { cmdClient } = getRedisClients();
      const res = await cmdClient.set(`krikbuzz:push-wicket:${ballId}`, '1', {
        NX: true,
        EX: 3600,
      });
      if (res !== 'OK') return false;
    } catch {
      // Fall through to local Set
    }
  }
  sentWicketPushes.add(ballId);
  if (sentWicketPushes.size > 1000) {
    const first = sentWicketPushes.values().next().value;
    sentWicketPushes.delete(first);
  }
  return true;
}

export async function sendWicketPushNotifications({ matchId, ball, scoreboard, matchTitle }) {
  if (!ball?.isWicket || !ensureConfigured()) return { sent: 0, removed: 0 };
  if (!(await claimWicketPush(ball.id))) return { sent: 0, removed: 0 };

  const subs = await prisma.pushSubscription.findMany({ where: { matchId } });
  if (subs.length === 0) return { sent: 0, removed: 0 };

  const batter = ball.batsman?.name || 'Batter';
  const wicketType = ball.wicketType || 'OUT';
  const scoreText = scoreboard
    ? `${scoreboard.battingTeam} ${scoreboard.runs}/${scoreboard.wickets} (${scoreboard.overs})`
    : '';

  const payload = JSON.stringify({
    title: `WICKET! ${matchTitle || 'Krikbuzz Live'}`,
    body: `${batter} (${wicketType}) — ${scoreText}`,
    tag: `wicket-${ball.id}`,
    url: '/',
  });

  let sent = 0;
  let removed = 0;

  await Promise.allSettled(
    subs.map(async (sub) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload
        );
        sent += 1;
      } catch (err) {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          await prisma.pushSubscription
            .delete({ where: { id: sub.id } })
            .catch(() => {});
          removed += 1;
        }
      }
    })
  );

  return { sent, removed };
}

export function enqueueWicketPush(args) {
  if (!args?.ball?.isWicket) return;
  setImmediate(() => {
    sendWicketPushNotifications(args).catch((err) =>
      console.warn('Wicket push notification error:', err.message)
    );
  });
}
