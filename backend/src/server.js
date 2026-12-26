import 'dotenv/config';
import http from 'node:http';
import { createApp } from './app.js';
import { prisma } from './db/prisma.js';
import { startSimulator, stopSimulator } from './services/simulator.js';

const PORT = Number(process.env.PORT) || 5000;
const app = createApp();
const server = http.createServer(app);

server.listen(PORT, () => {
  console.log(`Krikbuzz Live backend listening on http://localhost:${PORT}`);
  if (process.env.DISABLE_SIMULATOR !== 'true') {
    startSimulator('demo');
  }
});

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down gracefully...`);
  stopSimulator();
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
