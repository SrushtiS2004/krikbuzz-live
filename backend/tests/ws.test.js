import 'dotenv/config';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db/prisma.js';
import { simulateNextBall } from '../src/services/matchService.js';
import { createWebSocketHub } from '../src/ws/hub.js';

const runId = Date.now();
const testMatchId = `ws-match-${runId}`;
let server;
let wss;
let port;

function connectWs(path) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`);
    const messages = [];
    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString()));
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

function waitForCondition(fn, timeoutMs = 2000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (fn()) return resolve();
      if (Date.now() - start >= timeoutMs) {
        return reject(new Error('Timed out waiting for condition'));
      }
      setTimeout(check, 20);
    };
    check();
  });
}

before(async () => {
  await prisma.match.create({
    data: {
      id: testMatchId,
      title: 'WS Test Match',
      teamA: 'Alpha',
      teamAShort: 'ALP',
      teamB: 'Beta',
      teamBShort: 'BET',
      oversPerInnings: 20,
      status: 'LIVE',
      currentCycleNumber: 1,
      currentInningsNumber: 1,
      lastBallSeq: 0,
    },
  });

  await prisma.player.createMany({
    data: [
      { matchId: testMatchId, name: 'A1', team: 'ALP', role: 'BATSMAN' },
      { matchId: testMatchId, name: 'A2', team: 'ALP', role: 'BATSMAN' },
      { matchId: testMatchId, name: 'B1', team: 'BET', role: 'BOWLER' },
      { matchId: testMatchId, name: 'B2', team: 'BET', role: 'BOWLER' },
    ],
  });

  const cycle = await prisma.matchCycle.create({
    data: { matchId: testMatchId, cycleNumber: 1, status: 'LIVE' },
  });

  await prisma.innings.create({
    data: {
      matchCycleId: cycle.id,
      inningsNumber: 1,
      battingTeam: 'ALP',
      bowlingTeam: 'BET',
      status: 'LIVE',
    },
  });

  const app = createApp();
  server = http.createServer(app);
  wss = createWebSocketHub(server);
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve();
    });
  });
});

after(async () => {
  if (wss) {
    for (const client of wss.clients) {
      client.terminate();
    }
    wss.close();
  }
  await new Promise((resolve) => server?.close(resolve));
  await prisma.match.deleteMany({ where: { id: testMatchId } });
  await prisma.$disconnect();
});

describe('Phase 5: Native WebSocket and Ordered Replay (M3)', () => {
  it('replays missed balls in ascending order and transitions cleanly to live balls', async () => {
    await simulateNextBall(testMatchId, 'ONE');
    await simulateNextBall(testMatchId, 'FOUR');
    await simulateNextBall(testMatchId, 'DOT');

    const { ws, messages } = await connectWs(`/ws?matchId=${testMatchId}&since=1`);
    const ballMessages = () => messages.filter((m) => m.type === 'ball');

    await waitForCondition(() => ballMessages().length >= 2);
    assert.deepEqual(
      ballMessages().map((m) => m.seq),
      [2, 3]
    );
    assert.equal(ballMessages()[0].type, 'ball');

    // Now simulate a live ball while connected
    await simulateNextBall(testMatchId, 'SIX');
    await waitForCondition(() => ballMessages().length >= 3);
    assert.deepEqual(
      ballMessages().map((m) => m.seq),
      [2, 3, 4]
    );

    ws.close();
  });

  it('replays only missed balls after disconnect and reconnect with since=<lastSeq>', async () => {
    const firstConn = await connectWs(`/ws?matchId=${testMatchId}&since=0`);
    await waitForCondition(
      () => firstConn.messages.filter((m) => m.type === 'ball').length >= 4
    );
    const firstBalls = firstConn.messages.filter((m) => m.type === 'ball');
    const lastSeq = firstBalls[firstBalls.length - 1].seq;
    assert.equal(lastSeq, 4);
    firstConn.ws.close();

    // Two balls occur while client is disconnected
    await simulateNextBall(testMatchId, 'TWO');
    await simulateNextBall(testMatchId, 'FOUR');

    const reconnect = await connectWs(
      `/ws?matchId=${testMatchId}&since=${lastSeq}`
    );
    await waitForCondition(
      () => reconnect.messages.filter((m) => m.type === 'ball').length >= 2
    );
    assert.deepEqual(
      reconnect.messages.filter((m) => m.type === 'ball').map((m) => m.seq),
      [5, 6]
    );
    reconnect.ws.close();
  });

  it('delivers live balls to 50 simultaneous WebSocket clients within 1 second', async () => {
    const clients = await Promise.all(
      Array.from({ length: 50 }, () =>
        connectWs(`/ws?matchId=${testMatchId}&since=6`)
      )
    );

    // Allow initial replay queries for all 50 clients to settle before timing live broadcast
    await new Promise((resolve) => setTimeout(resolve, 500));

    const start = Date.now();
    const simPromise = simulateNextBall(testMatchId, 'FOUR');

    await waitForCondition(
      () => clients.every((c) => c.messages.some((m) => m.seq === 7)),
      1000
    );
    const elapsedMs = Date.now() - start;
    await simPromise;
    console.log(`[WS_BENCH] 50-client live ball delivery latency: ${elapsedMs}ms`);

    assert.ok(
      elapsedMs < 1000,
      `Expected 50-client broadcast under 1000ms, got ${elapsedMs}ms`
    );

    for (const c of clients) {
      assert.equal(
        c.messages.filter((m) => m.type === 'ball' && m.seq === 7).length,
        1
      );
      c.ws.close();
    }
  });
});
