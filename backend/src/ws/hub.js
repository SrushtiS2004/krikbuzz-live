import { WebSocket, WebSocketServer } from 'ws';
import { prisma } from '../db/prisma.js';
import { matchEvents } from '../events/matchEvents.js';
import { getBallsSince } from '../services/matchService.js';

const HEARTBEAT_INTERVAL_MS = 30000;
const MAX_CONCURRENT_REPLAYS = 5;

const knownMatches = new Map(); // matchId -> lastKnownSeq
let activeReplays = 0;
const replayQueue = [];

function runWithReplayLimit(fn) {
  return new Promise((resolve, reject) => {
    const execute = async () => {
      activeReplays += 1;
      try {
        resolve(await fn());
      } catch (err) {
        reject(err);
      } finally {
        activeReplays -= 1;
        const next = replayQueue.shift();
        if (next) next();
      }
    };

    if (activeReplays < MAX_CONCURRENT_REPLAYS) {
      execute();
    } else {
      replayQueue.push(execute);
    }
  });
}

function safeSend(ws, payload) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function createWebSocketHub(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  const heartbeatTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  wss.on('connection', async (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const url = new URL(req.url || '/ws', 'http://localhost');
    const matchId = url.searchParams.get('matchId') || 'demo';
    const rawSince = url.searchParams.get('since');
    const since = rawSince !== null ? Number(rawSince) : 0;

    if (!Number.isInteger(since) || since < 0) {
      ws.close(1008, 'Invalid since parameter');
      return;
    }

    if (!knownMatches.has(matchId)) {
      const match = await prisma.match.findUnique({
        where: { id: matchId },
        select: { id: true, lastBallSeq: true },
      });

      if (!match) {
        ws.close(1008, 'Match not found');
        return;
      }
      knownMatches.set(matchId, match.lastBallSeq);
    }

    let isReplaying = true;
    let lastSentSeq = since;
    const pendingLiveBalls = [];
    const pendingOtherEvents = [];

    const sendBallIfNew = (ballPayload) => {
      if (typeof ballPayload?.seq !== 'number') return;
      const prevKnown = knownMatches.get(matchId) ?? 0;
      if (ballPayload.seq > prevKnown) {
        knownMatches.set(matchId, ballPayload.seq);
      }
      if (ballPayload.seq <= lastSentSeq) return;
      lastSentSeq = ballPayload.seq;
      safeSend(ws, ballPayload);
    };

    const unsubBall = matchEvents.onBall(matchId, (payload) => {
      const prevKnown = knownMatches.get(matchId) ?? 0;
      if (typeof payload?.seq === 'number' && payload.seq > prevKnown) {
        knownMatches.set(matchId, payload.seq);
      }
      if (isReplaying) {
        pendingLiveBalls.push(payload);
      } else {
        sendBallIfNew(payload);
      }
    });

    const unsubCommentary = matchEvents.onCommentary(matchId, (payload) => {
      if (isReplaying) {
        pendingOtherEvents.push(payload);
      } else {
        safeSend(ws, payload);
      }
    });

    const unsubLeaderboard = matchEvents.onLeaderboard(matchId, (payload) => {
      if (isReplaying) {
        pendingOtherEvents.push(payload);
      } else {
        safeSend(ws, payload);
      }
    });

    const unsubChat = matchEvents.onChat(matchId, (payload) => {
      if (isReplaying) {
        pendingOtherEvents.push(payload);
      } else {
        safeSend(ws, payload);
      }
    });

    const unsubSummary = matchEvents.onSummary(matchId, (payload) => {
      if (isReplaying) {
        pendingOtherEvents.push(payload);
      } else {
        safeSend(ws, payload);
      }
    });

    ws.on('close', () => {
      unsubBall();
      unsubCommentary();
      unsubLeaderboard();
      unsubChat();
      unsubSummary();
    });

    try {
      let cursor = since;
      while (ws.readyState === WebSocket.OPEN) {
        const batch = await runWithReplayLimit(() =>
          getBallsSince(matchId, cursor, 500)
        );
        if (batch.length === 0) break;

        for (const ball of batch) {
          sendBallIfNew(ball);
          cursor = ball.seq;
        }

        if (batch.length < 500) break;
      }

      // Drain any live balls that arrived while replay was running
      for (const liveBall of pendingLiveBalls) {
        sendBallIfNew(liveBall);
      }
      pendingLiveBalls.length = 0;

      for (const evt of pendingOtherEvents) {
        safeSend(ws, evt);
      }
      pendingOtherEvents.length = 0;

      isReplaying = false;
    } catch (err) {
      console.error('WebSocket replay error:', err.message);
      ws.close(1011, 'Replay error');
    }
  });

  wss.on('close', () => {
    clearInterval(heartbeatTimer);
  });

  return wss;
}
