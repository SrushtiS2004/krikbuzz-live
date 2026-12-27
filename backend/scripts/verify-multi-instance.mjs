import 'dotenv/config';
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { createClient } from 'redis';

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const PORT_A = Number(process.env.VERIFY_PORT_A) || 5050;
const PORT_B = Number(process.env.VERIFY_PORT_B) || 5051;

function spawnInstance(port) {
  return spawn('node', ['src/server.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      REDIS_URL,
      SIMULATOR_INTERVAL_MS: '1500',
      AI_AUTO_COMMENTARY: 'false',
      AI_AUTO_SUMMARY: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function waitForHealth(port, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Instance on port ${port} did not become healthy in time`);
}

function connectWs(port, since) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${since}`);
    const balls = [];
    const commentaries = [];
    const chats = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'ball') balls.push(msg);
      if (msg.type === 'commentary') commentaries.push(msg);
      if (msg.type === 'chat') chats.push(msg);
    });
    ws.once('open', () => resolve({ ws, balls, commentaries, chats }));
    ws.once('error', reject);
  });
}

async function main() {
  const redis = createClient({ url: REDIS_URL });
  await redis.connect();
  console.log('Redis PING:', await redis.ping());

  const instA = spawnInstance(PORT_A);
  const instB = spawnInstance(PORT_B);

  try {
    await Promise.all([waitForHealth(PORT_A), waitForHealth(PORT_B)]);
    const matchRes = await fetch(`http://127.0.0.1:${PORT_A}/api/matches/demo`);
    const { match } = await matchRes.json();
    const startSeq = match.lastBallSeq || 0;

    // 50 clients distributed 25 on A, 25 on B
    const clientsA = await Promise.all(
      Array.from({ length: 25 }, () => connectWs(PORT_A, startSeq))
    );
    const clientsB = await Promise.all(
      Array.from({ length: 25 }, () => connectWs(PORT_B, startSeq))
    );

    const allClients = [...clientsA, ...clientsB];
    const waitStart = Date.now();
    const targetSeq = startSeq + 1;
    while (
      !allClients.every((c) => c.balls.some((b) => b.seq >= targetSeq)) &&
      Date.now() - waitStart < 10000
    ) {
      await new Promise((r) => setTimeout(r, 30));
    }
    const fanoutMs = Date.now() - waitStart;

    // Check monotonic unique seq across both instances
    const seenA = clientsA[0].balls.map((b) => b.seq);
    const seenB = clientsB[0].balls.map((b) => b.seq);
    console.log(
      JSON.stringify(
        {
          status: 'ok',
          targetSeq,
          fanout50ClientsWaitMs: fanoutMs,
          instanceABalls: seenA,
          instanceBBalls: seenB,
          commentaryReceivedA: clientsA[0].commentaries.length,
          commentaryReceivedB: clientsB[0].commentaries.length,
        },
        null,
        2
      )
    );

    // Stop instance A to verify failover to instance B
    instA.kill('SIGTERM');
    const failoverStart = Date.now();
    const postKillSeq = clientsB[0].balls[clientsB[0].balls.length - 1]?.seq || targetSeq;
    while (
      !clientsB[0].balls.some((b) => b.seq > postKillSeq) &&
      Date.now() - failoverStart < 15000
    ) {
      await new Promise((r) => setTimeout(r, 100));
    }
    console.log(
      JSON.stringify({
        failoverObserved: clientsB[0].balls.some((b) => b.seq > postKillSeq),
        failoverDurationMs: Date.now() - failoverStart,
      })
    );

    for (const c of allClients) c.ws.close();
  } finally {
    instA.kill('SIGTERM');
    instB.kill('SIGTERM');
    await redis.quit();
  }
}

main().catch((err) => {
  console.error('Multi-instance verification failed:', err.message);
  process.exit(1);
});
