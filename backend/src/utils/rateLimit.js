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

export function resetChatRateLimits() {
  userTimestamps.clear();
}
