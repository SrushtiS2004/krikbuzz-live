import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createEventEnvelope,
  getInstanceId,
  handleIncomingRedisMessage,
  matchEvents,
} from '../src/events/matchEvents.js';
import {
  acquireOrRenewSimulatorLock,
  releaseSimulatorLock,
} from '../src/services/simulator.js';
import { getRedisStatus, initRedis } from '../src/db/redis.js';

function createMockRedisLockClient() {
  let holder = null;
  return {
    async eval(script, { arguments: args }) {
      const [ownerToken] = args;
      if (script.includes('pexpire')) {
        return holder === ownerToken ? 1 : 0;
      }
      if (script.includes('del')) {
        if (holder === ownerToken) {
          holder = null;
          return 1;
        }
        return 0;
      }
      return 0;
    },
    async set(_key, ownerToken, opts) {
      if (opts?.NX && holder !== null) return null;
      holder = ownerToken;
      return 'OK';
    },
    getHolder() {
      return holder;
    },
  };
}

describe('Phase 16: G1 Redis Multi-Instance Coordination (Unit Tests)', () => {
  it('stays cleanly in single-instance disabled mode when REDIS_URL is unset', async () => {
    const prev = process.env.REDIS_URL;
    delete process.env.REDIS_URL;
    const ready = await initRedis();
    assert.equal(ready, false);
    assert.equal(getRedisStatus(), 'disabled');
    if (prev !== undefined) process.env.REDIS_URL = prev;
  });

  it('ignores Pub/Sub messages from the same instance and delivers messages from another instance', () => {
    const received = [];
    const unsub = matchEvents.onBall('redis-test', (payload) =>
      received.push(payload)
    );

    const selfMsg = createEventEnvelope(
      'ball',
      'redis-test',
      { seq: 1 },
      getInstanceId()
    );
    assert.equal(handleIncomingRedisMessage(selfMsg, getInstanceId()), false);
    assert.equal(received.length, 0);

    const remoteMsg = createEventEnvelope(
      'ball',
      'redis-test',
      { seq: 2 },
      'remote-instance-id'
    );
    assert.equal(handleIncomingRedisMessage(remoteMsg, getInstanceId()), true);
    assert.deepEqual(received, [{ seq: 2 }]);

    unsub();
  });

  it('enforces single-leader simulator locking, safe renewal, failover, and owner-only release', async () => {
    const mock = createMockRedisLockClient();
    const key = 'krikbuzz:sim-lock:demo';

    // Instance A acquires lock
    assert.equal(await acquireOrRenewSimulatorLock(mock, key, 'inst-A', 8000, false), true);
    // Instance B cannot steal lock
    assert.equal(await acquireOrRenewSimulatorLock(mock, key, 'inst-B', 8000, false), false);
    // Instance A renews its own lock (1-command renew path)
    assert.equal(await acquireOrRenewSimulatorLock(mock, key, 'inst-A', 8000, true), true);
    // Instance B cannot release Instance A's lock
    await releaseSimulatorLock(mock, key, 'inst-B');
    assert.equal(mock.getHolder(), 'inst-A');
    // Instance A releases lock -> Instance B takes over cleanly (failover)
    await releaseSimulatorLock(mock, key, 'inst-A');
    assert.equal(mock.getHolder(), null);
    assert.equal(await acquireOrRenewSimulatorLock(mock, key, 'inst-B', 8000), true);
  });
});
