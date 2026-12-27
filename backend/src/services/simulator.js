import crypto from 'node:crypto';
import { getRedisClients, isRedisConfigured, isRedisReady } from '../db/redis.js';
import { simulateNextBall } from './matchService.js';

const DEFAULT_INTERVAL_MS = 2500;
const RENEW_LOCK_SCRIPT = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("pexpire", KEYS[1], ARGV[2])
  else
    return 0
  end
`;
const RELEASE_LOCK_SCRIPT = `
  if redis.call("get", KEYS[1]) == ARGV[1] then
    return redis.call("del", KEYS[1])
  else
    return 0
  end
`;

let timerId = null;
let isTickRunning = false;
let currentOwnerToken = null;
let currentLockKey = null;
let isLeader = false;

export async function acquireOrRenewSimulatorLock(
  client,
  lockKey,
  ownerToken,
  ttlMs
) {
  // Try renewing first if we already hold the lock
  const renewed = await client.eval(RENEW_LOCK_SCRIPT, {
    keys: [lockKey],
    arguments: [ownerToken, String(ttlMs)],
  });
  if (Number(renewed) === 1) {
    return true;
  }

  // Otherwise try atomic SET NX PX acquisition
  const acquired = await client.set(lockKey, ownerToken, {
    NX: true,
    PX: ttlMs,
  });
  return acquired === 'OK';
}

export async function releaseSimulatorLock(client, lockKey, ownerToken) {
  try {
    await client.eval(RELEASE_LOCK_SCRIPT, {
      keys: [lockKey],
      arguments: [ownerToken],
    });
  } catch (err) {
    console.warn('Redis simulator lock release error:', err.message);
  }
}

export function startSimulator(matchId = 'demo') {
  if (timerId) return;

  const intervalMs =
    Number(process.env.SIMULATOR_INTERVAL_MS) || DEFAULT_INTERVAL_MS;
  const lockTtlMs = Math.max(8000, intervalMs * 3);
  currentLockKey = `krikbuzz:sim-lock:${matchId}`;
  currentOwnerToken = crypto.randomUUID();
  isLeader = false;

  timerId = setInterval(async () => {
    if (isTickRunning) return;
    isTickRunning = true;

    try {
      if (isRedisConfigured()) {
        if (!isRedisReady()) {
          // Fail closed when REDIS_URL is configured but temporarily unavailable to prevent split-brain
          isLeader = false;
          return;
        }
        const { cmdClient } = getRedisClients();
        const hasLock = await acquireOrRenewSimulatorLock(
          cmdClient,
          currentLockKey,
          currentOwnerToken,
          lockTtlMs
        );
        if (!hasLock) {
          isLeader = false;
          return;
        }
        if (!isLeader) {
          isLeader = true;
          console.log(`Acquired simulator leader lock for "${matchId}"`);
        }
      }

      await simulateNextBall(matchId);
    } catch (err) {
      console.error(`Simulator tick error for match "${matchId}":`, err.message);
    } finally {
      isTickRunning = false;
    }
  }, intervalMs);

  console.log(
    `Match simulator started for "${matchId}" (interval: ${intervalMs}ms)`
  );
}

export async function stopSimulator() {
  if (timerId) {
    clearInterval(timerId);
    timerId = null;
  }

  if (isLeader && isRedisReady() && currentLockKey && currentOwnerToken) {
    const { cmdClient } = getRedisClients();
    await releaseSimulatorLock(cmdClient, currentLockKey, currentOwnerToken);
  }
  isLeader = false;
  console.log('Match simulator stopped');
}
