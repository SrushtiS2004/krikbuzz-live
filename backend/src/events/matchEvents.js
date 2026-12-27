import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getRedisClients, isRedisReady } from '../db/redis.js';

const CHANNEL_NAME = 'krikbuzz:match-events';
const INSTANCE_ID = crypto.randomUUID();

const emitter = new EventEmitter();
emitter.setMaxListeners(200);

let redisSubscribed = false;

export function getInstanceId() {
  return INSTANCE_ID;
}

export function createEventEnvelope(eventType, matchId, payload, instanceId = INSTANCE_ID) {
  return JSON.stringify({
    instanceId,
    eventType,
    matchId,
    payload,
  });
}

export function handleIncomingRedisMessage(rawMessage, selfInstanceId = INSTANCE_ID) {
  try {
    const parsed = JSON.parse(rawMessage);
    if (!parsed || !parsed.eventType || !parsed.matchId) return false;
    // Ignore messages originated by this same instance to prevent duplicates & loops
    if (parsed.instanceId === selfInstanceId) return false;
    emitter.emit(`${parsed.eventType}:${parsed.matchId}`, parsed.payload);
    return true;
  } catch {
    return false;
  }
}

function publish(eventType, matchId, payload) {
  // Always emit locally first for minimal latency to attached WebSocket clients
  emitter.emit(`${eventType}:${matchId}`, payload);

  if (isRedisReady()) {
    const { pubClient } = getRedisClients();
    pubClient
      ?.publish(CHANNEL_NAME, createEventEnvelope(eventType, matchId, payload))
      .catch((err) => {
        console.warn(`Redis publish failed (${eventType}):`, err.message);
      });
  }
}

export async function attachRedisPubSub() {
  if (redisSubscribed || !isRedisReady()) return false;
  const { subClient } = getRedisClients();
  if (!subClient) return false;

  await subClient.subscribe(CHANNEL_NAME, (message) => {
    handleIncomingRedisMessage(message, INSTANCE_ID);
  });
  redisSubscribed = true;
  console.log(`Redis Pub/Sub subscribed to channel "${CHANNEL_NAME}"`);
  return true;
}

export function resetRedisPubSubFlag() {
  redisSubscribed = false;
}

export const matchEvents = {
  publishBall(matchId, payload) {
    publish('ball', matchId, payload);
  },
  onBall(matchId, listener) {
    emitter.on(`ball:${matchId}`, listener);
    return () => emitter.off(`ball:${matchId}`, listener);
  },

  publishCommentary(matchId, payload) {
    publish('commentary', matchId, payload);
  },
  onCommentary(matchId, listener) {
    emitter.on(`commentary:${matchId}`, listener);
    return () => emitter.off(`commentary:${matchId}`, listener);
  },

  publishLeaderboard(matchId, payload) {
    publish('leaderboard', matchId, payload);
  },
  onLeaderboard(matchId, listener) {
    emitter.on(`leaderboard:${matchId}`, listener);
    return () => emitter.off(`leaderboard:${matchId}`, listener);
  },

  publishChat(matchId, payload) {
    publish('chat', matchId, payload);
  },
  onChat(matchId, listener) {
    emitter.on(`chat:${matchId}`, listener);
    return () => emitter.off(`chat:${matchId}`, listener);
  },

  publishSummary(matchId, payload) {
    publish('summary', matchId, payload);
  },
  onSummary(matchId, listener) {
    emitter.on(`summary:${matchId}`, listener);
    return () => emitter.off(`summary:${matchId}`, listener);
  },
};
