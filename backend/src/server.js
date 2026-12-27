import 'dotenv/config';
import http from 'node:http';
import { createApp } from './app.js';
import { prisma } from './db/prisma.js';
import { closeRedis, initRedis } from './db/redis.js';
import { attachRedisPubSub } from './events/matchEvents.js';
import { startSimulator, stopSimulator } from './services/simulator.js';
import { createWebSocketHub } from './ws/hub.js';

const PORT = Number(process.env.PORT) || 5000;
const app = createApp();
const server = http.createServer(app);
const wss = createWebSocketHub(server);

async function start() {
  const redisReady = await initRedis();
  if (redisReady) {
    await attachRedisPubSub();
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Krikbuzz Live backend listening on http://0.0.0.0:${PORT}`);
    if (process.env.DISABLE_SIMULATOR !== 'true') {
      startSimulator('demo');
    }
  });
}

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  await stopSimulator();
  wss.close();
  server.close(async () => {
    await closeRedis();
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
