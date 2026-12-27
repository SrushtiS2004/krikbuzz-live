import { createClient } from 'redis';

let cmdClient = null;
let pubClient = null;
let subClient = null;
let status = 'disabled'; // 'disabled' | 'connecting' | 'connected' | 'error'

export function isRedisConfigured() {
  return Boolean(process.env.REDIS_URL && process.env.REDIS_URL.trim());
}

export function getRedisStatus() {
  return status;
}

export function isRedisReady() {
  return Boolean(
    status === 'connected' &&
      cmdClient?.isReady &&
      pubClient?.isReady &&
      subClient?.isReady
  );
}

export function getRedisClients() {
  return { cmdClient, pubClient, subClient };
}

export async function initRedis() {
  if (!isRedisConfigured()) {
    status = 'disabled';
    console.log('Redis not configured (REDIS_URL unset); running in single-instance mode.');
    return false;
  }

  if (isRedisReady()) {
    return true;
  }

  status = 'connecting';
  const url = process.env.REDIS_URL.trim();

  const onClientError = (label) => (err) => {
    status = 'error';
    // Never log REDIS_URL or credentials
    console.warn(`Redis ${label} error:`, err?.message || 'connection error');
  };

  try {
    cmdClient = createClient({ url });
    pubClient = createClient({ url });
    subClient = pubClient.duplicate();

    cmdClient.on('error', onClientError('command'));
    pubClient.on('error', onClientError('publisher'));
    subClient.on('error', onClientError('subscriber'));

    cmdClient.on('ready', () => {
      if (pubClient?.isReady && subClient?.isReady) status = 'connected';
    });

    await Promise.all([
      cmdClient.connect(),
      pubClient.connect(),
      subClient.connect(),
    ]);

    status = 'connected';
    console.log('Redis connected: multi-instance Pub/Sub and locking enabled.');
    return true;
  } catch (err) {
    status = 'error';
    console.warn(
      'Redis unavailable; falling back to single-instance mode:',
      err?.message || 'connection failed'
    );
    await closeRedis();
    return false;
  }
}

export async function closeRedis() {
  const clients = [subClient, pubClient, cmdClient].filter(Boolean);
  subClient = null;
  pubClient = null;
  cmdClient = null;
  if (isRedisConfigured() && status === 'connected') {
    status = 'disabled';
  }
  await Promise.allSettled(
    clients.map((c) => (c.isOpen ? c.quit() : Promise.resolve()))
  );
}
