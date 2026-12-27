import { getRedisClients, isRedisReady } from '../db/redis.js';

const WINDOW_MS = 10_000;
const MAX_MESSAGES = 5;

const userTimestamps = new Map();

export function checkChatRateLimit(userId) {
  const now = Date.now();
  const cutoff = now - WINDOW_MS;
  const recent = (userTimestamps.get(userId) || []).filter((ts) => ts > cutoff);

  if (recent.length >= MAX_MESSAGES) {
    userTimestamps.set(userId, recent);
    return false;
  }

  recent.push(now);
  userTimestamps.set(userId, recent);
  return true;
}

export async function checkChatRateLimitAsync(userId) {
  if (!isRedisReady()) {
    return checkChatRateLimit(userId);
  }

  const { cmdClient } = getRedisClients();
  const key = `krikbuzz:chat-rl:${userId}`;
  const now = Date.now();
  const windowStart = now - WINDOW_MS;

  try {
    // Sliding window via Redis sorted set for cross-instance enforcement
    await cmdClient.zRemRangeByScore(key, '-inf', windowStart);
    const count = await cmdClient.zCard(key);
    if (count >= MAX_MESSAGES) {
      return false;
    }

    const member = `${now}-${Math.random().toString(36).slice(2, 8)}`;
    await cmdClient.zAdd(key, [{ score: now, value: member }]);
    await cmdClient.pExpire(key, WINDOW_MS + 1000);
    return true;
  } catch (err) {
    console.warn('Redis chat rate limit failed, falling back to local:', err.message);
    return checkChatRateLimit(userId);
  }
}

export function resetChatRateLimits() {
  userTimestamps.clear();
}
